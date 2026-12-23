#!/usr/bin/env node
// experiment.mjs —— 自动跑 N 局（默认 100）并保存每局完整过程数据 + 地图生成指标 + 汇总分析。
// 用法: node experiment.mjs --rounds 100 --out data/experiments/run-100-after
// 用途: 把数据交给 Codex/人分析地图生成、默认参数、引擎行为是否有问题；改完再跑同 seed 序列对比。
import { bankLanes } from "./bank-lanes.mjs";
import { checkCommand } from "./validate.mjs";
import { ARENA } from "./maps.mjs";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { execSync } from "node:child_process";
import { ROOT, createBots, loadMatchConfig, parseTimeout, stopBots } from "./bots.mjs";
import { GameEngine, RULES, makeRules, tuningValues, TUNING, DEFAULT_TUNING } from "./engine.mjs";
import { wallCoverage, generateMap, validateMap, distPointSegment, SPAWN_SLOTS, CX, CY } from "./maps.mjs";

const r2 = (v, n = 2) => Math.round(v * 10 ** n) / 10 ** n;
const pad = (v, n = 3) => String(v).padStart(n, "0");

function parseArgs(argv) {
  const out = { rounds: 100, out: null, match: "config/default-match.json", seedBase: 20261223, rules: "{}", timeoutMs: undefined, json: false, help: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--rounds") out.rounds = Number(argv[++i]);
    else if (a === "--out") out.out = argv[++i];
    else if (a === "--match") out.match = argv[++i];
    else if (a === "--seed-base") out.seedBase = Number(argv[++i]);
    else if (a === "--rules") out.rules = argv[++i];
    else if (a === "--timeout") out.timeoutMs = Number(argv[++i]);
    else if (a === "--json") out.json = true;
    else if (a === "--help" || a === "-h") out.help = true;
  }
  return out;
}

const USAGE = [
  "用法: node experiment.mjs [--rounds 100] [--out data/experiments/run-100] [--match config/default-match.json]",
  "  --rounds N       跑多少局（默认 100）",
  "  --out DIR        数据输出目录（每局一个 round-XXX.json + meta.json + summary.json）",
  "  --seed-base N    随机地图种子序列的基准（同 rounds/seed-base 每次生成相同 seed 序列，便于前后对比）",
  "  --rules JSON     覆盖默认规则参数，如 '{\"bounces\":2,\"timeLimit\":90}'",
  "  --timeout ms     单帧响应上限（默认 BOT_TIMEOUT_MS 或 80）",
  "  --json           额外把 summary 打印为 JSON",
].join("\n");

function seedSequence(base, n) {
  const seeds = [0, 20261223];
  let a = (base >>> 0) || 1;
  const seen = new Set(seeds);
  while (seeds.length < n) {
    a ^= a << 13; a >>>= 0; a ^= a >>> 17; a ^= a << 5; a >>>= 0;
    const s = (a % 0x7ffffffe) + 1;
    if (!seen.has(s)) { seen.add(s); seeds.push(s); }
  }
  return seeds.slice(0, n);
}

function mapMetrics(map, seed, rules) {
  const walls = map.walls;
  const v = seed === 0 ? validateMap(walls) : validateMap(walls, { generated: true });
  const { total, quadrants: quad, slantRatio } = wallCoverage(walls);
  let minSpawn = Infinity, minCenter = Infinity, minThick = Infinity, maxThick = 0;
  for (const w of walls) {
    minCenter = Math.min(minCenter, distPointSegment(CX, CY, w) - w.t / 2);
    for (const s of SPAWN_SLOTS) minSpawn = Math.min(minSpawn, distPointSegment(s.x, s.y, w) - w.t / 2);
    minThick = Math.min(minThick, w.t);
    maxThick = Math.max(maxThick, w.t);
  }
  return {
    groups: v.groups, lanes: bankLanes(walls, SPAWN_SLOTS, ARENA, rules),
    ok: v.ok, reason: v.reason ?? null, wallCount: walls.length, totalLength: r2(total, 1),
    slantRatio: r2(slantRatio, 4), quadrants: quad.map((x) => r2(x, 1)),
    minSpawnClearance: r2(minSpawn, 2), minCenterClearance: r2(minCenter, 2),
    minThickness: minThick, maxThickness: maxThick,
    freeRatio: v.freeRatio != null ? r2(v.freeRatio, 4) : null,
    maxRoute: v.maxRoute ?? null, maxDepth: v.maxDepth ?? null,
  };
}

