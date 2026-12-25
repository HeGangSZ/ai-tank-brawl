import { clamp, diff, dist, nearestOnSegment, hasLOS, rayDist, distPointSegment } from "../lib/kit.mjs";

export const meta = {
  name: "Codex · v42",
  color: "#e11d48",
  author: "Codex",
  battleRoyale: true,
  description: "在 v41 的安全区走位基础上加入绝境反打：缩圈末段若血量竞速落后于对手、已在圈外且快被毒死，或回合时间将尽仍未领先，就放弃消极绕圈/拉远，主动贴近必杀目标、压缩交战距离并保持火力；大逃杀下同时把射击提前量固定为 0.7 提高命中。普通模式与 v41 行为一致。",
};

export function init() {
  return {};
}

const bearing = (a, b) => Math.atan2(b.y - a.y, b.x - a.x);

// 大逃杀调参常量（仅 zone.enabled=true 时生效）
const ZONE_PULL = 0.5;        // 进入缩圈阶段后向终圈中心靠拢的软权重
const ZONE_INNER = 0.8;       // 软靠拢目标半径 = finalRadius × 该系数
const ZONE_SPACE_CAP = 0;     // >0 时按当前圈可用直径收紧与目标的理想间距；0 关闭
const ZONE_OUT_TARGET = 120;  // 缩圈后对圈外目标的减权
const ZONE_WAIT = 2.5;        // 缩圈开始前多少秒起提前向终圈靠拢

// 绝境反打参数（仅大逃杀且判定为绝境时生效；未触发时与 v41 完全一致）
const ZONE_DEADLINE = 9;       // 即使一直守住中心，也只能再活这么多秒就毒发时进入绝境
const ZONE_EXPOSED = 2.8;      // 已在圈外且剩余血量只够再撑这么多秒、又赶不回圈内时进入绝境
const TIME_PRESS = 9;          // 回合剩余时间低于该值、且本回合得分不领先时进入绝境
const THREAT_HP = 6;           // 终圈缩到无法容身时，血量高出我这么多以上的对手会在纯缩圈竞速中活过我
const DESPERATE_SPACE = 80;    // 绝境时主动贴近到该交战距离
const DESPERATE_CHASE = 2.1;   // 绝境时接近目标、压缩距离的权重（v41 为 1.45）
const DESPERATE_SIDE = 0.15;   // 绝境时保留多少侧身避弹偏好
const DESPERATE_FACE = 0.15;   // 绝境时保留多少“不要正对敌人”的惩罚
const DESPERATE_EXPOSE = 0.15; // 绝境时保留多少“被对手炮口指着”的规避
const DESPERATE_CROWD = 0.35;  // 绝境时保留多少近敌拥挤规避
const DESPERATE_ZONE = 0.35;   // 缩圈阶段绝境时保留的圈伤权重（终圈已无安全区时归零）
const THREAT_TARGET = 140;     // 绝境时对会在缩圈竞速中活过我的目标的优先加成
const ZONE_LEAD = 0.7;         // 大逃杀下的射击提前量系数（0.4/0.5/0.6/0.7/0.75/0.8 实测，0.7 最优；普通模式沿用 v41 的距离自适应值）

// ---------- 可选大逃杀安全区：关闭时以下函数全部绕开，普通模式行为与 v40 一致 ----------
function zoneState(obs) {
  const z = obs.zone;
  if (!z || z.enabled !== true || z.phase === "off") return null;
  const cfg = obs.rules?.zone || {};
  const shrinkTime = Math.max(0.1, cfg.shrinkTime ?? 8);
  const baseRate = Math.max(0, (z.initialRadius - z.finalRadius) / shrinkTime);
  const rate = z.phase === "shrinking" && z.shrinkRemaining > 1e-6
    ? Math.max(0, (z.radius - z.finalRadius) / z.shrinkRemaining)
    : z.phase === "waiting" ? baseRate : 0;
  return {
    x: z.x, y: z.y, radius: z.radius, finalRadius: z.finalRadius, phase: z.phase,
    initialRadius: z.initialRadius, timeToShrink: Math.max(0, z.timeToShrink ?? 0),
    rate, dps: z.damagePerSecond || 20, lookahead: 0.45,
    timeToFinal: z.phase === "final" ? 0
      : z.phase === "shrinking" ? Math.max(0, z.shrinkRemaining ?? 0)
      : Math.max(0, z.timeToShrink ?? 0) + shrinkTime,
    safeCore: z.finalRadius >= obs.rules.tank.radius + 8,
  };
}

