// engine.mjs —— 宿主唯一的权威模拟。
// 规则、碰撞、计分只在这里执行；策略进程永远拿不到这个模块，只能提交意图命令。
// 地图与可调参数由宿主（观战页/接口）设置，在每回合开始时生效；所有坦克共用同一套当前规则。
import { ARENA, DEFAULT_WALLS, SPAWN_SLOTS, nearestOnSegment } from "./maps.mjs";

import { circleEntry, firstSurface } from "./ballistics.mjs";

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
    speed: 200,         // px/s，throttle=1 时的前进速度（v2.14 默认均衡档）
    reverseFactor: 0.65, // 倒车速度比例
    turnSpeed: 3.3,      // rad/s，turn=1 时车体角速度
    turretSpeed: 4.4,    // rad/s，turret=1 时炮塔相对车体角速度
    fireCooldown: 0.25, // s，两发子弹最小间隔（所有坦克相同）
  }),
  bullet: Object.freeze({
    speed: 850,          // px/s（v2.14 默认均衡档）
    radius: 4.5,
    damage: 100,         // 默认与坦克血量相同：一击必杀
    bounces: 3,          // 最多反弹次数（撞墙/边界反弹，用完后再撞墙即消失）
    range: 1600,         // 子弹总飞行距离上限（px），超出即消失
  }),
  round: Object.freeze({
    timeLimit: 60,       // 回合时限（秒）
    intermission: 0.5,     // s，回合间隔（自动连开倒计时）
  }),
  // 可选「大逃杀模式」：回合开始即按 shrinkTime 从 initialRadius 持续缩到
  // finalRadius（0，安全区消失）；圈外伤害随缩圈进度从 damagePerSecond 线性升到 damageMax。
  // 圆心固定为场地中心；坦克/子弹仍按原规则移动和反弹，安全区不是墙。
  zone: Object.freeze({
    enabled: false,
    initialRadius: 640,
    finalRadius: 0,
    triggerAfter: 0,
    shrinkTime: 30,
    damagePerSecond: 10,
    damageMax: 30,
  }),
  score: Object.freeze({
    hit: 10,             // 命中一次
    kill: 50,            // 击毁一辆
    survive: 100,        // 回合胜者
  }),
});

// 允许宿主在界面/接口调整的参数（所有坦克共用；策略不能改）。target/prop 指向规则对象里的字段。
const TUNABLES = {
  speed:        { label: "移动速度", unit: "px/s",  min: 60,   max: 320, step: 5,    default: 200, target: "tank",   prop: "speed" },
  turnSpeed:    { label: "车体转向", unit: "rad/s", min: 1,    max: 8,   step: 0.1,  default: 3.3, target: "tank",   prop: "turnSpeed" },
  turretSpeed:  { label: "炮塔转速", unit: "rad/s", min: 1,    max: 10,  step: 0.1,  default: 4.4, target: "tank",   prop: "turretSpeed" },
  fireCooldown: { label: "开火间隔", unit: "秒/发", min: 0.15, max: 2,   step: 0.05, default: 0.25, target: "tank",   prop: "fireCooldown" },
  bulletSpeed:  { label: "子弹速度", unit: "px/s",  min: 120,  max: 900, step: 10,   default: 850, target: "bullet", prop: "speed" },
  damage:       { label: "子弹伤害", unit: "",      min: 5,    max: 400, step: 5,    default: 100, target: "bullet", prop: "damage" },
  maxHp:        { label: "坦克血量", unit: "",      min: 40,   max: 400, step: 10,   default: 100, target: "tank",   prop: "maxHp" },
  bounces:      { label: "反弹次数", unit: "次",    min: 0,    max: 6,   step: 1,    default: 3,   target: "bullet", prop: "bounces" },
  range:        { label: "子弹射程", unit: "px",    min: 200,  max: 2400, step: 50,  default: 1600, target: "bullet", prop: "range" },
  timeLimit:    { label: "回合时限", unit: "秒",    min: 10,   max: 300, step: 5,    default: 60,  target: "round",  prop: "timeLimit" },
  intermission: { label: "连开间隔", unit: "秒",    min: 0.5,  max: 10,  step: 0.5,  default: 0.5, target: "round",  prop: "intermission" },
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
    zone: { ...RULES.zone },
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
    // 可选大逃杀模式：enabled 为布尔值，其余字段为固定规则常量（不是滑条参数）。
    if (overrides.zone && typeof overrides.zone === "object") {
      rules.zone = normalizeZone({ ...rules.zone, ...overrides.zone });
    }
    if (overrides.battleRoyale !== undefined) {
      rules.zone = normalizeZone({ ...rules.zone, enabled: overrides.battleRoyale === true });
    }
  }
  return rules;
}

