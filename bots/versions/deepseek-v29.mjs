import { clamp, diff, dist, leadAngle, hasLOS, turretWorld, rayDist, wallAvoid, norm, nearestOnSegment, segmentDistance } from "../lib/kit.mjs";

export const meta = {
  name: "DeepSeek · v29",
  color: "#3b82f6",
  author: "DeepSeek",
  description: "无差拍炮塔与冷却精准开火；拉近交战 + 反弹球；无视线超过 1.2s 时改用 16 方向净空+LOS 评分找射界，平时按偏角绕行；反弹弹道预警 2s 级。",
};

export function init() {
  return { lastX: 0, lastY: 0, stuck: 0, reverse: 0, flip: 1, lastEnemyId: null, strafeAt: 0, noLosAt: 0 };
}

const idle = () => ({ throttle: 0, turn: 0, turret: 0, fire: false });

// 预测敌弹未来轨迹：按引擎同样的边界/胶囊墙镜面反弹模拟，忽略自己的子弹
function predictBullets(obs, me, horizon = 0.95) {
  const dt = 1 / 60;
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

  const bulletSpeed = obs.rules?.bullet?.speed ?? 480;
  const hitDmg = obs.rules?.bullet?.damage ?? 100;
  const maxHp = obs.rules?.tank?.maxHp ?? 100;
  const multiHit = hitDmg < maxHp;
  const turnMax = Math.max(0.8, obs.rules?.tank?.turnSpeed ?? 3.2);
  const turretMax = Math.max(0.8, obs.rules?.tank?.turretSpeed ?? 4.6);
  const K_TURN = 9.5;

  let target = null;
  let best = Infinity;
  for (const e of enemies) {
    const d0 = dist(me, e);
    const los0 = hasLOS(obs.walls, me.x, me.y, e.x, e.y, 4);
    const score = d0 + (los0 ? 0 : 320) + e.hp * (multiHit ? 2.0 : 1.2);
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
    if (!mem.noLosAt) mem.noLosAt = obs.time;
    if (obs.time - mem.noLosAt > 1.2) {
      let bestH = me.angle, bestSc = -Infinity;
      for (let k = 0; k < 16; k++) {
        const h = norm((k / 16) * Math.PI * 2);
        const clear = rayDist(obs.walls, obs.arena, me.x, me.y, h, 110);
        const px = me.x + Math.cos(h) * Math.min(clear, 80), py = me.y + Math.sin(h) * Math.min(clear, 80);
        const aheadLos = hasLOS(obs.walls, px, py, target.x, target.y, 4);
        let sc = Math.min(clear, 90) * 0.8 + Math.cos(diff(h, toTarget)) * 26 + (aheadLos ? 58 : 0) - Math.abs(diff(h, me.angle)) * 2;
        if (clear < 36) sc -= (36 - clear) * 6;
        if (sc > bestSc) { bestSc = sc; bestH = h; }
      }
      heading = bestH;
    } else {
      let picked = null;
      for (const off of [0.3, -0.3, 0.6, -0.6, 0.9, -0.9, 1.2, -1.2, 1.5, -1.5, 1.8, -1.8, 2.2, -2.2]) {
        const h = norm(toTarget + off);
        if (rayDist(obs.walls, obs.arena, me.x, me.y, h, 105) >= 60) { picked = h; break; }
      }
      heading = picked ?? wallAvoid(obs.walls, obs.arena, me, toTarget, 105).heading;
    }
  } else {
    mem.noLosAt = 0;
    if (d < backoff) heading = toTarget + Math.PI + mem.flip * 0.5;
    else if (d > closeMax) heading = toTarget + mem.flip * 0.45;
    else heading = toTarget + mem.flip * 1.45;
  }

  if (obs.time >= mem.strafeAt) {
    mem.strafeAt = obs.time + 1.0 + Math.random() * 0.5;
    if (los) mem.flip = Math.random() < 0.5 ? 1 : -1;
    else mem.flip = -mem.flip;
  }
  heading = wallAvoid(obs.walls, obs.arena, me, heading, 95).heading;
  let turn = clamp(diff(me.angle, heading) * K_TURN / turnMax);

  // 来袭子弹（含反弹）：若按当前方向会中弹，则对 16 个方向打分选最安全走位
  const speed = me.speed ?? (obs.rules?.tank?.speed ?? 175);
  const dangerHorizon = Math.min(2.3, Math.max(1.0, 380 / Math.max(60, bulletSpeed)));
  const { paths, br } = predictBullets(obs, me, dangerHorizon);
  const pathDanger = paths.length ? pathSafety(me, paths, me.angle, speed, me.radius, br, dangerHorizon) : { minClear: Infinity, hitT: Infinity };
  const threat = pathDanger.hitT < dangerHorizon;
  if (threat) {
    let bestS = -Infinity;
    let bestH = me.angle;
    let bestMove = true;
    for (let k = -1; k < 16; k++) {
      const moving = k >= 0;
      const h = moving ? norm((k / 16) * Math.PI * 2) : me.angle;
      const safe = pathSafety(me, paths, moving ? h : null, speed, me.radius, br, dangerHorizon);
      const clearAhead = moving ? rayDist(obs.walls, obs.arena, me.x, me.y, h, 80) : 0;
      const x2 = me.x + (moving ? Math.cos(h) * speed * 0.3 : 0);
      const y2 = me.y + (moving ? Math.sin(h) * speed * 0.3 : 0);
      const border = Math.min(x2, obs.arena.width - x2, y2, obs.arena.height - y2);
      let s = Math.min(safe.minClear, 55) * 3.2;
      if (safe.minClear < 2) s -= 260;
      if (safe.hitT < 0.35) s -= (0.35 - safe.hitT) * 320;
      s += Math.min(clearAhead, 65) * 0.55;
      if (clearAhead < 34) s -= (34 - clearAhead) * 5;
      if (border < 40) s -= (40 - border) * 2.5;
      s += Math.cos(diff(h, heading)) * 3.5;
      s -= Math.abs(diff(me.angle, h)) * 1.6;
      if (!moving) s -= 4;
      if (s > bestS) { bestS = s; bestH = h; bestMove = moving; }
    }
    heading = bestH;
    if (!bestMove) {
      throttle = 0; turn = 0;
    } else if (Math.abs(diff(me.angle, heading)) > 2.2) {
      turn = clamp(diff(me.angle, heading + Math.PI) * K_TURN / turnMax);
      throttle = -0.95;
    } else {
      turn = clamp(diff(me.angle, heading) * (K_TURN + 0.8) / turnMax);
      throttle = 1;
    }
  }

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
  const directAim = norm(toTarget + diff(toTarget, leadAngle(me, target, bulletSpeed)) * 0.85);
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
  let errLimit = d < 160 ? 0.05 : d < 300 ? 0.032 : d < 450 ? 0.022 : 0.016;
  if (useBank) errLimit *= 0.7; // 反弹球路径更长，要求更精准
  const maxFireDist = bulletSpeed < 440 ? 460 * mapScale : 620;
  const canShoot = useBank || useDirect;
  const fire = canShoot && Math.abs(postErr) < errLimit && (useBank ? bank.total <= maxFireDist * 1.2 : d < maxFireDist) && me.cooldown <= dtFrame + 1e-6;

  return {
    throttle: clamp(throttle),
    turn: clamp(turn),
    turret: turretCmd,
    fire,
  };
}