// 绝境判定：只依据公开观测。返回 null 时所有走位与目标逻辑保持 v41 原样。
function dangerState(obs, zone, enemies, mem) {
  if (!zone) return null;
  const { me, rules: { tank } } = obs;
  const dps = Math.max(0.1, zone.dps);
  const hpTime = me.hp / dps;
  const distC = Math.hypot(me.x - zone.x, me.y - zone.y);
  const inside = zone.phase === "waiting" || distC <= zone.radius;
  // 终圈容不下坦克时没有真正安全区：按血量竞速，血量被我甩开 THREAT_HP 以上的对手会活过我。
  const race = !zone.safeCore;
  const outlasting = race ? enemies.filter(e => e.hp > me.hp + THREAT_HP) : [];
  // 即使之后一直待在中心，也会在终圈收缩完后按 dps 毒发的时间。
  const bestLife = race ? zone.timeToFinal + hpTime : Infinity;
  // 已在圈外时，现在掉血的速度决定还能不能撑回圈内。
  const backTime = !inside ? Math.max(0, distC - (zone.radius - tank.radius)) / Math.max(1, tank.speed) : 0;
  const stranded = !inside && hpTime <= ZONE_EXPOSED && backTime + 0.25 >= hpTime;
  const zoneDoom = (race && outlasting.length > 0 && (zone.phase === "final" || bestLife <= ZONE_DEADLINE)) || stranded;
  // 时间将尽时按本回合得分判断是否落后（得分含命中与击杀，领先得分才可能靠击杀数赢下时限结算）。
  let behind = false;
  if (obs.timeLeft <= TIME_PRESS && obs.scores) {
    const base = mem.scoreBase || {};
    const mine = (obs.scores[me.id] ?? 0) - (base[me.id] ?? 0);
    let top = -Infinity;
    for (const e of enemies) top = Math.max(top, (obs.scores[e.id] ?? 0) - (base[e.id] ?? 0));
    behind = mine <= top;
  }
  if (!zoneDoom && !behind) return null;
  return {
    outlasting: new Set(outlasting.map(e => e.id)),
    zoneWeight: zone.phase === "final" && race ? 0 : DESPERATE_ZONE,
  };
}

function zoneRadiusAt(zone, time) {
  if (zone.phase === "final") return zone.finalRadius;
  if (zone.phase === "shrinking") return Math.max(zone.finalRadius, zone.radius - zone.rate * time);
  const until = zone.timeToShrink;
  return time <= until ? zone.radius : Math.max(zone.finalRadius, zone.radius - zone.rate * (time - until));
}

// 估算预测位置超出安全区的代价；越接近被毒死或越深入圈外，代价越高。
function zoneCost(zone, x, y, time, me, tank) {
  if (!zone) return 0;
  const limit = zoneRadiusAt(zone, time + zone.lookahead) - tank.radius;
  const distC = Math.hypot(x - zone.x, y - zone.y);
  const excess = distC - limit;
  let cost = 0;
  if (excess > 0) {
    const hpTime = me.hp / Math.max(0.1, zone.dps);
    const returnTime = excess / Math.max(1, tank.speed);
    const urgent = returnTime > hpTime - 0.75;
    cost += (urgent ? 220 : 0) + excess * (urgent ? 4 : 1.8);
  }
  // 缩圈开始或即将开始时，主动占据终圈内的中心区域；未触发缩圈的对局完全不受影响。
  const committing = zone.phase === "shrinking" || zone.phase === "final" ||
    (zone.phase === "waiting" && zone.timeToShrink <= ZONE_WAIT);
  if (committing) {
    const over = distC - zone.finalRadius * ZONE_INNER;
    if (over > 0) cost += over * ZONE_PULL;
  }
  return cost;
}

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