function normalizeZone(input = {}) {
  const R = RULES.zone;
  const finite = (v, fallback) => typeof v === "number" && Number.isFinite(v) ? v : fallback;
  const enabled = input.enabled === true;
  const initialRadius = clamp(finite(Number(input.initialRadius), R.initialRadius), 80, 700);
  const finalRadius = clamp(finite(Number(input.finalRadius), R.finalRadius), 0, initialRadius - 20);
  const triggerAfter = clamp(finite(Number(input.triggerAfter), R.triggerAfter), 0, 600);
  const shrinkTime = clamp(finite(Number(input.shrinkTime), R.shrinkTime), 0.1, 120);
  const damagePerSecond = clamp(finite(Number(input.damagePerSecond), R.damagePerSecond), 0.1, 500);
  const damageMax = clamp(Math.max(damagePerSecond, finite(Number(input.damageMax), R.damageMax)), damagePerSecond, 500);
  const r3 = (v) => Math.round(v * 1000) / 1000;
  return { enabled, initialRadius: r3(initialRadius), finalRadius: r3(finalRadius), triggerAfter: r3(triggerAfter), shrinkTime: r3(shrinkTime), damagePerSecond: r3(damagePerSecond), damageMax: r3(damageMax) };
}

// 大逃杀圈伤：随缩圈进度从基础值线性升到上限。
function zoneDamagePerSecond(z, radius) {
  if (!z.enabled) return z.damagePerSecond;
  const span = z.initialRadius - z.finalRadius;
  const progress = span > 1e-9 ? clamp((z.initialRadius - radius) / span, 0, 1) : 1;
  return z.damagePerSecond + (z.damageMax - z.damagePerSecond) * progress;
}

// 从完整规则里取出可调参数的扁平值（给界面/接口显示）。
export function tuningValues(rules) {
  const out = {};
  for (const [key, meta] of Object.entries(TUNING)) out[key] = rules[meta.target][meta.prop];
  return out;
}

