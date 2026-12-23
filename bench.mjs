#!/usr/bin/env node
// bench.mjs —— 策略自测 / 迭代环境（宿主跑的"训练场"）。
// 候选策略 vs 参考机器人：多地图 × 多规则档 × 1v1 / 混战；结束后给出评分、分组指标、
// 逐回合过程分析数据（开火/命中/打墙/受击/死亡/走位）与可执行提示，方便 AI 迭代策略。
import { readdir, writeFile, appendFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { performance } from "node:perf_hooks";
import { BotProcess, BOTS_DIR, normalizeSpec, parseTimeout, ROOT } from "./bots.mjs";
import { GameEngine, makeRules, RULES, tuningValues } from "./engine.mjs";
import { generateMap } from "./maps.mjs";

export const REFERENCE_BOTS = {
  hunter: { module: "./bots/hunter.mjs" },
  sniper: { module: "./bots/sniper.mjs" },
  flanker: { module: "./bots/flanker.mjs" },
  dodger: { module: "./bots/dodger.mjs" },
};

export const RULE_PROFILES = {
  default: { label: "默认（伤害 100 = 血量 100，一击必杀）", values: {} },
  fast: {
    label: "快节奏（高速/速射/一击必杀）",
    values: { speed: 240, turnSpeed: 4.2, turretSpeed: 6.0, fireCooldown: 0.35, bulletSpeed: 560, damage: 100, maxHp: 100 },
  },
  heavy: {
    label: "重甲（慢速/4 发击毁）",
    values: { speed: 130, turnSpeed: 2.4, turretSpeed: 3.4, fireCooldown: 0.8, bulletSpeed: 380, damage: 25, maxHp: 100 },
  },
};

// 固定评测套件：不同 AI 用同一套环境，分数才可横向比较
export const SUITES = {
  quick: { maps: [0, 20261223], rules: ["default"], opponents: ["hunter", "sniper", "flanker", "dodger"], mode: "both", ffaMaps: [0] },
  standard: { maps: [0, 20261223, 7, 42], rules: ["default", "fast", "heavy"], opponents: ["hunter", "sniper", "flanker", "dodger"], mode: "both", ffaMaps: [0, 20261223] },
  full: { maps: [0, 20261223, 7, 42, 777, 123456, 314159], rules: ["default", "fast", "heavy"], opponents: ["hunter", "sniper", "flanker", "dodger"], mode: "both", ffaMaps: [0, 20261223, 777] },
};

const r2 = (v, n = 2) => Math.round(v * 10 ** n) / 10 ** n;
const pct = (v) => (v * 100).toFixed(1) + "%";
const seedHex = (seed) => "#" + (Number(seed) >>> 0).toString(16).padStart(6, "0").toUpperCase();

function resolveOpponents(list) {
  if (!Array.isArray(list) || list.length === 0) throw new Error("opponents 不能为空");
  return list.map((item, idx) => {
    if (typeof item === "string") {
      if (REFERENCE_BOTS[item]) return { label: item, raw: REFERENCE_BOTS[item], index: idx };
      if (/\.(mjs|js)$/.test(item)) return { label: path.basename(item).replace(/\.(mjs|js)$/, ""), raw: { module: item }, index: idx };
      throw new Error(`未知参考机器人 ${item}（可选：${Object.keys(REFERENCE_BOTS).join(", ")}，或 bots/xxx.mjs）`);
    }
    if (item && typeof item === "object" && typeof item.module === "string") {
      return { label: path.basename(item.module).replace(/\.(mjs|js)$/, ""), raw: item, index: idx };
    }
    throw new Error("opponents 每项需要是参考机器人名或模块路径");
  });
}

function resolveRules(list) {
  if (!Array.isArray(list) || list.length === 0) throw new Error("rules 不能为空");
  return list.map((r) => {
    if (typeof r === "string") {
      const p = RULE_PROFILES[r];
      if (!p) throw new Error(`未知规则档 ${r}（可选：${Object.keys(RULE_PROFILES).join(", ")}）`);
      return { name: r, label: p.label, values: p.values };
    }
    if (r && typeof r === "object") return { name: String(r.name || "custom"), label: String(r.label || "自定义"), values: r.values || {} };
    throw new Error("rules 每项需要是规则档名或 {name, values} 对象");
  });
}

function resolveMaps(list, label) {
  if (!Array.isArray(list) || list.length === 0) throw new Error(`${label} 不能为空`);
  return list.map((v) => {
    const n = Number(v);
    if (!Number.isInteger(n) || n < 0 || n > 0xffffffff) throw new Error(`${label} 里的地图种子不合法: ${v}`);
    return n;
  });
}

function aggregate(rounds) {
  const n = rounds.length;
  const wins = rounds.filter((r) => r.win).length;
  const draws = rounds.filter((r) => r.draw).length;
  const losses = n - wins - draws;
  const sum = (fn) => rounds.reduce((a, r) => a + fn(r), 0);
  const shots = sum((r) => r.analysis.shotsFired);
  const hits = sum((r) => r.analysis.shotsHit);
  const wallShots = sum((r) => r.analysis.shotsWall);
  const candDamage = sum((r) => r.candidate.damage);
  const totalDamage = sum((r) => r.totalDamage);
  const winRate = n ? (wins + draws * 0.5) / n : 0;
  const survivalRate = n ? rounds.filter((r) => r.candidate.alive).length / n : 0;
  const damageShare = totalDamage > 0 ? candDamage / totalDamage : 0;
  const pub = {
    rounds: n,
    wins,
    losses,
    draws,
    winRate: r2(winRate, 4),
    survivalRate: r2(survivalRate, 4),
    damageShare: r2(damageShare, 4),
    avgScore: r2(n ? sum((r) => r.candidate.score) / n : 0, 2),
    avgDamage: r2(n ? candDamage / n : 0, 2),
    avgDamageTaken: r2(n ? sum((r) => r.analysis.damageTaken) / n : 0, 2),
    avgKills: r2(n ? sum((r) => r.candidate.kills) / n : 0, 2),
    avgDeaths: r2(n ? sum((r) => r.candidate.deaths) / n : 0, 2),
    avgRank: r2(n ? sum((r) => r.candidate.rank) / n : 0, 2),
    avgRoundTime: r2(n ? sum((r) => r.roundTime) / n : 0, 2),
    avgTimeAlive: r2(n ? sum((r) => r.analysis.timeAlive) / n : 0, 2),
    avgDeathTime: (() => {
      const dead = rounds.filter((r) => r.analysis.death);
      return r2(dead.length ? dead.reduce((a, r) => a + r.analysis.death.time, 0) / dead.length : 0, 2);
    })(),
    avgShotsFired: r2(n ? shots / n : 0, 2),
    accuracy: shots > 0 ? r2(hits / shots, 4) : 0,
    wallShotRate: shots > 0 ? r2(wallShots / shots, 4) : 0,
    avgStuckSeconds: r2(n ? sum((r) => r.analysis.stuckSeconds) / n : 0, 2),
    avgDistance: r2(n ? sum((r) => r.analysis.distance) / n : 0, 1),
  };
  return { pub, raw: { winRate, survivalRate, damageShare } };
}

function groupBy(rounds, keyFn) {
  const groups = new Map();
  for (const r of rounds) {
    const k = keyFn(r);
    if (k == null) continue;
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(r);
  }
  const out = {};
  for (const [k, rs] of groups) out[k] = aggregate(rs).pub;
  return out;
}

function latencyStats(samples) {
  if (!samples.length) return { samples: 0, avgMs: 0, p95Ms: 0, maxMs: 0 };
  const s = [...samples].sort((a, b) => a - b);
  return {
    samples: s.length,
    avgMs: r2(s.reduce((a, b) => a + b, 0) / s.length, 3),
    p95Ms: r2(s[Math.min(s.length - 1, Math.floor(s.length * 0.95))], 3),
    maxMs: r2(s[s.length - 1], 3),
  };
}

function buildInsights(report) {
  const insights = [];
  const { overall, byOpponent, byRule, byMap, byMode } = report;
  const weakest = (obj) => {
    let best = null;
    for (const [key, v] of Object.entries(obj || {})) {
      if (!v || v.rounds < 2) continue;
      if (!best || v.winRate < best.winRate - 1e-9 || (Math.abs(v.winRate - best.winRate) <= 1e-9 && v.avgScore < best.avgScore)) {
        best = { key, ...v };
      }
    }
    return best;
  };
  if (Object.keys(byOpponent || {}).length >= 2) {
    const weakOpp2 = weakest(byOpponent);
    if (weakOpp2) insights.push(`最弱对手（1v1）：${weakOpp2.key}，胜率 ${pct(weakOpp2.winRate)}（${weakOpp2.wins} 胜 ${weakOpp2.losses} 负 ${weakOpp2.draws} 平）`);
  }
  if (Object.keys(byRule || {}).length >= 2) {
    const weakRule = weakest(byRule);
    if (weakRule) insights.push(`最弱规则档：${weakRule.key}，胜率 ${pct(weakRule.winRate)}，平均得分 ${weakRule.avgScore}`);
  }
  if (Object.keys(byMap || {}).length >= 2) {
    const weakMap = weakest(byMap);
    if (weakMap) insights.push(`最弱地图：${seedHex(weakMap.key)}，胜率 ${pct(weakMap.winRate)}，开火 ${weakMap.avgShotsFired} 发/回合`);
  }
  if (Object.keys(byMode || {}).length >= 2) {
    const weakMode = weakest(byMode);
    if (weakMode) insights.push(`最弱模式：${weakMode.key}，胜率 ${pct(weakMode.winRate)}，平均排名 ${weakMode.avgRank}`);
  }
  if (overall.avgShotsFired > 0) {
    insights.push(
      `开火效率：平均每回合开火 ${overall.avgShotsFired} 发，命中率 ${pct(overall.accuracy)}，打墙占比 ${pct(overall.wallShotRate)}${
        overall.wallShotRate > 0.25 ? "（偏高：注意射界判断 / 别对着墙开火）" : ""
      }`
    );
  }
  insights.push(
    `存活：存活率 ${pct(overall.survivalRate)}，阵亡时平均存活 ${overall.avgDeathTime}s，平均每回合承受伤害 ${overall.avgDamageTaken}`
  );
  if (overall.avgStuckSeconds > 0.4) insights.push(`卡墙：平均每回合低速/被墙卡住 ${overall.avgStuckSeconds}s，可优化避障`);
  if (overall.accuracy > 0 && overall.accuracy < 0.35 && overall.avgShotsFired >= 2) {
    insights.push("命中率偏低：优先改瞄准提前量 / 只在有射界时开火");
  }
  const causes = Object.entries(report.deathCauses || {}).sort((a, b) => b[1] - a[1]);
  if (causes.length) insights.push(`最常击杀你的对手：${causes[0][0]}（${causes[0][1]} 次）`);
  if (overall.rounds < 20) insights.push("样本较少（<20 回合），结论可能有噪声；正式对比建议 --suite standard 或 full");
  return insights;
}

// ------------------------------ 核心评测 ------------------------------
export async function runBenchmark(rawSpec, options = {}) {
  const timeoutMs = options.timeoutMs ?? parseTimeout();
  const verbose = !!options.verbose;
  const suiteName = options.suite || "standard";
  const base = SUITES[suiteName];
  if (!base) throw new Error(`未知 suite: ${suiteName}（可选：${Object.keys(SUITES).join(", ")}）`);
  const maps = resolveMaps(options.maps ?? base.maps, "maps");
  const rules = resolveRules(options.rules ?? base.rules);
  const opponents = resolveOpponents(options.opponents ?? base.opponents);
  const mode = options.mode ?? base.mode;
  if (!["duel", "ffa", "both"].includes(mode)) throw new Error(`未知 mode: ${mode}（可选 duel / ffa / both）`);
  const ffaMaps = resolveMaps(options.ffaMaps ?? (options.maps ? maps.slice(0, 2) : base.ffaMaps), "ffaMaps");
  if ((mode === "ffa" || mode === "both") && opponents.length < 2) throw new Error("混战模式至少需要 2 个参考机器人");

  let candSpec;
  try {
    candSpec = normalizeSpec(rawSpec, 0);
  } catch (err) {
    throw new Error("候选策略配置有误：" + err.message);
  }
  candSpec.id = "cand";
  const candidate = new BotProcess(candSpec, { timeoutMs, verbose });
  const oppRuntimes = [];
  const dt = 1 / RULES.tickRate;
  const latencies = [];
  const rounds = [];
  let aborted = null;

  try {
    await candidate.start();
    for (const opp of opponents) {
      const spec = normalizeSpec(opp.raw, opp.index + 1);
      spec.id = `ref_${opp.index}_${opp.label}`;
      const rt = new BotProcess(spec, { timeoutMs, verbose });
      await rt.start();
      oppRuntimes.push({ ...opp, spec, rt, id: spec.id });
    }

    const plans = [];
    if (mode === "duel" || mode === "both") {
      for (const rule of rules) for (const opp of oppRuntimes) for (const seed of maps) plans.push({ mode: "duel", rule, opp, seed });
    }
    if (mode === "ffa" || mode === "both") {
      for (const rule of rules) for (const seed of ffaMaps) plans.push({ mode: "ffa", rule, seed });
    }

    for (const plan of plans) {
      if (aborted) break;
      const map = generateMap(plan.seed);
      const engineBots = [{ id: candidate.id, name: candidate.name, color: candidate.color }];
      let active;
      if (plan.mode === "duel") {
        active = [plan.opp];
        engineBots.push({ id: plan.opp.id, name: plan.opp.rt.name, color: plan.opp.rt.color });
      } else {
        active = oppRuntimes;
        for (const o of active) engineBots.push({ id: o.id, name: o.rt.name, color: o.rt.color });
      }
      const engine = new GameEngine({
        bots: engineBots,
        roundLimit: 1,
        rules: makeRules(plan.rule.values),
        walls: map.walls,
        mapSeed: map.seed,
        autoStart: true,
      });

      let ticks = 0;
      let shotsFired = 0;
      let shotsHit = 0;
      let shotsWall = 0;
      let damageTaken = 0;
      let distance = 0;
      let aliveTicks = 0;
      let stuckTicks = 0;
      let reverseTicks = 0;
      let fireTicks = 0;
      let firstShotTime = null;
      let firstHitLandedTime = null;
      let firstHitTakenTime = null;
      const hitsLanded = [];
      const hitsTaken = [];
      const killsDetail = [];
      let death = null;
      let roundBroken = null;

      while (engine.phase === "playing") {
        const t0 = performance.now();
        const candP = candidate.think(engine.observationFor(0)).then((res) => ({ res, ms: performance.now() - t0 }));
        const oppP = active.map((o, i) => o.rt.think(engine.observationFor(i + 1)));
        const [candOut, ...oppOuts] = await Promise.all([candP, ...oppP]);
        const res = candOut.res;
        latencies.push(candOut.ms);
        if (res.dead) { roundBroken = `候选进程退出：${candidate.exitInfo || "未知原因"}`; break; }
        if (res.timeout && candidate.timeouts > 20) { roundBroken = `候选超时次数过多（${candidate.timeouts}）`; break; }
        if (res.error && candidate.errors > 10) { roundBroken = `候选报错次数过多：${res.error}`; break; }

        const candBeforeX = engine.tanks[0].x;
        const candBeforeY = engine.tanks[0].y;
        const wasAlive = engine.tanks[0].alive;
        engine.step(dt, [res.cmd, ...oppOuts.map((o) => o.cmd)]);
        ticks += 1;

        const me = engine.tanks[0];
        if (wasAlive) {
          aliveTicks += 1;
          const moved = Math.hypot(me.x - candBeforeX, me.y - candBeforeY);
          distance += moved;
          if (Math.abs(res.cmd.throttle) > 0.3 && moved < 0.05) stuckTicks += 1;
          if (res.cmd.throttle < -0.2) reverseTicks += 1;
          if (res.cmd.fire) fireTicks += 1;
        }
        for (const ev of engine.events) {
          if (ev.type === "shot" && ev.ownerId === "cand") {
            shotsFired += 1;
            if (firstShotTime == null) firstShotTime = r2(engine.roundTime, 2);
          } else if (ev.type === "wallHit" && ev.ownerId === "cand") {
            shotsWall += 1;
          } else if (ev.type === "hit") {
            if (ev.shooterId === "cand") {
              shotsHit += 1;
              const target = engine.tanks.find((t) => t.id === ev.targetId);
              hitsLanded.push({ tick: engine.tick, time: r2(engine.roundTime, 2), x: r2(ev.x, 1), y: r2(ev.y, 1), targetId: ev.targetId, targetName: target ? target.name : ev.targetId, hpAfter: ev.hp });
              if (firstHitLandedTime == null) firstHitLandedTime = r2(engine.roundTime, 2);
            }
            if (ev.targetId === "cand") {
              damageTaken += ev.damage;
              const shooter = engine.tanks.find((t) => t.id === ev.shooterId);
              hitsTaken.push({ tick: engine.tick, time: r2(engine.roundTime, 2), x: r2(ev.x, 1), y: r2(ev.y, 1), shooterId: ev.shooterId, shooterName: shooter ? shooter.name : ev.shooterId, damage: ev.damage, hpAfter: ev.hp });
              if (firstHitTakenTime == null) firstHitTakenTime = r2(engine.roundTime, 2);
            }
          } else if (ev.type === "kill") {
            if (ev.shooterId === "cand") {
              const target = engine.tanks.find((t) => t.id === ev.targetId);
              killsDetail.push({ tick: engine.tick, time: r2(engine.roundTime, 2), targetName: target ? target.name : ev.targetId });
            }
            if (ev.targetId === "cand") {
              const shooter = engine.tanks.find((t) => t.id === ev.shooterId);
              death = { tick: engine.tick, time: r2(engine.roundTime, 2), x: r2(ev.x, 1), y: r2(ev.y, 1), shooterId: ev.shooterId, shooterName: shooter ? shooter.name : ev.shooterId };
            }
          }
        }
        if (ticks > RULES.round.timeLimit * RULES.tickRate + 20) { roundBroken = "回合超出时长上限"; break; }
      }

      if (roundBroken) { aborted = roundBroken; break; }

      const end = engine.lastRoundEnd || { winnerId: null, winnerName: null, reason: "unknown" };
      const candStat = engine.stats["cand"];
      const totalDamage = engine.tanks.reduce((a, t) => a + engine.stats[t.id].damage, 0);
      const tupleOf = (t) => [t.alive ? 1 : 0, t.hp, engine.stats[t.id].score, engine.stats[t.id].kills, engine.stats[t.id].damage, engine.stats[t.id].hits];
      const candTuple = tupleOf(engine.tanks[0]);
      let better = 0;
      for (let i = 1; i < engine.tanks.length; i++) {
        const tup = tupleOf(engine.tanks[i]);
        for (let k = 0; k < tup.length; k++) {
          if (tup[k] !== candTuple[k]) { if (tup[k] > candTuple[k]) better += 1; break; }
        }
      }
      const win = end.winnerId === "cand";
      const draw = !end.winnerId;
      const roundTime = r2(engine.roundTime, 2);
      const timeAlive = death ? death.time : roundTime;
      rounds.push({
        mode: plan.mode,
        opponent: plan.mode === "duel" ? plan.opp.label : "ffa",
        rule: plan.rule.name,
        mapSeed: map.seed,
        mapWallCount: map.walls.length,
        winnerId: end.winnerId,
        winnerName: end.winnerName,
        win,
        draw,
        reason: end.reason,
        roundTime,
        ticks,
        candidate: {
          score: candStat.score,
          kills: candStat.kills,
          deaths: candStat.deaths,
          damage: candStat.damage,
          hits: candStat.hits,
          alive: engine.tanks[0].alive,
          hp: Math.round(engine.tanks[0].hp),
          rank: 1 + better,
        },
        totalDamage,
        tanks: engine.tanks.map((t) => {
          const st = engine.stats[t.id];
          return { id: t.id, name: t.name, alive: t.alive, hp: Math.round(t.hp), score: st.score, kills: st.kills, deaths: st.deaths, damage: st.damage, hits: st.hits };
        }),
        analysis: {
          shotsFired,
          shotsHit,
          shotsWall,
          shotsUnresolved: Math.max(0, shotsFired - shotsHit - shotsWall),
          hitRate: shotsFired ? r2(shotsHit / shotsFired, 4) : 0,
          wallHitRate: shotsFired ? r2(shotsWall / shotsFired, 4) : 0,
          fireAttempts: fireTicks,
          reverseSeconds: r2(reverseTicks * dt, 2),
          stuckSeconds: r2(stuckTicks * dt, 2),
          distance: r2(distance, 1),
          avgSpeed: timeAlive > 0 ? r2(distance / timeAlive, 1) : 0,
          timeAlive,
          damageDealt: candStat.damage,
          damageTaken,
          hitsLanded,
          hitsTaken,
          kills: killsDetail,
          death,
          firstShotTime,
          firstHitLandedTime,
          firstHitTakenTime,
        },
      });
    }

    const info = candidate.info();
    const overallAgg = aggregate(rounds);
    const overall = overallAgg.pub;
    const rating = r2(
      100 * (0.6 * overallAgg.raw.winRate + 0.2 * overallAgg.raw.survivalRate + 0.2 * overallAgg.raw.damageShare),
      1
    );
    const deathCauses = {};
    for (const r of rounds) {
      if (r.analysis.death) deathCauses[r.analysis.death.shooterName] = (deathCauses[r.analysis.death.shooterName] || 0) + 1;
    }
    const protocolOk = !aborted && info.errors === 0 && info.timeouts === 0 && !info.dead;
    const report = {
      ok: protocolOk,
      error: aborted || undefined,
      candidate: {
        name: candidate.name,
        source: candSpec.kind === "module" ? path.relative(ROOT, candSpec.module) : candSpec.cmd,
        kind: candSpec.kind,
        author: candidate.meta.author ?? null,
      },
      suite: {
        name: suiteName,
        mode,
        maps,
        ffaMaps: mode === "duel" ? [] : ffaMaps,
        rules: rules.map((r) => ({ name: r.name, label: r.label, values: tuningValues(makeRules(r.values)) })),
        opponents: oppRuntimes.map((o) => ({ label: o.label, name: o.rt.name, id: o.id })),
        rounds: rounds.length,
        timeoutMs,
      },
      rating,
      overall,
      byMode: groupBy(rounds, (r) => r.mode),
      byOpponent: groupBy(rounds.filter((r) => r.mode === "duel"), (r) => r.opponent),
      byRule: groupBy(rounds, (r) => r.rule),
      byMap: groupBy(rounds, (r) => String(r.mapSeed)),
      deathCauses,
      protocol: {
        ok: protocolOk,
        errors: info.errors,
        timeouts: info.timeouts,
        dead: info.dead,
        lastError: info.lastError,
        latency: latencyStats(latencies),
      },
      insights: [],
      rounds,
    };
    report.insights = buildInsights(report);
    return report;
  } finally {
    candidate.stop();
    for (const o of oppRuntimes) o.rt.stop();
  }
}

// ------------------------------ CLI ------------------------------
function parseCli(argv) {
  const out = {
    suite: null, maps: null, rules: null, opponents: null, mode: null, ffaMaps: null,
    timeoutMs: undefined, json: false, details: false, verbose: false, all: false,
    history: false, outFile: null, cmd: null, target: null, help: false,
  };
  const list = (v) => String(v).split(",").map((s) => s.trim()).filter(Boolean);
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--suite") out.suite = argv[++i];
    else if (a === "--maps") out.maps = list(argv[++i]);
    else if (a === "--rules") out.rules = list(argv[++i]);
    else if (a === "--opponents") out.opponents = list(argv[++i]);
    else if (a === "--mode") out.mode = argv[++i];
    else if (a === "--ffa-maps") out.ffaMaps = list(argv[++i]);
    else if (a === "--timeout") out.timeoutMs = Number(argv[++i]);
    else if (a === "--out") out.outFile = argv[++i];
    else if (a === "--cmd") out.cmd = argv[++i];
    else if (a === "--json") out.json = true;
    else if (a === "--details") out.details = true;
    else if (a === "--verbose") out.verbose = true;
    else if (a === "--all") out.all = true;
    else if (a === "--history") out.history = true;
    else if (a === "--help" || a === "-h") out.help = true;
    else if (!out.target && !a.startsWith("--")) out.target = a;
  }
  return out;
}

