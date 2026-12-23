import { clamp, diff, dist, leadAngle, hasLOS, turretWorld, rayDist, wallAvoid, norm, nearestOnSegment } from "../lib/kit.mjs";

export const meta = {
  name: "DeepSeek · v20",
  color: "#3b82f6",
  author: "DeepSeek",
  description: "无差拍炮塔与冷却精准开火；0.85 提前量；按场地尺寸放大交战/开火距离适配 1400×900 大地图，恢复 1~1.5s 变向；反弹弹道预警 2s 级，集火残血。",
};

export function init() {
  return { lastX: 0, lastY: 0, stuck: 0, reverse: 0, flip: 1, lastEnemyId: null, strafeAt: 0 };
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
  const closeMax = (bulletSpeed < 440 ? 205 : 265) * mapScale;
  const backoff = (bulletSpeed < 440 ? 150 : 180) * mapScale;

  let heading;
  let throttle = 1;
  if (!los) {
    let picked = null;
    for (const off of [0.35, -0.35, 0.7, -0.7, 1.1, -1.1, 1.5, -1.5, 2.0, -2.0]) {
      const h = norm(toTarget + off);
      if (rayDist(obs.walls, obs.arena, me.x, me.y, h, 95) >= 72) { picked = h; break; }
    }
    heading = picked ?? wallAvoid(obs.walls, obs.arena, me, toTarget, 100).heading;
  } else if (d < backoff) {
    heading = toTarget + Math.PI + mem.flip * 0.5;
  } else if (d > closeMax) {
    heading = toTarget + mem.flip * 0.45;
  } else {
    heading = toTarget + mem.flip * 1.45;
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

  // 瞄准与开火：宿主先转车体/炮塔再开火，用无差拍反推炮塔指令让开火瞬间炮口对准预判角
  const aim = los ? norm(toTarget + diff(toTarget, leadAngle(me, target, bulletSpeed)) * 0.85) : toTarget;
  const aimErr = diff(turretWorld(me), aim);
  const aimClear = hasLOS(obs.walls, me.x, me.y, me.x + Math.cos(aim) * Math.max(0, d - 18), me.y + Math.sin(aim) * Math.max(0, d - 18), 4);
  const dtFrame = obs.dt || 1 / 60;
  const bodyTurnNow = turn * turnMax * dtFrame;
  const turretStep = turretMax * dtFrame;
  const turretCmd = clamp((aimErr - bodyTurnNow) / turretStep);
  const postErr = aimErr - bodyTurnNow - turretCmd * turretStep;
  const errLimit = d < 160 ? 0.05 : d < 300 ? 0.032 : d < 450 ? 0.022 : 0.016;
  const maxFireDist = (bulletSpeed < 440 ? 460 : 820) * mapScale;
  const fire = los && aimClear && Math.abs(postErr) < errLimit && d < maxFireDist && me.cooldown <= dtFrame + 1e-6;

  return {
    throttle: clamp(throttle),
    turn: clamp(turn),
    turret: turretCmd,
    fire,
  };
}
