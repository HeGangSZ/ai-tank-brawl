import { clamp, diff, dist, steerTo, turretWorld, leadAngle, hasLOS, rayDist, wallAvoid } from "./lib/kit.mjs";

export const meta = {
  name: "mini · 猎手",
  color: "#f59e0b",
  author: "mini",
  description: "贴脸追击：优先咬残血，近距离绕圈扫射，被墙挡住时自动找角度。",
};

export function init() {
  return { lastX: 0, lastY: 0, stuck: 0, reverse: 0, reverseTurn: 1, orbit: 1, targetId: null };
}

const idle = () => ({ throttle: 0, turn: 0, turret: 0, fire: false });

export function think(obs, mem) {
  const me = obs.me;
  if (!me.alive) return idle();
  const enemies = obs.enemies.filter((e) => e.alive);
  if (!enemies.length) return idle();

  // 目标：距离 + 残血权重
  let target = null;
  let best = Infinity;
  for (const e of enemies) {
    const s = dist(me, e) + e.hp * 1.1 + (e.id === mem.targetId ? -25 : 0);
    if (s < best) { best = s; target = e; }
  }
  mem.targetId = target.id;

  const d = dist(me, target);
  const los = hasLOS(obs.walls, me.x, me.y, target.x, target.y);
  const toTarget = Math.atan2(target.y - me.y, target.x - me.x);
  const aim = los ? leadAngle(me, target, obs.rules.bullet.speed) : toTarget;
  const aimErr = diff(turretWorld(me), aim);

  let heading;
  let throttle = 1;
  if (!los) {
    heading = wallAvoid(obs.walls, obs.arena, me, toTarget, 95).heading;
  } else if (d > 230) {
    heading = toTarget;
  } else if (d < 110) {
    heading = toTarget + Math.PI * 0.78;
    throttle = 0.8;
  } else {
    heading = toTarget + mem.orbit * 1.25;
    throttle = 0.9;
  }
  let turn = steerTo(me.angle, heading, 2.6);

  // 前向探测：快撞墙就转向甚至倒车
  const probe = rayDist(obs.walls, obs.arena, me.x, me.y, me.angle, 52);
  if (probe < 52) {
    const left = rayDist(obs.walls, obs.arena, me.x, me.y, me.angle - 0.9, 80);
    const right = rayDist(obs.walls, obs.arena, me.x, me.y, me.angle + 0.9, 80);
    turn = left >= right ? -1 : 1;
    if (Math.max(left, right) < 30) {
      throttle = -0.7;
      mem.orbit *= -1;
    } else {
      throttle = 0.65;
    }
  }

  // 卡死检测：想走却原地不动超过 0.45s → 倒车
  const moved = Math.hypot(me.x - mem.lastX, me.y - mem.lastY);
  mem.lastX = me.x;
  mem.lastY = me.y;
  if (mem.reverse > 0) {
    mem.reverse -= obs.dt;
    throttle = -0.8;
    turn = mem.reverseTurn;
  } else if (moved < 0.25 && throttle > 0.3) {
    mem.stuck += obs.dt;
    if (mem.stuck > 0.45) {
      mem.stuck = 0;
      mem.reverse = 0.5;
      mem.reverseTurn *= -1;
      mem.orbit *= -1;
    }
  } else {
    mem.stuck = 0;
  }

  return {
    throttle: clamp(throttle),
    turn: clamp(turn),
    turret: clamp(aimErr * 4.2),
    fire: los && Math.abs(aimErr) < 0.11 && d < 560,
  };
}
