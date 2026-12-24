// maps.mjs —— 场地、出生点、普通与公平地图生成（紧凑正方形 900×900）。
// 墙体是一组"圆头线段"：{ x1, y1, x2, y2, t }，t 为粗细（胶囊直径）。
// 只有宿主使用生成器；策略只能通过 obs.walls / snapshot.walls 读到当前地图。
export const ARENA = Object.freeze({ width: 900, height: 900 });
export const CX = ARENA.width / 2;
export const CY = ARENA.height / 2;

// 8 个出生位（顺时针：四角 + 四边中点）；引擎每回合随机洗牌分配（4 人固定用四个角，位置随机换）。
export const SPAWN_SLOTS = Object.freeze([
  [130, 130], [450, 130], [770, 130], [770, 450],
  [770, 770], [450, 770], [130, 770], [130, 450],
].map(([x, y]) => Object.freeze({ x, y, angle: Math.atan2(CY - y, CX - x) })));
export const CORNER_SLOTS = Object.freeze([0, 2, 4, 6]);

// 绕场地中心顺时针旋转 90°（正方形）
export function rotatePoint(x, y) {
  return { x: CY + CX - y, y: x - CX + CY };
}

export const DEFAULT_WALLS = Object.freeze([
  Object.freeze({ x1: 482.2, y1: 359.5, x2: 524.7, y2: 261.7, t: 18 }),
  Object.freeze({ x1: 163.2, y1: 241.5, x2: 212.1, y2: 154.2, t: 20 }),
  Object.freeze({ x1: 163.2, y1: 241.5, x2: 229.6, y2: 311.5, t: 20 }),
  Object.freeze({ x1: 694.7, y1: 353.2, x2: 760.8, y2: 302.4, t: 16 }),
  Object.freeze({ x1: 694.7, y1: 353.2, x2: 632.6, y2: 278.3, t: 16 }),
  Object.freeze({ x1: 701.7, y1: 487.7, x2: 615.9, y2: 492.7, t: 22 }),
  Object.freeze({ x1: 615.9, y1: 492.7, x2: 607.2, y2: 587.5, t: 22 }),
  Object.freeze({ x1: 607.2, y1: 587.5, x2: 537.5, y2: 631.7, t: 22 }),
  Object.freeze({ x1: 695.1, y1: 138.6, x2: 705, y2: 214.2, t: 16 }),
  Object.freeze({ x1: 695.1, y1: 138.6, x2: 591.8, y2: 130.9, t: 16 }),
  Object.freeze({ x1: 328.1, y1: 748.9, x2: 280.7, y2: 738.8, t: 16 }),
  Object.freeze({ x1: 280.7, y1: 738.8, x2: 233.3, y2: 728.7, t: 16 }),
  Object.freeze({ x1: 280.7, y1: 738.8, x2: 291.5, y2: 643.5, t: 16 }),
  Object.freeze({ x1: 246.9, y1: 388.2, x2: 283.3, y2: 449.6, t: 20 }),
  Object.freeze({ x1: 283.3, y1: 449.6, x2: 319.7, y2: 511, t: 20 }),
  Object.freeze({ x1: 283.3, y1: 449.6, x2: 356, y2: 416.5, t: 20 }),
  Object.freeze({ x1: 133.7, y1: 588.9, x2: 77.4, y2: 555.2, t: 16 }),
  Object.freeze({ x1: 133.7, y1: 588.9, x2: 172.6, y2: 552.5, t: 16 }),
  Object.freeze({ x1: 133.7, y1: 588.9, x2: 192.9, y2: 624, t: 16 }),
  Object.freeze({ x1: 133.7, y1: 588.9, x2: 83.5, y2: 639.5, t: 16 }),
  Object.freeze({ x1: 530.4, y1: 781.9, x2: 626.5, y2: 718.1, t: 22 }),
  Object.freeze({ x1: 770.1, y1: 673.4, x2: 795.4, y2: 619.6, t: 16 }),
  Object.freeze({ x1: 795.4, y1: 619.6, x2: 820.7, y2: 565.7, t: 16 }),
  Object.freeze({ x1: 795.4, y1: 619.6, x2: 736.7, y2: 582.5, t: 16 }),
  Object.freeze({ x1: 407.7, y1: 642.6, x2: 448.4, y2: 536.6, t: 16 }),
]);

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

