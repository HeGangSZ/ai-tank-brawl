import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { MatchLogger } from "../matchlog.mjs";
import { generateMap } from "../maps.mjs";
import { GameEngine, makeRules } from "../engine.mjs";

test("日志计入自然结算帧，手动结束不重复计时，重开不污染已结算得分", async () => {
  const bots = ["a","b"].map(id => ({ id, name:id }));
  const game = new GameEngine({ bots, roundLimit:2 });
  const log = new MatchLogger({ bots, roundLimit:2 });
  log.beginRound(game);
  game.step(1/60);
  log.ingest(game);
  game.endRound();
  log.ingest(game);
  game.phase = "waiting";
  game.startRound();
  Object.assign(game.tanks[0], { x:100, y:350, angle:0 });
  Object.assign(game.tanks[1], { x:140, y:350, angle:Math.PI });
  log.beginRound(game);
  game.step(1/60, [{fire:true},{fire:true}]);
  log.ingest(game);
  const scores = game.scoreMap();
  game.restartMatch();
  await log.close(game);
  const read = async file => JSON.parse(await readFile(log.dir + "/" + file, "utf8"));
  for (const file of ["round-0001.json", "round-0002.json"]) {
    const r = await read(file);
    assert.ok(r.replay && Array.isArray(r.replay.frames) && r.replay.frames.length >= 2, file + " 应带逐帧回放数据");
    assert.equal(r.replay.fps, 20);
    assert.ok(Array.isArray(r.replay.frames[0].tks) && Array.isArray(r.replay.frames[0].bs));
    for (const t of r.tanks) {
      assert.equal(t.roundStats.aliveSeconds, 0.02);
      assert.equal(t.roundStats.stillSeconds, 0.02);
      assert.equal(t.roundStats.stuckSeconds, 0);
    }
  }
  const summary = await read("summary.json");
  assert.equal(summary.rounds[1].reason,"draw");
  assert.equal(summary.rounds[1].winnerId,null);
  assert.equal(summary.stats.a.score,scores.a);
  assert.equal(summary.stats.b.score,scores.b);
});

test("超时击杀判胜/并列日志、回放边界帧与汇总一致（无加时字段）", async () => {
  const bots = ["a","b"].map(id => ({id, name:id}));
  const game = new GameEngine({bots, rules:{timeLimit:10}, roundLimit:1});
  const log = new MatchLogger({bots, roundLimit:1});
  log.beginRound(game);
  for (let i = 0; i < 600; i++) {
    game.step(1/60);
    log.ingest(game);
  }
  await log.close(game);
  const record = JSON.parse(await readFile(log.dir + "/round-0001.json"));
  assert.equal(record.roundEnd.reason, "timeout");
  assert.equal(record.roundEnd.winnerId, null);
  assert.equal(record.roundEnd.decidedBy, null);
  assert.equal(record.replay.frames.at(-1).t, 10);
  assert.equal("overtime" in record, false);
  assert.equal("overtime" in record.roundEnd, false);
  assert.equal("overtime" in log.rounds[0], false);

  const bots2 = ["a","b"].map(id => ({id, name:id}));
  const game2 = new GameEngine({bots: bots2, rules:{timeLimit:10}, roundLimit:1});
  const log2 = new MatchLogger({bots: bots2, roundLimit:1});
  log2.beginRound(game2);
  game2.tanks[0].roundKills = 2;
  game2.tanks[1].roundKills = 1;
  for (let i = 0; i < 600; i++) {
    game2.step(1/60);
    log2.ingest(game2);
  }
  await log2.close(game2);
  const rec2 = JSON.parse(await readFile(log2.dir + "/round-0001.json"));
  assert.equal(rec2.roundEnd.reason, "timeout");
  assert.equal(rec2.roundEnd.winnerId, "a");
  assert.equal(rec2.roundEnd.decidedBy, "kills");
  assert.equal(log2.rounds[0].winnerId, "a");
});

test("公平回放保留开局墙体、地图号和首帧，独立于后续切图", async () => {
  const bots = ["a", "b"].map(id => ({ id, name:id }));
  const { walls } = generateMap(42, { fairMap:true });
  const game = new GameEngine({ bots, walls, mapSeed:42 });
  const log = new MatchLogger({ bots });
  log.beginRound(game, { fairMap:true });
  const poses = game.tanks.map(t => [t.x, t.y]);
  for (let i = 0; i < 6; i++) {
    game.step(1/60);
    log.ingest(game);
  }
  game.endRound();
  log.ingest(game);
  game.configure({ walls:generateMap(0).walls, mapSeed:0 });
  game.restartMatch();
  await log.close(game);
  const rec = JSON.parse(await readFile(log.dir + "/round-0001.json"));
  assert.equal(rec.fairMap, true);
  assert.equal(rec.mapSeed, 42);
  assert.deepEqual(rec.walls, walls);
  assert.deepEqual(rec.replay.frames[0].tks.map(t => t.slice(0, 2)), poses);
});


test("大逃杀回放帧记录安全区半径与阶段，且旧回放仍兼容", async () => {
  const bots = ["a", "b"].map(id => ({ id, name: id }));
  const game = new GameEngine({ bots, rules: makeRules({ battleRoyale: true, zone: { enabled: true, triggerAfter: 0, shrinkTime: 0.3 } }) });
  const log = new MatchLogger({ bots });
  log.beginRound(game);
  for (let i = 0; i < 30; i++) { game.step(1 / 60); log.ingest(game); }
  game.endRound();
  log.ingest(game);
  await log.close(game);
  const rec = JSON.parse(await readFile(log.dir + "/round-0001.json"));
  assert.equal(rec.rules.zone.enabled, true);
  const zf = rec.replay.frames.find(f => Array.isArray(f.z) && f.z[1] === "shrinking");
  assert.ok(zf);
  assert.equal(zf.z[1], "shrinking");
  assert.ok(zf.z[0] < 640 && zf.z[0] >= 180);
  assert.equal(rec.replay.frames[0].z[0], 640);
});
