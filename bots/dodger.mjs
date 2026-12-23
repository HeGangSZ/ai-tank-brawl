import { clamp, diff, dist, steerTo, turretWorld, leadAngle, hasLOS, rayDist, wallAvoid, incomingThreat } from "./lib/kit.mjs";

export const meta = {
  name: "mini · 游走",
  color: "#10b981",
  author: "mini",
  description: "保命优先：扫描来袭子弹做横向闪避，空闲时绕场游走，机会来了再开火。",
};

export function init() {
  return { lastX: 0, lastY: 0, stuck: 0, reverse: 0, flip: 1, aimId: null };
}

const idle = () => ({ throttle: 0, turn: 0, turret: 0, fire: false });

export function think(obs, mem) {
  const me = obs.me;
  if (!me.alive) return idle();
  const enemies = obs.enemies.filter((e) => e.alive);

  const threat = incomingThreat(me, obs.bullets, me.radius, 0.55);
  let throttle = 0.8;
  let heading = me.angle;
  let turn = 0;
  let dodge = false;

  if (threat) {
    const b = threat.bullet;
    const side = (me.x - b.x) * -b.vy + (me.y - b.y) * b.vx;
    const perp = Math.atan2(b.vy, b.vx) + (side >= 0 ? Math.PI / 2 : -Math.PI / 2);
    const av = wallAvoid(obs.walls, obs.arena, me, perp, 90);
    heading = av.heading;
    turn = steerTo(me.angle, heading, 3.2);
    throttle = 1;
    dodge = true;
    if (Math.abs(diff(me.angle, perp)) > 1.3) {
      throttle = -0.9;
      turn = clamp(diff(me.angle, perp) * 2);
    }
  } else if (enemies.length) {
    let target = enemies[0];
    let best = Infinity;
    for (const e of enemies) {
      const d = dist(me, e) + (hasLOS(obs.walls, me.x, me.y, e.x, e.y) ? 0 : 260) + e.hp * 0.4;
      if (d < best) { best = d; target = e; }
    }
    mem.aimId = target.id;
    const d = dist(me, target);
    const toTarget = Math.atan2(target.y - me.y, target.x - me.x);
    const toCenter = Math.atan2(obs.arena.height / 2 - me.y, obs.arena.width / 2 - me.x);
    let desired;
    if (!hasLOS(obs.walls, me.x, me.y, target.x, target.y)) desired = toTarget;
    else if (d < 260) desired = toTarget + mem.flip * 1.45;
    else desired = toTarget + mem.flip * 0.7;
    if (Math.hypot(me.x - obs.arena.width / 2, me.y - obs.arena.height / 2) > 300) {
      desired = toCenter + mem.flip * 0.5;
    }
    heading = wallAvoid(obs.walls, obs.arena, me, desired, 95).heading;
    throttle = 0.9;
  }

  if (!dodge) {
    const probe = rayDist(obs.walls, obs.arena, me.x, me.y, me.angle, 55);
    if (probe < 55) {
      const left = rayDist(obs.walls, obs.arena, me.x, me.y, me.angle - 0.9, 90);
      const right = rayDist(obs.walls, obs.arena, me.x, me.y, me.angle + 0.9, 90);
      turn = left >= right ? -1 : 1;
      throttle = Math.max(left, right) < 32 ? -0.7 : 0.6;
      mem.flip *= -1;
    } else {
      turn = steerTo(me.angle, heading, 2.6);
    }
  }

  const moved = Math.hypot(me.x - mem.lastX, me.y - mem.lastY);
  mem.lastX = me.x;
  mem.lastY = me.y;
  if (mem.reverse > 0) {
    mem.reverse -= obs.dt;
    throttle = -0.8;
    turn = mem.flip;
  } else if (moved < 0.25 && throttle > 0.3) {
    mem.stuck += obs.dt;
    if (mem.stuck > 0.45) {
      mem.stuck = 0;
      mem.reverse = 0.45;
      mem.flip *= -1;
    }
  } else {
    mem.stuck = 0;
  }

  // 炮塔追踪与开火
  let aimErr = 0;
  let los = false;
  let target = null;
  if (enemies.length) {
    target = enemies.find((e) => e.id === mem.aimId) ?? enemies[0];
    los = hasLOS(obs.walls, me.x, me.y, target.x, target.y);
    const toTarget = Math.atan2(target.y - me.y, target.x - me.x);
    const aim = los ? leadAngle(me, target, obs.rules.bullet.speed) : toTarget;
    aimErr = diff(turretWorld(me), aim);
  }

  return {
    throttle: clamp(throttle),
    turn: clamp(turn),
    turret: clamp(aimErr * 4.2),
    fire: !!target && los && Math.abs(aimErr) < 0.1 && dist(me, target) < 560 && me.cooldown <= 0.05,
  };
}
