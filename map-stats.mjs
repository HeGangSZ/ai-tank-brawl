// 用各版本匹配的尺寸、出生点及校验器复查同一批 seed。可选第二个参数指定旧版 maps.mjs 文件。
import { pathToFileURL } from "node:url";
import * as current from "./maps.mjs";
import { RULES, makeRules } from "./engine.mjs";
import { bankLanes } from "./bank-lanes.mjs";

const args = process.argv.slice(2).filter(arg => arg !== "--duel");
const count = Number(args[0] ?? 1000);
if (!Number.isSafeInteger(count) || count < 1 || count > 0xffffffff) throw new Error("需要正整数 seed 数量");
const baseline = args[1];
const source = baseline ? await import(pathToFileURL(baseline)) : current;
const {generateMap:generate, ARENA, wallCoverage, MAX_GENERATED_FREE, validateMap, distPointSegment, SPAWN_SLOTS, CX, CY} = source;
const rules = ARENA.width === RULES.width ? RULES : makeRules({range:1200});
const lanes = {}, groupCounts = {};
const rejected = {}, wallCounts = {};
let sumWalls = 0, sumFree = 0, sumSlant = 0, minSlant = 1, overTarget = 0;
let fallback = 0, minSpawn = Infinity, minCenter = Infinity, maxRoute = 0, maxDepth = 0;
let minFree = 1, maxFree = 0, generationMs = 0, passed = 0;
for (let seed = 1; seed <= count; seed++) {
  const start = performance.now();
  const map = generate(seed);
  generationMs += performance.now() - start;
  if (map.seed !== seed) fallback++;
  const n = map.walls.length;
  wallCounts[n] = (wallCounts[n] || 0) + 1;
  for (const w of map.walls) {
    minCenter = Math.min(minCenter, distPointSegment(CX,CY,w) - w.t/2);
    for (const s of SPAWN_SLOTS) minSpawn = Math.min(minSpawn, distPointSegment(s.x,s.y,w) - w.t/2);
  }
  const v = validateMap(map.walls, { generated:true });
  if (!v.ok) {
    rejected[v.reason] = (rejected[v.reason] || 0) + 1;
    continue;
  }
  passed++;
  if (v.groups) groupCounts[v.groups] = (groupCounts[v.groups] || 0) + 1;
  const counts = bankLanes(map.walls, SPAWN_SLOTS, ARENA, rules);
  for (const [k,v] of Object.entries(counts)) lanes[k] = (lanes[k] ?? 0) + v;
  const { slantRatio } = wallCoverage(map.walls);
  sumWalls += n;
  sumFree += v.freeRatio;
  sumSlant += slantRatio;
  minSlant = Math.min(minSlant, slantRatio);
  if (v.freeRatio > MAX_GENERATED_FREE) overTarget++;
  maxRoute = Math.max(maxRoute, v.maxRoute);
  maxDepth = Math.max(maxDepth, v.maxDepth);
  minFree = Math.min(minFree, v.freeRatio);
  maxFree = Math.max(maxFree, v.freeRatio);
}
// 可选实战抽样。新旧地图都使用当前引擎和同一对策略，每局重启，避免记忆串局。
let duel;
if (process.argv.includes("--duel")) {
  const { createBots, stopBots } = await import("./bots.mjs");
  if (ARENA.width !== RULES.width || ARENA.height !== RULES.height) throw new Error("跨尺寸对局请使用对应版本的引擎");
  const { GameEngine } = await import("./engine.mjs");
  process.once("SIGINT", () => { stopBots(); process.exit(130); });
  process.once("SIGTERM", () => { stopBots(); process.exit(143); });
  let ticks = 0, timeouts = 0, maxTicks = 0;
  for (let seed = 1; seed <= count; seed++) {
    const bots = await createBots([{module:"bots/hunter.mjs"}, {module:"bots/sniper.mjs"}], {timeoutMs:300});
    try {
      const map = generate(seed);
      const game = new GameEngine({ bots, walls:map.walls, mapSeed:map.seed, roundLimit:1 });
      while (game.phase === "playing") {
        const replies = await Promise.all(bots.map((bot,i) => bot.think(game.observationFor(i))));
        if (replies.some(r => r.dead || r.error || r.timeout)) throw new Error(`seed ${seed} 策略异常`);
        game.step(1 / RULES.tickRate, replies.map(r => r.cmd));
      }
      ticks += game.tick;
      maxTicks = Math.max(maxTicks, game.tick);
      if (game.lastRoundEnd.reason === "timeout") timeouts++;
    } finally {
      for (const bot of bots) bot.stop();
    }
  }
  duel = { timeouts, avgSeconds:ticks / count / RULES.tickRate, maxSeconds:maxTicks / RULES.tickRate };
}
console.log(JSON.stringify({ count, arena:ARENA, range:rules.bullet.range, lanes, duel, passed, fallback, generationMs, groupCounts, wallCounts, minSpawn, minCenter,
  overTarget, maxGeneratedFree: MAX_GENERATED_FREE,
  accepted: passed ? { avgWalls: sumWalls / passed, avgFree: sumFree / passed,
    minSlant, avgSlant: sumSlant / passed, minFree, maxFree, maxRoute, maxDepth } : null, rejected }, null, 2));
if (!baseline && (passed !== count || fallback || overTarget)) process.exitCode = 1;
