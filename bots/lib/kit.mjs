// bots/lib/kit.mjs —— 给策略作者用的纯数学/几何工具（不包含任何规则特权）。
// 墙体格式：{ x1, y1, x2, y2, t }（圆头线段，t 为粗细）。地图与参数每回合都可能变，请始终读 obs.walls / obs.rules。
export const TAU = Math.PI * 2;
export const clamp = (v, lo = -1, hi = 1) => {
  v = Number(v);
  if (!Number.isFinite(v)) return 0;
  return v < lo ? lo : v > hi ? hi : v;
};
export const norm = (a) => {
  a = (a + Math.PI) % TAU;
  if (a < 0) a += TAU;
  return a - Math.PI;
};
export const diff = (from, to) => norm(to - from);
export const dist = (a, b) => Math.hypot(b.x - a.x, b.y - a.y);
export const turretWorld = (t) => norm(t.angle + t.turretAngle);
export const steerTo = (current, target, gain = 2.4) => clamp(diff(current, target) * gain);

// 打提前量：按目标当前速度与子弹速度求截击点
export function leadAngle(me, enemy, bulletSpeed) {
  const rx = enemy.x - me.x;
  const ry = enemy.y - me.y;
  const vx = enemy.vx ?? 0;
  const vy = enemy.vy ?? 0;
  const a = vx * vx + vy * vy - bulletSpeed * bulletSpeed;
  const b = 2 * (rx * vx + ry * vy);
  const c = rx * rx + ry * ry;
  let t = 0;
  if (Math.abs(a) < 1e-6) {
    if (Math.abs(b) > 1e-6) {
      const tt = -c / b;
      if (tt > 0) t = tt;
    }
  } else {
    const disc = b * b - 4 * a * c;
    if (disc >= 0) {
      const sq = Math.sqrt(disc);
      const t1 = (-b - sq) / (2 * a);
      const t2 = (-b + sq) / (2 * a);
      const cands = [t1, t2].filter((tt) => tt > 0);
      if (cands.length) t = Math.min(...cands);
    }
  }
  if (!(t > 0) || t > 2.5) t = 0;
  return Math.atan2(ry + vy * t, rx + vx * t);
}

// ---------- 线段/胶囊工具 ----------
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

function segsIntersect(a, b) {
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

// 两线段中心线的最短距离（相交为 0）
export function segmentDistance(a, b) {
  if (segsIntersect(a, b)) return 0;
  return Math.min(
    distPointSegment(a.x1, a.y1, b),
    distPointSegment(a.x2, a.y2, b),
    distPointSegment(b.x1, b.y1, a),
    distPointSegment(b.x2, b.y2, a)
  );
}

// 两点连线是否被墙挡住（pad 额外安全余量，默认把墙当实心胶囊）
export function hasLOS(walls, x1, y1, x2, y2, pad = 0) {
  const line = { x1, y1, x2, y2 };
  for (const w of walls) {
    if (segmentDistance(line, w) <= w.t / 2 + pad) return false;
  }
  return true;
}

// 射线（点 + 方向）到半径为 R 的胶囊的最近命中距离
function rayCapsule(ox, oy, dx, dy, w, R, maxDist) {
  let best = maxDist;
  const ex = w.x2 - w.x1;
  const ey = w.y2 - w.y1;
  const len = Math.hypot(ex, ey) || 1;
  const ux = ex / len;
  const uy = ey / len;
  const nx = -uy;
  const ny = ux;
  if ((ox - w.x1) * (ox - w.x1) + (oy - w.y1) * (oy - w.y1) <= R * R) return 0;
  if ((ox - w.x2) * (ox - w.x2) + (oy - w.y2) * (oy - w.y2) <= R * R) return 0;
  // 两条平行侧边
  for (const side of [R, -R]) {
    const px = w.x1 + side * nx;
    const py = w.y1 + side * ny;
    const denom = dx * nx + dy * ny;
    if (Math.abs(denom) < 1e-9) continue;
    const t = ((px - ox) * nx + (py - oy) * ny) / denom;
    if (t < 0 || t >= best) continue;
    const hx = ox + dx * t;
    const hy = oy + dy * t;
    const u = (hx - w.x1) * ux + (hy - w.y1) * uy;
    if (u >= 0 && u <= len) best = t;
  }
  // 两个圆头
  for (const [cx, cy] of [[w.x1, w.y1], [w.x2, w.y2]]) {
    const rx = ox - cx;
    const ry = oy - cy;
    const b = rx * dx + ry * dy;
    const c = rx * rx + ry * ry - R * R;
    const disc = b * b - c;
    if (disc < 0) continue;
    const sq = Math.sqrt(disc);
    const t1 = -b - sq;
    if (t1 >= 0 && t1 < best) best = t1;
    else {
      const t2 = -b + sq;
      if (t2 >= 0 && t2 < best) best = t2;
    }
  }
  return best;
}

// 沿 angle 方向到最近墙体/边界的距离（墙体按车体半径扩张，返回 0..maxDist）
export function rayDist(walls, arena, x, y, angle, maxDist = 120, bodyRadius = 16) {
  const dx = Math.cos(angle);
  const dy = Math.sin(angle);
  let best = maxDist;
  if (dx > 1e-9) best = Math.min(best, Math.max(0, (arena.width - bodyRadius - x) / dx));
  if (dx < -1e-9) best = Math.min(best, Math.max(0, (bodyRadius - x) / dx));
  if (dy > 1e-9) best = Math.min(best, Math.max(0, (arena.height - bodyRadius - y) / dy));
  if (dy < -1e-9) best = Math.min(best, Math.max(0, (bodyRadius - y) / dy));
  for (const w of walls) {
    const d = rayCapsule(x, y, dx, dy, w, w.t / 2 + bodyRadius, best);
    if (d < best) best = d;
  }
  return best;
}

// 朝 desired 方向直行若被挡，就挑一个最空的偏角
export function wallAvoid(walls, arena, me, desired, look = 80) {
  const direct = rayDist(walls, arena, me.x, me.y, desired, look);
  if (direct >= look - 0.5) return { turn: 0, heading: desired, blocked: false, clearance: direct };
  let best = { o: 0, d: -1 };
  for (const o of [0.45, -0.45, 0.9, -0.9, 1.35, -1.35, 1.8, -1.8, 2.3, -2.3]) {
    const d = rayDist(walls, arena, me.x, me.y, desired + o, look);
    if (d > best.d + 1) best = { o, d };
    if (d >= look - 0.5) break;
  }
  return { turn: best.o, heading: norm(desired + best.o), blocked: true, clearance: best.d };
}

// 扫描来袭子弹：返回最危险的一枚（按命中时间与偏差评估），没有则返回 null
export function incomingThreat(me, bullets, radius = 16, horizon = 0.9) {
  let worst = null;
  for (const b of bullets) {
    if (b.owner === me.id) continue;
    const rx = me.x - b.x;
    const ry = me.y - b.y;
    const vx = b.vx - (me.vx ?? 0);
    const vy = b.vy - (me.vy ?? 0);
    const v2 = vx * vx + vy * vy;
    if (v2 < 1e-6) continue;
    const t = (rx * vx + ry * vy) / v2;
    if (t < 0 || t > horizon) continue;
    const miss = Math.hypot(rx - vx * t, ry - vy * t);
    const limit = radius + 14;
    if (miss < limit) {
      const danger = 1 - miss / limit;
      const score = danger / (t + 0.12);
      if (!worst || score > worst.score) worst = { bullet: b, time: t, miss, danger, score };
    }
  }
  return worst;
}
