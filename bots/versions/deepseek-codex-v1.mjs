import { clamp, diff, dist, leadAngle, hasLOS, turretWorld, rayDist, wallAvoid, norm, nearestOnSegment, segmentDistance, distPointSegment } from "../lib/kit.mjs";

export const meta = {
  name: "DeepSeek Codex V1",
  color: "#3b82f6",
  author: "DeepSeek-Codex",
  description: "DeepSeek Codex V1 协作版（首个协作版；基于 DeepSeek v56、由 Codex 方向指导完成；原构建号 DeepSeek v57；不是纯 DeepSeek 自迭代，单独列出、不计入 DeepSeek 版本线）：默认机动改为全敌情短时滚动规划；删除混战常驻停车；瞄准改目标角速度圆弧外推与保守混合；开火门改按距离折算落点误差；目标选择改预计击杀耗时。v2.11.0 新规则 4 车公平图强场独立最终 500 局得分率 28.1% vs v56 20.7%，胜率 20.8% vs 13.4%，阵亡/局 0.56 vs 0.74，配对差 +7.4pt，95%CI [2.2, 12.4]；仍未打赢 Codex v40/v39。",
};

export function init() {
  return { lastX: 0, lastY: 0, stuck: 0, reverse: 0, flip: 1, lastEnemyId: null, strafeAt: 0 };
}

const idle = () => ({ throttle: 0, turn: 0, turret: 0, fire: false });

