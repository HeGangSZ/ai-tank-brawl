// engine.mjs —— 宿主唯一的权威模拟。
// 规则、碰撞、计分只在这里执行；策略进程永远拿不到这个模块，只能提交意图命令。
// 地图与可调参数由宿主（观战页/接口）设置，在每回合开始时生效；所有坦克共用同一套当前规则。
import { ARENA, DEFAULT_WALLS, SPAWN_SLOTS, nearestOnSegment } from "./maps.mjs";

export { ARENA };
export { DEFAULT_WALLS as WALLS };

export const RULES = Object.freeze({
  width: ARENA.width,
  height: ARENA.height,
  tickRate: 60,
  maxBots: 8,
  tank: Object.freeze({
    radius: 16,
    maxHp: 100,
    speed: 175,          // px/s，throttle=1 时的前进速度
    reverseFactor: 0.65, // 倒车速度比例
    turnSpeed: 3.2,      // rad/s，turn=1 时车体角速度
    turretSpeed: 4.6,    // rad/s，turret=1 时炮塔相对车体角速度
    fireCooldown: 0.55,  // s，两发子弹最小间隔（所有坦克相同）
  }),
  bullet: Object.freeze({
    speed: 480,          // px/s
    radius: 4.5,
    damage: 100,         // 默认与坦克血量相同：一击必杀
    bounces: 2,          // 最多反弹次数（撞墙/边界反弹，用完后再撞墙即消失）
    range: 1200,         // 子弹总飞行距离上限（px），超出即消失
  }),
  round: Object.freeze({
    timeLimit: 45,       // s，超时按剩余血量判胜
    intermission: 1.5,     // s，回合间隔（自动连开倒计时）
  }),
  score: Object.freeze({
    hit: 10,             // 命中一次
    kill: 50,            // 击毁一辆
    survive: 100,        // 回合胜者
  }),
});

// 允许宿主在界面/接口调整的参数（所有坦克共用；策略不能改）。target/prop 指向规则对象里的字段。
const TUNABLES = {
  speed:        { label: "移动速度", unit: "px/s",  min: 60,   max: 320, step: 5,    default: 175, target: "tank",   prop: "speed" },
  turnSpeed:    { label: "车体转向", unit: "rad/s", min: 1,    max: 8,   step: 0.1,  default: 3.2, target: "tank",   prop: "turnSpeed" },
  turretSpeed:  { label: "炮塔转速", unit: "rad/s", min: 1,    max: 10,  step: 0.1,  default: 4.6, target: "tank",   prop: "turretSpeed" },
  fireCooldown: { label: "开火间隔", unit: "秒/发", min: 0.15, max: 2,   step: 0.05, default: 0.55, target: "tank",   prop: "fireCooldown" },
  bulletSpeed:  { label: "子弹速度", unit: "px/s",  min: 240,  max: 900, step: 10,   default: 480, target: "bullet", prop: "speed" },
  damage:       { label: "子弹伤害", unit: "",      min: 5,    max: 400, step: 5,    default: 100, target: "bullet", prop: "damage" },
  maxHp:        { label: "坦克血量", unit: "",      min: 40,   max: 400, step: 10,   default: 100, target: "tank",   prop: "maxHp" },
  bounces:      { label: "反弹次数", unit: "次",    min: 0,    max: 6,   step: 1,    default: 2,   target: "bullet", prop: "bounces" },
  range:        { label: "子弹射程", unit: "px",    min: 200,  max: 2400, step: 50,  default: 1200, target: "bullet", prop: "range" },
  timeLimit:    { label: "回合时限", unit: "秒",    min: 10,   max: 300, step: 5,    default: 45,  target: "round",  prop: "timeLimit" },
  intermission: { label: "连开间隔", unit: "秒",    min: 0.5,  max: 10,  step: 0.5,  default: 1.5, target: "round",  prop: "intermission" },
};

export const TUNING = Object.freeze(
  Object.fromEntries(Object.entries(TUNABLES).map(([key, meta]) => [key, Object.freeze({ key, ...meta })]))
);
export const TUNING_LIST = Object.freeze(Object.values(TUNING));
export const DEFAULT_TUNING = Object.freeze(
  Object.fromEntries(Object.entries(TUNING).map(([key, meta]) => [key, meta.default]))
);