function normalizeRules(input) {
  if (!input || typeof input !== "object") return makeRules();
  if (input.tank || input.bullet || input.round) {
    const merged = {
      ...RULES,
      tank: { ...RULES.tank, ...(input.tank || {}) },
      bullet: { ...RULES.bullet, ...(input.bullet || {}) },
      round: { ...RULES.round, ...(input.round || {}) },
      zone: { ...RULES.zone, ...(input.zone || {}) },
    };
    const flat = {};
    for (const [key, meta] of Object.entries(TUNING)) flat[key] = merged[meta.target][meta.prop];
    return makeRules({ ...flat, zone: merged.zone, ...(input.battleRoyale !== undefined ? { battleRoyale: input.battleRoyale } : {}) });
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

function spawnRng(mapSeed, round) {
  let a = (Number(mapSeed) >>> 0) ^ Math.imul(Number(round) >>> 0, 0x9e3779b1) ^ 0xa5a5a5a5;
  return function () {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// 每回合随机把出生位分配给坦克：4 人固定用四个角但随机换角；2/3 人随机角；5~8 人补边中点，6 人只取对边。
function spawnForRound(count, round, mapSeed) {
  const rng = spawnRng(mapSeed, round);
  const corners = [0, 2, 4, 6];
  const edges = [1, 3, 5, 7];
  const shuffle = (arr) => {
    for (let i = arr.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      [arr[i], arr[j]] = [arr[j], arr[i]];
    }
    return arr;
  };
  let slots;
  if (count === 4) slots = [...corners];
  else if (count === 2) slots = rng() < 0.5 ? [0, 4] : [2, 6];
  else if (count === 3) slots = shuffle([...corners]).slice(0, 3);
  else if (count === 6) slots = [...corners, ...(rng() < 0.5 ? [1, 5] : [3, 7])];
  else slots = [...corners, ...shuffle([...edges]).slice(0, Math.max(0, count - 4))];
  shuffle(slots);
  return slots.map((slot) => SPAWN_SLOTS[slot]);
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

// 存活坦克中本回合击杀数唯一最高者获胜；并列或无人击杀返回 null（平局）。
function leadingByRoundKills(alive) {
  let best = -1, winner = null, tied = false;
  for (const t of alive) {
    const k = t.roundKills || 0;
    if (k > best) { best = k; winner = t; tied = false; }
    else if (k === best) tied = true;
  }
  return tied ? null : winner;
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
      roundKills: 0, roundHits: 0,
      cmd: { throttle: 0, turn: 0, turret: 0, fire: false },
    }));
    if (new Set(this.tanks.map(t => t.id)).size !== bots.length) throw new Error("机器人 id 重复");
    this.stats = Object.create(null);
    for (const t of this.tanks) {
      this.stats[t.id] = { score: 0, kills: 0, deaths: 0, damage: 0, hits: 0, roundsWon: 0, roundsDrawn: 0, roundsLost: 0 };
    }
    this.bullets = [];
    this.nextBulletId = 1;
    this.tick = 0;
    this.time = 0;
    this.round = 0;
    this.roundTime = 0;
    this.phase = "idle"; // idle | playing | paused | intermission | waiting | finished
    this.pausedFrom = null;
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
    this.#resetZone();
    this.round = 0;
    this.phase = "idle";
    this.roundTime = 0;
    this.phaseTime = 0;
    this.bullets = [];
    const previewSpawns = spawnForRound(this.tanks.length, 1, this.mapSeed);
    for (const t of this.tanks) {
      const s = previewSpawns[t.index];
      t.x = s.x; t.y = s.y; t.angle = normAngle(s.angle); t.turretAngle = 0;
      t.maxHp = this.rules.tank.maxHp; t.hp = t.maxHp; t.alive = true;
      t.cooldown = 0; t.vx = 0; t.vy = 0;
      t.roundKills = 0; t.roundHits = 0;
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
    this.#resetZone();
    const spawns = [];
    const roundSpawns = spawnForRound(this.tanks.length, this.round, this.mapSeed);
    for (const t of this.tanks) {
      const s = roundSpawns[t.index];
      t.x = s.x; t.y = s.y; t.angle = normAngle(s.angle);
      t.turretAngle = 0;
      t.maxHp = this.rules.tank.maxHp;
      t.hp = t.maxHp;
      t.alive = true;
      t.cooldown = 0;
      t.vx = 0; t.vy = 0;
      t.cmd = { throttle: 0, turn: 0, turret: 0, fire: false };
      t.roundHits = 0;
      t.roundKills = 0;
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
    this.pausedFrom = null;
    this.bullets = [];
    this.nextBulletId = 1;
    this.lastRoundEnd = null;
    this.events = [];
    for (const id of Object.keys(this.stats)) {
      this.stats[id] = { score: 0, kills: 0, deaths: 0, damage: 0, hits: 0, roundsWon: 0, roundsDrawn: 0, roundsLost: 0 };
    }
    return this.startRound();
  }

  pause() {
    if (this.phase !== "playing" && this.phase !== "intermission") return false;
    this.pausedFrom = this.phase;
    this.phase = "paused";
    this.events = [];
    return true;
  }

  resume() {
    if (this.phase !== "paused") return false;
    this.phase = this.pausedFrom;
    this.pausedFrom = null;
    return true;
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
      // 贴墙时把炮口截到首个接触面，避免从胶囊内部或场外发射。
      const muzzle = R.tank.radius + 6;
      const stop = firstSurface(t.x, t.y, Math.cos(tw), Math.sin(tw), muzzle, R.bullet.radius, ARENA, this.walls);
      const offset = stop ? Math.max(0, stop.d - 1e-7) : muzzle;
      const bx = t.x + Math.cos(tw) * offset;
      const by = t.y + Math.sin(tw) * offset;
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

    // 5) 连续求最近接触。反射后用完本帧剩余路程，射程只扣实际飞行距离。
    const br = R.bullet.radius;
    const aliveBullets = [];
    for (const b of this.bullets) {
      let dead = false;
      const speed = Math.hypot(b.vx, b.vy);
      let remaining = speed * dt;
      while (!dead && remaining > 1e-9) {
        const ux = b.vx / speed, uy = b.vy / speed;
        const limit = Math.min(remaining, b.range - b.traveled);
        const surface = firstSurface(b.x, b.y, ux, uy, limit, br, ARENA, this.walls);
        let advance = surface?.d ?? limit;
        let target = null;
        for (const t of this.tanks) {
          if (!t.alive || t.index === b.ownerIndex) continue;
          const r = R.tank.radius + br;
          const d = (t.x-b.x)**2 + (t.y-b.y)**2 <= r*r ? 0 :
            circleEntry(b.x, b.y, ux, uy, t.x, t.y, r);
          if (d < advance) { advance = d; target = t; }
        }
        b.x += ux * advance;
        b.y += uy * advance;
        b.traveled += advance;
        remaining -= advance;
        if (b.traveled >= b.range - 1e-9) {
          this.events.push({ type: "rangeEnd", x: b.x, y: b.y, ownerId: b.owner,
            bulletId: b.id, bouncesUsed: R.bullet.bounces - b.bouncesLeft });
          dead = true;
        } else if (target) {
          const t = target;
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
              this.tanks[b.ownerIndex].roundKills += 1;
            }
            this.events.push({ type: "kill", x: t.x, y: t.y, targetId: t.id, shooterId: b.owner, bulletId: b.id, bouncesUsed: R.bullet.bounces - b.bouncesLeft, color: t.color });
          }
          dead = true;
        } else if (surface) {
          const { nx, ny } = surface;
          if (b.bouncesLeft > 0) {
            const dot = b.vx * nx + b.vy * ny;
            b.vx -= 2 * dot * nx;
            b.vy -= 2 * dot * ny;
            b.bouncesLeft--;
            this.events.push({ type: "bounce", x: b.x, y: b.y, ownerId: b.owner, bulletId: b.id,
              bouncesUsed: R.bullet.bounces - b.bouncesLeft, angle: Math.atan2(b.vy, b.vx) });
          } else {
            this.events.push({ type: "wallHit", x: b.x, y: b.y, ownerId: b.owner,
              bulletId: b.id, bouncesUsed: R.bullet.bounces - b.bouncesLeft });
            dead = true;
          }
        }
      }
      if (!dead) aliveBullets.push(b);
    }
    this.bullets = aliveBullets;

    // 6) 可选的大逃杀安全区
    this.roundTime += dt;
    if (this.zone.phase !== "off") this.#stepZone(dt);

    // 7) 回合结算
    const alive = this.tanks.filter((t) => t.alive);
    let winner = null;
    let reason = null;
    let decidedBy = null;
    if (alive.length <= 1) {
      if (alive.length === 1) { winner = alive[0]; reason = "elimination"; decidedBy = "elimination"; }
      else reason = "draw";
    } else if (this.roundTime + 1e-9 >= R.round.timeLimit) {
      reason = "timeout";
      winner = leadingByRoundKills(alive);
      decidedBy = winner ? "kills" : null;
    }

    if (reason) this.#finishRound(reason, winner, decidedBy);

    this.tick += 1;
    this.time += dt;
  }

  #resetZone() {
    const z = this.rules.zone;
    this.zone = {
      phase: z.enabled ? "waiting" : "off",
      radius: z.enabled ? z.initialRadius : 0,
      shrinkElapsed: 0,
    };
  }

  #zoneView() {
    const z = this.rules.zone;
    const st = this.zone;
    const waiting = st.phase === "waiting";
    const shrinking = st.phase === "shrinking";
    const timeToShrink = waiting ? Math.max(0, z.triggerAfter - this.roundTime) : 0;
    const shrinkRemaining = shrinking ? Math.max(0, z.shrinkTime - st.shrinkElapsed) : 0;
    const r3 = (v) => Math.round(v * 1000) / 1000;
    return {
      enabled: z.enabled,
      x: ARENA.width / 2,
      y: ARENA.height / 2,
      radius: r3(st.radius),
      initialRadius: z.initialRadius,
      finalRadius: z.finalRadius,
      phase: st.phase,
      shrinking,
      triggerAfter: z.triggerAfter,
      timeToShrink: r3(timeToShrink),
      shrinkRemaining: r3(shrinkRemaining),
      damagePerSecond: r3(zoneDamagePerSecond(z, st.radius)),
      damageMax: z.damageMax,
    };
  }

  #stepZone(dt) {
    const Z = this.rules.zone;
    const st = this.zone;
    const cx = ARENA.width / 2;
    const cy = ARENA.height / 2;
    const r3 = (v) => Math.round(v * 1000) / 1000;
    // 固定倒计时：回合开始 triggerAfter 秒后（默认 0 即开局立即）开始缩圈，击杀不会重置。
    if (st.phase === "waiting") {
      if (this.roundTime + 1e-9 >= Z.triggerAfter) {
        st.phase = "shrinking";
        st.shrinkElapsed = 0;
        this.events.push({ type: "zoneStart", x: cx, y: cy, radius: Z.initialRadius, time: r3(this.roundTime) });
      }
    }
    if (st.phase === "shrinking") {
      st.shrinkElapsed = Math.min(Z.shrinkTime, st.shrinkElapsed + dt);
      const p = Z.shrinkTime > 0 ? st.shrinkElapsed / Z.shrinkTime : 1;
      st.radius = Z.initialRadius + (Z.finalRadius - Z.initialRadius) * p;
      if (st.shrinkElapsed >= Z.shrinkTime - 1e-9) {
        st.radius = Z.finalRadius;
        st.phase = "final";
        this.events.push({ type: "zoneFinal", x: cx, y: cy, radius: Z.finalRadius, time: r3(this.roundTime) });
      }
    }
    if (st.phase === "shrinking" || st.phase === "final") {
      const dps = zoneDamagePerSecond(Z, st.radius) * dt;
      for (const t of this.tanks) {
        if (!t.alive || Math.hypot(t.x - cx, t.y - cy) <= st.radius) continue;
        t.hp = Math.max(0, t.hp - dps);
        if (t.hp <= 1e-9) {
          t.hp = 0;
          t.alive = false;
          this.stats[t.id].deaths += 1;
          this.events.push({
            type: "kill", x: t.x, y: t.y, targetId: t.id, shooterId: null,
            bulletId: null, bouncesUsed: 0, color: t.color, cause: "zone",
          });
        }
      }
    }
  }

  #finishRound(reason, winner, decidedBy = null) {
    const R = this.rules;
    if (winner) {
      this.stats[winner.id].roundsWon += 1;
      this.stats[winner.id].score += R.score.survive;
      for (const t of this.tanks) if (t !== winner) this.stats[t.id].roundsLost += 1;
    } else {
      for (const t of this.tanks) this.stats[t.id].roundsDrawn += 1;
    }
    const roundEndEvent = {
      type: "roundEnd", round: this.round, reason, decidedBy,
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

  // 手动结束当前回合：剩 1 辆存活直接获胜；多辆存活按存活者本回合击杀数唯一最高者获胜，并列或全灭平局。
  endRound(reason = "manual") {
    if (this.phase !== "playing") return false;
    this.events = [];
    const alive = this.tanks.filter((t) => t.alive);
    let winner = null;
    let decidedBy = null;
    if (alive.length === 1) { winner = alive[0]; decidedBy = "elimination"; }
    else if (alive.length > 1) { winner = leadingByRoundKills(alive); decidedBy = winner ? "kills" : null; }
    this.#finishRound(reason, winner, decidedBy);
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
      zone: this.#zoneView(),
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
      pausedFrom: this.pausedFrom,
      timeLimit: R.round.timeLimit,
      timeLeft: r(Math.max(0, R.round.timeLimit - this.roundTime)),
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
        roundsDrawn: this.stats[t.id].roundsDrawn,
        roundsLost: this.stats[t.id].roundsLost,
        hits: this.stats[t.id].hits,
        damage: this.stats[t.id].damage,
      })),
      bullets: this.bullets.map((b) => ({
        id: b.id, x: r(b.x), y: r(b.y), vx: b.vx, vy: b.vy, owner: b.owner,
        bouncesLeft: b.bouncesLeft, traveled: r(b.traveled), range: b.range,
      })),
      scores: this.scoreMap(),
      zone: this.#zoneView(),
      lastRoundEnd: this.lastRoundEnd,
      events: this.events,
    };
  }
}
