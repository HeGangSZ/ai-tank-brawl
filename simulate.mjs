#!/usr/bin/env node
// simulate.mjs —— 无界面快速对局，用来调策略 / 跑回归。
import { GameEngine, RULES } from "./engine.mjs";
import { createBots, loadMatchConfig, parseTimeout } from "./bots.mjs";

function parseArgs(argv) {
  const out = { json: false, verbose: false, rounds: null, timeoutMs: undefined };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--json") out.json = true;
    else if (a === "--verbose") out.verbose = true;
    else if (a === "--rounds") out.rounds = Math.max(1, Math.floor(Number(argv[++i])));
    else if (a === "--timeout") out.timeoutMs = Number(argv[++i]);
    else if (a === "--match") out.match = argv[++i];
    else if (!a.startsWith("--") && !out.match) out.match = a;
    else if (a === "--help" || a === "-h") out.help = true;
  }
  return out;
}

const USAGE = [
  "用法: node simulate.mjs [--match config/default-match.json] [--rounds N] [--json] [--verbose] [--timeout ms]",
  "不指定 --rounds 时用配置里的 rounds；配置为 0 时按 1 回合跑。",
].join("\n");

const args = parseArgs(process.argv.slice(2));
if (args.help) { console.log(USAGE); process.exit(0); }

let runtimes = [];
let exitCode = 0;
try {
  const cfg = await loadMatchConfig(args.match ?? "config/default-match.json");
  const roundTarget = args.rounds ?? (cfg.rounds > 0 ? cfg.rounds : 1);
  runtimes = await createBots(cfg.bots, { timeoutMs: args.timeoutMs ?? parseTimeout(), verbose: args.verbose });
  const engine = new GameEngine({
    bots: runtimes.map((rt) => ({ id: rt.id, name: rt.name, color: rt.color })),
    roundLimit: roundTarget,
  });
  const dt = 1 / RULES.tickRate;
  const roundEvents = [];
  const header = `对局开始：${runtimes.map((rt) => rt.name).join(" vs ")}（${roundTarget} 回合）`;
  if (!args.json) console.log(header);
  while (engine.phase !== "finished") {
    const commands = engine.phase === "playing"
      ? (await Promise.all(runtimes.map((rt, i) => rt.think(engine.observationFor(i))))).map((r) => r.cmd)
      : [];
    engine.step(dt, commands);
    if (engine.phase === "waiting") engine.startRound();
    for (const ev of engine.events) {
      if (ev.type === "roundEnd") {
        roundEvents.push(ev);
        if (!args.json) {
          const winner = ev.winnerName ? `${ev.winnerName} 获胜` : "平局";
          const scores = runtimes.map((rt) => `${rt.name} ${engine.stats[rt.id].score}`).join(" | ");
          console.log(`ROUND ${ev.round}: ${winner}（${ev.reason}） | ${scores}`);
        }
      }
    }
  }
  const ranking = runtimes.map((rt) => {
    const st = engine.stats[rt.id];
    return {
      id: rt.id, name: rt.name, color: rt.color, ...st,
      errors: rt.errors, timeouts: rt.timeouts, dead: rt.dead, lastError: rt.lastError,
    };
  }).sort((a, b) => b.score - a.score || b.kills - a.kills || a.deaths - b.deaths);
  if (args.json) {
    console.log(JSON.stringify({ rounds: roundEvents.map((e) => ({ round: e.round, winnerName: e.winnerName, reason: e.reason, scores: e.scores })), ranking, ticks: engine.tick }, null, 2));
  } else {
    console.log("最终积分：");
    ranking.forEach((r, i) => {
      console.log(`  ${i + 1}. ${r.name}  ${r.score} 分（击杀 ${r.kills} / 阵亡 ${r.deaths} / 命中 ${r.hits} / 伤害 ${r.damage} / 回合胜 ${r.roundsWon}）`);
    });
    for (const rt of runtimes) {
      if (rt.errors || rt.timeouts || rt.dead) {
        console.log(`⚠️ ${rt.name} 异常：errors=${rt.errors} timeouts=${rt.timeouts} dead=${rt.dead} ${rt.lastError ?? ""}`);
        exitCode = 1;
      }
    }
  }
} catch (err) {
  console.error("simulate 失败：" + (err && err.message ? err.message : err));
  exitCode = 1;
} finally {
  for (const rt of runtimes) rt.stop();
}
process.exit(exitCode);
