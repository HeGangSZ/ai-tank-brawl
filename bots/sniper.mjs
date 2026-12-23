import { clamp, diff, dist, steerTo, turretWorld, leadAngle, hasLOS, rayDist, wallAvoid } from "./lib/kit.mjs";

export const meta = {
  name: "mini · 狙击",
  color: "#8b5cf6",
  author: "mini",
  description: "拉开 260~460 距离打提前量，优先残血目标，被贴脸就后撤横移。",
};

export function init() {
  return { lastX: 0, lastY: 0, stuck: 0, reverse: 0, flip: 1 };
}

const idle = () => ({ throttle: 0, turn: 0, turret: 0, fire: false });

export function think(obs, mem) {
  const me = obs.me;
  if (!me.alive) return idle();
  const enemies = obs.enemies.filter((e) => e.alive);
  if (!enemies.length) return idle();

  // 目标：有视线优先，其次残血和距离
  let target = null;
  let best = Infinity;
  for (const e of enemies) {
    const d = dist(me, e);
    const losMine = hasLOS(obs.walls, me.x, me.y, e.x, e.y);
    const s = d * 0.55 + e.hp * 1.8 + (losMine ? 0 : 220);
    if (s < best) { best = s; target = e; }
  }

  const d = dist(me, target);
  const los = hasLOS(obs.walls, me.x, me.y, target.x, target.y);
  const toTarget = Math.atan2(target.y - me.y, target.x - me.x);
  const aim = los ? leadAngle(me, target, obs.rules.bullet.speed) : toTarget;
  const aimErr = diff(turretWorld(me), aim);

  let heading;
  let throttle;
  if (d < 240) {
    heading = toTarget + Math.PI + mem.flip * 0.55;
    throttle = 1;
  } else if (d > 460 || !los) {
    heading = los ? toTarget : wallAvoid(obs.walls, obs.arena, me, toTarget, 100).heading;
    throttle = 1;
  } else {
    heading = toTarget + mem.flip * 1.35;
    throttle = 0.75;
  }
  let turn = steerTo(me.angle, heading, 2.5);

  const probe = rayDist(obs.walls, obs.arena, me.x, me.y, me.angle, 55);
  if (probe < 55) {
    const left = rayDist(obs.walls, obs.arena, me.x, me.y, me.angle - 0.9, 90);
    const right = rayDist(obs.walls, obs.arena, me.x, me.y, me.angle + 0.9, 90);
    if (Math.max(left, right) < 34) {
      throttle = -0.7;
      turn = left >= right ? -1 : 1;
    } else {
      turn = left >= right ? -1 : 1;
      throttle = 0.55;
      mem.flip *= -1;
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
    if (mem.stuck > 0.5) {
      mem.stuck = 0;
      mem.reverse = 0.5;
      mem.flip *= -1;
    }
  } else {
    mem.stuck = 0;
  }

  return {
    throttle: clamp(throttle),
    turn: clamp(turn),
    turret: clamp(aimErr * 4.5),
    fire: los && Math.abs(aimErr) < 0.07 && d < 620,
  };
}
