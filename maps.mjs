// maps.mjs —— 场地、出生点、默认地图与随机对称地图生成。
// 墙体是一组"圆头线段"：{ x1, y1, x2, y2, t }，t 为粗细（胶囊直径）。
// 只有宿主使用生成器；策略只能通过 obs.walls / snapshot.walls 读到当前地图。
export const ARENA = Object.freeze({ width: 1100, height: 700 });
export const CX = ARENA.width / 2;
export const CY = ARENA.height / 2;

// 8 个出生位（顺时针，从左上角开始）；N 个机器人均匀取点，每回合轮换。
export const SPAWN_SLOTS = Object.freeze([
  { x: 120, y: 120, angle: Math.atan2(230, 430) },
  { x: 550, y: 90, angle: Math.PI / 2 },
  { x: 980, y: 120, angle: Math.atan2(230, -430) },
  { x: 1010, y: 350, angle: Math.PI },
  { x: 980, y: 580, angle: Math.atan2(-230, -430) },
  { x: 550, y: 610, angle: -Math.PI / 2 },
  { x: 120, y: 580, angle: Math.atan2(-230, 430) },
  { x: 90, y: 350, angle: 0 },
]);

// 绕场地中心顺时针旋转 90°：x' = 900 - y，y' = x - 200
export function rotatePoint(x, y) {
  return { x: CX + CY - y, y: x - CX + CY };
}

// 默认地图（seed 0）：四重旋转对称的风车阵（旧矩形墙的胶囊中心线版本）。
const BASE_SEGMENTS = [
  { x1: 258, y1: 138, x2: 258, y2: 312, t: 16 },
  { x1: 438, y1: 308, x2: 562, y2: 308, t: 16 },
  { x1: 268, y1: 438, x2: 362, y2: 438, t: 16 },
];

export const DEFAULT_WALLS = (() => {
  const out = [];
  for (const base of BASE_SEGMENTS) {
    let a = { x: base.x1, y: base.y1 };
    let b = { x: base.x2, y: base.y2 };
    for (let k = 0; k < 4; k++) {
      out.push(Object.freeze({ x1: a.x, y1: a.y, x2: b.x, y2: b.y, t: base.t }));
      a = rotatePoint(a.x, a.y);
      b = rotatePoint(b.x, b.y);
    }
  }
  return Object.freeze(out);
})();

// ---------- 几何工具 ----------
export function nearestOnSegment(px, py, x1, y1, x2, y2) {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const l2 = dx * dx + dy * dy;
  let u = l2 > 1e-12 ? ((px - x1) * dx + (py - y1) * dy) / l2 : 0;
  u = u < 0 ? 0 : u > 1 ? 1 : u;
  return { x: x1 + dx * u, y: y1 + dy * u, u };
}

export function distPointSegment(px, py, w) {
  const q = nearestOnSegment(px, py, w.x1, w.y1, w.x2, w.y2);
  return Math.hypot(px - q.x, py - q.y);
}

