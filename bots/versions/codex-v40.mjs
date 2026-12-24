import { clamp, diff, dist, nearestOnSegment, hasLOS, rayDist, distPointSegment } from "../lib/kit.mjs";

export const meta = {
  name: "Codex · v40",
  color: "#e11d48",
  author: "Codex",
  description: "沿整段路线评估横切角度，避弹时兼顾下一发的闪避空间。",
};

export function init() {
  return {};
}

const bearing = (a, b) => Math.atan2(b.y - a.y, b.x - a.x);

// 按射线与胶囊的首个交点分段采样，保留反弹帧内的剩余路程。
function forecast(obs, b, horizon) {
  const { dt, arena, walls, rules: { bullet } } = obs;
  const r = bullet.radius, stride = bullet.speed * dt;
  const limit = Math.min(b.range - b.traveled, bullet.speed * horizon);
  const path = [];
  let { x, y, bouncesLeft } = b;
  let ux = b.vx / bullet.speed, uy = b.vy / bullet.speed;
  let start = 0, i = 1;
  while (start < limit) {
    const length = rayDist(walls, arena, x, y, Math.atan2(uy, ux), limit - start, r);
    const end = start + length;
    while (i * stride <= end) {
      const offset = i * stride - start;
      path[i++] = { x: x + ux * offset, y: y + uy * offset };
    }
    if (end >= limit - 1e-7 || bouncesLeft-- <= 0) break;
    x += ux * length;
    y += uy * length;
    const edgeX = Math.min(x, arena.width - x) <= r + 1e-6;
    const edgeY = Math.min(y, arena.height - y) <= r + 1e-6;
    if (edgeX) ux *= -1;
    if (edgeY) uy *= -1;
    if (!edgeX && !edgeY) {
      for (const w of walls) {
        const q = nearestOnSegment(x, y, w.x1, w.y1, w.x2, w.y2);
        const dx = x - q.x, dy = y - q.y, norm2 = dx * dx + dy * dy;
        if (norm2 > (r + w.t / 2 + 1e-6) ** 2 || !norm2) continue;
        const scale = 2 * (ux * dx + uy * dy) / norm2;
        ux -= scale * dx;
        uy -= scale * dy;
        break;
      }
    }
    // 略过刚离开的表面，避免再次命中同一交点。
    x += ux * 1e-5;
    y += uy * 1e-5;
    start = end + 1e-5;
  }
  return path;
}

// 候选车位贴墙时沿法线推出，保留切向滑动。
function slide(p, obs, walls) {
  const r = obs.rules.tank.radius;
  p.x = clamp(p.x, r, obs.arena.width - r);
  p.y = clamp(p.y, r, obs.arena.height - r);
  for (const w of walls) {
    const q = nearestOnSegment(p.x, p.y, w.x1, w.y1, w.x2, w.y2);
    const dx = p.x - q.x, dy = p.y - q.y, limit = r + w.t / 2;
    if (dx * dx + dy * dy >= limit * limit) continue;
    const scale = limit / (Math.hypot(dx, dy) || 1);
    p.x = q.x + dx * scale;
    p.y = q.y + dy * scale;
  }
  return p;
}

