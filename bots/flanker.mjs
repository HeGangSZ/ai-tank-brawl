import { clamp, diff, dist, steerTo, turretWorld, leadAngle, hasLOS, rayDist, wallAvoid } from "./lib/kit.mjs";

export const meta = {
  name: "mini · 包抄",
  color: "#0ea5e9",
  author: "mini",
  description: "斜向切入绕目标转圈（半径约 180），炮塔独立追踪，撞墙就换方向。",
};

export function init() {
  return { dir: 1, lastX: 0, lastY: 0, stuck: 0, reverse: 0, flip: 1 };
}

const idle = () => ({ throttle: 0, turn: 0, turret: 0, fire: false });

export function think(obs, mem) {
  const me = obs.me;
  if (!me.alive) return idle();
  const enemies = obs.enemies.filter((e) => e.alive);
  if (!enemies.length) return idle();

  let target = enemies[0];
  let best = Infinity;
  for (const e of enemies) {
    const s = dist(me, e) + e.hp * 0.5;
    if (s < best) { best = s; target = e; }
  }
  const d = dist(me, target);
  const toTarget = Math.atan2(target.y - me.y, target.x - me.x);
  const los = hasLOS(obs.walls, me.x, me.y, target.x, target.y);
  const aim = los ? leadAngle(me, target, obs.rules.bullet.speed) : toTarget;
  const aimErr = diff(turretWorld(me), aim);

  let heading;
  let throttle;
  if (d > 360) {
    heading = wallAvoid(obs.walls, obs.arena, me, toTarget, 100).heading;
    throttle = 1;
  } else {
    heading = wallAvoid(obs.walls, obs.arena, me, toTarget + mem.dir * 1.15, 85).heading;
    throttle = d < 150 ? 0.55 : 0.95;
  }
  let turn = steerTo(me.angle, heading, 2.6);

  const probe = rayDist(obs.walls, obs.arena, me.x, me.y, me.angle, 55);
  if (probe < 55) {
    const left = rayDist(obs.walls, obs.arena, me.x, me.y, me.angle - 0.9, 90);
    const right = rayDist(obs.walls, obs.arena, me.x, me.y, me.angle + 0.9, 90);
    if (Math.max(left, right) < 32) {
      throttle = -0.7;
      turn = left >= right ? -1 : 1;
      mem.dir *= -1;
    } else {
      turn = left >= right ? -1 : 1;
      throttle = 0.65;
      if (Math.min(left, right) < 30) mem.dir *= -1;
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
      mem.dir *= -1;
    }
  } else {
    mem.stuck = 0;
  }

  return {
    throttle: clamp(throttle),
    turn: clamp(turn),
    turret: clamp(aimErr * 4.2),
    fire: los && Math.abs(aimErr) < 0.1 && d < 580,
  };
}