function cross(ax, ay, bx, by, cx, cy) {
  return (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
}

function onSeg(ax, ay, bx, by, px, py) {
  return Math.min(ax, bx) - 1e-9 <= px && px <= Math.max(ax, bx) + 1e-9 &&
    Math.min(ay, by) - 1e-9 <= py && py <= Math.max(ay, by) + 1e-9;
}

export function segmentsIntersect(a, b) {
  const d1 = cross(b.x1, b.y1, b.x2, b.y2, a.x1, a.y1);
  const d2 = cross(b.x1, b.y1, b.x2, b.y2, a.x2, a.y2);
  const d3 = cross(a.x1, a.y1, a.x2, a.y2, b.x1, b.y1);
  const d4 = cross(a.x1, a.y1, a.x2, a.y2, b.x2, b.y2);
  if (((d1 > 1e-9 && d2 < -1e-9) || (d1 < -1e-9 && d2 > 1e-9)) &&
      ((d3 > 1e-9 && d4 < -1e-9) || (d3 < -1e-9 && d4 > 1e-9))) return true;
  if (Math.abs(d1) < 1e-9 && onSeg(b.x1, b.y1, b.x2, b.y2, a.x1, a.y1)) return true;
  if (Math.abs(d2) < 1e-9 && onSeg(b.x1, b.y1, b.x2, b.y2, a.x2, a.y2)) return true;
  if (Math.abs(d3) < 1e-9 && onSeg(a.x1, a.y1, a.x2, a.y2, b.x1, b.y1)) return true;
  if (Math.abs(d4) < 1e-9 && onSeg(a.x1, a.y1, a.x2, a.y2, b.x2, b.y2)) return true;
  return false;
}

export function segmentDistance(a, b) {
  if (segmentsIntersect(a, b)) return 0;
  return Math.min(
    distPointSegment(a.x1, a.y1, b),
    distPointSegment(a.x2, a.y2, b),
    distPointSegment(b.x1, b.y1, a),
    distPointSegment(b.x2, b.y2, a)
  );
}

function endpointsShared(a, b) {
  const pts = [[a.x1, a.y1], [a.x2, a.y2]];
  let shared = [];
  for (const [x, y] of pts) {
    for (const [bx, by] of [[b.x1, b.y1], [b.x2, b.y2]]) {
      if (Math.hypot(x - bx, y - by) < 1e-6) shared.push([x, y]);
    }
  }
  return shared;
}

// 两条墙在共享端点处是否朝同一方向重叠（同向且共线）
function overlapsFromJoint(a, b, sharedPoint) {
  const far = (w) => {
    const d1 = Math.hypot(w.x1 - sharedPoint[0], w.y1 - sharedPoint[1]);
    const d2 = Math.hypot(w.x2 - sharedPoint[0], w.y2 - sharedPoint[1]);
    return d1 > d2 ? [w.x1 - sharedPoint[0], w.y1 - sharedPoint[1]] : [w.x2 - sharedPoint[0], w.y2 - sharedPoint[1]];
  };
  const [ax, ay] = far(a);
  const [bx, by] = far(b);
  const la = Math.hypot(ax, ay);
  const lb = Math.hypot(bx, by);
  if (la < 1e-9 || lb < 1e-9) return true;
  return (ax * bx + ay * by) / (la * lb) > 0.999;
}

function pointFreeForTank(x, y, walls, clearance) {
  for (const w of walls) {
    if (distPointSegment(x, y, w) < w.t / 2 + clearance) return false;
  }
  return x >= clearance && x <= ARENA.width - clearance && y >= clearance && y <= ARENA.height - clearance;
}

// 地图合法性：墙在界内、连接处以外的墙互不重叠/过近、出生点附近无墙、所有出生点对坦克连通。
export function validateMap(walls) {
  if (!Array.isArray(walls) || walls.length < 4) return { ok: false, reason: "墙体太少" };
  for (let i = 0; i < walls.length; i++) {
    const a = walls[i];
    if (![a.x1, a.y1, a.x2, a.y2, a.t].every(Number.isFinite)) return { ok: false, reason: "墙体数值非法" };
    if (a.t < 12 || a.t > 24) return { ok: false, reason: "墙体厚度不合法" };
    const len = Math.hypot(a.x2 - a.x1, a.y2 - a.y1);
    if (len < 24) return { ok: false, reason: "墙体过短" };
    const m = a.t / 2 + 4;
    for (const [x, y] of [[a.x1, a.y1], [a.x2, a.y2]]) {
      if (x < m || x > ARENA.width - m || y < m || y > ARENA.height - m) return { ok: false, reason: "墙体越界" };
    }
    for (let j = 0; j < i; j++) {
      const b = walls[j];
      const shared = endpointsShared(a, b);
      if (shared.length >= 2) return { ok: false, reason: "重复墙体" };
      if (shared.length === 1) {
        if (overlapsFromJoint(a, b, shared[0])) return { ok: false, reason: "墙体重叠" };
        continue; // 允许端点相连形成拐角/丁字/延长
      }
      if (segmentDistance(a, b) < (a.t + b.t) / 2 + 4) return { ok: false, reason: "墙体过近或交叉" };
    }
  }
  for (const s of SPAWN_SLOTS) {
    for (const w of walls) {
      if (distPointSegment(s.x, s.y, w) < w.t / 2 + 30) return { ok: false, reason: "出生点离墙太近" };
    }
  }
  // 以 10px 网格 + 18px 车体净空做 BFS，确认 8 个出生位彼此连通
  const step = 10;
  const gw = Math.floor(ARENA.width / step) + 1;
  const gh = Math.floor(ARENA.height / step) + 1;
  const clearance = 18;
  const free = new Uint8Array(gw * gh);
  for (let gy = 0; gy < gh; gy++) {
    for (let gx = 0; gx < gw; gx++) {
      free[gy * gw + gx] = pointFreeForTank(gx * step, gy * step, walls, clearance) ? 1 : 0;
    }
  }
  const sx = Math.round(SPAWN_SLOTS[0].x / step);
  const sy = Math.round(SPAWN_SLOTS[0].y / step);
  if (!free[sy * gw + sx]) return { ok: false, reason: "出生点不可站立" };
  const seen = new Uint8Array(gw * gh);
  const queue = [sy * gw + sx];
  seen[sy * gw + sx] = 1;
  for (let qi = 0; qi < queue.length; qi++) {
    const idx = queue[qi];
    const x = idx % gw;
    const y = (idx - x) / gw;
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const nx = x + dx;
      const ny = y + dy;
      if (nx < 0 || ny < 0 || nx >= gw || ny >= gh) continue;
      const ni = ny * gw + nx;
      if (!seen[ni] && free[ni]) { seen[ni] = 1; queue.push(ni); }
    }
  }
  for (const s of SPAWN_SLOTS) {
    const idx = Math.round(s.y / step) * gw + Math.round(s.x / step);
    if (!seen[idx]) return { ok: false, reason: "出生点之间不连通" };
  }
  return { ok: true };
}

