import { clamp, diff, dist, nearestOnSegment, hasLOS, wallAvoid } from "../lib/kit.mjs";

export const meta = {
  name: "Codex · v34",
  color: "#e11d48",
  author: "Codex",
  description: "短弧截击与一跳镜像瞄准，绕墙接敌，按弹程和血量调整避让。",
};

export function init() {
  return {};
}

const bearing = (a, b) => Math.atan2(b.y - a.y, b.x - a.x);

// 近似复现公开弹道，按帧保存可达位置，反射后仍继续追踪。
function forecast(obs, b, horizon) {
  const { dt, arena, walls, rules: { bullet } } = obs;
  const r = bullet.radius;
  let { x, y, vx, vy, bouncesLeft, traveled } = b;
  const steps = Math.ceil(bullet.speed * dt / 3);
  const path = [];
  for (let i = 1; i * dt <= horizon; i++) {
    for (let j = 0; j < steps; j++) {
      traveled += bullet.speed * dt / steps;
      if (traveled >= b.range - 1e-9) return path;
      x += vx * dt / steps;
      y += vy * dt / steps;
      const px = clamp(x, r, arena.width - r), py = clamp(y, r, arena.height - r);
      if (px !== x || py !== y) {
        if (!bouncesLeft--) return path;
        if (px !== x) vx *= -1;
        if (py !== y) vy *= -1;
        x = px;
        y = py;
        continue;
      }
      for (const w of walls) {
        const q = nearestOnSegment(x, y, w.x1, w.y1, w.x2, w.y2);
        const dx = x - q.x, dy = y - q.y, radius = r + w.t / 2;
        if (dx * dx + dy * dy > radius * radius) continue;
        if (!bouncesLeft--) return path;
        const len = Math.hypot(dx, dy) || 1;
        const nx = dx / len, ny = dy / len, dot = vx * nx + vy * ny;
        x = q.x + nx * (radius + 0.05);
        y = q.y + ny * (radius + 0.05);
        vx -= 2 * dot * nx;
        vy -= 2 * dot * ny;
        break;
      }
    }
    path[i] = { x, y };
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
          if (i === Math.floor(Math.min(horizon, 0.45) / dt)) {
            for (const e of close) {
              const gap = Math.hypot(x - e.x - e.vx * t, y - e.y - e.vy * t);
              crowd = Math.max(crowd, Math.max(0, tank.radius * 5 + Math.min(75, bullet.speed * 0.2) - gap) * 0.09);
            }
          }
          for (const b of threats) {
            if (!b[i]) continue;
            const miss = Math.hypot(x - b[i].x, y - b[i].y);
            const margin = miss - me.radius - bullet.radius - bullet.speed * dt * 0.5;
            const hit = margin < 0 ? 80 / (0.3 + t) : 0;
            risk = Math.max(risk, hit + Math.max(0, 8 - margin) / (t + 0.1));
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

export function think(obs, mem = {}) {
  const { me, walls, arena, dt, rules: { tank, bullet } } = obs;
  const enemies = obs.enemies.filter(e => e.alive);
  if (!me.alive || !enemies.length) return { throttle: 0, turn: 0, turret: 0, fire: false };

  if (mem.round !== obs.round) {
    mem.round = obs.round;
    mem.tracks = new Map();
    mem.slow = mem.escape = 0;
    mem.side = 1;
    mem.lock = mem.routeId = mem.orbitId = null;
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
  // 让对方炮弹至少留出转向和横移的时间。
  const buffer = Math.min(bullet.range * 0.6, tank.radius + 6 +
    bullet.speed * (0.5 / tank.turnSpeed + (tank.radius + bullet.radius) / tank.speed));
  // 持续低速时倒车脱离圆头，再从另一侧接敌。
  mem.slow = Math.hypot(me.vx, me.vy) < tank.speed * 0.15 ? mem.slow + dt : 0;
  if (mem.slow > 0.22 && mem.escape <= 0) {
    mem.escape = 1.6 / tank.turnSpeed;
    mem.side *= -1;
    mem.slow = 0;
  }
  mem.escape -= dt;
  // 炮塔保持锁定，车体独立避开最近威胁，混战更早横切。
  const danger = enemies.reduce((a, b) => dist(me, a) < dist(me, b) ? a : b);
  const gap = dist(me, danger);
  const cautious = bullet.damage >= me.hp && tank.turnSpeed < 2;
  const late = obs.timeLeft < Math.min(12, obs.rules.round.timeLimit * 0.28);
  const press = late && me.hp <= target.hp && enemies.length === 1;
  // 短射程频繁近战，给横切留出额外的车身距离。
  const shortRange = bullet.range < tank.speed * 4;
  const spacing = enemies.length > 1 ? 1.55 : cautious ? 1.38 : me.hp > bullet.damage * 2 ? 0.9 : 1.15;
  const urgency = press ? (me.hp < target.hp ? 0.72 : 0.9) : 1;
  const space = urgency * Math.min(bullet.range * 0.72,
    buffer * spacing + (shortRange ? tank.radius * 1.5 : 0));
  const orbit = visible(danger) && gap < space * (cautious ? 2 : 1.8);
  if (orbit && mem.orbitId !== danger.id && mem.escape <= 0) {
    mem.side = diff(bearing(me, danger), me.angle) >= 0 ? 1 : -1;
  }
  mem.orbitId = orbit ? danger.id : null;
  const desired = orbit
    ? bearing(me, danger) + mem.side * clamp(1.6 + (space * 1.35 - gap) / space, 0.8, 2.6)
    : bearing(me, target);
  let approach = desired;
  // 在两段均可通车时选短绕路，定期刷新，避免每帧重复枚举。
  if (!orbit && !visible(target)) {
    if (mem.routeId !== target.id || obs.tick >= mem.refresh || obs.tick === 0) {
      mem.routeId = target.id;
      mem.refresh = obs.tick + 18;
      mem.via = null;
      let best = d + 300;
      for (const w of walls) {
        const len = Math.hypot(w.x2 - w.x1, w.y2 - w.y1) || 1;
        const k = (w.t / 2 + tank.radius + 20) / len;
        for (const t of [-k, 1 + k]) {
          const x = w.x1 + (w.x2 - w.x1) * t, y = w.y1 + (w.y2 - w.y1) * t;
          if (x < tank.radius || y < tank.radius || x > arena.width - tank.radius || y > arena.height - tank.radius) continue;
          const p = { x, y }, cost = dist(me, p) + dist(p, target);
          if (cost < best && hasLOS(walls, me.x, me.y, x, y, tank.radius - 0.1) &&
              hasLOS(walls, x, y, target.x, target.y, tank.radius - 0.1)) {
            best = cost;
            mem.via = p;
          }
        }
      }
    }
    if (mem.via && dist(me, mem.via) > tank.radius) approach = bearing(me, mem.via);
  }
  const heading = wallAvoid(walls, arena, me, approach, 90).heading;
  const cruise = mem.escape > 0 ? mem.side : clamp(diff(me.angle, heading) * 3);
  // 迎头接近且敌炮已对准时先倒车争取横移时间，不等子弹出现。
  const headOn = (!press || me.hp >= target.hp) && (enemies.length > 1 || me.hp <= bullet.damage * 2) && gap < buffer * (cautious || shortRange ? 1.45 : 1.2) &&
    Math.abs(diff(me.angle, bearing(me, danger))) < 1.12 &&
    Math.abs(diff(danger.turretWorld, bearing(danger, me))) < 0.65 && visible(danger);
  const drive = mem.escape > 0 || headOn ? -1 : 1;
  const { turn, throttle } = evade(obs, drive, cruise);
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