function evade(obs, drive, cruise, zone, danger) {
  const { me, walls, dt, rules: { tank, bullet } } = obs;
  let turn = cruise;
  let throttle = drive;
  const zoneWeight = zone ? (danger ? danger.zoneWeight : 1) : 0;
  const crowdWeight = danger ? DESPERATE_CROWD : 1;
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
        let x = me.x, y = me.y, a = me.angle, risk = 0, crowd = 0, zoneRisk = 0;
        const speed = gas * tank.speed * (gas < 0 ? tank.reverseFactor : 1);
        for (let i = 1; i * dt <= horizon; i++) {
          const t = i * dt;
          a += steer * tank.turnSpeed * dt;
          x += Math.cos(a) * speed * dt;
          y += Math.sin(a) * speed * dt;
          ({ x, y } = slide({ x, y }, obs, near));
          if (zone) zoneRisk = Math.max(zoneRisk, zoneCost(zone, x, y, t, me, tank));
          // 避开当前弹道后，仍需为下一次横移留下空间。
          if (i === Math.round(0.3 / dt)) {
            for (const e of close) {
              const dx = e.x - x, dy = e.y - y;
              const d = Math.hypot(dx, dy) || 1;
              const radial = (dx * Math.cos(a) + dy * Math.sin(a)) / d;
              crowd += (3 * radial ** 2 + Math.max(0, 150 - d) * 0.05) * crowdWeight;
            }
          }
          if (i === Math.floor(Math.min(horizon, 0.45) / dt)) {
            for (const e of close) {
              const gap = Math.hypot(x - e.x - e.vx * t, y - e.y - e.vy * t);
              crowd = Math.max(crowd, Math.max(0, tank.radius * 4 + Math.min(45, bullet.speed * 0.14) - gap) * 0.09 * crowdWeight);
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
        const score = risk + crowd + zoneWeight * zoneRisk + Math.abs(drive - gas) + Math.abs(steer - cruise);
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
function maneuver(obs, enemies, target, mem, zone, danger) {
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
  let space = buffer * (enemies.length > 1 ? 1.05 : 0.78);
  if (zone && ZONE_SPACE_CAP > 0 && (zone.phase === "shrinking" || zone.phase === "final")) {
    const ring = Math.max(zone.finalRadius, zoneRadiusAt(zone, zone.lookahead) - tank.radius * 2);
    space = Math.min(space, Math.max(70, ring * ZONE_SPACE_CAP));
  }
  // 绝境时缩短理想交战距离，直接贴近目标；各项保守避让权重只保留少量，避免躲墙等死。
  if (danger) space = Math.min(space, DESPERATE_SPACE);
  const chase = danger ? DESPERATE_CHASE : 1.45;
  const faceWeight = danger ? DESPERATE_FACE : 1;
  const sideWeight = danger ? DESPERATE_SIDE : 1;
  const exposeWeight = danger ? DESPERATE_EXPOSE : 1;
  const zoneWeight = danger ? danger.zoneWeight : (zone ? 1 : 0);
  let best = Infinity, action;
  for (const throttle of [1, -1]) {
    const step = reach * throttle * (throttle < 0 ? tank.reverseFactor : 1) / 8;
    for (const turn of [-1, -0.55, 0, 0.55, 1]) {
      let { x, y, angle } = me;
      let cost = throttle < 0 ? 3 : 0, zoneRisk = 0;
      for (let i = 1; i <= 8; i++) {
        angle += turn * tank.turnSpeed * horizon / 8;
        x += step * Math.cos(angle);
        y += step * Math.sin(angle);
        if (zone) zoneRisk = Math.max(zoneRisk, zoneCost(zone, x, y, i * horizon / 8, me, tank));
        const gap = clearance(x, y);
        // 逐步惩罚正对或背对近敌的路线，避免只在终点完成横切。
        for (const e of enemies) {
          const dx = e.x - x, dy = e.y - y;
          const d = Math.hypot(dx, dy) || 1;
          const radial = (dx * Math.cos(angle) + dy * Math.sin(angle)) / d;
          cost += clamp(2 - d / buffer, 0, 1) * (12 * faceWeight * radial ** 2 +
            (danger ? 0 : Math.max(0, buffer * 0.73 - d)));
        }
        cost += Math.max(0, 24 - gap) * 0.35 + Math.max(0, -gap) * 3;
      }
      cost += zoneWeight * zoneRisk;
      const p = { x, y };
      cost += Math.max(0, 46 - clearance(x, y));
      cost += chase * Math.max(0, dist(p, target) - space);
      let exposed = 0;
      for (const e of enemies) {
        const d = dist(p, e);
        // 敌方冷却未知，按炮口方向估计下一发威胁。
        if (d < buffer * 1.7 && Math.abs(diff(e.turretWorld, bearing(e, p))) < 0.65 &&
            hasLOS(walls, x, y, e.x, e.y, bullet.radius)) exposed++;
        const side = Math.abs(Math.sin(angle - bearing(p, e)));
        cost += (danger ? 0 : 2) * Math.max(0, space - d) + 90 * sideWeight * (1 - side) * clamp(2 - d / buffer, 0, 1);
      }
      if (exposed > 1) cost += 85 * exposeWeight * (exposed - 1);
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
    mem.scoreBase = null;
  }
  if (!mem.scoreBase && obs.scores) mem.scoreBase = { ...obs.scores };
  for (const e of enemies) {
    const old = mem.tracks.get(e.id);
    const spin = old ? 0.65 * old.spin + 0.35 * diff(old.angle, e.angle) / dt : 0;
    mem.tracks.set(e.id, { angle: e.angle, spin });
  }

  const visible = e => hasLOS(walls, me.x, me.y, e.x, e.y, bullet.radius);
  const zone = zoneState(obs);
  const danger = dangerState(obs, zone, enemies, mem);
  const outOfZone = e => zone && zone.phase !== "waiting" &&
    Math.hypot(e.x - zone.x, e.y - zone.y) > zone.radius - tank.radius;
  // 混战优先处理转炮耗时短、能一炮收掉的目标。
  const cost = e => {
    let c = dist(me, e) + (visible(e) ? 0 : bullet.speed * 0.8) +
      Math.abs(diff(me.turretWorld, bearing(me, e))) * bullet.speed / tank.turretSpeed +
      Math.ceil(e.hp / bullet.damage) * 55 - (mem.lock === e.id ? 40 : 0);
    if (danger) {
      // 绝境时必须先拔掉会在缩圈竞速里活过我的对手，不再因对方在圈外而放弃追击。
      if (danger.outlasting.has(e.id)) c -= THREAT_TARGET;
      else if (outOfZone(e)) c += ZONE_OUT_TARGET;
    } else {
      c += outOfZone(e) ? ZONE_OUT_TARGET : 0;
    }
    return c;
  };
  const target = enemies.reduce((a, b) => cost(a) < cost(b) ? a : b);
  mem.lock = target.id;
  const d = dist(me, target);
  const press = obs.timeLeft < 6 && enemies.length === 1;
  if (!mem.action || obs.tick % 5 === 0) mem.action = maneuver(obs, enemies, target, mem, zone, danger);
  const { turn, throttle } = evade(obs, mem.action.throttle, mem.action.turn, zone, danger);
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
  const lead = zone ? ZONE_LEAD : clamp(0.52 - (d - 120) / bullet.speed, 0.18, 0.6);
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
