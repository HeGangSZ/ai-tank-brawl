import { test } from "node:test";
import assert from "node:assert/strict";
import { runBenchmark, SUITES, RULE_PROFILES, REFERENCE_BOTS } from "../bench.mjs";

test("评测套件与规则档位定义完整", () => {
  for (const name of ["quick", "standard", "full"]) {
    assert.ok(SUITES[name], name);
    assert.ok(SUITES[name].maps.length >= 2);
    assert.ok(SUITES[name].rules.length >= 1);
  }
  for (const r of Object.values(RULE_PROFILES)) {
    assert.equal(typeof r.label, "string");
    assert.equal(typeof r.values, "object");
  }
  for (const name of ["hunter", "sniper", "flanker", "dodger"]) assert.ok(REFERENCE_BOTS[name]);
  assert.equal(RULE_PROFILES.heavy.values.damage, 25);
  assert.equal(RULE_PROFILES.fast.values.maxHp, 100);
});

test("runBenchmark：单回合评测给出评分、分组指标、过程分析与提示", async () => {
  const report = await runBenchmark(
    { module: "bots/hunter.mjs" },
    { suite: "quick", maps: [0], rules: ["default"], opponents: ["hunter"], mode: "duel", timeoutMs: 200 }
  );
  assert.equal(report.ok, true);
  assert.equal(report.rounds.length, 1);
  const r = report.rounds[0];
  assert.equal(r.mode, "duel");
  assert.equal(r.opponent, "hunter");
  assert.equal(r.mapSeed, 0);
  assert.ok(r.analysis);
  for (const key of ["shotsFired", "shotsHit", "shotsWall", "shotsUnresolved", "hitRate", "wallHitRate", "timeAlive", "damageDealt", "damageTaken", "hitsLanded", "hitsTaken", "kills", "death", "stuckSeconds", "distance", "firstShotTime"]) {
    assert.ok(key in r.analysis, key);
  }
  assert.ok(report.rating >= 0 && report.rating <= 100);
  assert.equal(report.overall.rounds, 1);
  assert.ok(report.byOpponent.hunter);
  assert.ok(report.byMode.duel);
  assert.ok(report.byRule.default);
  assert.ok(report.byMap["0"]);
  assert.ok(Array.isArray(report.insights) && report.insights.length > 0);
  assert.equal(report.protocol.ok, true);
  assert.equal(report.protocol.errors, 0);
  assert.equal(report.protocol.timeouts, 0);
  assert.ok(report.protocol.latency.samples > 0);
  assert.equal(report.suite.rules[0].values.damage, 100);
  assert.ok(Array.isArray(report.rounds[0].tanks) && report.rounds[0].tanks.length === 2);
});

test("runBenchmark：多地图 × 多规则 × 混战按计划展开", async () => {
  const report = await runBenchmark(
    { module: "bots/hunter.mjs" },
    { suite: "quick", maps: [0, 7], rules: ["default", "heavy"], opponents: ["hunter", "dodger"], mode: "both", ffaMaps: [0], timeoutMs: 200 }
  );
  // duel: 2 规则 × 2 对手 × 2 地图 = 8；ffa: 2 规则 × 1 地图 = 2
  assert.equal(report.rounds.length, 10);
  assert.equal(report.byMode.duel.rounds, 8);
  assert.equal(report.byMode.ffa.rounds, 2);
  assert.equal(report.byRule.default.rounds, 5);
  assert.equal(report.byRule.heavy.rounds, 5);
  assert.equal(report.byMap["0"].rounds, 6); // 4 场 1v1 + 2 场混战
  assert.equal(report.byMap["7"].rounds, 4);
  assert.equal(report.byOpponent.hunter.rounds, 4);
  assert.equal(report.byOpponent.dodger.rounds, 4);
  assert.equal(report.suite.rules.length, 2);
  assert.equal(report.ok, true);
});

test("runBenchmark：非法配置会报错", async () => {
  await assert.rejects(() => runBenchmark({ module: "bots/hunter.mjs" }, { suite: "nope" }), /未知 suite/);
  await assert.rejects(() => runBenchmark({ module: "bots/hunter.mjs" }, { suite: "quick", opponents: ["no-such-bot"] }), /未知参考机器人/);
  await assert.rejects(() => runBenchmark({ module: "bots/hunter.mjs" }, { suite: "quick", mode: "weird" }), /未知 mode/);
  await assert.rejects(() => runBenchmark({ module: "../engine.mjs" }, { suite: "quick" }), /候选策略配置有误/);
});