// 从扁平的可调参数生成一份完整规则（越界值裁剪到允许区间并按步进取整；缺省用默认值）。
export function makeRules(overrides = {}) {
  const rules = {
    width: RULES.width,
    height: RULES.height,
    tickRate: RULES.tickRate,
    maxBots: RULES.maxBots,
    tank: { ...RULES.tank },
    bullet: { ...RULES.bullet },
    round: { ...RULES.round },
    score: { ...RULES.score },
  };
  if (overrides && typeof overrides === "object") {
    for (const [key, meta] of Object.entries(TUNING)) {
      if (overrides[key] === undefined || overrides[key] === null) continue;
      let v = overrides[key];
      if (!Number.isFinite(v)) continue;
      v = Math.max(meta.min, Math.min(meta.max, v));
      v = Math.round(v / meta.step + 1e-10) * meta.step;
      v = Math.max(meta.min, Math.min(meta.max, v));
      rules[meta.target][meta.prop] = Math.round(v * 1000) / 1000;
    }
  }
  return rules;
}

// 从完整规则里取出可调参数的扁平值（给界面/接口显示）。
export function tuningValues(rules) {
  const out = {};
  for (const [key, meta] of Object.entries(TUNING)) out[key] = rules[meta.target][meta.prop];
  return out;
}

function normalizeRules(input) {
  if (!input || typeof input !== "object") return makeRules();
  if (input.tank || input.bullet) {
    const merged = {
      ...RULES,
      tank: { ...RULES.tank, ...(input.tank || {}) },
      bullet: { ...RULES.bullet, ...(input.bullet || {}) },
      round: { ...RULES.round, ...(input.round || {}) },
    };
    const flat = {};
    for (const [key, meta] of Object.entries(TUNING)) flat[key] = merged[meta.target][meta.prop];
    return makeRules(flat);
  }
  return makeRules(input);
}

function normalizeWalls(walls) {
  if (!Array.isArray(walls)) throw new TypeError("walls 必须是数组");
  if (walls.length === 0) return DEFAULT_WALLS;
  return Object.freeze(walls.map(({ x1, y1, x2, y2, t }) => {
    if (![x1,y1,x2,y2,t].every(Number.isFinite) || t <= 0 ||
        Math.min(x1,x2,y1,y2) < t/2 || Math.max(x1,x2) > ARENA.width-t/2 ||
        Math.max(y1,y2) > ARENA.height-t/2 || (x1 === x2 && y1 === y2)) {
      throw new RangeError("墙体尺寸或坐标非法");
    }
    return Object.freeze({ x1, y1, x2, y2, t });
  }));
}

function clone(obj) {
  return JSON.parse(JSON.stringify(obj));
}

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function num(v) {
  return typeof v === "number" && Number.isFinite(v) ? v : 0;
}

export function normAngle(a) {
  a = (a + Math.PI) % (Math.PI * 2);
  if (a < 0) a += Math.PI * 2;
  return a - Math.PI;
}

// 宿主对策略命令的唯一入口：只接受 4 个字段，数值裁剪到合法区间，未知字段直接丢弃。
export function sanitizeCommand(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { throttle: 0, turn: 0, turret: 0, fire: false };
  }
  return {
    throttle: clamp(num(raw.throttle), -1, 1),
    turn: clamp(num(raw.turn), -1, 1),
    turret: clamp(num(raw.turret), -1, 1),
    fire: raw.fire === true,
  };
}

function spawnFor(index, count, round) {
  const slot = Math.floor((((index + round - 1) % count) * SPAWN_SLOTS.length) / count);
  const s = SPAWN_SLOTS[slot];
  return { x: s.x, y: s.y, angle: s.angle };
}

// 圆 vs 胶囊（圆头线段墙）：最近点在中线上，按需要沿法线推出
function resolveCircleSegment(c, radius, w) {
  const q = nearestOnSegment(c.x, c.y, w.x1, w.y1, w.x2, w.y2);
  let dx = c.x - q.x;
  let dy = c.y - q.y;
  let d = Math.hypot(dx, dy);
  const minDist = radius + w.t / 2;
  if (d >= minDist) return false;
  if (d > 1e-9) {
    dx /= d;
    dy /= d;
  } else {
    const ex = w.x2 - w.x1;
    const ey = w.y2 - w.y1;
    const el = Math.hypot(ex, ey) || 1;
    dx = -ey / el;
    dy = ex / el;
  }
  c.x = q.x + dx * minDist;
  c.y = q.y + dy * minDist;
  return true;
}

