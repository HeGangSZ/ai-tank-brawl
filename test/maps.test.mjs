import { test } from "node:test";
import assert from "node:assert/strict";
import { ARENA, DEFAULT_WALLS, SPAWN_SLOTS, generateMap, validateMap, rotatePoint } from "../maps.mjs";

function rotateWall(w) {
  const a = rotatePoint(w.x1, w.y1);
  const b = rotatePoint(w.x2, w.y2);
  return { x1: a.x, y1: a.y, x2: b.x, y2: b.y, t: w.t };
}
function key(w) {
  const a = Math.round(w.x1 * 10) + "," + Math.round(w.y1 * 10);
  const b = Math.round(w.x2 * 10) + "," + Math.round(w.y2 * 10);
  return (a < b ? a + "|" + b : b + "|" + a) + "|" + w.t;
}

test("默认地图与出生点合法", () => {
  assert.equal(DEFAULT_WALLS.length, 12);
  assert.equal(validateMap(DEFAULT_WALLS).ok, true, JSON.stringify(validateMap(DEFAULT_WALLS)));
  assert.equal(SPAWN_SLOTS.length, 8);
  assert.equal(generateMap(0).walls, DEFAULT_WALLS);
  for (const w of DEFAULT_WALLS) {
    assert.ok(Number.isFinite(w.x1) && Number.isFinite(w.y1) && Number.isFinite(w.x2) && Number.isFinite(w.y2) && Number.isFinite(w.t));
  }
});

test("随机地图：合法、四重对称、可复现、折线/斜向/粗细丰富", () => {
  const seen = new Set();
  const counts = new Set();
  const thicknesses = new Set();
  let withDiagonal = 0;
  let withCurvesOrJoints = 0;
  for (let seed = 1; seed <= 80; seed++) {
    const m = generateMap(seed);
    assert.equal(m.seed, seed);
    assert.equal(JSON.stringify(generateMap(seed)), JSON.stringify(m)); // 同 seed 可复现
    const v = validateMap(m.walls);
    assert.equal(v.ok, true, `seed ${seed}: ${v.reason}`);
    assert.ok(m.walls.length >= 8 && m.walls.length <= 48, `seed ${seed} 墙数 ${m.walls.length}`);
    counts.add(m.walls.length);
    const keys = new Set(m.walls.map(key));
    let diag = false;
    for (const w of m.walls) {
      assert.ok(keys.has(key(rotateWall(w))), `seed ${seed} 缺少旋转 90° 的对称墙`);
      assert.equal(keys.has(key(w)), true);
      thicknesses.add(w.t);
      const dx = w.x2 - w.x1;
      const dy = w.y2 - w.y1;
      assert.ok(Math.hypot(dx, dy) >= 24);
      if (Math.abs(dx) > 1 && Math.abs(dy) > 1) diag = true;
    }
    if (diag) withDiagonal++;
    // 是否有共享端点的折线结构（L/U/之字/丁字/十字）
    const ends = new Map();
    for (const w of m.walls) {
      for (const p of [`${Math.round(w.x1 * 10)},${Math.round(w.y1 * 10)}`, `${Math.round(w.x2 * 10)},${Math.round(w.y2 * 10)}`]) {
        ends.set(p, (ends.get(p) || 0) + 1);
      }
    }
    if ([...ends.values()].some((n) => n >= 2)) withCurvesOrJoints++;
    seen.add(JSON.stringify(m.walls));
  }
  assert.ok(seen.size >= 75, "随机地图应彼此不同");
  assert.ok(counts.size >= 5, "各图墙数应有明显变化");
  assert.ok(thicknesses.size >= 3, "墙体粗细应有变化");
  assert.ok(withDiagonal >= 70, "大部分地图应有斜向墙");
  assert.ok(withCurvesOrJoints >= 60, "大部分地图应有折线/相连结构");
});

test("validateMap 会拒绝越界、重叠/交叉与堵住出生点的地图", () => {
  const base = [
    { x1: 300, y1: 300, x2: 420, y2: 300, t: 16 },
    { x1: 500, y1: 120, x2: 500, y2: 220, t: 16 },
    { x1: 650, y1: 420, x2: 760, y2: 480, t: 16 },
    { x1: 400, y1: 520, x2: 520, y2: 560, t: 16 },
  ];
  assert.equal(validateMap([]).ok, false);
  assert.equal(validateMap(base).ok, true, JSON.stringify(validateMap(base)));
  // 越界
  const oob = base.map((w) => ({ ...w }));
  oob[0].x1 = 4;
  assert.equal(validateMap(oob).ok, false);
  // 交叉重叠
  const cross = base.map((w) => ({ ...w }));
  cross.push({ x1: 330, y1: 260, x2: 330, y2: 340, t: 16 });
  assert.equal(validateMap(cross).ok, false);
  // 堵住出生点 (120,120)
  const spawnBlocked = base.map((w) => ({ ...w }));
  spawnBlocked.push({ x1: 80, y1: 120, x2: 180, y2: 120, t: 16 });
  assert.equal(validateMap(spawnBlocked).ok, false);
  // 过细
  const thin = base.map((w) => ({ ...w }));
  thin[0].t = 6;
  assert.equal(validateMap(thin).ok, false);
  assert.equal(ARENA.width, 1100);
});
