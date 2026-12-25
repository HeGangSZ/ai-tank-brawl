import { test } from "node:test";
import assert from "node:assert/strict";
import { standings, award, sameStandings, sameControls, showHealthBar, replayOvertime, timeoutLabel } from "../public/spectator.mjs";

test("排行依次比较胜多、平多、负少，完全相同保留阵容顺序", () => {
  const tanks = [[0,0,0],[1,0,0],[1,1,2],[1,1,0],[1,1,0],[2,0,3]]
    .map(([roundWins, roundsDrawn, roundsLost], id) => ({id, roundWins, roundsDrawn, roundsLost}));
  assert.deepEqual(standings(tanks).map(t => t.id), [5,3,4,2,1,0]);
  assert.equal(tanks[0].id, 0);
});

test("首杀、同帧连杀、不同射手独立计时，四秒窗口逐次续期", () => {
  const kills = [1,1,241,481,721,961,962].map(tick => ({tick, shooterId:"A"}));
  assert.deepEqual(kills.map((_, i) => award(kills,i,60).title),
    ["FIRST BLOOD","DOUBLE KILL","TRIPLE KILL","QUADRA KILL","PENTA KILL","EXTRA KILL","EXTRA KILL"]);
  kills[1].shooterId = "B";
  assert.equal(award(kills,1,60).title,"KILL");
  assert.equal(award(kills,2,60).title,"DOUBLE KILL");
  kills[2].tick++;
  assert.equal(award(kills,2,60).title,"KILL");
});

test("位移、掉血和淘汰复用排名行，换人和胜平负变化重建排名", () => {
  const tank = { id: "a", name: "A", color: "#fff", alive: true, roundWins: 1, roundsDrawn: 0, roundsLost: 0 };
  const prev = { phase: "playing", tanks: [tank] };
  const changed = patch => ({ ...prev, tanks: [{ ...tank, ...patch }] });
  assert.equal(sameStandings(null, prev), false);
  assert.equal(sameStandings(prev, changed({ x: 5, hp: 60 })), true);
  assert.equal(sameStandings(prev, changed({ alive: false })), true);
  for (const patch of [{ id: "b" }, { name: "B" }, { color: "#333" },
    { roundWins: 2 }, { roundsDrawn: 1 }, { roundsLost: 1 }]) {
    assert.equal(sameStandings(prev, changed(patch)), false);
  }
  assert.equal(sameStandings(prev, { ...prev, phase: "idle" }), false);
  assert.equal(sameStandings(prev, { ...prev, tanks: [] }), false);
});

test("控制面板忽略普通 tick，响应暂停、地图、待生效和已生效参数", () => {
  const prev = {
    phase: "playing", round: 1, mapSeed: 0,
    rules: { bullet: { speed: 450 } },
    settings: { auto: true, fixedMap: false, pendingRules: { bulletSpeed: 450 },
      tuning: [{ key: "bulletSpeed", target: "bullet", prop: "speed" }] },
  };
  const next = structuredClone(prev);
  next.tick = 2;
  assert.equal(sameControls(null, next), false);
  assert.equal(sameControls(prev, next), true);
  for (const patch of [{ phase: "paused" }, { round: 2 }, { mapSeed: 1 }, { fairMap: true }, { rules: { bullet: { speed: 500 } } }]) {
    assert.equal(sameControls(prev, { ...next, ...patch }), false);
  }
  for (const patch of [{ auto: false }, { fixedMap: true }, { fairMap: true }, { fixedSeed: 42 }, { pendingRules: { bulletSpeed: 500 } }]) {
    assert.equal(sameControls(prev, { ...next, settings: { ...next.settings, ...patch } }), false);
  }
});

test("一击必杀规则隐藏血条，伤害低于满血时才显示", () => {
  const tank = { maxHp: 100 };
  const rules = (damage) => ({ bullet: { damage } });
  const zoneRules = (enabled, damage = 100) => ({ bullet: { damage }, zone: { enabled } });
  assert.equal(showHealthBar(tank, rules(100)), false);
  assert.equal(showHealthBar(tank, rules(150)), false);
  assert.equal(showHealthBar(tank, rules(50)), true);
  assert.equal(showHealthBar({ maxHp: 400 }, rules(100)), true);
  assert.equal(showHealthBar({ maxHp: 0 }, rules(50)), false);
  assert.equal(showHealthBar(tank, {}), false);
  assert.equal(showHealthBar(tank, zoneRules(true)), true);
  assert.equal(showHealthBar(tank, zoneRules(true, 150)), true);
  assert.equal(showHealthBar({ maxHp: 0 }, zoneRules(true)), false);
  assert.equal(showHealthBar(tank, zoneRules(false)), false);
});

test("回放用对局绝对 tick 还原加时，旧记录维持超时平局", () => {
  const record = {rules:{tickRate:60, round:{}}, roundTime:15, roundEnd:{reason:"timeout"}};
  assert.equal(timeoutLabel(record.roundEnd), "超时 · 平局");
  assert.equal(replayOvertime(record, 12, 700).enabled, false);
  record.rules.round.overtime = 5;
  Object.assign(record.roundEnd, {overtime:true, overtimeStartTick:1300});
  assert.equal(timeoutLabel(record.roundEnd), "加时到点 · 平局");
  assert.equal(timeoutLabel({ winnerId:"a", winnerName:"A", reason:"timeout" }), "超时 · 击杀最多获胜");
  assert.equal(timeoutLabel({ overtime:true, winnerId:"a", winnerName:"A", reason:"timeout" }), "超时 · 击杀最多获胜");
  assert.equal(replayOvertime(record, 9.95, 700).active, false);
  assert.equal(replayOvertime(record, 10, 700).remaining, 5);
  assert.equal(replayOvertime(record, 12.5, 700).remaining, 2.5);
  assert.equal(replayOvertime(record, 15, 700).active, false);
});
