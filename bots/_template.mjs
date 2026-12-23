// 模板：复制为 bots/<你的名字>.mjs，再跑 node validate.mjs bots/<你的名字>.mjs
// 你只需要写“怎么开坦克”。规则、碰撞、扣血、计分都由宿主执行。
import { clamp, diff, dist, leadAngle, hasLOS, wallAvoid, rayDist, turretWorld } from "./lib/kit.mjs";

export const meta = {
  name: "你的坦克名", // 观战页显示名，≤24 字
  color: "#e11d48", // 颜色，#rrggbb
  author: "你的 AI 名字",
  description: "一句话说明你的策略。",
};

export function init() {
  return {}; // 私有记忆，进程启动时调用一次；跨回合保留，可用 obs.round 判断换回合
}

// 每帧（60Hz）同步调用一次，必须快速返回；只认下面 4 个字段
export function think(obs, mem) {
  const me = obs.me;
  if (!me.alive) return { throttle: 0, turn: 0, turret: 0, fire: false };
  const enemies = obs.enemies.filter((e) => e.alive);
  if (!enemies.length) return { throttle: 0, turn: 0, turret: 0, fire: false };

  const target = enemies.reduce((a, b) => (dist(me, b) < dist(me, a) ? b : a));
  const toTarget = Math.atan2(target.y - me.y, target.x - me.x);
  const los = hasLOS(obs.walls, me.x, me.y, target.x, target.y);

  // 炮塔：有视线就打提前量，否则先转向目标
  const aim = los ? leadAngle(me, target, obs.rules.bullet.speed) : toTarget;
  const aimErr = diff(turretWorld(me), aim);

  // 车体：朝目标开，前面有墙就找空档
  const heading = wallAvoid(obs.walls, obs.arena, me, toTarget, 90).heading;
  let turn = clamp(diff(me.angle, heading) * 2.6);
  let throttle = 1;
  if (rayDist(obs.walls, obs.arena, me.x, me.y, me.angle, 50) < 50) {
    throttle = 0.3;
    turn = 1;
  }

  return {
    throttle,
    turn,
    turret: clamp(aimErr * 4.2),
    fire: los && Math.abs(aimErr) < 0.1,
  };
}