function evade(obs, drive, cruise) {
  const { me, walls, dt, rules: { tank, bullet } } = obs;
  let turn = cruise;
  let throttle = drive;
  // 比较直行、急转、刹车和倒车时与敌弹的最小间距。
  const horizon = clamp(0.25 + 0.65 / tank.turnSpeed + tank.radius / tank.speed, 0.55, 1.05);
  const threats = obs.bullets
    .filter(b => b.owner !== me.id && dist(me, b) < (bullet.speed + tank.speed) * horizon + 30)
    .map(b => forecast(obs, b, horizon));
  const close = me.hp > bullet.damage * 2 && obs.aliveCount <= 2 ? [] : obs.enemies.filter(e => e.alive && dist(me, e) < tank.radius * 6 + tank.speed * 0.8 &&
    hasLOS(walls, me.x, me.y, e.x, e.y, bullet.radius));
  if (threats.length || close.length) {
    const near = walls.filter(w =>
      dist(me, nearestOnSegment(me.x, me.y, w.x1, w.y1, w.x2, w.y2)) < tank.speed * horizon + tank.radius + w.t / 2);
    let best = Infinity;
    const gears = tank.speed > tank.radius * 6 || obs.aliveCount > 2
      ? [1, -1, 0, 0.55, -0.5] : [1, -1, 0];
    for (const gas of gears) {
      // 仅在常规动作仍有碰撞风险时精搜半速。
      if (Math.abs(gas) < 1 && gas !== 0 && best < 45) break;
      for (const steer of [cruise, -1, 0, 1]) {
        let x = me.x, y = me.y, a = me.angle, risk = 0, crowd = 0;
        const speed = gas * tank.speed * (gas < 0 ? tank.reverseFactor : 1);
        for (let i = 1; i * dt <= horizon; i++) {
          const t = i * dt;
          a += steer * tank.turnSpeed * dt;
          x += Math.cos(a) * speed * dt;
          y += Math.sin(a) * speed * dt;
          ({ x, y } = slide({ x, y }, obs, near));
          // 避开当前弹道后，仍需为下一次横移留下空间。
          if (i === Math.round(0.3 / dt)) {
            for (const e of close) {
              const dx = e.x - x, dy = e.y - y;
              const d = Math.hypot(dx, dy) || 1;
              const radial = (dx * Math.cos(a) + dy * Math.sin(a)) / d;
              crowd += 3 * radial ** 2 + Math.max(0, 150 - d) * 0.05;
            }
          }
          if (i === Math.floor(Math.min(horizon, 0.45) / dt)) {
            for (const e of close) {
              const gap = Math.hypot(x - e.x - e.vx * t, y - e.y - e.vy * t);
              crowd = Math.max(crowd, Math.max(0, tank.radius * 4 + Math.min(45, bullet.speed * 0.14) - gap) * 0.09);
            }
          }
          for (const b of threats) {
            if (!b[i]) continue;
            const miss = Math.hypot(x - b[i].x, y - b[i].y);
            const margin = miss - me.radius - bullet.radius - bullet.speed * dt * 0.25;
            const hit = margin < 0 ? 80 / (0.3 + t) : 0;
            risk = Math.max(risk, hit + Math.max(0, 5 - margin) / (t + 0.1));
          }
        }
        const score = risk + crowd + Math.abs(drive - gas) + Math.abs(steer - cruise);
        if (score < best) {
          best = score;
          turn = steer;
          throttle = gas;
        }
      }
    }
  }
  return { turn, throttle };
}

// 将目标映射到弹心接触面的另一侧，检查有限墙段及两段射界。
function bankShot(obs, origin, point) {
  const { walls, me, rules: { bullet, tank } } = obs;
  let best = null, cost = Infinity;
  for (const w of walls) {
    const dx = w.x2 - w.x1, dy = w.y2 - w.y1;
    const len = Math.hypot(dx, dy);
    if (!len) continue;
    const nx = -dy / len, ny = dx / len;
    const height = p => (p.x - w.x1) * nx + (p.y - w.y1) * ny;
    const offset = Math.sign(height(origin)) * (w.t / 2 + bullet.radius);
    const a = height(origin) - offset, b = height(point) - offset;
    if (a * b <= 0) continue;
    const image = { x: point.x - 2 * nx * b, y: point.y - 2 * ny * b };
    const length = dist(origin, image);
    if (length > Math.min(bullet.range, bullet.speed * 2.4)) continue;
    const angle = bearing(origin, image);
    const score = length / bullet.speed + Math.abs(diff(me.turretWorld, angle)) / tank.turretSpeed;
    if (score >= cost) continue;
    const f = a / (a + b);
    const x = origin.x + (image.x - origin.x) * f, y = origin.y + (image.y - origin.y) * f;
    const along = ((x - w.x1) * dx + (y - w.y1) * dy) / len;
    if (along < 2 || along > len - 2 || length * f < tank.radius + 6) continue;
    const rest = walls.filter(other => other !== w);
    if (!hasLOS(rest, origin.x, origin.y, x, y, bullet.radius) ||
        !hasLOS(rest, x, y, point.x, point.y, bullet.radius)) continue;
    best = { angle, length };
    cost = score;
  }
  return best;
}