function printReport(report) {
  const c = report.candidate;
  const s = report.suite;
  const o = report.overall;
  console.log(`=== 策略评测：${c.name} [${c.source}] ===`);
  console.log(`套件 ${s.name} · ${s.mode} · ${s.rounds} 回合 · 地图 ${s.maps.map(seedHex).join(", ")}${s.ffaMaps.length ? `（混战 ${s.ffaMaps.map(seedHex).join(", ")}）` : ""} · 规则 ${s.rules.map((r) => r.name).join(", ")}`);
  console.log(`综合评分 ${report.rating} / 100 = 60%×胜率 ${pct(o.winRate)} + 20%×存活率 ${pct(o.survivalRate)} + 20%×伤害占比 ${pct(o.damageShare)}`);
  console.log(`回合 ${o.rounds}：${o.wins} 胜 · ${o.losses} 负 · ${o.draws} 平 · 平均排名 ${o.avgRank} · 平均得分 ${o.avgScore} · 平均伤害 ${o.avgDamage} · 平均回合 ${o.avgRoundTime}s`);
  console.log(`过程数据：开火 ${o.avgShotsFired} 发/回合 · 命中率 ${pct(o.accuracy)} · 打墙占比 ${pct(o.wallShotRate)} · 平均存活 ${o.avgTimeAlive}s · 被击中伤害 ${o.avgDamageTaken} · 卡墙 ${o.avgStuckSeconds}s`);
  const pl = report.protocol.latency;
  console.log(`协议：${report.protocol.ok ? "✓ 无超时/无报错" : "✗ 有异常"}（errors=${report.protocol.errors} timeouts=${report.protocol.timeouts} dead=${report.protocol.dead}） · 响应 avg ${pl.avgMs}ms / p95 ${pl.p95Ms}ms / max ${pl.maxMs}ms`);
  const line = (label, v) => `  ${label.padEnd(10)} 回合 ${String(v.rounds).padStart(3)} · 胜率 ${pct(v.winRate).padStart(6)} · 排名 ${v.avgRank} · 得分 ${v.avgScore} · 伤害 ${v.avgDamage} · 命中率 ${pct(v.accuracy)}`;
  if (Object.keys(report.byMode).length) { console.log("按模式："); for (const [k, v] of Object.entries(report.byMode)) console.log(line(k, v)); }
  if (Object.keys(report.byOpponent).length) { console.log("按对手（1v1）："); for (const [k, v] of Object.entries(report.byOpponent)) console.log(line(k, v)); }
  if (Object.keys(report.byRule).length) { console.log("按规则档："); for (const [k, v] of Object.entries(report.byRule)) console.log(line(k, v)); }
  if (Object.keys(report.byMap).length) { console.log("按地图："); for (const [k, v] of Object.entries(report.byMap)) console.log(line(seedHex(k), v)); }
  if (report.insights.length) {
    console.log("分析提示：");
    for (const tip of report.insights) console.log("  · " + tip);
  }
  if (report.rounds.length) {
    console.log("逐回合明细：加 --details（本行显示）或 --json；每回合含开火/命中/打墙/受击/死亡时间线（analysis）");
  }
}