// 共享端点的两条臂至少张开 70°
function sharpJoint(a, b, sharedPoint) {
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
  return (ax * bx + ay * by) / (la * lb) > Math.cos(70 * Math.PI / 180);
}

// 紧凑场地的几何约束：墙不贴边、不压中心、不压任何出生位、互不过近/交叉、接头不尖。
const GAP = 56;
const BORDER = 44;
function geometryError(walls, spawnClearance, start = 0) {
  for (let i = start; i < walls.length; i++) {
    const a = walls[i];
    if (!a || ![a.x1, a.y1, a.x2, a.y2, a.t].every(Number.isFinite)) return "墙体数值非法";
    if (a.t < 12 || a.t > 24 || Math.hypot(a.x2 - a.x1, a.y2 - a.y1) < 24) return "墙体尺寸非法";
    const r = a.t / 2;
    if (Math.min(a.x1, a.x2, ARENA.width - a.x1, ARENA.width - a.x2,
                 a.y1, a.y2, ARENA.height - a.y1, ARENA.height - a.y2) < r + BORDER) return "墙体越界或贴边";
    if (distPointSegment(CX, CY, a) < r + 64) return "中央净空不足";
    for (const s of SPAWN_SLOTS) {
      if (distPointSegment(s.x, s.y, a) < r + spawnClearance) return "出生点离墙太近";
    }
    for (let j = 0; j < i; j++) {
      const b = walls[j];
      const gap = r + b.t / 2 + GAP;
      if (Math.max(a.x1,a.x2) + gap <= Math.min(b.x1,b.x2) ||
          Math.max(b.x1,b.x2) + gap <= Math.min(a.x1,a.x2) ||
          Math.max(a.y1,a.y2) + gap <= Math.min(b.y1,b.y2) ||
          Math.max(b.y1,b.y2) + gap <= Math.min(a.y1,a.y2)) continue;
      const shared = endpointsShared(a, b);
      if (shared.length > 1) return "重复墙体";
      if (shared.length) {
        if (sharpJoint(a, b, shared[0])) return "墙体夹角过小";
      } else if (segmentDistance(a, b) < r + b.t / 2 + GAP) return "墙体过近或交叉";
    }
  }
}

// 宽通道走四邻域，窄处允许斜走。只在各胶囊的扩张包围盒内计算距离，外围一圈恒为障碍。
const STEP = 10, W = ARENA.width / STEP + 1, H = ARENA.height / STEP + 1;
const offsets = [-1, 1, -W, W, -W - 1, -W + 1, W - 1, W + 1];
const cell = (x, y) => y / STEP * W + x / STEP;
const center = cell(CX, CY);

