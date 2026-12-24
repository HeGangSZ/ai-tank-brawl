import { clamp, diff, dist, leadAngle, hasLOS, turretWorld, rayDist, wallAvoid, norm, nearestOnSegment, segmentDistance } from "../lib/kit.mjs";

export const meta = {
  name: "DeepSeek · v56",
  color: "#3b82f6",
  author: "DeepSeek",
  description: "在 v55 基础上：闪避触发裕量 16→24px；敌方冷却将尽（0.15s 内）倒车+反向转向破坏其提前量；提前量按敌方速度突变自适应（突变 0.28s 内 0.35，平稳时 0.95）。",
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
    track[e.id] = { round: obs.round, vx: e.vx ?? 0, vy: e.vy ?? 0, jump: fresh ? 0 : Math.max(jumpRaw, (prev.jump ?? 0) * 0.88) };
  }

  let target = null;
  let best = Infinity;
  for (const e of enemies) {
    const d0 = dist(me, e);
    const los0 = hasLOS(obs.walls, me.x, me.y, e.x, e.y, 4);
    const aimAtMe = Math.abs(diff(e.turretWorld, Math.atan2(me.y - e.y, me.x - e.x))) < 0.3;
    const score = d0 + (los0 ? 0 : 320) + e.hp * (multiHit ? 3.0 : 1.2) - (enemies.length > 1 && e.id === mem.lastEnemyId ? 77 : 0) + (enemies.length > 1 && aimAtMe ? 80 : 0);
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

  let heading;
  let throttle = 1;
  if (!los) {
    let picked = null;
    for (const off of [0.3, -0.3, 0.6, -0.6, 0.9, -0.9, 1.2, -1.2, 1.5, -1.5, 1.8, -1.8, 2.2, -2.2]) {
      const h = norm(toTarget + off);
      if (rayDist(obs.walls, obs.arena, me.x, me.y, h, 160) >= 95) { picked = h; break; }
    }
    heading = picked ?? wallAvoid(obs.walls, obs.arena, me, toTarget, 160).heading;
  } else {
    if (d < backoff) heading = toTarget + Math.PI + mem.flip * 0.5;
    else if (d > closeMax) heading = toTarget + mem.flip * 0.45;
    else heading = toTarget + mem.flip * 1.45;
  }

  if (obs.time >= mem.strafeAt) {
    mem.strafeAt = obs.time + 1.0 + rngNext(mem) * 0.5;
    if (los) mem.flip = rngNext(mem) < 0.5 ? 1 : -1;
    else mem.flip = -mem.flip;
  }
  heading = wallAvoid(obs.walls, obs.arena, me, heading, 160).heading;
  let turn = clamp(diff(me.angle, heading) * K_TURN / turnMax);

  // 来袭子弹（含反弹）：用真实车体动力学 rollout 在 0.9~1.3s 内挑选净空最大的动作
  const speed = me.speed ?? (obs.rules?.tank?.speed ?? 175);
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
  if (!threat && (bulletSpeed < 250 || (enemies.length > 1 && (d <= 181 || !los)))) { throttle = 0; turn = 0; }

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
  const tjump = track[target.id]?.jump ?? 0;
  const leadGain = bulletSpeed < 250 ? 0.85 : bulletSpeed < 440 ? 0.0 : (tjump > 45 ? 0.35 : 0.95);
  const directAim = norm(toTarget + diff(toTarget, leadAngle(me, target, bulletSpeed)) * leadGain);
  const aimClearDirect = los && hasLOS(obs.walls, me.x, me.y, me.x + Math.cos(directAim) * Math.max(0, d - 18), me.y + Math.sin(directAim) * Math.max(0, d - 18), 4);
  const directOk = los && aimClearDirect;
  const bank = findBankShot(obs, me, target, bulletSpeed, bulletRadius);
  const bankOk = !!bank;
  const useBank = !directOk && bankOk;
  const useDirect = directOk;
  const aim = useDirect ? directAim : (useBank ? bank.aimAngle : toTarget);
  const aimErr = diff(turretWorld(me), aim);
  const dtFrame = obs.dt || 1 / 60;
  const bodyTurnNow = turn * turnMax * dtFrame;
  const turretStep = turretMax * dtFrame;
  const turretCmd = clamp((aimErr - bodyTurnNow) / turretStep);
  const postErr = aimErr - bodyTurnNow - turretCmd * turretStep;
  let errLimit = 0.4;
  if (useBank) errLimit *= 0.7; // 反弹球路径更长，要求更精准
  const maxFireDist = bulletSpeed < 250 ? 790 * mapScale : bulletSpeed < 440 ? 460 * mapScale : 502;
  const canShoot = useBank || useDirect;
  const fire = canShoot && Math.abs(postErr) < errLimit && (useBank ? bank.total <= maxFireDist * 1.2 : d < maxFireDist) && me.cooldown <= dtFrame + 1e-6;

  return {
    throttle: clamp(throttle),
    turn: clamp(turn),
    turret: turretCmd,
    fire,
  };
}