function resolveTankAgainstWorld(t, radius, walls) {
  for (let pass = 0; pass < 2; pass++) {
    for (const w of walls) resolveCircleSegment(t, radius, w);
  }
  t.x = clamp(t.x, radius, ARENA.width - radius);
  t.y = clamp(t.y, radius, ARENA.height - radius);
}

function pointInWall(x, y, pad, walls) {
  for (const w of walls) {
    const q = nearestOnSegment(x, y, w.x1, w.y1, w.x2, w.y2);
    const r = pad + w.t / 2;
    if ((x - q.x) * (x - q.x) + (y - q.y) * (y - q.y) <= r * r) return true;
  }
  return false;
}

export class GameEngine {
  #pending = {};

  constructor({ bots, roundLimit = 0, rules = RULES, walls = DEFAULT_WALLS, mapSeed = 0, autoStart = true }) {
    if (!Array.isArray(bots) || bots.length < 2) throw new Error("至少需要 2 个机器人");
    if (bots.length > RULES.maxBots) throw new Error(`最多支持 ${RULES.maxBots} 个机器人`);
    if (!Number.isSafeInteger(roundLimit) || roundLimit < 0) throw new RangeError("回合上限非法");
    this.roundLimit = roundLimit;
    this.rules = normalizeRules(rules);
    this.walls = normalizeWalls(walls);
    this.mapSeed = Number.isFinite(Number(mapSeed)) ? Number(mapSeed) >>> 0 : 0;
    this.tanks = bots.map((b, i) => ({
      index: i,
      id: String(b.id ?? `t${i}`),
      name: String(b.name ?? `Bot ${i + 1}`),
      color: String(b.color ?? "#111111"),
      x: 0, y: 0, angle: 0, turretAngle: 0,
      hp: this.rules.tank.maxHp, maxHp: this.rules.tank.maxHp,
      alive: true, cooldown: 0,
      vx: 0, vy: 0,
      cmd: { throttle: 0, turn: 0, turret: 0, fire: false },
    }));
    if (new Set(this.tanks.map(t => t.id)).size !== bots.length) throw new Error("机器人 id 重复");
    this.stats = Object.create(null);
    for (const t of this.tanks) {
      this.stats[t.id] = { score: 0, kills: 0, deaths: 0, damage: 0, hits: 0, roundsWon: 0 };
    }
    this.bullets = [];
    this.nextBulletId = 1;
    this.tick = 0;
    this.time = 0;
    this.round = 0;
    this.roundTime = 0;
    this.phase = "idle"; // idle | playing | intermission | waiting | finished
    this.phaseTime = 0;
    this.events = [];
    this.lastRoundEnd = null;
    if (autoStart) this.startRound();
    else this.#previewIdle();
  }

  // 宿主在每回合开始前设置下一回合要用的规则/地图（当前回合不受影响）。
  configure({ rules, walls, mapSeed } = {}) {
    const next = { ...this.#pending };
    if (rules !== undefined) next.rules = normalizeRules(rules);
    if (walls !== undefined) next.walls = normalizeWalls(walls);
    if (mapSeed !== undefined) next.mapSeed = Number(mapSeed) >>> 0;
    if (this.phase === "idle") {
      Object.assign(this, next);
      this.#pending = {};
      this.#previewIdle();
    } else {
      this.#pending = next;
    }
    return this;
  }

  #previewIdle() {
    this.round = 0;
    this.phase = "idle";
    this.roundTime = 0;
    this.phaseTime = 0;
    this.bullets = [];
    for (const t of this.tanks) {
      const s = spawnFor(t.index, this.tanks.length, 1);
      t.x = s.x; t.y = s.y; t.angle = normAngle(s.angle); t.turretAngle = 0;
      t.maxHp = this.rules.tank.maxHp; t.hp = t.maxHp; t.alive = true;
      t.cooldown = 0; t.vx = 0; t.vy = 0;
      t.cmd = { throttle: 0, turn: 0, turret: 0, fire: false };
    }
  }