function printDetails(report) {
  for (const r of report.rounds) {
    const a = r.analysis;
    console.log(
      `  [${r.mode}${r.mode === "duel" ? " vs " + r.opponent : ""}] ${seedHex(r.mapSeed)} · ${r.rule} · ${r.win ? "胜" : r.draw ? "平" : "负"} · ${r.roundTime}s · 排名 ${r.candidate.rank} · 开火 ${a.shotsFired}（命中 ${a.shotsHit} / 打墙 ${a.shotsWall}） · 造成 ${a.damageDealt} / 承受 ${a.damageTaken}${a.death ? ` · 被 ${a.death.shooterName} 击毁于 ${a.death.time}s` : ""}`
    );
  }
}

const USAGE = [
  "用法: node bench.mjs <bots/xxx.mjs | --cmd \"...\"> [选项]",
  "  --suite quick|standard|full     评测套件（默认 standard；--all 时默认 quick）",
  "  --maps 0,20261223,7,42          覆盖地图种子（0=默认地图，其他=随机地图种子）",
  "  --rules default,fast,heavy      规则档位（见 GET /api/benchmark 或文档）",
  "  --opponents hunter,sniper,...   参考机器人（默认全部 4 个；也可写 bots/xxx.mjs）",
  "  --mode duel|ffa|both            只测 1v1 / 只测混战 / 都测",
  "  --ffa-maps 0,7                  混战用的地图种子",
  "  --timeout 80                    单帧响应上限 ms",
  "  --details                       逐回合打印过程明细（人类可读）",
  "  --json                          输出机器可读 JSON（含每回合 analysis、分组指标、提示）",
  "  --out report.json               把完整 JSON 报告写入文件",
  "  --history                       追加上一条摘要到 bench-history.jsonl（跟踪迭代曲线）",
  "  --all                           对 bots/ 下全部正式 .mjs 策略跑一遍并排名",
  "  --verbose                       透传策略 stderr",
].join("\n");