function rngNext(mem) {
  const s = (mem.rng = (mem.rng + 0x6d2b79f5) >>> 0);
  let t = Math.imul(s ^ (s >>> 15), s | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}


// 预测敌弹未来轨迹：按引擎同样的边界/胶囊墙镜面反弹模拟，忽略自己的子弹
function predictBullets(obs, me, horizon = 0.95) {
  const dt = 1 / 120;
  const br = obs.rules?.bullet?.radius ?? 4.5;
  const paths = [];
  for (const b of obs.bullets) {
    if (b.owner === me.id) continue;
    let x = b.x, y = b.y, vx = b.vx, vy = b.vy;
    let left = b.bouncesLeft ?? 0, traveled = b.traveled ?? 0;
    const range = b.range ?? Infinity;
    const speed = Math.hypot(vx, vy);
    if (speed < 1e-6) continue;
    const pts = [];
    const steps = Math.ceil(horizon / dt);
    for (let i = 0; i < steps; i++) {
      x += vx * dt; y += vy * dt; traveled += speed * dt;
      if (traveled >= range) break;
      let dead = false;
      let edge = false;
      if (x < br) { x = br; vx = Math.abs(vx); edge = true; }
      else if (x > obs.arena.width - br) { x = obs.arena.width - br; vx = -Math.abs(vx); edge = true; }
      if (y < br) { y = br; vy = Math.abs(vy); edge = true; }
      else if (y > obs.arena.height - br) { y = obs.arena.height - br; vy = -Math.abs(vy); edge = true; }
      if (edge) {
        if (left > 0) left--; else break;
      }
      for (const w of obs.walls) {
        const q = nearestOnSegment(x, y, w.x1, w.y1, w.x2, w.y2);
        let dx = x - q.x, dy = y - q.y;
        let d = Math.hypot(dx, dy);
        const minD = br + w.t / 2;
        if (d > minD) continue;
        if (d < 1e-9) {
          const ex = w.x2 - w.x1, ey = w.y2 - w.y1, el = Math.hypot(ex, ey) || 1;
          dx = -ey / el; dy = ex / el; d = 1;
        }
        const nx = dx / d, ny = dy / d;
        if (left > 0) {
          x = q.x + nx * (minD + 0.05); y = q.y + ny * (minD + 0.05);
          const dot = vx * nx + vy * ny; vx -= 2 * dot * nx; vy -= 2 * dot * ny;
          left--;
        } else dead = true;
        break;
      }
      if (dead) break;
      pts.push({ t: (i + 1) * dt, x, y });
    }
    if (pts.length) paths.push(pts);
  }
  return { paths, br };
}

// 候选移动方向（null=原地）与所有预测弹道的最小安全距离 / 最早命中时间
function pathSafety(me, paths, heading, speed, radius, br, horizon = 0.95) {
  let minClear = Infinity;
  let hitT = Infinity;
  const cos = heading == null ? 0 : Math.cos(heading);
  const sin = heading == null ? 0 : Math.sin(heading);
  for (const pts of paths) {
    for (const p of pts) {
      if (p.t > horizon) break;
      const mx = me.x + cos * speed * p.t;
      const my = me.y + sin * speed * p.t;
      const clear = Math.hypot(mx - p.x, my - p.y) - radius - br;
      if (clear < minClear) minClear = clear;
      if (clear < 2 && p.t < hitT) hitT = p.t;
    }
  }
  return { minClear, hitT };
}

// 轨迹级闪避：按真实车体转向/油门/撞墙推出来袭弹道下的最小净空
function rolloutMove(me, turnCmd, throttleCmd, obs, horizon, paths, br, turnMax) {
  let x = me.x, y = me.y, angle = me.angle;
  const dt = 1 / 30;
  const n = Math.ceil(horizon / dt);
  const speed = me.speed ?? (obs.rules?.tank?.speed ?? 145);
  const rev = obs.rules?.tank?.reverseFactor ?? 0.65;
  const radius = me.radius ?? 16;
  let minClear = Infinity, hitT = Infinity, wall = 0;
  for (let i = 1; i <= n; i++) {
    const t = i * dt;
    angle = norm(angle + turnCmd * turnMax * dt);
    const v = throttleCmd >= 0 ? throttleCmd * speed : throttleCmd * speed * rev;
    x += Math.cos(angle) * v * dt; y += Math.sin(angle) * v * dt;
    const bx = x, by = y;
    for (let pass = 0; pass < 2; pass++) {
      for (const w of obs.walls) {
        const q = nearestOnSegment(x, y, w.x1, w.y1, w.x2, w.y2);
        let dx = x - q.x, dy = y - q.y;
        let d = Math.hypot(dx, dy);
        const minDist = radius + w.t / 2;
        if (d >= minDist) continue;
        if (d > 1e-9) { dx /= d; dy /= d; }
        else {
          const ex = w.x2 - w.x1, ey = w.y2 - w.y1, el = Math.hypot(ex, ey) || 1;
          dx = -ey / el; dy = ex / el;
        }
        x = q.x + dx * minDist; y = q.y + dy * minDist;
      }
    }
    x = clamp(x, radius, obs.arena.width - radius); y = clamp(y, radius, obs.arena.height - radius);
    wall += Math.hypot(x - bx, y - by);
    const idx = Math.round(t * 120) - 1;
    if (idx < 0) continue;
    for (const pts of paths) {
      if (idx >= pts.length) continue;
      const b = pts[idx];
      const c = Math.hypot(x - b.x, y - b.y) - radius - br;
      if (c < minClear) minClear = c;
      if (c < 0 && hitT === Infinity) hitT = t;
    }
  }
  return { minClear, hitT, wall };
}

function ballisticPath(obs, x, y, vx, vy, bouncesLeft, traveled0, range, horizon, br) {
  const dt = 1 / 120;
  const pts = [];
  let traveled = traveled0;
  const speed = Math.hypot(vx, vy) || 1;
  const steps = Math.ceil(horizon / dt);
  for (let i = 0; i < steps; i++) {
    x += vx * dt; y += vy * dt; traveled += speed * dt;
    if (traveled >= range) break;
    let dead = false, edge = false;
    if (x < br) { x = br; vx = Math.abs(vx); edge = true; }
    else if (x > obs.arena.width - br) { x = obs.arena.width - br; vx = -Math.abs(vx); edge = true; }
    if (y < br) { y = br; vy = Math.abs(vy); edge = true; }
    else if (y > obs.arena.height - br) { y = obs.arena.height - br; vy = -Math.abs(vy); edge = true; }
    if (edge) { if (bouncesLeft > 0) bouncesLeft--; else break; }
    for (const w of obs.walls) {
      const q = nearestOnSegment(x, y, w.x1, w.y1, w.x2, w.y2);
      let dx = x - q.x, dy = y - q.y;
      let d = Math.hypot(dx, dy);
      const minD = br + w.t / 2;
      if (d > minD) continue;
      if (d < 1e-9) {
        const ex = w.x2 - w.x1, ey = w.y2 - w.y1, el = Math.hypot(ex, ey) || 1;
        dx = -ey / el; dy = ex / el; d = 1;
      }
      const nx = dx / d, ny = dy / d;
      if (bouncesLeft > 0) {
        x = q.x + nx * (minD + 0.05); y = q.y + ny * (minD + 0.05);
        const dot = vx * nx + vy * ny; vx -= 2 * dot * nx; vy -= 2 * dot * ny;
        bouncesLeft--;
      } else dead = true;
      break;
    }
    if (dead) break;
    pts.push({ t: (i + 1) * dt, x, y });
  }
  return pts;
}

// 预测“敌方下一发”：己方按当前速度走时，敌方炮塔已对准提前量且冷却就绪 → 生成幽灵弹道
function ghostPaths(obs, me, bulletSpeed, horizon, mem) {
  const out = [];
  const cooldown = obs.rules?.tank?.fireCooldown ?? 0.55;
  const maxB = obs.rules?.bullet?.bounces ?? 3;
  const range = obs.rules?.bullet?.range ?? 1600;
  const br = obs.rules?.bullet?.radius ?? 4.5;
  for (const e of obs.enemies) {
    if (!e.alive) continue;
    const d = Math.hypot(me.x - e.x, me.y - e.y);
    if (d > 700) continue;
    const last = mem.lastShotAt?.[e.id];
    if (last != null && obs.time < last + cooldown - 0.04) continue;
    const toMe = Math.atan2(me.y - e.y, me.x - e.x);
    const lead = leadAngle(e, me, bulletSpeed);
    const aim = e.turretWorld;
    if (Math.min(Math.abs(diff(aim, toMe)), Math.abs(diff(aim, lead))) > 0.5) continue;
    if (!hasLOS(obs.walls, e.x, e.y, me.x, me.y, 4)) continue;
    const mx = e.x + Math.cos(aim) * ((e.radius ?? 16) + 6);
    const my = e.y + Math.sin(aim) * ((e.radius ?? 16) + 6);
    const pts = ballisticPath(obs, mx, my, Math.cos(aim) * bulletSpeed, Math.sin(aim) * bulletSpeed, maxB, 0, range, horizon, br);
    if (pts.length) out.push(pts);
  }
  return out;
}

// 仅检查除 skipWall 外的墙体遮挡（反弹点就在 skipWall 表面，必须忽略它自身）
function losExcept(walls, x1, y1, x2, y2, pad, skipWall) {
  const line = { x1, y1, x2, y2 };
  for (const w of walls) {
    if (w === skipWall) continue;
    if (segmentDistance(line, w) <= w.t / 2 + pad) return false;
  }
  return true;
}

// 对给定墙面和目标点求一次反射落点；返回路径长度/反弹点/预计飞行时间
function solveBank(w, M, Tx, Ty, br, walls, range) {
  const ex = w.x2 - w.x1, ey = w.y2 - w.y1;
  const L = Math.hypot(ex, ey);
  const face = w.t / 2 + br + 0.2;
  if (L < 2 * face + 4) return null;
  const ux = ex / L, uy = ey / L;
  const nx = -uy, ny = ux;
  const sideM = (M.x - w.x1) * nx + (M.y - w.y1) * ny;
  if (Math.abs(sideM) < face + 2) return null;
  const sgn = sideM > 0 ? 1 : -1;
  const px = w.x1 + nx * face * sgn, py = w.y1 + ny * face * sgn;
  const mx = M.x - 2 * ((M.x - px) * nx + (M.y - py) * ny) * nx;
  const my = M.y - 2 * ((M.x - px) * nx + (M.y - py) * ny) * ny;
  const denom = (Tx - mx) * nx + (Ty - my) * ny;
  if (Math.abs(denom) < 1e-6) return null;
  const a = ((px - mx) * nx + (py - my) * ny) / denom;
  if (a <= 0.02 || a >= 1.2) return null;
  const wx = mx + (Tx - mx) * a, wy = my + (Ty - my) * a;
  const u = ((wx - w.x1) * ux + (wy - w.y1) * uy) / L;
  const endPad = Math.max(face / L, 0.08);
  if (u < endPad || u > 1 - endPad) return null;
  const d1 = Math.hypot(wx - M.x, wy - M.y), d2 = Math.hypot(Tx - wx, Ty - wy);
  if (d1 < 20 || d2 < 20) return null;
  const total = d1 + d2;
  if (total > range * 0.72) return null;
  if (!losExcept(walls, M.x, M.y, wx, wy, br + 0.6, w)) return null;
  if (!losExcept(walls, wx, wy, Tx, Ty, br + 0.6, w)) return null;
  return { wx, wy, total, t: total / Math.max(20, 1) };
}

function findBankShot(obs, me, target, bulletSpeed, br) {
  const walls = obs.walls, range = obs.rules?.bullet?.range ?? 1600;
  let best = null, prevFlight = 0;
  for (let pass = 0; pass < 2; pass++) {
    best = null;
    const tgt = pass === 0 ? { x: target.x, y: target.y } : {
      x: clamp(target.x + (target.vx ?? 0) * prevFlight, 20, obs.arena.width - 20),
      y: clamp(target.y + (target.vy ?? 0) * prevFlight, 20, obs.arena.height - 20),
    };
    for (const w of walls) {
      const cand = solveBank(w, me, tgt.x, tgt.y, br, obs.walls, range);
      if (!cand) continue;
      cand.flight = cand.total / Math.max(20, bulletSpeed);
      if (cand.flight > 2.4) continue;
      if (!best || cand.total < best.total) best = cand;
    }
    if (best) prevFlight = best.flight;
  }
  if (!best) return null;
  return { aimAngle: Math.atan2(best.wy - me.y, best.wx - me.x), wx: best.wx, wy: best.wy, total: best.total, flight: best.flight };
}

// 慢弹迭代拦截：按目标当前速度预测，遇墙截停在墙前（目标不会穿墙），迭代求飞行时间与落点
function interceptAim(me, target, bulletSpeed, walls, arena) {
  const tv = Math.hypot(target.vx ?? 0, target.vy ?? 0);
  let t = Math.max(0.05, Math.hypot(target.x - me.x, target.y - me.y) / Math.max(20, bulletSpeed));
  let px = target.x, py = target.y;
  for (let i = 0; i < 3; i++) {
    t = Math.min(2.6, t);
    if (tv > 5) {
      const dir = Math.atan2(target.vy, target.vx);
      const clear = rayDist(walls, arena, target.x, target.y, dir, tv * t + 40, target.radius ?? 16);
      const move = Math.min(tv * t, Math.max(0, clear - 2));
      px = target.x + Math.cos(dir) * move;
      py = target.y + Math.sin(dir) * move;
    } else {
      px = target.x; py = target.y;
    }
    const d2 = Math.hypot(px - me.x, py - me.y);
    t = Math.min(2.6, Math.max(0.05, d2 / Math.max(20, bulletSpeed)));
    if (d2 > (obsArenaMax(walls, arena))) break;
  }
  return Math.atan2(py - me.y, px - me.x);
}

function obsArenaMax(walls, arena) {
  return Math.hypot(arena.width, arena.height);
}

function pathPos(x0, y0, h0, v, omega, t) {
  const tb = Math.min(t, 0.35), tr = Math.max(0, t - tb);
  const h1 = h0 + omega * tb;
  let x, y;
  if (Math.abs(omega) < 1e-3) { x = x0 + Math.cos(h0) * v * tb; y = y0 + Math.sin(h0) * v * tb; }
  else { x = x0 + (v / omega) * (Math.sin(h1) - Math.sin(h0)); y = y0 + (v / omega) * (Math.cos(h0) - Math.cos(h1)); }
  x += Math.cos(h1) * v * tr; y += Math.sin(h1) * v * tr;
  return { x, y, h: h1 };
}
function arcPredict(me, tgt, bulletSpeed, walls, arena, omega, maxT) {
  const tv = Math.hypot(tgt.vx ?? 0, tgt.vy ?? 0);
  if (tv < 5) return { x: tgt.x, y: tgt.y, t: Math.hypot(tgt.x - me.x, tgt.y - me.y) / Math.max(60, bulletSpeed) };
  const h0 = Math.atan2(tgt.vy, tgt.vx);
  let t = Math.min(maxT, Math.hypot(tgt.x - me.x, tgt.y - me.y) / Math.max(60, bulletSpeed));
  let p = { x: tgt.x, y: tgt.y };
  for (let it = 0; it < 4; it++) {
    p = pathPos(tgt.x, tgt.y, h0, tv, omega, t);
    if (!hasLOS(walls, me.x, me.y, p.x, p.y, 4)) {
      let lo = 0, hi = t;
      for (let k = 0; k < 8; k++) {
        const mid = (lo + hi) / 2;
        const q = pathPos(tgt.x, tgt.y, h0, tv, omega, mid);
        if (hasLOS(walls, me.x, me.y, q.x, q.y, 4)) lo = mid; else hi = mid;
      }
      t = lo;
    }
    p = pathPos(tgt.x, tgt.y, h0, tv, omega, t);
    p.x = clamp(p.x, 20, arena.width - 20); p.y = clamp(p.y, 20, arena.height - 20);
    const nt = Math.min(maxT, Math.hypot(p.x - me.x, p.y - me.y) / Math.max(60, bulletSpeed));
    if (Math.abs(nt - t) < 0.01) { t = nt; break; }
    t = nt;
  }
  p = pathPos(tgt.x, tgt.y, h0, tv, omega, t);
  p.x = clamp(p.x, 20, arena.width - 20); p.y = clamp(p.y, 20, arena.height - 20);
  return { x: p.x, y: p.y, t };
}
function clearanceAt(obs, x, y, radius) {
  let gap = Math.min(x - radius, obs.arena.width - radius - x, y - radius, obs.arena.height - radius - y);
  for (const w of obs.walls) {
    const d = distPointSegment(x, y, w) - w.t / 2 - radius;
    if (d < gap) gap = d;
  }
  return gap;
}

// Direction 1: all-enemy short-horizon rolling planner.
function planMove(obs, me, enemies, target, bulletSpeed, speed, radius, turnMax, mem) {
  const rev = obs.rules?.tank?.reverseFactor ?? 0.65;
  const buffer = 50 + bulletSpeed * (0.5 / turnMax + 20 / Math.max(40, speed));
  const band = buffer * (enemies.length > 1 ? 1.05 : 0.78);
  const horizon = Math.min(0.7, Math.max(0.45, 0.5 * 2.3 / turnMax));
  const steps = 8;
  const dt = horizon / steps;
  const lastT = mem.planTurn ?? 0, lastTh = mem.planThrottle ?? 1;
  let best = null, bestCost = Infinity;
  for (const th of [1, -1]) {
    for (const tc of [-1, -0.55, 0, 0.55, 1]) {
      let x = me.x, y = me.y, ang = me.angle;
      let cost = th < 0 ? 3 : 0;
      cost += Math.abs(tc - lastT) * 6 + Math.abs(th - lastTh) * 4;
      for (let i = 1; i <= steps; i++) {
        ang = norm(ang + tc * turnMax * dt);
        const v = th * speed * (th < 0 ? rev : 1);
        x += Math.cos(ang) * v * dt; y += Math.sin(ang) * v * dt;
        for (let pass = 0; pass < 2; pass++) {
          for (const w of obs.walls) {
            const q = nearestOnSegment(x, y, w.x1, w.y1, w.x2, w.y2);
            let dx = x - q.x, dy = y - q.y, dd = Math.hypot(dx, dy), minD = radius + w.t / 2;
            if (dd >= minD) continue;
            if (dd > 1e-9) { dx /= dd; dy /= dd; } else { const ex = w.x2 - w.x1, ey = w.y2 - w.y1, el = Math.hypot(ex, ey) || 1; dx = -ey / el; dy = ex / el; }
            x = q.x + dx * minD; y = q.y + dy * minD;
          }
        }
        x = clamp(x, radius, obs.arena.width - radius); y = clamp(y, radius, obs.arena.height - radius);
        const gap = clearanceAt(obs, x, y, radius);
        if (gap < 0) cost += 200 + (-gap) * 8;
        else if (gap < 24) cost += (24 - gap) * 1.2;
        for (const e of enemies) {
          const ex = e.x - x, ey = e.y - y; const dd = Math.hypot(ex, ey) || 1;
          if (dd < buffer * 2) {
            const cosT = (Math.cos(ang) * ex + Math.sin(ang) * ey) / dd;
            const wgt = Math.min(1.6, Math.max(0.25, 1.7 - dd / (buffer * 2)));
            cost += cosT * cosT * 10 * wgt;
            const want = buffer * 0.62;
            if (dd < want) cost += (want - dd) * 0.9 * wgt;
          }
        }
      }
      const gap = clearanceAt(obs, x, y, radius);
      if (gap < 48) cost += (48 - gap) * 1.5;
      const td = Math.hypot(target.x - x, target.y - y);
      const lo = band * 0.72, hi = band * 1.32;
      if (td < lo) cost += (lo - td) * 1.6; else if (td > hi) cost += (td - hi) * 1.0;
      let expo = 0;
      for (const e of enemies) {
        const ex = x - e.x, ey = y - e.y; const dd = Math.hypot(ex, ey) || 1;
        if (dd > buffer * 1.7) continue;
        if (!hasLOS(obs.walls, e.x, e.y, x, y, 4)) continue;
        const angTo = Math.atan2(ey, ex);
        if (Math.abs(diff(e.turretWorld, angTo)) < 0.65) expo++;
      }
      if (expo > 0) cost += expo * 14;
      if (expo > 1) cost += (expo - 1) * 85;
      cost += rngNext(mem) * 0.5;
      if (cost < bestCost) { bestCost = cost; best = { throttle: th, turn: tc, x, y, cost }; }
    }
  }
  return best;
}

export function think(obs, mem) {
  const me = obs.me;
  if (!me.alive) return idle();
  const enemies = obs.enemies.filter((e) => e.alive);
  if (!enemies.length) return idle();

  if (mem.lastRound !== obs.round) {
    mem.lastRound = obs.round;
    mem.seen = new Set(); mem.lastShotAt = {};
    mem.rng = (((obs.mapSeed ?? 0) * 2654435761) ^ ((obs.round ?? 1) * 40503) ^ 0x9e3779b9) >>> 0;
  }
  for (const b of obs.bullets) {
    if (!mem.seen.has(b.id)) {
      mem.seen.add(b.id);
      if (b.owner !== me.id) { mem.lastShotAt = mem.lastShotAt || {}; mem.lastShotAt[b.owner] = obs.time; }
    }
  }

  const bulletSpeed = obs.rules?.bullet?.speed ?? 480;
  const hitDmg = obs.rules?.bullet?.damage ?? 100;
  const maxHp = obs.rules?.tank?.maxHp ?? 100;
  const multiHit = hitDmg < maxHp;
  const turnMax = Math.max(0.8, obs.rules?.tank?.turnSpeed ?? 3.2);
  const turretMax = Math.max(0.8, obs.rules?.tank?.turretSpeed ?? 4.6);
  const K_TURN = 9.5;

  // 记录敌方速度突变（急停/倒车/变向）的衰减记忆，用于选择提前量强度
  const track = mem.track || (mem.track = {});
  for (const e of enemies) {
    const prev = track[e.id];
    const fresh = !prev || prev.round !== obs.round;
    const jumpRaw = fresh ? 0 : Math.hypot((e.vx ?? 0) - (prev.vx ?? 0), (e.vy ?? 0) - (prev.vy ?? 0));
    const sp = Math.hypot(e.vx ?? 0, e.vy ?? 0);
    const head = sp > 5 ? Math.atan2(e.vy, e.vx) : (prev ? prev.head ?? 0 : 0);
    let omega = 0;
    if (!fresh && prev.head != null && sp > 5) {
      const raw = diff(prev.head, head) / Math.max(1e-3, obs.dt);
      omega = clamp((prev.omega ?? 0) * 0.85 + raw * 0.15, -turnMax, turnMax);
    }
    track[e.id] = { round: obs.round, vx: e.vx ?? 0, vy: e.vy ?? 0, jump: fresh ? 0 : Math.max(jumpRaw, (prev.jump ?? 0) * 0.88), head, omega };
  }

  let target = null;
  let best = Infinity;
  for (const e of enemies) {
    const d0 = dist(me, e);
    const los0 = hasLOS(obs.walls, me.x, me.y, e.x, e.y, 4);
    const aimAtMe = Math.abs(diff(e.turretWorld, Math.atan2(me.y - e.y, me.x - e.x))) < 0.3;
    const turnTo = Math.abs(diff(turretWorld(me), Math.atan2(e.y - me.y, e.x - me.x))) / turretMax;
    const cds = multiHit ? Math.ceil(e.hp / Math.max(1, hitDmg)) : 1;
    const ttk = d0 / Math.max(60, bulletSpeed) + turnTo + (cds - 1) * (obs.rules?.tank?.fireCooldown ?? 0.55) + (los0 ? 0 : 0.6);
    const score = ttk * 220 + (multiHit ? e.hp * 0.4 : 0) - (enemies.length > 1 && e.id === mem.lastEnemyId ? 40 : 0) + (enemies.length > 1 && aimAtMe ? 0 : 0);
    if (score < best) { best = score; target = e; }
  }
  if (target && target.id !== mem.lastEnemyId) {
    mem.lastEnemyId = target.id;
    mem.flip = target.x >= me.x ? 1 : -1;
  }
  const d = dist(me, target);
  const los = hasLOS(obs.walls, me.x, me.y, target.x, target.y, 4);
  const toTarget = Math.atan2(target.y - me.y, target.x - me.x);
  const mapScale = Math.min(1.22, Math.max(1, Math.sqrt((obs.arena.width * obs.arena.height) / (1100 * 700))));
  const closeMax = bulletSpeed < 440 ? 205 * mapScale : 220;
  const backoff = bulletSpeed < 440 ? 150 * mapScale : 140;

  // ---- Direction 1: all-enemy rolling planner (replan every 5 ticks) ----
  const speed = me.speed ?? (obs.rules?.tank?.speed ?? 175);
  const radius = me.radius ?? 16;
  if (!(mem.planUntil > obs.time)) {
    const plan = planMove(obs, me, enemies, target, bulletSpeed, speed, radius, turnMax, mem);
    mem.planTurn = plan ? plan.turn : 0;
    mem.planThrottle = plan ? plan.throttle : 1;
    mem.planUntil = obs.time + 5 / 60;
  }
  let throttle = mem.planThrottle ?? 1;
  let turn = mem.planTurn ?? 0;

  // 来袭子弹（含反弹）：用真实车体动力学 rollout 在 0.9~1.3s 内挑选净空最大的动作
  const dangerHorizon = Math.min(2.0, Math.max(0.6, 0.4 + 300 / Math.max(60, bulletSpeed)));
  const { paths, br } = predictBullets(obs, me, dangerHorizon);
  const rollHorizon = Math.min(2.0, Math.max(0.45, 0.35 + 300 / Math.max(60, bulletSpeed)));
  const ghosts = ghostPaths(obs, me, bulletSpeed, rollHorizon, mem);
  const allPaths = ghosts.length ? paths.concat(ghosts) : paths;
  let threat = false;
  if (allPaths.length) {
    const navRes = rolloutMove(me, turn, throttle, obs, rollHorizon, allPaths, br, turnMax);
    if (navRes.hitT < Infinity || navRes.minClear < 24) {
      threat = true;
      const fresh = !(mem.evAt != null && obs.time - mem.evAt <= 0.12);
      const navTurn = fresh ? turn : mem.evT, navThrottle = fresh ? throttle : mem.evTh;
      let bestS = -Infinity, bestT = navTurn, bestTh = navThrottle;
      for (const tc of [-1, -0.6, -0.3, 0, 0.3, 0.6, 1]) {
        for (const th of [1, 0.4, -1, 0]) {
          const r = rolloutMove(me, tc, th, obs, rollHorizon, allPaths, br, turnMax);
          const navCost = Math.abs(tc - navTurn) * 2.6 + Math.abs(th - navThrottle) * 2;
          let s;
          if (r.hitT === Infinity) s = 100 + Math.min(r.minClear, 30) * 2 - r.wall * 1.5 - navCost;
          else s = -1000 + r.hitT * 400 + Math.min(r.minClear, 0) * 5 - r.wall * 1.5 - navCost;
          if (s > bestS) { bestS = s; bestT = tc; bestTh = th; }
        }
      }
      turn = clamp(bestT); throttle = clamp(bestTh);
      mem.evT = bestT; mem.evTh = bestTh; mem.evAt = obs.time;
    }
  }
  if (!threat) mem.evAt = -1;

  if (!threat && bulletSpeed >= 250 && los && d < 280) {
    const eL = mem.lastShotAt?.[target.id];
    const eCd = obs.rules?.tank?.fireCooldown ?? 0.55;
    const untilReady = eL == null ? 0 : eL + eCd - obs.time;
    if (untilReady > 0.02 && untilReady < 0.15) { throttle = -1; turn = -turn; }
  }
  if (!threat && bulletSpeed < 250) { throttle = 0; turn = 0; }

  // 贴墙/卡住处理
  if (!threat) {
    const probe = rayDist(obs.walls, obs.arena, me.x, me.y, me.angle, 50);
    if (probe < 50) {
      const left = rayDist(obs.walls, obs.arena, me.x, me.y, me.angle - 0.9, 90);
      const right = rayDist(obs.walls, obs.arena, me.x, me.y, me.angle + 0.9, 90);
      turn = left >= right ? -1 : 1;
      throttle = Math.max(left, right) < 30 ? -0.7 : 0.5;
      mem.flip *= -1;
    }
  }
  const moved = Math.hypot(me.x - mem.lastX, me.y - mem.lastY);
  mem.lastX = me.x; mem.lastY = me.y;
  if (mem.reverse > 0) {
    mem.reverse -= obs.dt;
    throttle = -0.8;
    turn = mem.flip;
  } else if (moved < 0.25 && throttle > 0.3) {
    mem.stuck += obs.dt;
    if (mem.stuck > 0.45) { mem.stuck = 0; mem.reverse = 0.45; mem.flip *= -1; }
  } else mem.stuck = 0;

  // 瞄准与开火：有直射视线可打时也可穿插墙面一次反射的反弹球；无直射时只能反弹球
  const bulletRadius = obs.rules?.bullet?.radius ?? 4.5;
  const bulletRange = obs.rules?.bullet?.range ?? 1600;
  const tjump = track[target.id]?.jump ?? 0;
  const tOmega = track[target.id]?.omega ?? 0;
  const leadGain = bulletSpeed < 250 ? 0.85 : bulletSpeed < 440 ? 0.0 : (tjump > 45 ? 0.18 : (d < 260 ? 0.5 : d < 480 ? 0.35 : 0.2));
  const pp = arcPredict(me, target, bulletSpeed, obs.walls, obs.arena, tOmega, 2.2);
  const predAng = Math.atan2(pp.y - me.y, pp.x - me.x);
  const directAim = bulletSpeed < 440
    ? norm(toTarget + diff(toTarget, leadAngle(me, target, bulletSpeed)) * leadGain)
    : norm(toTarget + diff(toTarget, predAng) * leadGain);
  const aimDist = Math.max(0, Math.hypot(pp.x - me.x, pp.y - me.y) - 18);
  const aimClearDirect = los && hasLOS(obs.walls, me.x, me.y, me.x + Math.cos(directAim) * aimDist, me.y + Math.sin(directAim) * aimDist, 4);
  const directOk = los && aimClearDirect;
  const bank = findBankShot(obs, me, target, bulletSpeed, bulletRadius);
  const bankOk = !!bank && bank.total <= bulletRange * 0.95;
  const useBank = !directOk && bankOk;
  const useDirect = directOk;
  const aim = useDirect ? directAim : (useBank ? bank.aimAngle : toTarget);
  const aimErr = diff(turretWorld(me), aim);
  const dtFrame = obs.dt || 1 / 60;
  const bodyTurnNow = turn * turnMax * dtFrame;
  const turretStep = turretMax * dtFrame;
  const turretCmd = clamp((aimErr - bodyTurnNow) / turretStep);
  const postErr = aimErr - bodyTurnNow - turretCmd * turretStep;
  const canShoot = useBank || useDirect;
  let fire = false;
  if (bulletSpeed >= 440) {
    const pathLen = useBank ? bank.total : Math.max(40, d);
    const miss = Math.abs(postErr) * pathLen;
    const flightT = pathLen / Math.max(60, bulletSpeed);
    const lat = Math.hypot(target.vx ?? 0, target.vy ?? 0) * flightT;
    const longOk = flightT <= 1.5 || lat < 64 || obs.timeLeft < 8;
    const rangeOk = pathLen <= bulletRange * 0.95;
    fire = canShoot && rangeOk && longOk && miss < (useBank ? 6.5 : 9) && me.cooldown <= dtFrame + 1e-6;
  } else {
    let errLimit = 0.4;
    if (useBank) errLimit *= 0.7;
    const maxFireDist = bulletSpeed < 250 ? 790 * mapScale : 460 * mapScale;
    fire = canShoot && Math.abs(postErr) < errLimit && (useBank ? bank.total <= maxFireDist * 1.2 : d < maxFireDist) && me.cooldown <= dtFrame + 1e-6;
  }
  return {
    throttle: clamp(throttle),
    turn: clamp(turn),
    turret: turretCmd,
    fire,
  };
}
