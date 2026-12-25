// matchlog.mjs —— 把每一回合的完整过程数据落到固定目录 data/matches/<matchId>/
// 每个回合：mapSeed、墙体、规则、全部事件时间线（shot/bounce/wallHit/hit/kill/…）、
// 每辆坦克的回合统计（开火/反弹/打墙/命中/伤害/走位/存活）与最终结算。
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { ROOT } from "./bots.mjs";
import { RULES, DEFAULT_TUNING, TUNING_LIST } from "./engine.mjs";

export const MATCH_DATA_DIR = path.join(ROOT, "data", "matches");
const r2 = (v, n = 2) => Math.round(v * 10 ** n) / 10 ** n;
const pad = (v, n = 2) => String(v).padStart(n, "0");

function makeMatchId(d = new Date()) {
  return `match-${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}-${pad(d.getMilliseconds(), 3)}`;
}

export class MatchLogger {
  constructor({ bots, matchPath, roundLimit, timeoutMs }, previousWrites = Promise.resolve()) {
    const now = new Date();
    this.matchId = makeMatchId(now);
    this.dir = path.join(MATCH_DATA_DIR, this.matchId);
    this.startedAt = now.toISOString();
    this.roundLog = null;
    this.finished = false;
    this.rounds = [];
    this.chain = previousWrites;
    this.enabled = true;
    this.meta = {
      schema: 1,
      matchId: this.matchId,
      startedAt: this.startedAt,
      matchConfig: matchPath,
      roundLimit,
      timeoutMs,
      node: process.version,
      bots: bots.map((b) => ({ id: b.id, name: b.name, color: b.color, kind: b.kind, author: b.author, description: b.description })),
      defaultTuning: { ...DEFAULT_TUNING },
      tuning: TUNING_LIST,
      defaultRules: JSON.parse(JSON.stringify(RULES)),
    };
    this.#enqueue(async () => {
      await mkdir(this.dir, { recursive: true });
      await writeFile(path.join(this.dir, "meta.json"), JSON.stringify(this.meta, null, 2) + "\n");
    });
  }

  #enqueue(fn) {
    this.chain = this.chain.then(fn).catch((err) => {
      console.error("[matchlog] 写入对局数据失败:", err && err.message ? err.message : err);
    });
    return this.chain;
  }

  // 轻量逐帧快照（20Hz）：只记坦克位置/炮塔/存活与子弹位置速度，供历史回放；比逐 tick 命令日志大一点但无需重跑策略。
  #captureReplay(engine, log) {
    if (!log || !Array.isArray(log.frames)) return;
    const r1 = (v) => Math.round(v * 10) / 10;
    const r3 = (v) => Math.round(v * 1000) / 1000;
    const frame = {
      t: r2(engine.roundTime),
      tks: engine.tanks.map((t) => [r1(t.x), r1(t.y), r3(t.angle), r3(t.turretAngle), t.alive ? 1 : 0, Math.round(t.hp)]),
      bs: engine.bullets.map((b) => [r1(b.x), r1(b.y), Math.round(b.vx), Math.round(b.vy), b.bouncesLeft < engine.rules.bullet.bounces ? 1 : 0]),
    };
    if (engine.zone && engine.zone.phase !== "off") frame.z = [r1(engine.zone.radius), engine.zone.phase];
    log.frames.push(frame);
    log.lastFrameTick = engine.tick;
  }

  // 新回合开始时调用（engine.events 里应有 roundStart）
  beginRound(engine, { fairMap = false } = {}) {
    const log = {
      round: engine.round,
      fairMap,
      mapSeed: engine.mapSeed,
      walls: engine.walls,
      rules: JSON.parse(JSON.stringify(engine.rules)),
      startedAt: new Date().toISOString(),
      events: [],
      lastTick: engine.tick,
      frames: [],
      lastFrameTick: -1,
      replayEveryTicks: 3,
      track: new Map(),
      lastPos: new Map(),
      lastAlive: new Map(),
    };
    for (const ev of engine.events) log.events.push({ tick: engine.tick, time: r2(engine.time), ...ev });
    this.#captureReplay(engine, log);
    for (const t of engine.tanks) {
      log.track.set(t.id, { distance: 0, stillTicks: 0, stuckTicks: 0, aliveTicks: 0 });
      log.lastPos.set(t.id, { x: t.x, y: t.y });
      log.lastAlive.set(t.id, t.alive);
    }
    this.roundLog = log;
  }

  // 每次 engine.step / endRound 之后调用：追加事件；遇 roundEnd 落盘本回合；遇 matchEnd 写总览
  ingest(engine) {
    const log = this.roundLog;
    if (!log) return;
    const hasRoundEnd = engine.events.some((e) => e.type === "roundEnd");
    for (const ev of engine.events) {
      if (ev.type === "roundStart") continue;
      log.events.push({ tick: engine.tick, time: r2(engine.time), ...ev });
    }
    // 自然结算时 phase 已改变，手动结束时 tick 不会推进。
    if (engine.tick > log.lastTick) {
      log.lastTick = engine.tick;
      for (const t of engine.tanks) {
        const tr = log.track.get(t.id);
        const prev = log.lastPos.get(t.id);
        const wasAlive = log.lastAlive.get(t.id);
        if (wasAlive) {
          const moved = Math.hypot(t.x - prev.x, t.y - prev.y);
          tr.distance += moved;
          tr.aliveTicks += 1;
          if (moved < 0.05) {
            tr.stillTicks++;
            if (Math.abs(t.cmd.throttle) > 0.3) tr.stuckTicks++;
          }
        }
        prev.x = t.x; prev.y = t.y;
        log.lastAlive.set(t.id, t.alive);
      }
    }
    if (engine.tick - log.lastFrameTick >= log.replayEveryTicks || (hasRoundEnd && engine.tick !== log.lastFrameTick)) {
      this.#captureReplay(engine, log);
    }
    if (hasRoundEnd) this.#flushRound(engine);
    if (engine.events.some((e) => e.type === "matchEnd")) this.finish(engine, "finished");
  }

  #flushRound(engine, incomplete = false) {
    const log = this.roundLog;
    if (!log) return;
    this.roundLog = null;
    const perTank = new Map();
    for (const t of engine.tanks) {
      const tr = log.track.get(t.id) || { distance: 0, stillTicks: 0, stuckTicks: 0, aliveTicks: 0 };
      perTank.set(t.id, {
        shots: 0, rangeEnds: 0, hitsAfterBounce: 0, bounces: 0, wallHits: 0, hits: 0, damageDealt: 0, damageTaken: 0,
        kills: 0, deaths: 0, killList: [], hitList: [], hitTakenList: [],
        distance: r2(tr.distance, 1), stillSeconds: r2(tr.stillTicks / RULES.tickRate, 2),
        stuckSeconds: r2(tr.stuckTicks / RULES.tickRate, 2), aliveSeconds: r2(tr.aliveTicks / RULES.tickRate, 2), deathTime: null,
      });
    }
    for (const ev of log.events) {
      const src = ev.ownerId ? perTank.get(ev.ownerId) : null;
      if (ev.type === "shot" && src) src.shots += 1;
      else if (ev.type === "rangeEnd" && src) src.rangeEnds++;
      else if (ev.type === "bounce" && src) src.bounces += 1;
      else if (ev.type === "wallHit" && src) src.wallHits += 1;
      else if (ev.type === "hit") {
        const sh = perTank.get(ev.shooterId);
        if (sh) { if (ev.bouncesUsed > 0) sh.hitsAfterBounce++; sh.hits += 1; sh.damageDealt += ev.damage; sh.hitList.push({ tick: ev.tick, time: ev.time, bulletId: ev.bulletId, bouncesUsed: ev.bouncesUsed, targetId: ev.targetId, x: r2(ev.x, 1), y: r2(ev.y, 1) }); }
        const tg = perTank.get(ev.targetId);
        if (tg) { tg.damageTaken += ev.damage; tg.hitTakenList.push({ tick: ev.tick, time: ev.time, bulletId: ev.bulletId, bouncesUsed: ev.bouncesUsed, shooterId: ev.shooterId, damage: ev.damage, x: r2(ev.x, 1), y: r2(ev.y, 1), hpAfter: ev.hp }); }
      } else if (ev.type === "kill") {
        const sh = perTank.get(ev.shooterId);
        if (sh) { sh.kills += 1; sh.killList.push({ tick: ev.tick, time: ev.time, bulletId: ev.bulletId, bouncesUsed: ev.bouncesUsed, targetId: ev.targetId }); }
        const tg = perTank.get(ev.targetId);
        if (tg) { tg.deaths += 1; tg.deathTime = ev.time; }
      }
    }
    const roundEnd = incomplete ? null : engine.lastRoundEnd;
    const record = {
      schema: 1,
      matchId: this.matchId,
      round: log.round,
      startedAt: log.startedAt,
      endedAt: new Date().toISOString(),
      incomplete,
      fairMap: log.fairMap,
      mapSeed: log.mapSeed,
      walls: log.walls,
      rules: log.rules,
      timeLimit: log.rules.round.timeLimit,
      roundTime: r2(engine.roundTime),
      roundEnd,
      tanks: engine.tanks.map((t) => ({
        id: t.id, name: t.name, color: t.color, alive: t.alive, hp: t.hp, maxHp: t.maxHp,
        x: r2(t.x), y: r2(t.y), totalStats: { ...engine.stats[t.id] }, roundStats: perTank.get(t.id),
      })),
      events: log.events,
      replay: {
        version: 1,
        fps: RULES.tickRate / log.replayEveryTicks,
        everyTicks: log.replayEveryTicks,
        tickRate: RULES.tickRate,
        frames: log.frames,
      },
    };
    const fileName = `round-${pad(log.round, 4)}${incomplete ? "-incomplete" : ""}.json`;
    this.#enqueue(() => writeFile(path.join(this.dir, fileName), JSON.stringify(record, null, 2) + "\n"));
    this.rounds.push({
      round: log.round, mapSeed: log.mapSeed, reason: roundEnd ? roundEnd.reason : "incomplete",
      winnerId: roundEnd ? roundEnd.winnerId : null, winnerName: roundEnd ? roundEnd.winnerName : null,
      roundTime: r2(engine.roundTime), wallCount: log.walls.length, events: log.events.length, file: fileName, incomplete: incomplete || undefined,
    });
  }

  finish(engine, reason = "finished") {
    if (this.finished) return;
    this.finished = true;
    const summary = {
      schema: 1,
      matchId: this.matchId,
      startedAt: this.startedAt,
      endedAt: new Date().toISOString(),
      reason,
      totalRounds: engine.round,
      scores: engine.scoreMap(),
      stats: structuredClone(engine.stats),
      tanks: engine.tanks.map((t) => ({ id: t.id, name: t.name, color: t.color, score: engine.stats[t.id].score, kills: engine.stats[t.id].kills, deaths: engine.stats[t.id].deaths, damage: engine.stats[t.id].damage, hits: engine.stats[t.id].hits, roundsWon: engine.stats[t.id].roundsWon, roundsDrawn: engine.stats[t.id].roundsDrawn, roundsLost: engine.stats[t.id].roundsLost })),
      rounds: this.rounds,
    };
    this.#enqueue(() => writeFile(path.join(this.dir, "summary.json"), JSON.stringify(summary, null, 2) + "\n"));
  }

  // 关服/退出：把进行中的回合标 incomplete 落盘，并写 summary，等待队列写完
  async close(engine, reason = "shutdown") {
    if (this.roundLog) this.#flushRound(engine, true);
    this.finish(engine, reason);
    await this.chain;
    return this.dir;
  }
}