function navigation(walls) {
  // 0 不可站立，1 仅满足车体余量，2 可作为宽通道。
  const grid = new Uint8Array(W * H);
  for (let y = 2; y < H - 2; y++) {
    grid.fill(1, y * W + 2, y * W + W - 2);
    if (y >= 3 && y < H - 3) grid.fill(2, y * W + 3, y * W + W - 3);
  }
  for (const w of walls) {
    const narrow = 18 + w.t / 2, wide = 28 + w.t / 2;
    const left = Math.ceil((Math.min(w.x1, w.x2) - wide) / STEP);
    const right = Math.floor((Math.max(w.x1, w.x2) + wide) / STEP);
    const top = Math.ceil((Math.min(w.y1, w.y2) - wide) / STEP);
    const bottom = Math.floor((Math.max(w.y1, w.y2) + wide) / STEP);
    for (let y = top; y <= bottom; y++) for (let x = left; x <= right; x++) {
      const q = nearestOnSegment(x * STEP, y * STEP, w.x1, w.y1, w.x2, w.y2);
      const d2 = (q.x - x * STEP) ** 2 + (q.y - y * STEP) ** 2;
      const index = y * W + x;
      if (d2 < wide * wide) grid[index] = Math.min(grid[index], d2 < narrow * narrow ? 0 : 1);
    }
  }
  const queue = new Uint16Array(grid.length);
  const distance = new Uint16Array(grid.length);
  let free = 0, wide = 0;
  for (const g of grid) {
    if (g) free++;
    if (g === 2) wide++;
  }
  queue[0] = center;
  distance[center] = 1;
  function flood(size, threshold) {
    for (let i = 0; i < size; i++) {
      const p = queue[i];
      for (let k = 0; k < (threshold === 2 ? 4 : 8); k++) {
        const n = p + offsets[k];
        if (grid[n] >= threshold && !distance[n]) {
          distance[n] = distance[p] + 1;
          queue[size++] = n;
        }
      }
    }
    return size;
  }
  if (flood(1, 2) !== wide) return { ok: false, reason: "宽通道不连通" };
  let maxRoute = 0;
  for (const s of SPAWN_SLOTS) {
    const route = (distance[cell(s.x, s.y)] - 1) * STEP;
    if (route > Math.abs(s.x - CX) + Math.abs(s.y - CY) + 200) return { ok: false, reason: "出生点绕路过远" };
    maxRoute = Math.max(maxRoute, route);
  }
  for (let i = 0; i < wide; i++) distance[queue[i]] = 1;
  if (flood(wide, 1) !== free) return { ok: false, reason: "存在孤立区域" };
  const maxDepth = (distance[queue[free - 1]] - 1) * STEP;
  if (maxDepth > 40) return { ok: false, reason: "窄支路过深" };
  return { ok: true, freeRatio: free / ((W - 4) * (H - 4)), maxRoute, maxDepth };
}

export function wallCoverage(walls) {
  const quadrants = [0, 0, 0, 0];
  let total = 0, slanted = 0;
  for (const w of walls) {
    const dx = w.x2 - w.x1, dy = w.y2 - w.y1;
    const len = Math.hypot(dx, dy);
    total += len;
    quadrants[(w.x1 + w.x2 >= 2 * CX ? 1 : 0) + (w.y1 + w.y2 >= 2 * CY ? 2 : 0)] += len;
    const angle = Math.atan2(Math.abs(dy), Math.abs(dx));
    if (angle > Math.PI / 12 && angle < 5 * Math.PI / 12) slanted += len;
  }
  return { total, quadrants, slantRatio: total ? slanted / total : 0 };
}

export function validateMap(walls, { generated = false } = {}) {
  if (!Array.isArray(walls) || walls.length < (generated ? 8 : 4)) return { ok: false, reason: "墙体太少" };
  const reason = geometryError(walls, generated ? 60 : 40);
  if (reason) return { ok: false, reason };
  if (generated) {
    if (walls.length > 44) return { ok: false, reason: "墙体数量异常" };
    const { quadrants: quad, slantRatio } = wallCoverage(walls);
    if (Math.min(...quad) < 150) return { ok: false, reason: "墙体分布不均（有象限过空）" };
    if (slantRatio < 0.35) return { ok: false, reason: "斜向反弹面不足" };
  }
  const groups = walls.map((_, i) => i);
  for (const [i, base] of walls.entries()) {
    const length = Math.hypot(base.x2 - base.x1, base.y2 - base.y1);
    const ends = [0, 0];
    for (const [j, arm] of walls.entries()) {
      if (arm === base) continue;
      for (const [x, y] of endpointsShared(arm, base)) {
        if (groups[i] !== groups[j]) {
          const old = groups[j];
          for (let k = 0; k < groups.length; k++) if (groups[k] === old) groups[k] = groups[i];
        }
        const depth = cross(base.x1, base.y1, base.x2, base.y2,
          arm.x1 + arm.x2 - x, arm.y1 + arm.y2 - y) / length;
        if (Math.abs(depth) > 0.65 * (length - base.t)) {
          ends[x === base.x1 && y === base.y1 ? 0 : 1] |= depth > 0 ? 1 : 2;
        }
      }
    }
    if (ends[0] & ends[1]) return { ok: false, reason: "U 形口袋过深" };
  }
  const result = navigation(walls);
  if (result.ok && (result.freeRatio < 0.76 || (generated && result.freeRatio > 0.93))) {
    return { ok: false, reason: "可通行面积比例不合适" };
  }
  if (result.ok) result.groups = new Set(groups).size;
  return result;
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
  return [16, 18, 20, 22][Math.floor(rng() * 4)];
}