  // 开始下一回合（回合号 +1），使用当前 this.rules / this.walls。
  startRound() {
    if (this.phase !== "idle" && this.phase !== "waiting") return false;
    Object.assign(this, this.#pending);
    this.#pending = {};
    this.round += 1;
    this.phase = "playing";
    this.roundTime = 0;
    this.phaseTime = 0;
    this.bullets = [];
    this.events = [];
    const spawns = [];
    for (const t of this.tanks) {
      const s = spawnFor(t.index, this.tanks.length, this.round);
      t.x = s.x; t.y = s.y; t.angle = normAngle(s.angle);
      t.turretAngle = 0;
      t.maxHp = this.rules.tank.maxHp;
      t.hp = t.maxHp;
      t.alive = true;
      t.cooldown = 0;
      t.vx = 0; t.vy = 0;
      t.cmd = { throttle: 0, turn: 0, turret: 0, fire: false };
      t.roundHits = 0;
      spawns.push({ id: t.id, x: t.x, y: t.y, angle: t.angle });
    }
    this.events.push({ type: "roundStart", round: this.round, mapSeed: this.mapSeed, spawns });
    return true;
  }

  // 重置整场比赛（清零比分与回合数），立即开始第 1 回合。
  restartMatch() {
    this.round = 0;
    this.tick = 0;
    this.time = 0;
    this.roundTime = 0;
    this.phaseTime = 0;
    this.phase = "idle";
    this.bullets = [];
    this.nextBulletId = 1;
    this.lastRoundEnd = null;
    this.events = [];
    for (const id of Object.keys(this.stats)) {
      this.stats[id] = { score: 0, kills: 0, deaths: 0, damage: 0, hits: 0, roundsWon: 0 };
    }
    return this.startRound();
  }

  step(dt, commands = []) {
    if (!Number.isFinite(dt) || dt <= 0) throw new RangeError("dt 必须是正有限数");
    this.events = [];
    const R = this.rules;

    if (this.phase === "intermission") {
      this.phaseTime -= dt;
      this.tick += 1;
      this.time += dt;
      if (this.phaseTime <= 1e-9) {
        this.phaseTime = 0;
        this.phase = "waiting";
        this.events.push({ type: "intermissionOver", round: this.round });
      }
      return;
    }
    if (this.phase !== "playing") return;

    // 1) 接收并校验每个坦克的意图（只认 4 个字段，裁剪越界值）
    for (const t of this.tanks) t.cmd = sanitizeCommand(commands[t.index]);

    // 2) 转动、移动、撞墙
    for (const t of this.tanks) {
      if (!t.alive) { t.vx = 0; t.vy = 0; continue; }
      const c = t.cmd;
      t.px = t.x; t.py = t.y;
      t.cooldown = t.cooldown <= dt + 1e-9 ? 0 : t.cooldown - dt;
      t.angle = normAngle(t.angle + c.turn * R.tank.turnSpeed * dt);
      t.turretAngle = normAngle(t.turretAngle + c.turret * R.tank.turretSpeed * dt);
      const speed = c.throttle >= 0
        ? c.throttle * R.tank.speed
        : c.throttle * R.tank.speed * R.tank.reverseFactor;
      t.x += Math.cos(t.angle) * speed * dt;
      t.y += Math.sin(t.angle) * speed * dt;
      resolveTankAgainstWorld(t, R.tank.radius, this.walls);
    }

    // 3) 坦克互相挤开（圆形碰撞）
    const minDist = R.tank.radius * 2;
    // 一侧被墙挡住时，重复分离并修正边界，直到没有重叠或达到迭代上限。
    for (let pass = 0; pass < 10; pass++) {
      let overlap = false;
      for (let i = 0; i < this.tanks.length; i++) {
        const a = this.tanks[i];
        if (!a.alive) continue;
        for (let j = i + 1; j < this.tanks.length; j++) {
          const b = this.tanks[j];
          if (!b.alive) continue;
          const dx = b.x - a.x;
          const dy = b.y - a.y;
          const d = Math.hypot(dx, dy);
          if (d >= minDist) continue;
          overlap = true;
          const push = (minDist - d) / 2;
          const nx = d ? dx / d : 1;
          const ny = d ? dy / d : 0;
          a.x -= nx * push; a.y -= ny * push;
          b.x += nx * push; b.y += ny * push;
        }
      }
      if (!overlap) break;
      for (const t of this.tanks) if (t.alive) resolveTankAgainstWorld(t, R.tank.radius, this.walls);
    }
    // 挤开后再修正一次，避免被推进墙里
    for (const t of this.tanks) {
      if (!t.alive) continue;
      resolveTankAgainstWorld(t, R.tank.radius, this.walls);
      t.vx = (t.x - t.px) / dt;
      t.vy = (t.y - t.py) / dt;
    }

    // 4) 开火
    for (const t of this.tanks) {
      if (!t.alive || !t.cmd.fire || t.cooldown > 0) continue;
      t.cooldown = R.tank.fireCooldown;
      const tw = normAngle(t.angle + t.turretAngle);
      const bx = t.x + Math.cos(tw) * (R.tank.radius + 6);
      const by = t.y + Math.sin(tw) * (R.tank.radius + 6);
      const bulletId = this.nextBulletId++;
      this.bullets.push({
        id: bulletId,
        x: bx, y: by,
        vx: Math.cos(tw) * R.bullet.speed,
        vy: Math.sin(tw) * R.bullet.speed,
        owner: t.id, ownerIndex: t.index,
        bouncesLeft: R.bullet.bounces,
        traveled: 0,
        range: R.bullet.range,
      });
      this.events.push({ type: "shot", bulletId, bouncesUsed: 0, x: bx, y: by, angle: tw, color: t.color, ownerId: t.id });
    }

    // 5) 子弹推进、反弹与碰撞（按 3px 细分步长避免穿透；撞墙/边界反弹，次数或射程用完消失）
    const br = R.bullet.radius;
    const tr = R.tank.radius;
    const aliveBullets = [];
    for (const b of this.bullets) {
      let dead = false;
      const speed = Math.hypot(b.vx, b.vy) || 1e-9;
      const total = speed * dt;
      const steps = Math.max(1, Math.ceil(total / 3));
      const stepLen = total / steps;
      for (let s = 0; s < steps && !dead; s++) {
        const curSpeed = Math.hypot(b.vx, b.vy) || 1e-9;
        const advance = Math.min(stepLen, b.range - b.traveled);
        b.x += (b.vx / curSpeed) * advance;
        b.y += (b.vy / curSpeed) * advance;
        b.traveled += advance;
        if (b.traveled >= b.range - 1e-9) {
          this.events.push({ type: "rangeEnd", x: b.x, y: b.y, ownerId: b.owner,
            bulletId: b.id, bouncesUsed: R.bullet.bounces - b.bouncesLeft });
          dead = true;
          break;
        }

        // 场地边界反弹
        let hitEdge = false;
        if (b.x < br) { b.x = br; b.vx = Math.abs(b.vx); hitEdge = true; }
        else if (b.x > ARENA.width - br) { b.x = ARENA.width - br; b.vx = -Math.abs(b.vx); hitEdge = true; }
        if (b.y < br) { b.y = br; b.vy = Math.abs(b.vy); hitEdge = true; }
        else if (b.y > ARENA.height - br) { b.y = ARENA.height - br; b.vy = -Math.abs(b.vy); hitEdge = true; }
        if (hitEdge) {
          if (b.bouncesLeft > 0) {
            b.bouncesLeft -= 1;
            this.events.push({ type: "bounce", x: b.x, y: b.y, ownerId: b.owner, bulletId: b.id, bouncesUsed: R.bullet.bounces - b.bouncesLeft, angle: Math.atan2(b.vy, b.vx) });
            continue;
          }
          this.events.push({ type: "wallHit", x: b.x, y: b.y, ownerId: b.owner, bulletId: b.id, bouncesUsed: R.bullet.bounces - b.bouncesLeft });
          dead = true;
          break;
        }

        // 胶囊墙体：沿最近点法线反射
        let hitWall = null;
        for (const w of this.walls) {
          const q = nearestOnSegment(b.x, b.y, w.x1, w.y1, w.x2, w.y2);
          let dx = b.x - q.x;
          let dy = b.y - q.y;
          let d = Math.hypot(dx, dy);
          const minD = br + w.t / 2;
          if (d > minD) continue;
          if (d < 1e-9) {
            const ex = w.x2 - w.x1;
            const ey = w.y2 - w.y1;
            const el = Math.hypot(ex, ey) || 1;
            dx = -ey / el; dy = ex / el; d = 1;
          }
          hitWall = { q, nx: dx / d, ny: dy / d, minD };
          break;
        }
        if (hitWall) {
          if (b.bouncesLeft > 0) {
            const push = hitWall.minD + 0.05;
            b.x = hitWall.q.x + hitWall.nx * push;
            b.y = hitWall.q.y + hitWall.ny * push;
            const dot = b.vx * hitWall.nx + b.vy * hitWall.ny;
            b.vx -= 2 * dot * hitWall.nx;
            b.vy -= 2 * dot * hitWall.ny;
            b.bouncesLeft -= 1;
            this.events.push({ type: "bounce", x: b.x, y: b.y, ownerId: b.owner, bulletId: b.id, bouncesUsed: R.bullet.bounces - b.bouncesLeft, angle: Math.atan2(b.vy, b.vx) });
            continue;
          }
          this.events.push({ type: "wallHit", x: b.x, y: b.y, ownerId: b.owner, bulletId: b.id, bouncesUsed: R.bullet.bounces - b.bouncesLeft });
          dead = true;
          break;
        }
        for (const t of this.tanks) {
          if (!t.alive || t.index === b.ownerIndex) continue;
          const dx = t.x - b.x;
          const dy = t.y - b.y;
          if (dx * dx + dy * dy > (tr + br) * (tr + br)) continue;
          const dmg = Math.min(t.hp, R.bullet.damage);
          t.hp = Math.max(0, t.hp - dmg);
          const shooter = this.stats[b.owner];
          if (shooter) {
            shooter.damage += dmg;
            shooter.hits += 1;
            this.tanks[b.ownerIndex].roundHits += 1;
            shooter.score += R.score.hit;
          }
          this.events.push({ type: "hit", x: b.x, y: b.y, targetId: t.id, shooterId: b.owner, bulletId: b.id, bouncesUsed: R.bullet.bounces - b.bouncesLeft, damage: dmg, hp: t.hp });
          if (t.hp <= 0) {
            t.alive = false;
            this.stats[t.id].deaths += 1;
            if (shooter) {
              shooter.kills += 1;
              shooter.score += R.score.kill;
            }
            this.events.push({ type: "kill", x: t.x, y: t.y, targetId: t.id, shooterId: b.owner, bulletId: b.id, bouncesUsed: R.bullet.bounces - b.bouncesLeft, color: t.color });
          }
          dead = true;
          break;
        }
      }
      if (!dead) aliveBullets.push(b);
    }
    this.bullets = aliveBullets;

    // 6) 回合结算
    this.roundTime += dt;
    const alive = this.tanks.filter((t) => t.alive);
    let winner = null;
    let reason = null;
    if (alive.length <= 1) {
      if (alive.length === 1) { winner = alive[0]; reason = "elimination"; }
      else reason = "draw";
    } else if (this.roundTime + 1e-9 >= R.round.timeLimit) {
      reason = "timeout";
      winner = [...alive].sort((a, b) =>
        b.hp - a.hp ||
        b.roundHits - a.roundHits ||
        a.index - b.index
      )[0];
    }

    if (reason) this.#finishRound(reason, winner);

    this.tick += 1;
    this.time += dt;
  }

  #finishRound(reason, winner) {
    const R = this.rules;
    if (winner) {
      this.stats[winner.id].roundsWon += 1;
      this.stats[winner.id].score += R.score.survive;
    }
    const roundEndEvent = {
      type: "roundEnd", round: this.round, reason,
      winnerId: winner ? winner.id : null,
      winnerName: winner ? winner.name : null,
      winnerColor: winner ? winner.color : null,
      scores: this.scoreMap(),
    };
    this.lastRoundEnd = roundEndEvent;
    this.events.push(roundEndEvent);
    this.bullets = [];
    if (this.roundLimit > 0 && this.round >= this.roundLimit) {
      this.phase = "finished";
      this.events.push({ type: "matchEnd", round: this.round, scores: this.scoreMap() });
      this.phaseTime = 0;
    } else {
      this.phase = "intermission";
      this.phaseTime = R.round.intermission;
    }
  }