// ---------- 随机结构 ----------
function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0;
    a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const rand = (rng, a, b) => a + rng() * (b - a);
const round1 = (v) => Math.round(v * 10) / 10;

function pickThickness(rng) {
  return [14, 16, 18, 22][Math.floor(rng() * 4)];
}

// 生成一个局部结构（返回 [{x1,y1,x2,y2}]，以包围盒中心为原点），再整体旋转/平移/绕场旋转 4 次
function randomStructure(rng) {
  const kind = Math.floor(rng() * 6);
  const segs = [];
  const add = (x1, y1, x2, y2) => segs.push({ x1, y1, x2, y2 });

  if (kind === 0) {
    // 长条（可斜向）
    const len = rand(rng, 100, 280);
    add(-len / 2, 0, len / 2, 0);
  } else if (kind === 1) {
    // L / V 折角
    const la = rand(rng, 70, 170);
    const lb = rand(rng, 60, 155);
    const spread = rand(rng, 50, 135) * Math.PI / 180 * (rng() < 0.5 ? 1 : -1);
    add(0, 0, la, 0);
    add(0, 0, lb * Math.cos(spread), lb * Math.sin(spread));
  } else if (kind === 2) {
    // 之字形折线 3 段
    let x = 0;
    let y = 0;
    let heading = rand(rng, -0.35, 0.35);
    const dir = rng() < 0.5 ? 1 : -1;
    for (let i = 0; i < 3; i++) {
      const len = rand(rng, 65, 135);
      const nx = x + Math.cos(heading) * len;
      const ny = y + Math.sin(heading) * len;
      add(x, y, nx, ny);
      x = nx; y = ny;
      heading += (i % 2 === 0 ? dir : -dir) * rand(rng, 0.75, 1.45);
    }
  } else if (kind === 3) {
    // U / C 形（矩形去掉一边）：由 rng 决定开口方向
    const w = rand(rng, 78, 140);
    const h = rand(rng, 68, 130);
    const corners = [[0, 0], [w, 0], [w, h], [0, h]];
    const skip = Math.floor(rng() * 4);
    for (let i = 0; i < 4; i++) {
      if (i === skip) continue;
      const a = corners[i];
      const b = corners[(i + 1) % 4];
      add(a[0], a[1], b[0], b[1]);
    }
  } else if (kind === 4) {
    // 丁字形（横梁拆成两段以共享端点）
    const half = rand(rng, 45, 95);
    const stem = rand(rng, 55, 115) * (rng() < 0.5 ? 1 : -1);
    add(-half, 0, 0, 0);
    add(0, 0, half, 0);
    add(0, 0, rand(rng, -12, 12), stem);
  } else {
    // 十字 / 星形（4 条臂共享中心，臂长/角度带随机）
    const arms = 4;
    const base = rng() * Math.PI * 2;
    for (let i = 0; i < arms; i++) {
      const a = base + (i * Math.PI * 2) / arms + rand(rng, -0.35, 0.35);
      const len = rand(rng, 45, 105);
      add(0, 0, Math.cos(a) * len, Math.sin(a) * len);
    }
  }

  // 以包围盒中心为原点
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const s of segs) {
    minX = Math.min(minX, s.x1, s.x2); maxX = Math.max(maxX, s.x1, s.x2);
    minY = Math.min(minY, s.y1, s.y2); maxY = Math.max(maxY, s.y1, s.y2);
  }
  const cx = (minX + maxX) / 2;
  const cy = (minY + maxY) / 2;
  const theta = rng() * Math.PI * 2;
  const cos = Math.cos(theta), sin = Math.sin(theta);
  const rot = (x, y) => [x * cos - y * sin, x * sin + y * cos];
  return segs.map((s) => {
    const [ax, ay] = rot(s.x1 - cx, s.y1 - cy);
    const [bx, by] = rot(s.x2 - cx, s.y2 - cy);
    return { x1: ax, y1: ay, x2: bx, y2: by };
  });
}