// 生成一个局部结构（以包围盒中心为原点），再整体旋转和平移；尺寸适配 840 紧凑场地。
function randomStructure(rng) {
  const kind = Math.floor(rng() * 6);
  const segs = [];
  const add = (x1, y1, x2, y2) => segs.push({ x1, y1, x2, y2 });

  if (kind === 0) {
    const len = rand(rng, 95, 185);
    add(-len / 2, 0, len / 2, 0);
  } else if (kind === 1) {
    const la = rand(rng, 70, 115);
    const lb = rand(rng, 65, 105);
    const spread = rand(rng, 75, 145) * Math.PI / 180 * (rng() < 0.5 ? 1 : -1);
    add(0, 0, la, 0);
    add(0, 0, lb * Math.cos(spread), lb * Math.sin(spread));
  } else if (kind === 2) {
    let x = 0, y = 0;
    let heading = rand(rng, -0.16, 0.16);
    const dir = rng() < 0.5 ? 1 : -1;
    for (let i = 0; i < 3; i++) {
      const len = rand(rng, 72, 100);
      const nx = x + Math.cos(heading) * len;
      const ny = y + Math.sin(heading) * len;
      add(x, y, nx, ny);
      x = nx; y = ny;
      heading += (i % 2 === 0 ? dir : -dir) * rand(rng, 0.75, 1.45);
    }
  } else if (kind === 3) {
    // Y 形三臂（避免深 U 口袋；三臂共享中心）
    const base = rng() * Math.PI * 2;
    for (let i = 0; i < 3; i++) {
      const a = base + (i * Math.PI * 2) / 3 + rand(rng, -0.25, 0.25);
      const len = rand(rng, 58, 100);
      add(0, 0, Math.cos(a) * len, Math.sin(a) * len);
    }
  } else if (kind === 4) {
    const half = rand(rng, 45, 80);
    const stem = rand(rng, 55, 105) * (rng() < 0.5 ? 1 : -1);
    add(-half, 0, 0, 0);
    add(0, 0, half, 0);
    add(0, 0, rand(rng, -10, 10), stem);
  } else {
    const arms = 4;
    const base = rng() * Math.PI * 2;
    for (let i = 0; i < arms; i++) {
      const a = base + (i * Math.PI * 2) / arms + rand(rng, -0.16, 0.16);
      const len = rand(rng, 45, 80);
      add(0, 0, Math.cos(a) * len, Math.sin(a) * len);
    }
  }

  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const s of segs) {
    minX = Math.min(minX, s.x1, s.x2); maxX = Math.max(maxX, s.x1, s.x2);
    minY = Math.min(minY, s.y1, s.y2); maxY = Math.max(maxY, s.y1, s.y2);
  }
  const ccx = (minX + maxX) / 2;
  const ccy = (minY + maxY) / 2;
  const theta = rng() * Math.PI * 2;
  const cos = Math.cos(theta), sin = Math.sin(theta);
  const rot = (x, y) => [x * cos - y * sin, x * sin + y * cos];
  return segs.map((s) => {
    const [ax, ay] = rot(s.x1 - ccx, s.y1 - ccy);
    const [bx, by] = rot(s.x2 - ccx, s.y2 - ccy);
    return { x1: ax, y1: ay, x2: bx, y2: by };
  });
}

function addRandomGroup(walls, rng, t) {
  const segs = randomStructure(rng);
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const s of segs) {
    minX = Math.min(minX, s.x1, s.x2); maxX = Math.max(maxX, s.x1, s.x2);
    minY = Math.min(minY, s.y1, s.y2); maxY = Math.max(maxY, s.y1, s.y2);
  }
  const margin = t / 2 + BORDER + 4;
  const loX = margin - minX, hiX = ARENA.width - margin - maxX;
  const loY = margin - minY, hiY = ARENA.height - margin - maxY;
  if (hiX < loX || hiY < loY) return;
  const ox = rand(rng, loX, hiX);
  const oy = rand(rng, loY, hiY);
  for (const s of segs) {
    walls.push({ x1: round1(s.x1 + ox), y1: round1(s.y1 + oy), x2: round1(s.x2 + ox), y2: round1(s.y2 + oy), t });
  }
}