  // 手动结束当前回合：按当前血量 → 本回合命中数 → 编号 判胜（同超时判胜），reason 默认 "manual"。
  endRound(reason = "manual") {
    if (this.phase !== "playing") return false;
    this.events = [];
    const alive = this.tanks.filter((t) => t.alive);
    let winner = null;
    if (alive.length === 1) winner = alive[0];
    else if (alive.length > 1) {
      winner = [...alive].sort((a, b) => b.hp - a.hp || b.roundHits - a.roundHits || a.index - b.index)[0];
    }
    this.#finishRound(reason, winner);
    return true;
  }

  scoreMap() {
    return Object.fromEntries(this.tanks.map(t => [t.id, this.stats[t.id].score]));
  }

  // 给策略进程的观测：只包含这一帧公开可见的信息，全部为纯 JSON 数据。
  observationFor(index) {
    const me = this.tanks[index];
    const R = this.rules;
    const tankView = (t) => ({
      id: t.id, name: t.name, color: t.color,
      x: t.x, y: t.y, angle: t.angle,
      turretAngle: t.turretAngle,
      turretWorld: normAngle(t.angle + t.turretAngle),
      hp: t.hp, maxHp: t.maxHp, alive: t.alive,
      vx: t.vx, vy: t.vy,
      radius: R.tank.radius,
    });
    return {
      tick: this.tick,
      time: this.time,
      dt: 1 / R.tickRate,
      round: this.round,
      phase: this.phase,
      roundTime: this.roundTime,
      timeLeft: Math.max(0, R.round.timeLimit - this.roundTime),
      arena: { width: ARENA.width, height: ARENA.height },
      walls: this.walls,
      rules: clone(R),
      mapSeed: this.mapSeed,
      me: { ...tankView(me), cooldown: me.cooldown, speed: R.tank.speed, turnSpeed: R.tank.turnSpeed, turretSpeed: R.tank.turretSpeed, reverseFactor: R.tank.reverseFactor },
      enemies: this.tanks.filter((t) => t.index !== index).map(tankView),
      bullets: this.bullets.map((b) => ({
        id: b.id, x: b.x, y: b.y, vx: b.vx, vy: b.vy, owner: b.owner,
        bouncesLeft: b.bouncesLeft, traveled: b.traveled, range: b.range,
      })),
      scores: this.scoreMap(),
      aliveCount: this.tanks.filter((t) => t.alive).length,
    };
  }

