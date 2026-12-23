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