const pct = (a, b) => (b > 0 ? r2(a / b, 4) : 0);
const quantile = (arr, q) => {
  if (!arr.length) return 0;
  const s = [...arr].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(s.length * q))];
};

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) { console.log(USAGE); return; }
  if (!Number.isSafeInteger(args.rounds) || args.rounds < 1 || args.rounds > 2000) throw new Error("--rounds 需为 1..2000 的整数");
  if (!Number.isSafeInteger(args.seedBase)) throw new Error("--seed-base 必须是整数");
  let override = {};
  try { override = JSON.parse(args.rules || "{}"); } catch (err) { throw new Error("--rules 必须是 JSON 对象: " + err.message); }
  if (!override || typeof override !== "object" || Array.isArray(override)) throw new Error("--rules 必须是 JSON 对象");
  for (const [k, v] of Object.entries(override)) {
    if (!Object.hasOwn(TUNING, k)) throw new Error(`未知规则参数 ${k}（可选: ${Object.keys(TUNING).join(", ")}）`);
    if (!Number.isFinite(v)) throw new Error(`规则参数 ${k} 必须是数字`);
  }
  const rules = makeRules({ ...DEFAULT_TUNING, ...override });
  const outDir = path.resolve(ROOT, args.out || `data/experiments/run-${args.rounds}`);
  const id = path.basename(outDir);
  const cfg = await loadMatchConfig(args.match);
  const timeoutMs = args.timeoutMs ?? parseTimeout();
  const seeds = seedSequence(args.seedBase, args.rounds);
  let gitHead = null, gitDirty = null;
  try {
    const options = { cwd: ROOT, encoding: "utf8" };
    gitHead = execSync("git rev-parse HEAD", options).trim();
    gitDirty = Boolean(execSync("git status --porcelain", options).trim());
  } catch {}
  await mkdir(outDir, { recursive: true });

  const bots = await createBots(cfg.bots, { timeoutMs });
  const engine = new GameEngine({ bots: bots.map((b) => ({ id: b.id, name: b.name, color: b.color })), roundLimit: 0, rules, autoStart: false });
  const dt = 1 / RULES.tickRate;
  const startedAt = new Date().toISOString();
  const rounds = [];
  const errors = [];
  try {
    for (let ri = 0; ri < args.rounds; ri++) {
      const seed = seeds[ri];
      const map = generateMap(seed);
      const metrics = mapMetrics(map, seed, rules);
      engine.configure({ rules, walls: map.walls, mapSeed: map.seed });
      if (engine.phase === "intermission") engine.phase = "waiting";
      const roundStartedAt = new Date().toISOString();
      engine.startRound();
      const roundStartTick = engine.tick;
      const events = [];
      for (const ev of engine.events) events.push({ tick: engine.tick, time: r2(engine.time, 3), roundTime: 0, ...ev });
      const track = new Map(engine.tanks.map((t) => [t.id, { distance: 0, stillTicks: 0, aliveTicks: 0, forwardTicks: 0, reverseTicks: 0, fireTicks: 0, turretActiveTicks: 0 }]));
      const latencies = bots.map(() => []);
      while (engine.phase === "playing") {
        const before = engine.tanks.map((t) => ({ x: t.x, y: t.y, alive: t.alive }));
        const replies = await Promise.all(bots.map(async (b, i) => {
          const t0 = performance.now();
          const res = await b.think(engine.observationFor(i));
          latencies[i].push(performance.now() - t0);
          return res;
        }));
        for (let i = 0; i < replies.length; i++) {
          const r = replies[i];
          const bad = r.dead || r.timeout || r.error || checkCommand(r.raw).reason;
          if (bad) {
            const e = { round: ri + 1, seed, bot: bots[i].name, tick: engine.tick, reason: r.dead ? (r.dead === true ? "process_dead" : r.dead) : r.timeout ? "timeout" : bad };
            errors.push(e);
            throw new Error(`第 ${ri + 1} 局 seed=${seed} 策略 ${bots[i].name} 异常: ${JSON.stringify(e)}`);
          }
        }
        engine.step(dt, replies.map((r) => r.cmd));
        for (let i = 0; i < engine.tanks.length; i++) {
          const t = engine.tanks[i];
          const b = before[i];
          const tr = track.get(t.id);
          if (b.alive) {
            tr.aliveTicks += 1;
            const moved = Math.hypot(t.x - b.x, t.y - b.y);
            tr.distance += moved;
            const cmd = replies[i].cmd;
            if (Math.abs(cmd.throttle) > 0.3 && moved < 0.05) tr.stillTicks += 1;
            if (cmd.throttle > 0.3) tr.forwardTicks += 1;
            if (cmd.throttle < -0.2) tr.reverseTicks += 1;
            if (cmd.fire) tr.fireTicks += 1;
            if (Math.abs(cmd.turret) > 0.1) tr.turretActiveTicks += 1;
          }
        }
        for (const ev of engine.events) events.push({ tick: engine.tick, time: r2(engine.time, 3), roundTime: r2(engine.roundTime, 3), ...ev });
      }

      const perTank = {};
      for (const t of engine.tanks) {
        const tr = track.get(t.id);
        if (!tr) continue;
        perTank[t.id] = {
          shots: 0, rangeEnds: 0, bouncedShots: 0, bounces: 0, wallHits: 0, hits: 0, hitsAfterBounce: 0, damageDealt: 0, damageTaken: 0, kills: 0, deaths: 0,
          killList: [], hitList: [], hitTakenList: [], distance: r2(tr.distance, 1), stillSeconds: r2(tr.stillTicks / RULES.tickRate, 2),
          aliveSeconds: r2(tr.aliveTicks / RULES.tickRate, 2), forwardSeconds: r2(tr.forwardTicks / RULES.tickRate, 2),
          reverseSeconds: r2(tr.reverseTicks / RULES.tickRate, 2), fireAttempts: tr.fireTicks, turretActiveSeconds: r2(tr.turretActiveTicks / RULES.tickRate, 2),
          deathTime: null,
        };
      }
      for (const ev of events) {
        if (ev.type === "shot") { const s = perTank[ev.ownerId]; if (s) s.shots += 1; }
        else if (ev.type === "bounce") { const s = perTank[ev.ownerId]; if (s) { s.bounces++; if (ev.bouncesUsed === 1) s.bouncedShots++; } }
        else if (ev.type === "rangeEnd") { perTank[ev.ownerId].rangeEnds++; }
        else if (ev.type === "wallHit") { const s = perTank[ev.ownerId]; if (s) s.wallHits += 1; }
        else if (ev.type === "hit") {
          const sh = perTank[ev.shooterId];
          if (sh) { sh.hits += 1; sh.damageDealt += ev.damage; if ((ev.bouncesUsed ?? 0) > 0) sh.hitsAfterBounce += 1; sh.hitList.push({ tick: ev.tick, roundTime: ev.roundTime, x: r2(ev.x, 1), y: r2(ev.y, 1), targetId: ev.targetId, damage: ev.damage, bulletId: ev.bulletId, bouncesUsed: ev.bouncesUsed ?? 0, hpAfter: ev.hp }); }
          const tg = perTank[ev.targetId];
          if (tg) { tg.damageTaken += ev.damage; tg.hitTakenList.push({ tick: ev.tick, roundTime: ev.roundTime, x: r2(ev.x, 1), y: r2(ev.y, 1), shooterId: ev.shooterId, damage: ev.damage, bulletId: ev.bulletId, bouncesUsed: ev.bouncesUsed ?? 0, hpAfter: ev.hp }); }
        } else if (ev.type === "kill") {
          const sh = perTank[ev.shooterId];
          if (sh) { sh.kills += 1; sh.killList.push({ tick: ev.tick, roundTime: ev.roundTime, targetId: ev.targetId, bulletId: ev.bulletId, bouncesUsed: ev.bouncesUsed ?? 0 }); }
          const tg = perTank[ev.targetId];
          if (tg) { tg.deaths += 1; tg.deathTime = ev.roundTime; }
        }
      }
      const roundTime = r2(engine.roundTime, 2);
      const record = {
        schema: 1, experimentId: id, round: ri + 1, seed, mapSeed: map.seed, startedAt: roundStartedAt,
        rules: tuningValues(engine.rules), fullRules: JSON.parse(JSON.stringify(engine.rules)),
        walls: map.walls, mapMetrics: metrics, roundTime, ticks: engine.tick - roundStartTick,
        roundEnd: engine.lastRoundEnd,
        tanks: engine.tanks.map((t) => ({
          id: t.id, name: t.name, color: t.color, alive: t.alive, hp: t.hp, maxHp: t.maxHp, x: r2(t.x), y: r2(t.y),
          angle: r2(t.angle, 3), turretWorld: r2(((t.angle + t.turretAngle + Math.PI) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI) - Math.PI, 3),
          roundStats: perTank[t.id], totalStats: { ...engine.stats[t.id] },
          latency: (() => { const a = latencies[t.index]; return { samples: a.length, avgMs: r2(a.reduce((x, y) => x + y, 0) / Math.max(1, a.length), 3), maxMs: r2(Math.max(0, ...a), 3) }; })(),
        })),
        events,
      };
      await writeFile(path.join(outDir, `round-${pad(ri + 1)}.json`), JSON.stringify(record, null, 2) + "\n");
      // 磁盘已保存完整回合，汇总只保留计数和延迟，避免长实验累积事件与轨迹。
      rounds.push({
        record: { round: record.round, seed, mapSeed: map.seed, mapMetrics: metrics, roundTime,
          roundEnd: record.roundEnd, tanks: record.tanks.map(({ id, latency }) => ({ id, latency })) },
        perTank: Object.fromEntries(Object.entries(perTank).map(([id, { killList, hitList, hitTakenList, ...counts }]) => [id, counts])),
      });
      if (engine.phase === "intermission") engine.phase = "waiting";
    }
  } finally {
    stopBots();
  }

  // ---------- 汇总分析 ----------
  const doneAt = new Date().toISOString();
  const botIds = engine.tanks.map((t) => t.id);
  const botName = Object.fromEntries(engine.tanks.map((t) => [t.id, t.name]));
  const sum = (fn) => rounds.reduce((a, { record, perTank }) => a + fn(record, perTank), 0);
  const roundTimes = rounds.map((r) => r.record.roundTime);
  const winnerCounts = {};
  const reasonCounts = {};
  for (const { record } of rounds) {
    const w = record.roundEnd?.winnerId ?? "(none)";
    winnerCounts[w] = (winnerCounts[w] || 0) + 1;
    const reason = record.roundEnd?.reason ?? "unknown";
    reasonCounts[reason] = (reasonCounts[reason] || 0) + 1;
  }
  const perBot = {};
  for (const id of botIds) {
    const stats = rounds.map(({ record, perTank }) => ({ rec: record, st: perTank[id] }));
    const shots = stats.reduce((a, x) => a + x.st.shots, 0);
    const hits = stats.reduce((a, x) => a + x.st.hits, 0);
    const hitsAfterBounce = stats.reduce((a, x) => a + x.st.hitsAfterBounce, 0);
    const bounces = stats.reduce((a, x) => a + x.st.bounces, 0);
    const wallHits = stats.reduce((a, x) => a + x.st.wallHits, 0);
    const dmgDealt = stats.reduce((a, x) => a + x.st.damageDealt, 0);
    const dmgTaken = stats.reduce((a, x) => a + x.st.damageTaken, 0);
    const kills = stats.reduce((a, x) => a + x.st.kills, 0);
    const deaths = stats.reduce((a, x) => a + x.st.deaths, 0);
    const still = stats.reduce((a, x) => a + x.st.stillSeconds, 0);
    const dist = stats.reduce((a, x) => a + x.st.distance, 0);
    const rangeEnds = stats.reduce((a, x) => a + x.st.rangeEnds, 0);
    const bouncedShots = stats.reduce((a, x) => a + x.st.bouncedShots, 0);
    let latSamples = 0, latSum = 0, latMax = 0;
    for (const { record } of rounds) {
      const t = record.tanks.find((x) => x.id === id);
      if (!t) continue;
      latSamples += t.latency.samples; latSum += t.latency.avgMs * t.latency.samples; latMax = Math.max(latMax, t.latency.maxMs);
    }
    perBot[id] = {
      aliveSecondsPerRound: r2(stats.reduce((n,x) => n+x.st.aliveSeconds,0) / rounds.length),
      name: botName[id], wins: winnerCounts[id] || 0, winRate: pct(winnerCounts[id] || 0, rounds.length),
      score: engine.stats[id].score, kills, deaths, damageDealt: dmgDealt, damageTaken: dmgTaken,
      shots, hits, hitsAfterBounce, accuracy: pct(hits, shots), bounceRate: pct(bounces, shots),
      bounces, bouncedShots, rangeEnds, inFlightAtEnd: shots - hits - wallHits - rangeEnds, wallHits, shotResolvedWallRate: pct(wallHits, shots), killsPerRound: r2(kills / rounds.length, 3),
      stillSeconds: r2(still, 2), stillSecondsPerRound: r2(still / rounds.length, 3), distancePerRound: r2(dist / rounds.length, 1),
      latency: { samples: latSamples, avgMs: latSamples ? r2(latSum / latSamples, 3) : 0, maxMs: r2(latMax, 3) },
    };
  }
  const shots = sum((r, pt) => Object.values(pt).reduce((a, s) => a + s.shots, 0));
  const hits = sum((r, pt) => Object.values(pt).reduce((a, s) => a + s.hits, 0));
  const hitsAfterBounce = sum((r, pt) => Object.values(pt).reduce((a, s) => a + s.hitsAfterBounce, 0));
  const bounces = sum((r, pt) => Object.values(pt).reduce((a, s) => a + s.bounces, 0));
  const wallHits = sum((r, pt) => Object.values(pt).reduce((a, s) => a + s.wallHits, 0));
  const stillTotal = sum((r, pt) => Object.values(pt).reduce((a, s) => a + s.stillSeconds, 0));
  const rangeEnds = Object.values(perBot).reduce((n, b) => n + b.rangeEnds, 0);
  const bouncedShots = Object.values(perBot).reduce((n, b) => n + b.bouncedShots, 0);
  const maps = rounds.map(({ record }) => record.mapMetrics);
  const summary = {
    experimentId: id, startedAt, finishedAt: doneAt, gitHead, gitDirty, rounds: rounds.length, seedBase: args.seedBase, seeds,
    bots: engine.tanks.map((t) => ({ id: t.id, name: t.name })), rules: tuningValues(engine.rules), matchConfig: args.match,
    arena: ARENA, protocol: { errors: errors.length },
    outcomes: {
      reasons: reasonCounts,
      winnerCounts: Object.fromEntries(Object.entries(winnerCounts).map(([k, v]) => [botName[k] || k, v])),
      roundTime: { avg: r2(sum((r) => r.roundTime) / rounds.length, 2), median: quantile(roundTimes, 0.5), p95: quantile(roundTimes, 0.95), max: Math.max(...roundTimes), min: Math.min(...roundTimes) },
      roundTimeHistogram: (() => { const h = {}; for (const t of roundTimes) { const k = t < 2 ? "<2s" : t < 5 ? "2-5s" : t < 10 ? "5-10s" : t < 20 ? "10-20s" : t < 40 ? "20-40s" : t < 90 ? "40-90s" : ">=90s"; h[k] = (h[k] || 0) + 1; } return h; })(),
    },
    shots: { total: shots, hits, hitsAfterBounce, bouncedHitShare: pct(hitsAfterBounce, hits), accuracy: pct(hits, shots), bounces, bounceRate: pct(bounces, shots), wallHits, wallHitRate: pct(wallHits, shots), unresolved: shots - hits - wallHits, rangeEnds, inFlightAtEnd: shots - hits - wallHits - rangeEnds, bouncedShots, perRound: r2(shots / rounds.length, 2) },
    movement: { stillSecondsTotal: r2(stillTotal, 2), stillSecondsPerRound: r2(stillTotal / rounds.length, 2) },
    perBot,
    maps: {
      lanes: Object.fromEntries(Object.keys(maps[0].lanes).map(k => [k, sum(r => r.mapMetrics.lanes[k])])),
      valid: maps.filter((m) => m.ok).length, fallback: rounds.filter(({ record }) => record.mapSeed === 0 && record.seed !== 0).length,
      wallCount: { avg: r2(sum((r) => r.mapMetrics.wallCount) / rounds.length, 2), min: Math.min(...maps.map((m) => m.wallCount)), max: Math.max(...maps.map((m) => m.wallCount)) },
      freeRatio: { avg: r2(sum((r) => r.mapMetrics.freeRatio ?? 0) / rounds.length, 4), min: Math.min(...maps.map((m) => m.freeRatio ?? 0)), max: Math.max(...maps.map((m) => m.freeRatio ?? 0)) },
      slantRatio: { avg: r2(sum((r) => r.mapMetrics.slantRatio) / rounds.length, 4), min: Math.min(...maps.map((m) => m.slantRatio)) },
      maxRoute: { avg: r2(sum((r) => r.mapMetrics.maxRoute ?? 0) / rounds.length, 1), max: Math.max(...maps.map((m) => m.maxRoute ?? 0)) },
      maxDepth: { max: Math.max(...maps.map((m) => m.maxDepth ?? 0)) },
      minSpawnClearance: Math.min(...maps.map((m) => m.minSpawnClearance)),
      minCenterClearance: Math.min(...maps.map((m) => m.minCenterClearance)),
    },
    anomalies: {
      timeouts: rounds.filter(({ record }) => record.roundEnd?.reason === "timeout").map(({ record }) => ({ round: record.round, seed: record.seed, roundTime: record.roundTime })),
      draws: rounds.filter(({ record }) => record.roundEnd?.reason === "draw").map(({ record }) => ({ round: record.round, seed: record.seed })),
      longRounds: rounds.filter(({ record }) => record.roundTime >= 20).map(({ record }) => ({ round: record.round, seed: record.seed, roundTime: record.roundTime, reason: record.roundEnd?.reason })),
      highStill: rounds.map(({ record, perTank }) => ({ round: record.round, seed: record.seed, still: Object.values(perTank).reduce((a, s) => a + s.stillSeconds, 0) })).filter((x) => x.still >= 1).sort((a, b) => b.still - a.still).slice(0, 15),
      zeroHitRounds: rounds.filter(({ perTank }) => !Object.values(perTank).some(s => s.hits)).map(({ record }) => record.round),
      bouncesObserved: rounds.filter(({ perTank }) => Object.values(perTank).some(s => s.bounces)).length,
    },
  };
  const meta = {
    schema: 1, experimentId: id, startedAt, finishedAt: doneAt, gitHead, gitDirty, node: process.version,
    rounds: rounds.length, seedBase: args.seedBase, seeds, rulesOverride: override, rules: tuningValues(rules),
    matchConfig: args.match, timeoutMs, bots: bots.map((b) => b.info()),
  };
  await writeFile(path.join(outDir, "meta.json"), JSON.stringify(meta, null, 2) + "\n");
  await writeFile(path.join(outDir, "summary.json"), JSON.stringify(summary, null, 2) + "\n");

  if (args.json) {
    console.log(JSON.stringify(summary, null, 2));
  } else {
    console.log(`实验 ${id}：${rounds.length} 局完成 → ${path.relative(ROOT, outDir)}/`);
    console.log(`回合结果：${JSON.stringify(reasonCounts)} · 回合时长 avg ${summary.outcomes.roundTime.avg}s / median ${summary.outcomes.roundTime.median}s / p95 ${summary.outcomes.roundTime.p95}s / max ${summary.outcomes.roundTime.max}s`);
    console.log(`胜场：${Object.entries(summary.outcomes.winnerCounts).map(([n, c]) => `${botName[n] || n} ${c}`).join(" | ")}`);
    for (const b of Object.values(perBot)) {
      console.log(`  ${b.name}: 胜 ${b.wins} · 命中率 ${(b.accuracy * 100).toFixed(1)}% · 命中(反弹后) ${b.hitsAfterBounce}/${b.hits} · 开火 ${b.shots} · 反弹 ${b.bounces} · 最终撞墙 ${b.wallHits} · 卡墙 ${b.stillSecondsPerRound}s/局 · 移动 ${b.distancePerRound}px/局`);
    }
    console.log(`地图：${summary.maps.valid}/${rounds.length} 合法 · 墙数 ${summary.maps.wallCount.min}~${summary.maps.wallCount.max} (avg ${summary.maps.wallCount.avg}) · 可行面积 ${summary.maps.freeRatio.min}~${summary.maps.freeRatio.max} · 斜向占比 min ${summary.maps.slantRatio.min} · maxRoute ${summary.maps.maxRoute.max}`);
    console.log(`异常：超时 ${summary.anomalies.timeouts.length} · 平局 ${summary.anomalies.draws.length} · ≥20s 回合 ${summary.anomalies.longRounds.length} · 高卡墙回合 ${summary.anomalies.highStill.length} · 0 命中回合 ${summary.anomalies.zeroHitRounds.length} · 出现反弹的回合 ${summary.anomalies.bouncesObserved}`);
    console.log(`已写：${path.relative(ROOT, outDir)}/round-*.json · meta.json · summary.json`);
  }
}

main().catch((err) => {
  console.error("experiment 失败：" + (err && err.message ? err.message : err));
  process.exitCode = 1;
});
