import { test } from "node:test";
import assert from "node:assert/strict";
import { standings, award } from "../public/spectator.mjs";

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
