// maps.mjs —— 场地、出生点、默认地图与随机不对称地图生成。
// 墙体是一组"圆头线段"：{ x1, y1, x2, y2, t }，t 为粗细（胶囊直径）。
// 只有宿主使用生成器；策略只能通过 obs.walls / snapshot.walls 读到当前地图。
export const ARENA = Object.freeze({ width: 1400, height: 900 });
export const CX = ARENA.width / 2;
export const CY = ARENA.height / 2;

// 8 个出生位（顺时针，从左上角开始）；N 个机器人均匀取点，每回合轮换。
export const SPAWN_SLOTS = Object.freeze([
  [140, 140], [CX, 100], [1260, 140], [1300, CY],
  [1260, 760], [CX, 800], [140, 760], [100, CY],
].map(([x, y]) => Object.freeze({ x, y, angle: Math.atan2(CY - y, CX - x) })));

// 绕场地中心顺时针旋转 90°
export function rotatePoint(x, y) {
  return { x: CX + CY - y, y: x - CX + CY };
}

// 默认地图（seed 0）：中心对称的风车阵（中央风车与两翼折角）。
const BASE_SEGMENTS = [
  { x1: 360, y1: 220, x2: 360, y2: 350, t: 22 },
  { x1: 360, y1: 220, x2: 450, y2: 185, t: 22 },
  { x1: 550, y1: 350, x2: 685, y2: 350, t: 22 },
  { x1: 360, y1: 560, x2: 475, y2: 560, t: 22 },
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
  for (const sx of [-1, 1]) for (const sy of [-1, 1]) {
    const x1 = CX + sx * 485, y1 = CY + sy * 175;
    out.push(Object.freeze({ x1, y1, x2: x1 - sx * 35, y2: y1 - sy * 110, t: 22 }),
      Object.freeze({ x1, y1, x2: x1 + sx * 60, y2: y1 + sy * 38, t: 22 }));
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

// 先筛几何，再栅格化。独立墙间至少留两辆车宽，接头不允许尖角。
const GAP = 64;
function geometryError(walls, spawnClearance, start = 0) {
  for (let i = start; i < walls.length; i++) {
    const a = walls[i];
    if (!a || ![a.x1, a.y1, a.x2, a.y2, a.t].every(Number.isFinite)) return "墙体数值非法";
    if (a.t < 12 || a.t > 24 || Math.hypot(a.x2 - a.x1, a.y2 - a.y1) < 24) return "墙体尺寸非法";
    const r = a.t / 2;
    if (Math.min(a.x1, a.x2, ARENA.width - a.x1, ARENA.width - a.x2,
                 a.y1, a.y2, ARENA.height - a.y1, ARENA.height - a.y2) < r + GAP) return "墙体越界或贴边";
    if (distPointSegment(CX, CY, a) < r + 70) return "中央净空不足";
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

// 宽通道走四邻域，窄处允许斜走（最坏半步偏差平方 50，小于 18²−16²）。只在各胶囊的扩张包围盒内计算距离，外围一圈恒为障碍。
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
      // 接头处多个胶囊重叠，后一道墙的缓冲区不能重新开放已封闭格。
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
  // 先从中心遍历宽通道，再把所有宽通道当作多源，量出窄支路的最大深度。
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
  // maxDepth 按网格步数 × STEP 计，斜向一步也算一格。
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
  const reason = geometryError(walls, generated ? 80 : 44);
  if (reason) return { ok: false, reason };
  if (generated) {
    if (walls.length > 44) return { ok: false, reason: "墙体数量异常" };
    // 墙体要分布到四个象限（不能都聚在中间/一侧），并保留足够多的斜向面给子弹反弹
    const { quadrants: quad, slantRatio } = wallCoverage(walls);
    if (Math.min(...quad) < 300) return { ok: false, reason: "墙体分布不均（有象限过空）" };
    if (slantRatio < 0.35) return { ok: false, reason: "斜向反弹面不足" };
  }
  // 由共享端点标识独立掩体。通向中心的直线上允许有遮挡，但避免多层连续拦截。
  const groups = walls.map((_, i) => i);
  // 检查同一底边两端朝同侧延伸的臂，避免深 U，即便它的入口足够两车通过。
  for (const [i, base] of walls.entries()) {
    const length = Math.hypot(base.x2 - base.x1, base.y2 - base.y1);
    const ends = [0, 0]; // 两端各用两位，分别记录底边左、右侧的长臂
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
  if (generated) {
    for (const s of SPAWN_SLOTS) {
      const line = { x1: s.x, y1: s.y, x2: CX, y2: CY };
      let blocker;
      for (const [i, wall] of walls.entries()) {
        if (segmentDistance(line, wall) > wall.t / 2) continue;
        if (blocker !== undefined && groups[i] !== blocker) return { ok: false, reason: "中心方向多层遮挡" };
        blocker = groups[i];
      }
    }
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
  return [18, 20, 22, 24][Math.floor(rng() * 4)];
}

// 生成一个局部结构（返回 [{x1,y1,x2,y2}]，以包围盒中心为原点），再整体旋转和平移
function randomStructure(rng) {
  const kind = Math.floor(rng() * 6);
  const segs = [];
  const add = (x1, y1, x2, y2) => segs.push({ x1, y1, x2, y2 });

  if (kind === 0) {
    // 长条（可斜向）
    const len = rand(rng, 105, 218);
    add(-len / 2, 0, len / 2, 0);
  } else if (kind === 1) {
    // L / V 折角
    const la = rand(rng, 65, 125);
    const lb = rand(rng, 60, 120);
    const spread = rand(rng, 75, 145) * Math.PI / 180 * (rng() < 0.5 ? 1 : -1);
    add(0, 0, la, 0);
    add(0, 0, lb * Math.cos(spread), lb * Math.sin(spread));
  } else if (kind === 2) {
    // 之字形折线 3 段
    let x = 0;
    let y = 0;
    let heading = rand(rng, -0.16, 0.16);
    const dir = rng() < 0.5 ? 1 : -1;
    for (let i = 0; i < 3; i++) {
      const len = rand(rng, 85, 115);
      const nx = x + Math.cos(heading) * len;
      const ny = y + Math.sin(heading) * len;
      add(x, y, nx, ny);
      x = nx; y = ny;
      heading += (i % 2 === 0 ? dir : -dir) * rand(rng, 0.75, 1.45);
    }
  } else if (kind === 3) {
    // U / C 形（矩形去掉一边）：由 rng 决定开口方向
    const w = rand(rng, 112, 155);
    const h = rand(rng, 40, 62);
    const corners = [[0, 0], [w, 0], [w, h], [0, h]];
    const skip = rng() < 0.5 ? 0 : 2;
    for (let i = 0; i < 4; i++) {
      if (i === skip) continue;
      const a = corners[i];
      const b = corners[(i + 1) % 4];
      add(a[0], a[1], b[0], b[1]);
    }
  } else if (kind === 4) {
    // 丁字形（横梁拆成两段以共享端点）
    const half = rand(rng, 44, 80);
    const stem = rand(rng, 55, 115) * (rng() < 0.5 ? 1 : -1);
    add(-half, 0, 0, 0);
    add(0, 0, half, 0);
    add(0, 0, rand(rng, -12, 12), stem);
  } else {
    // 十字 / 星形（4 条臂共享中心，臂长/角度带随机）
    const arms = 4;
    const base = rng() * Math.PI * 2;
    for (let i = 0; i < arms; i++) {
      const a = base + (i * Math.PI * 2) / arms + rand(rng, -0.16, 0.16);
      const len = rand(rng, 40, 82);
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

// 不对称随机图：每次尝试把一个结构放到随机位置（不复制旋转副本），冲突就重抽这个结构。
// 把长反射面放在相邻出生位内侧。法线平分两条射线，短臂朝背面伸展。
function mirrorGroup(rng, i, t) {
  const a = SPAWN_SLOTS[i], b = SPAWN_SLOTS[(i + 1) % 8];
  const vertical = Math.abs(a.y - b.y) > Math.abs(a.x - b.x);
  const inset = rand(rng, 93, vertical ? 128 : 180), shift = rand(rng, -42, 42);
  const x = (a.x + b.x) / 2 + (vertical ? Math.sign(CX - a.x) * inset : shift);
  const y = (a.y + b.y) / 2 + (vertical ? shift : Math.sign(CY - a.y) * inset);
  const da = Math.hypot(a.x-x,a.y-y), db = Math.hypot(b.x-x,b.y-y);
  const angle = Math.atan2((a.y-y)/da + (b.y-y)/db, (a.x-x)/da + (b.x-x)/db);
  const nx = Math.cos(angle), ny = Math.sin(angle);
  const point = (u,v) => [round1(x - ny*u - nx*v), round1(y + nx*u - ny*v)];
  const half = rand(rng, 74, vertical ? 95 : 130) * (rng() < 0.5 ? 1 : -1);
  const [x1,y1] = point(-half,0), [x2,y2] = point(half,0);
  const [x3,y3] = point(half*1.25,rand(rng,58,90));
  return [{x1,y1,x2,y2,t}, {x1:x2,y1:y2,x2:x3,y2:y3,t}];
}

function placeGroup(walls, rng, blocked, mirror) {
  const start = walls.length;
  const t = pickThickness(rng);
  if (mirror !== undefined) walls.push(...mirrorGroup(rng, mirror, t));
  else addRandomGroup(walls, rng, t);
  return acceptGroup(walls, start, t, blocked);
}

function addRandomGroup(walls, rng, t) {
  const scale = rand(rng, walls.length < 23 ? 1.10 : 0.85, 1.36);
  const segs = randomStructure(rng).map((s) => ({ x1: s.x1 * scale, y1: s.y1 * scale, x2: s.x2 * scale, y2: s.y2 * scale }));
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const s of segs) {
    minX = Math.min(minX, s.x1, s.x2); maxX = Math.max(maxX, s.x1, s.x2);
    minY = Math.min(minY, s.y1, s.y2); maxY = Math.max(maxY, s.y1, s.y2);
  }
  const w = maxX - minX;
  const h = maxY - minY;
  const margin = t / 2 + GAP + 8;
  const hiX = ARENA.width - margin - w;
  const hiY = ARENA.height - margin - h;
  if (hiX < margin || hiY < margin) return false;
  const ox = rand(rng, margin, hiX) - minX;
  const oy = rand(rng, margin, hiY) - minY;
  for (const s of segs) {
    walls.push({ x1: round1(s.x1 + ox), y1: round1(s.y1 + oy), x2: round1(s.x2 + ox), y2: round1(s.y2 + oy), t });
  }
}

function acceptGroup(walls, start, t, blocked) {
  if (walls.length === start || geometryError(walls, 80, start)) {
    walls.length = start;
    return false;
  }
  // 同一结构可由多段组成，但不能重复遮挡已被其他结构截断的出生射线。
  let mask = 0;
  for (const [i, line] of spawnLines.entries()) {
    for (let j = start; j < walls.length; j++) {
      if (segmentDistance(line, walls[j]) <= t / 2) mask |= 1 << i;
    }
  }
  if (mask & blocked.mask) {
    walls.length = start;
    return false;
  }
  blocked.mask |= mask;
  return true;
}

const spawnLines = SPAWN_SLOTS.map(s => ({ x1:s.x, y1:s.y, x2:CX, y2:CY }));

export const MAX_GENERATED_FREE = 0.825;

export function generateMap(seed) {
  const s = Number(seed) >>> 0;
  if (!s) return { seed: 0, walls: DEFAULT_WALLS };
  const rng = mulberry32(s);
  for (let attempt = 0; attempt < 480; attempt++) {
    const walls = [];
    const targetGroups = 15 + Math.floor(rng() * 2);
    const blocked = { mask: 0 };
    let groups = 0;
    for (const index of [2, 3, 6, 7, rng() < 0.5 ? 0 : 1, rng() < 0.5 ? 4 : 5]) {
      if (placeGroup(walls, rng, blocked, index)) groups++;
    }
    for (let i = 0; i < 520 && groups < targetGroups; i++) {
      if (placeGroup(walls, rng, blocked)) groups++;
    }
    if (groups < 12 || walls.length < 28) continue;
    const quality = validateMap(walls, { generated: true });
    if (quality.ok && quality.freeRatio <= MAX_GENERATED_FREE) {
      return { seed: s, walls: Object.freeze(walls.map(Object.freeze)) };
    }
  }
  return { seed: 0, walls: DEFAULT_WALLS };
}