function canonicalKey(w) {
  const a = round1(w.x1) + "," + round1(w.y1);
  const b = round1(w.x2) + "," + round1(w.y2);
  return (a < b ? a + "|" + b : b + "|" + a) + "|" + w.t;
}

// seed 0 = 默认固定地图；其他 seed 用确定性伪随机生成"折线/拐角/之字/U/丁字/十字"等组合的
// 四重旋转对称地图：2~3 个基础结构 × 4 次 90° 旋转，墙长、厚度、角度、位置每张图都不同。
export function generateMap(seed) {
  const s = Number(seed) >>> 0;
  if (s === 0) return { seed: 0, walls: DEFAULT_WALLS };
  const rng = mulberry32(s);
  for (let attempt = 0; attempt < 300; attempt++) {
    const count = rng() < 0.35 ? 3 : 2; // 2 或 3 个基础结构
    const baseSegs = [];
    for (let i = 0; i < count; i++) {
      const t = pickThickness(rng);
      const local = randomStructure(rng);
      let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
      for (const s2 of local) {
        minX = Math.min(minX, s2.x1, s2.x2); maxX = Math.max(maxX, s2.x1, s2.x2);
        minY = Math.min(minY, s2.y1, s2.y2); maxY = Math.max(maxY, s2.y1, s2.y2);
      }
      const w = maxX - minX;
      const h = maxY - minY;
      const m = t / 2 + 10;
      // 基础结构放在左半区，四次 90° 旋转后自然铺满四边/四象限，中间留出交战空间
      const loX = 215 + m, hiX = 555 - m, loY = 30 + m, hiY = 670 - m;
      if (w > hiX - loX || h > hiY - loY) continue; // 太大，跳过这个结构
      const shiftX = loX + rng() * (hiX - loX - w) - minX;
      const shiftY = loY + rng() * (hiY - loY - h) - minY;
      for (const seg of local) {
        baseSegs.push({ x1: seg.x1 + shiftX, y1: seg.y1 + shiftY, x2: seg.x2 + shiftX, y2: seg.y2 + shiftY, t });
      }
    }
    const walls = [];
    const seen = new Set();
    for (const seg of baseSegs) {
      let a = { x: seg.x1, y: seg.y1 };
      let b = { x: seg.x2, y: seg.y2 };
      for (let k = 0; k < 4; k++) {
        const w = { x1: round1(a.x), y1: round1(a.y), x2: round1(b.x), y2: round1(b.y), t: seg.t };
        const key = canonicalKey(w);
        if (!seen.has(key)) { seen.add(key); walls.push(w); }
        a = rotatePoint(a.x, a.y);
        b = rotatePoint(b.x, b.y);
      }
    }
    if (validateMap(walls).ok) {
      return { seed: s, walls: Object.freeze(walls.map((w) => Object.freeze(w))) };
    }
  }
  return { seed: 0, walls: DEFAULT_WALLS };
}