// 每隔几帧比较前进和倒车转弯后的实际落点，避免车头尚未转过来就撞墙。
function maneuver(obs, enemies, target, mem) {
  const { me, arena, walls, rules: { tank, bullet } } = obs;
  const horizon = clamp(1.05 / tank.turnSpeed, 0.32, 1.1);
  const reach = tank.speed * horizon;
  const nearby = walls.filter(w => distPointSegment(me.x, me.y, w) < reach + tank.radius + w.t / 2 + 65);
  const clearance = (x, y) => {
    let gap = Math.min(x, y, arena.width - x, arena.height - y);
    for (const w of nearby) gap = Math.min(gap, distPointSegment(x, y, w) - w.t / 2);
    return gap - tank.radius;
  };
  const buffer = Math.min(bullet.range * 0.62, 50 + bullet.speed *
    (0.52 / tank.turnSpeed + (tank.radius + bullet.radius) / tank.speed));
  const space = buffer * (enemies.length > 1 ? 1.05 : 0.78);
  let best = Infinity, action;
  for (const throttle of [1, -1]) {
    const step = reach * throttle * (throttle < 0 ? tank.reverseFactor : 1) / 8;
    for (const turn of [-1, -0.55, 0, 0.55, 1]) {
      let { x, y, angle } = me;
      let cost = throttle < 0 ? 3 : 0;
      for (let i = 1; i <= 8; i++) {
        angle += turn * tank.turnSpeed * horizon / 8;
        x += step * Math.cos(angle);
        y += step * Math.sin(angle);
        const gap = clearance(x, y);
        // 逐步惩罚正对或背对近敌的路线，避免只在终点完成横切。
        for (const e of enemies) {
          const dx = e.x - x, dy = e.y - y;
          const d = Math.hypot(dx, dy) || 1;
          const radial = (dx * Math.cos(angle) + dy * Math.sin(angle)) / d;
          cost += clamp(2 - d / buffer, 0, 1) * (12 * radial ** 2 + Math.max(0, buffer * 0.73 - d));
        }
        cost += Math.max(0, 24 - gap) * 0.35 + Math.max(0, -gap) * 3;
      }
      const p = { x, y };
      cost += Math.max(0, 46 - clearance(x, y));
      cost += 1.45 * Math.max(0, dist(p, target) - space);
      let exposed = 0;
      for (const e of enemies) {
        const d = dist(p, e);
        // 敌方冷却未知，按炮口方向估计下一发威胁。
        if (d < buffer * 1.7 && Math.abs(diff(e.turretWorld, bearing(e, p))) < 0.65 &&
            hasLOS(walls, x, y, e.x, e.y, bullet.radius)) exposed++;
        const side = Math.abs(Math.sin(angle - bearing(p, e)));
        cost += 2 * Math.max(0, space - d) + 90 * (1 - side) * clamp(2 - d / buffer, 0, 1);
      }
      if (exposed > 1) cost += 85 * (exposed - 1);
      if (mem.action) cost += 6 * Math.abs(turn - mem.action.turn) + 7 * Math.abs(throttle - mem.action.throttle);
      if (cost < best) {
        best = cost;
        action = { throttle, turn };
      }
    }
  }
  return action;
}