function summarizeForHistory(report) {
  return JSON.stringify({
    time: new Date().toISOString(),
    candidate: report.candidate,
    suite: { name: report.suite.name, rounds: report.suite.rounds, mode: report.suite.mode },
    rating: report.rating,
    overall: report.overall,
    protocol: { ok: report.protocol.ok, errors: report.protocol.errors, timeouts: report.protocol.timeouts },
  }) + "\n";
}

async function main() {
  const args = parseCli(process.argv.slice(2));
  if (args.help) { console.log(USAGE); return; }
  const suite = args.suite ?? (args.all ? "quick" : "standard");
  const options = {
    suite,
    timeoutMs: args.timeoutMs ?? parseTimeout(),
    verbose: args.verbose,
  };
  if (args.maps) options.maps = args.maps;
  if (args.rules) options.rules = args.rules;
  if (args.opponents) options.opponents = args.opponents;
  if (args.mode) options.mode = args.mode;
  if (args.ffaMaps) options.ffaMaps = args.ffaMaps;

  let targets = [];
  if (args.cmd) targets = [{ cmd: args.cmd }];
  if (args.target) {
    targets.push(/\.(mjs|js)$/.test(args.target) || args.target.startsWith("bots/") ? { module: args.target } : { cmd: args.target });
  }
  if (args.all) {
    const files = (await readdir(BOTS_DIR)).filter((f) => /\.mjs$/.test(f) && !f.startsWith("_")).sort();
    targets.push(...files.map((f) => ({ module: `bots/${f}` })));
  }
  if (!targets.length) { console.log(USAGE); process.exitCode = 2; return; }

  if (args.all) {
    const reports = [];
    for (const target of targets) {
      const rep = await runBenchmark(target, options);
      reports.push(rep);
      if (args.history) await appendFile(path.join(ROOT, "bench-history.jsonl"), summarizeForHistory(rep));
    }
    const ranked = [...reports].sort((a, b) => b.rating - a.rating || b.overall.winRate - a.overall.winRate);
    if (args.json) {
      console.log(JSON.stringify(ranked, null, 2));
    } else {
      console.log(`评测排行（suite=${suite}）：`);
      ranked.forEach((r, i) => {
        console.log(`  ${String(i + 1).padStart(2)}. ${r.candidate.name} [${r.candidate.source}]  评分 ${r.rating}  胜率 ${pct(r.overall.winRate)}  回合 ${r.overall.rounds}  ${r.ok ? "" : "（协议异常）"}`);
      });
    }
    if (args.outFile) await writeFile(args.outFile, JSON.stringify(reports, null, 2));
    process.exitCode = reports.every((r) => r.ok) ? 0 : 1;
    return;
  }

  const report = await runBenchmark(targets[0], options);
  if (args.outFile) await writeFile(args.outFile, JSON.stringify(report, null, 2));
  if (args.history) await appendFile(path.join(ROOT, "bench-history.jsonl"), summarizeForHistory(report));
  if (args.json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    printReport(report);
    if (args.details) printDetails(report);
  }
  process.exitCode = report.ok ? 0 : 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    await main();
  } catch (err) {
    const json = process.argv.includes("--json");
    if (json) console.log(JSON.stringify({ ok: false, error: String(err && err.message ? err.message : err) }, null, 2));
    else console.error("bench 失败：" + (err && err.message ? err.message : err));
    process.exitCode = 1;
  }
}