  snapshot() {
    const r = (v) => Math.round(v * 100) / 100;
    const R = this.rules;
    return {
      tick: this.tick,
      time: this.time,
      round: this.round,
      phase: this.phase,
      roundTime: r(this.roundTime),
      phaseTime: r(this.phaseTime),
      timeLimit: R.round.timeLimit,
      arena: { width: ARENA.width, height: ARENA.height },
      walls: this.walls,
      rules: clone(R),
      mapSeed: this.mapSeed,
      tanks: this.tanks.map((t) => ({
        id: t.id, name: t.name, color: t.color, index: t.index,
        x: r(t.x), y: r(t.y),
        angle: r(t.angle), turretAngle: r(t.turretAngle),
        turretWorld: r(normAngle(t.angle + t.turretAngle)),
        hp: t.hp, maxHp: t.maxHp, alive: t.alive,
        radius: R.tank.radius,
        cooldown: r(t.cooldown),
        score: this.stats[t.id].score,
        kills: this.stats[t.id].kills,
        roundWins: this.stats[t.id].roundsWon,
        hits: this.stats[t.id].hits,
        damage: this.stats[t.id].damage,
      })),
      bullets: this.bullets.map((b) => ({
        id: b.id, x: r(b.x), y: r(b.y), vx: b.vx, vy: b.vy, owner: b.owner,
        bouncesLeft: b.bouncesLeft, traveled: r(b.traveled), range: b.range,
      })),
      scores: this.scoreMap(),
      lastRoundEnd: this.lastRoundEnd,
      events: this.events,
    };
  }
}