export const MAX_GENERATED_FREE = 0.90;

export function generateMap(seed, { fairMap = false } = {}) {
  const s = Number(seed) >>> 0;
  if (fairMap) return { seed: s, walls: fairWalls(s) };
  if (!s) return { seed: 0, walls: DEFAULT_WALLS };
  const rng = mulberry32(s);
  for (let attempt = 0; attempt < 60; attempt++) {
    const walls = [];
    const targetGroups = 9 + Math.floor(rng() * 3); // 9~11 组结构
    let groups = 0;
    for (let i = 0; i < 320 && groups < targetGroups; i++) {
      const start = walls.length;
      const t = pickThickness(rng);
      addRandomGroup(walls, rng, t);
      if (walls.length > 44 || geometryError(walls, 60, start)) {
        walls.length = start;
        continue;
      }
      groups++;
    }
    if (groups < 7 || walls.length < 16) continue;
    const quality = validateMap(walls, { generated: true });
    if (quality.ok && quality.freeRatio <= MAX_GENERATED_FREE) {
      return { seed: s, walls: Object.freeze(walls.map(Object.freeze)) };
    }
  }
  return { seed: 0, walls: DEFAULT_WALLS };
}

// 公平图：在一个八分区采样整数端点，镜像并旋转整段，避免浮点舍入破坏 D4。
const sightLines = SPAWN_SLOTS.flatMap((a, i) => SPAWN_SLOTS.slice(i + 1).map(b =>
  ({ x1: a.x, y1: a.y, x2: b.x, y2: b.y })));

function orbit({ x1, y1, x2, y2, t }) {
  const walls = [];
  for (let i = 0; i < 4; i++) {
    walls.push({ x1, y1, x2, y2, t }, { x1: y1, y1: x1, x2: y2, y2: x2, t });
    [x1, y1] = [ARENA.width - y1, x1];
    [x2, y2] = [ARENA.width - y2, x2];
  }
  return walls;
}

function clearSight(w) {
  // 线段最短距离覆盖圆头和相交，另留 8 单位余量。
  return sightLines.every(line => segmentDistance(line, w) > w.t / 2 + 8);
}

function fairWalls(seed) {
  const rng = mulberry32(seed);
  for (let attempt = 0; attempt < 16; attempt++) {
    const walls = [];
    const target = rng() < 0.5 ? 16 : 24;
    for (let i = 0; i < 300 && walls.length < target; i++) {
      const x1 = Math.round(rand(rng, 120, CX - 40));
      const y1 = Math.round(rand(rng, 56, x1 - 55));
      const angle = rng() * Math.PI * 2;
      const length = rand(rng, 45, 120);
      const wall = { x1, y1, x2: Math.round(x1 + length * Math.cos(angle)),
        y2: Math.round(y1 + length * Math.sin(angle)), t: pickThickness(rng) };
      if (!clearSight(wall)) continue;
      const start = walls.length;
      walls.push(...orbit(wall));
      if (geometryError(walls, 60, start)) walls.length = start;
    }
    if (walls.length >= 16 && walls.every(clearSight) && validateMap(walls, { generated: true }).ok) {
      return Object.freeze(walls.map(Object.freeze));
    }
  }
  // 有界重试耗尽时仍用经过验证的两组对称墙，保留调用者的 seed。
  const fallback = [
    ...orbit({ x1: 331, y1: 177, x2: 373, y2: 152, t: 16 }),
    ...orbit({ x1: 217, y1: 107, x2: 269, y2: 84, t: 20 }),
  ];
  if (!fallback.every(clearSight) || !validateMap(fallback, { generated: true }).ok) {
    throw new Error("公平地图保底布局失效");
  }
  return Object.freeze(fallback.map(Object.freeze));
}
