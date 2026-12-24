import { test } from "node:test";
import assert from "node:assert/strict";
import { distPointSegment, ARENA, DEFAULT_WALLS, SPAWN_SLOTS, generateMap, validateMap, rotatePoint } from "../maps.mjs";

import { GameEngine } from "../engine.mjs";
import { hasLOS } from "../bots/lib/kit.mjs";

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

test("默认地图与出生点合法（正方形 900×900）", () => {
  assert.equal(ARENA.width, 900);
  assert.equal(ARENA.height, 900);
  assert.equal(DEFAULT_WALLS.length, 25);
  assert.equal(validateMap(DEFAULT_WALLS).ok, true, JSON.stringify(validateMap(DEFAULT_WALLS)));
  assert.equal(SPAWN_SLOTS.length, 8);
  assert.equal(generateMap(0).walls, DEFAULT_WALLS);
  for (const w of DEFAULT_WALLS) {
    assert.ok(Number.isFinite(w.x1) && Number.isFinite(w.y1) && Number.isFinite(w.x2) && Number.isFinite(w.y2) && Number.isFinite(w.t));
  }
});

test("随机地图：合法、不对称、可复现、斜向/折线/粗细丰富且不聚在中间", () => {
  const seen = new Set();
  const counts = new Set();
  const thicknesses = new Set();
  let withDiagonal = 0;
  let withCurvesOrJoints = 0;
  let asymmetric = 0;
  for (let seed = 1; seed <= 80; seed++) {
    const m = generateMap(seed);
    assert.equal(m.seed, seed);
    assert.equal(JSON.stringify(generateMap(seed)), JSON.stringify(m)); // 同 seed 可复现
    const v = validateMap(m.walls, { generated: true });
    assert.equal(v.ok, true, `seed ${seed}: ${v.reason}`);
    assert.ok(m.walls.length >= 14 && m.walls.length <= 36, `seed ${seed} 墙数 ${m.walls.length}`);
    counts.add(m.walls.length);
    const keys = new Set(m.walls.map(key));
    let diag = false;
    let symmetric = true;
    let slantLen = 0, totalLen = 0;
    const quad = [0, 0, 0, 0];
    for (const w of m.walls) {
      if (!keys.has(key(rotateWall(w)))) symmetric = false;
      thicknesses.add(w.t);
      const dx = w.x2 - w.x1;
      const dy = w.y2 - w.y1;
      const len = Math.hypot(dx, dy);
      assert.ok(len >= 24);
      totalLen += len;
      const mx = (w.x1 + w.x2) / 2, my = (w.y1 + w.y2) / 2;
      quad[(mx >= ARENA.width / 2 ? 1 : 0) + (my >= ARENA.height / 2 ? 2 : 0)] += len;
      const ang = Math.abs(Math.atan2(dy, dx)) % Math.PI;
      const rel = Math.min(ang, Math.PI - ang);
      if (rel > 15 * Math.PI / 180 && rel < 75 * Math.PI / 180) slantLen += len;
      if (Math.abs(dx) > 1 && Math.abs(dy) > 1) diag = true;
    }
    assert.ok(Math.min(...quad) >= 150, `seed ${seed} 有象限墙体过少`);
    assert.ok(slantLen / totalLen >= 0.35, `seed ${seed} 斜向反弹面不足`);
    if (!symmetric) asymmetric++;
    if (diag) withDiagonal++;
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
  assert.ok(asymmetric >= 75, "随机地图应是不对称的（不再强制四重旋转对称）");
});

test("validateMap 会拒绝越界、重叠/交叉与堵住出生点的地图", () => {
  const base = [
    { x1: 240, y1: 240, x2: 340, y2: 240, t: 16 },
    { x1: 520, y1: 160, x2: 520, y2: 250, t: 16 },
    { x1: 600, y1: 520, x2: 700, y2: 520, t: 16 },
    { x1: 350, y1: 600, x2: 460, y2: 600, t: 16 },
  ];
  assert.equal(validateMap([]).ok, false);
  assert.equal(validateMap(base).ok, true, JSON.stringify(validateMap(base)));
  const oob = base.map((w) => ({ ...w }));
  oob[0].x1 = 4;
  assert.equal(validateMap(oob).ok, false);
  const cross = base.map((w) => ({ ...w }));
  cross.push({ x1: 290, y1: 200, x2: 290, y2: 280, t: 16 });
  assert.equal(validateMap(cross).ok, false);
  const spawnBlocked = base.map((w) => ({ ...w }));
  spawnBlocked.push({ x1: 70, y1: 130, x2: 190, y2: 130, t: 16 });
  assert.equal(validateMap(spawnBlocked).ok, false);
  const thin = base.map((w) => ({ ...w }));
  thin[0].t = 6;
  assert.equal(validateMap(thin).ok, false);
  assert.equal(ARENA.width, ARENA.height);
});

test("1000 个 seed 都通过加强校验，无回退，出生区及中心可起步", async (t) => {
  const { CX, CY } = await import("../maps.mjs");
  let elapsed = 0;
  for (let seed = 0; seed <= 1000; seed++) {
    const start = performance.now();
    const m = generateMap(seed);
    elapsed += performance.now() - start;
    assert.equal(m.seed, seed);
    const v = validateMap(m.walls, { generated: seed !== 0 });
    assert.ok(v.ok, `seed ${seed}: ${v.reason}`);
    assert.ok(v.freeRatio >= 0.76 && v.freeRatio <= 0.93);
    if (seed) assert.ok(v.freeRatio <= 0.90, `seed ${seed} 过空`);
    assert.ok(v.maxDepth <= 40 && v.maxRoute <= 900);
    for (const w of m.walls) {
      assert.ok(distPointSegment(CX, CY, w) >= 64 + w.t / 2);
      for (const s of SPAWN_SLOTS) assert.ok(distPointSegment(s.x, s.y, w) >= 60 + w.t / 2);
    }
  }
  t.diagnostic(`生成耗时 ${elapsed.toFixed(0)} ms（不含复验）`);
});

test("拒绝深 U、窄缝、中央堵塞和非法线段", () => {
  const wall = (x1, y1, x2, y2) => ({ x1, y1, x2, y2, t: 16 });
  const u = [wall(260, 180, 360, 180), wall(260, 180, 260, 300), wall(360, 180, 360, 300)];
  const extra = wall(650, 180, 650, 300);
  assert.match(validateMap([...u, extra]).reason, /口袋/);
  assert.match(validateMap([...u, wall(400, 180, 400, 280)]).reason, /过近/);
  assert.match(validateMap([...u, wall(500, 420, 600, 420)]).reason, /中央/);
  assert.equal(validateMap([...u, null]).ok, false);
  const pts = Array.from({ length: 12 }, (_, i) => [450 + 160 * Math.cos(i * Math.PI / 6), 450 + 160 * Math.sin(i * Math.PI / 6)]);
  const ring = pts.map((p, i) => wall(...p, ...pts[(i + 1) % 12]));
  assert.match(validateMap(ring).reason, /不连通|孤立/);
});

test("独立 5px 采样按真实车体半径复核全场连通", async () => {
  const { distPointSegment } = await import("../maps.mjs");
  const width = ARENA.width / 5 + 1, height = ARENA.height / 5 + 1;
  for (const seed of [0, 1, 7, 42, 777, 20261223, 0xffffffff]) {
    const { walls } = generateMap(seed);
    const open = new Set();
    for (let y = 4; y < height - 4; y++) for (let x = 4; x < width - 4; x++) {
      if (walls.every(w => distPointSegment(x * 5, y * 5, w) >= 16 + w.t / 2)) open.add(y * width + x);
    }
    const queue = [ARENA.height / 10 * width + ARENA.width / 10];
    assert.ok(open.delete(queue[0]));
    for (const p of queue) {
      for (const d of [-1, 1, width, -width, width - 1, width + 1, -width - 1, -width + 1]) {
        if (open.delete(p + d)) queue.push(p + d);
      }
    }
    assert.equal(open.size, 0, `seed ${seed} 存在孤岛`);
  }
});

test("随机地图校验：无斜向反弹面、墙体分布不均会被拒绝", () => {
  const base = [
    { x1: 200, y1: 180, x2: 400, y2: 180, t: 16 },
    { x1: 200, y1: 290, x2: 340, y2: 290, t: 16 },
  ];
  const axisOnly = [];
  for (const w of base) {
    for (const [sx, sy] of [[1, 1], [-1, 1], [1, -1], [-1, -1]]) {
      axisOnly.push({
        x1: sx === 1 ? w.x1 : ARENA.width - w.x1,
        x2: sx === 1 ? w.x2 : ARENA.width - w.x2,
        y1: sy === 1 ? w.y1 : ARENA.height - w.y1,
        y2: sy === 1 ? w.y2 : ARENA.height - w.y2,
        t: 16,
      });
    }
  }
  assert.equal(validateMap(axisOnly).ok, true, JSON.stringify(validateMap(axisOnly)));
  assert.match(validateMap(axisOnly, { generated: true }).reason, /斜向反弹面不足/);
  const uneven = axisOnly.map((w) => ({ ...w }));
  for (const w of uneven) {
    if ((w.x1 + w.x2) / 2 > ARENA.width / 2 && (w.y1 + w.y2) / 2 > ARENA.height / 2) {
      const x1 = Math.min(w.x1, w.x2);
      w.x1 = x1; w.x2 = x1 + 30;
    }
  }
  assert.match(validateMap(uneven, { generated: true }).reason, /分布不均/);
});

test("接头处取最严格净空，倒序排列不改变导航网格", () => {
  const walls = generateMap(42).walls;
  const result = validateMap(walls);
  assert.deepEqual(validateMap([...walls].reverse()), result);
  let free = 0;
  for (let x = 20; x <= ARENA.width - 20; x += 10) {
    for (let y = 20; y <= ARENA.height - 20; y += 10) {
      if (walls.every(w => distPointSegment(x, y, w) >= 18 + w.t / 2)) free++;
    }
  }
  assert.equal(result.freeRatio, free / ((ARENA.width / 10 - 3) * (ARENA.height / 10 - 3)));
});

test("公平地图：D4 精确对称、八出生位全部互见、2–8 车实际开局不改变轮换", () => {
  const seen = new Set();
  const exact = w => JSON.stringify([w.x1, w.y1, w.x2, w.y2, w.t]);
  for (const seed of [...Array(128).keys(), 0xffffffff]) {
    const map = generateMap(seed, { fairMap: true });
    assert.equal(map.seed, seed);
    assert.deepEqual(generateMap(seed, { fairMap: true }), map);
    const { walls } = map;
    seen.add(JSON.stringify(walls));
    assert.ok(validateMap(walls, { generated: true }).ok);
    const keys = new Set(walls.map(exact));
    assert.equal(keys.size, walls.length);
    for (let w of walls) {
      for (let i = 0; i < 4; i++) {
        assert.ok(keys.has(exact(w)));
        assert.ok(keys.has(exact({ ...w, x1: 900 - w.x1, x2: 900 - w.x2 })));
        w = rotateWall(w);
      }
    }
    for (let count = 2; count <= 8; count++) {
      const bots = Array.from({ length: count }, (_, i) => ({ id: "b" + i, name: "B" + i }));
      const game = new GameEngine({ bots, mapSeed: seed, walls });
      const normal = new GameEngine({ bots, mapSeed: seed });
      const pose = ({ x, y, angle }) => [x, y, angle];
      assert.deepEqual(game.tanks.map(pose), normal.tanks.map(pose));
      for (const a of game.tanks) for (const b of game.tanks) {
        if (a !== b) assert.ok(hasLOS(game.walls, a.x, a.y, b.x, b.y, 8), 'seed ' + seed);
      }
    }
  }
  assert.ok(seen.size >= 125);
  for (const seed of [0, 1, 1234]) assert.deepEqual(generateMap(seed, { fairMap: false }), generateMap(seed));
});