test("评测逐回合核账，伤害、击杀与事件相符，分组可复算", async () => {
  const report = await runBenchmark({module:"bots/hunter.mjs"}, {
    mode:"both", maps:[7], opponents:["hunter","sniper"], timeoutMs:300,
    rules:[{name:"custom",values:{maxHp:100, damage:65}}],
  });
  assert.equal(report.ok,true);
  assert.equal(report.suite.plannedRounds,3);
  assert.deepEqual(report.rounds.map(r=>r.round),[1,2,3]);
  for (const {candidate:c,analysis:a,tanks,totalDamage,ticks,win} of report.rounds) {
    assert.equal(a.shotsFired,a.shotsHit+a.shotsWall+a.shotsUnresolved);
    assert.equal(a.shotsHit,a.hitsLanded.length);
    assert.equal(a.shotsUnresolved,a.rangeEnds+a.inFlightAtEnd);
    assert.ok(a.inFlightAtEnd >= 0 && a.bouncedShots <= a.shotsFired && a.bouncedShots <= a.shotsBounced);
    assert.equal(a.hitsAfterBounce,a.hitsLanded.filter(h=>h.bouncesUsed>0).length);
    assert.equal(c.damage,a.hitsLanded.reduce((sum,h)=>sum+h.damage,0));
    assert.equal(a.damageTaken,100-c.hp);
    assert.equal(totalDamage,tanks.reduce((sum,t)=>sum+100-t.hp,0));
    assert.equal(c.kills,a.kills.length);
    assert.equal(c.score,10*c.hits+50*c.kills+100*Number(win));
    assert.ok(ticks<=5400);
  }
  const o = report.overall;
  assert.equal(o.rounds,o.wins+o.losses+o.draws);
  assert.equal(report.protocol.latency.samples,report.rounds.reduce((sum,r)=>sum+r.ticks,0));
});

test("非法套件、规则、过量计划与类型错误在启动前拒绝", async () => {
  for (const opts of [{suite:"constructor"},{rules:["__proto__"]},{maps:[null]},
    {maps:Array(257).fill(1)},{timeoutMs:NaN},{rules:[{values:{hp:50}}]},
    {opponents:["hunter","hunter"]}]) {
    await assert.rejects(runBenchmark({module:"bots/hunter.mjs"},opts));
  }
});

test("CLI 拒绝缺值、未知选项、无效回合与冲突目标，JSON 错误可解析", async () => {
  const { spawnSync } = await import("node:child_process");
  const { ROOT } = await import("../bots.mjs");
  for (const [script, ...args] of [
    ["bench.mjs", "bots/hunter.mjs", "--suite"],
    ["bench.mjs", "--all", "bots/hunter.mjs"],
    ["bench.mjs", "bots/hunter.mjs", "--maps", "7,,42"],
    ["validate.mjs", "--all", "--smoke", "NaN"],
    ["validate.mjs", "--unknown"],
    ["simulate.mjs", "--rounds", "NaN"],
  ]) {
    const run = spawnSync(process.execPath, [script, "--json", ...args], {cwd:ROOT,encoding:"utf8",timeout:3000});
    assert.equal(run.error, undefined);
    assert.notEqual(run.status, 0);
    assert.equal(JSON.parse(run.stdout).ok,false);
  }
});

test("低伤害评测按回合时限完整跑完 10 秒，不再有 overtime 字段", async () => {
  const report = await runBenchmark({module:"bots/hunter.mjs"}, {
    maps:[0], mode:"duel", opponents:["hunter"], timeoutMs:300,
    rules:[{values:{timeLimit:10, maxHp:400, damage:5, fireCooldown:2}}],
  });
  assert.equal(report.ok, true);
  assert.equal(report.rounds[0].ticks, 600);
  assert.equal(report.rounds[0].reason, "timeout");
  assert.equal("overtime" in report.rounds[0], false);
  assert.equal("overtimeElapsed" in report.rounds[0], false);
  assert.equal(report.overall.timeoutRounds, 1);
});