export function think(obs, mem = {}) {
  const { me, walls, dt, rules: { tank, bullet } } = obs;
  const enemies = obs.enemies.filter(e => e.alive);
  if (!me.alive || !enemies.length) return { throttle: 0, turn: 0, turret: 0, fire: false };

  if (mem.round !== obs.round) {
    mem.round = obs.round;
    mem.tracks = new Map();
    mem.action = mem.lock = null;
  }
  for (const e of enemies) {
    const old = mem.tracks.get(e.id);
    const spin = old ? 0.65 * old.spin + 0.35 * diff(old.angle, e.angle) / dt : 0;
    mem.tracks.set(e.id, { angle: e.angle, spin });
  }

  const visible = e => hasLOS(walls, me.x, me.y, e.x, e.y, bullet.radius);
  // 混战优先处理转炮耗时短、能一炮收掉的目标。
  const cost = e => dist(me, e) + (visible(e) ? 0 : bullet.speed * 0.8) +
    Math.abs(diff(me.turretWorld, bearing(me, e))) * bullet.speed / tank.turretSpeed +
    Math.ceil(e.hp / bullet.damage) * 55 - (mem.lock === e.id ? 40 : 0);
  const target = enemies.reduce((a, b) => cost(a) < cost(b) ? a : b);
  mem.lock = target.id;
  const d = dist(me, target);
  const press = obs.timeLeft < 6 && enemies.length === 1;
  if (!mem.action || obs.tick % 5 === 0) mem.action = maneuver(obs, enemies, target, mem);
  const { turn, throttle } = evade(obs, mem.action.throttle, mem.action.turn);
  // 开火发生在车体移动后，炮口偏移会缩短提前量。
  const move = throttle * tank.speed * dt * (throttle < 0 ? tank.reverseFactor : 1);
  const angle = me.angle + turn * tank.turnSpeed * dt;
  const origin = slide({ x: me.x + move * Math.cos(angle), y: me.y + move * Math.sin(angle) }, obs, walls);
  let point = target;
  for (let i = 0; i < 5; i++) {
    const time = Math.max(dt, (dist(origin, point) - tank.radius - 6) / bullet.speed);
    // 对持续转向的目标做短弧外推，远期限制累计转角。
    const half = mem.tracks.get(target.id).spin * Math.min(time, 0.8 / tank.turnSpeed) * 0.46;
    const scale = Math.min(time, 1.2 + 0.4 / tank.turnSpeed) * (Math.abs(half) < 1e-5 ? 1 : Math.sin(half) / half);
    const c = Math.cos(half) * scale, s = Math.sin(half) * scale;
    const dx = target.vx * c - target.vy * s, dy = target.vy * c + target.vx * s;
    const steps = Math.ceil(Math.hypot(dx, dy) / tank.radius) || 1;
    point = { x: target.x, y: target.y };
    for (let k = 0; k < steps; k++) {
      point.x += dx / steps;
      point.y += dy / steps;
      slide(point, obs, walls);
    }
  }
  // 对手有时间刹车、反向时，覆盖原位与外推位置之间的通道。
  const lead = clamp(0.52 - (d - 120) / bullet.speed, 0.18, 0.6);
  point.x = target.x + lead * (point.x - target.x);
  point.y = target.y + lead * (point.y - target.y);
  const clear = hasLOS(walls, origin.x, origin.y, point.x, point.y, bullet.radius);
  let bank = !clear && bullet.bounces > 0 && d < bullet.speed * 2.4 && bankShot(obs, origin, point);
  if (bank) {
    const lag = (bank.length - dist(origin, point)) / bullet.speed;
    const adjusted = { ...point };
    const steps = Math.max(1, Math.ceil(lag * tank.speed / tank.radius));
    for (let i = 0; i < steps; i++) {
      adjusted.x += target.vx * lag / steps;
      adjusted.y += target.vy * lag / steps;
      slide(adjusted, obs, walls);
    }
    bank = bankShot(obs, origin, adjusted);
  }
  const aim = bank ? bank.angle : bearing(origin, point);
  const err = diff(me.turretWorld + turn * tank.turnSpeed * dt, aim);
  const turret = clamp(err / (tank.turretSpeed * dt));
  const flight = (dist(origin, point) - tank.radius - 6) / bullet.speed;
  // 沿视线接近的目标横向偏差较小，远距离也可提前发射。
  const lateral = Math.abs(target.vx * Math.sin(aim) - target.vy * Math.cos(aim));
  const reliable = press || (enemies.length > 1 && flight < tank.fireCooldown + 1.5) || flight < tank.fireCooldown + 0.3 || lateral * flight < 4 * tank.radius;
  const fire = me.cooldown <= dt + 1e-9 && (reliable || !!bank) && flight * bullet.speed < bullet.range &&
    (clear || !!bank) &&
    Math.abs(err - turret * tank.turretSpeed * dt) * (bank ? bank.length : d) < 8;
  return { throttle, turn, turret, fire };
}
