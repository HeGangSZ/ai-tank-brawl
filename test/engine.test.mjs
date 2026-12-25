import { test } from "node:test";
import assert from "node:assert/strict";
import { GameEngine, RULES, WALLS, sanitizeCommand, normAngle, makeRules, tuningValues, TUNING } from "../engine.mjs";
import { generateMap, distPointSegment, SPAWN_SLOTS } from "../maps.mjs";

const DT = 1 / RULES.tickRate;
const idle = { throttle: 0, turn: 0, turret: 0, fire: false };

function makeBots(n) {
  const colors = ["#f59e0b", "#8b5cf6", "#0ea5e9", "#10b981", "#ef4444", "#ec4899", "#eab308", "#64748b"];
  return Array.from({ length: n }, (_, i) => ({ id: "b" + i, name: "B" + i, color: colors[i] }));
}

test("规则常量被冻结，策略无法通过接口改写", () => {
  assert.ok(Object.isFrozen(RULES));
  assert.ok(Object.isFrozen(RULES.tank));
  assert.ok(Object.isFrozen(RULES.bullet));
  assert.ok(Object.isFrozen(RULES.round));
  assert.ok(Object.isFrozen(WALLS));
  assert.ok(Object.isFrozen(WALLS[0]));
  assert.equal(RULES.tank.fireCooldown, 0.25);
  assert.equal(RULES.tank.speed, 200);
  assert.equal(RULES.tank.turnSpeed, 3.3);
  assert.equal(RULES.tank.turretSpeed, 4.4);
  assert.equal(RULES.bullet.speed, 850);
  assert.equal(RULES.bullet.damage, 100);
  assert.equal(RULES.bullet.damage, RULES.tank.maxHp); // 默认一击必杀
  assert.throws(() => { RULES.tank.speed = 999; }, TypeError);
  assert.throws(() => { WALLS[0].x1 = 0; }, TypeError);
  const cmd = sanitizeCommand({ throttle: 50, turn: -50, turret: 50, fire: true, speed: 9999, fireRate: 100 });
  assert.deepEqual(cmd, { throttle: 1, turn: -1, turret: 1, fire: true });
  assert.deepEqual(sanitizeCommand({ throttle: "1", turn: NaN, turret: Infinity, fire: 1 }), { throttle: 0, turn: 0, turret: 0, fire: false });
  assert.deepEqual(sanitizeCommand(null), { throttle: 0, turn: 0, turret: 0, fire: false });
  assert.deepEqual(sanitizeCommand([1, 2, 3]), { throttle: 0, turn: 0, turret: 0, fire: false });
});

test("越界与额外字段不改变速度、血量或其它规则", () => {
  const a = new GameEngine({ bots: makeBots(2) });
  const b = new GameEngine({ bots: makeBots(2) });
  for (let i = 0; i < 30; i++) {
    a.step(DT, [{ throttle: 1, turn: 0, turret: 0, fire: false }, idle]);
    b.step(DT, [{ throttle: 999, turn: 0, turret: 0, fire: false, speed: 9999, fireCooldown: 0, fireRate: 999, hp: 1e9 }, idle]);
  }
  assert.ok(Math.abs(a.tanks[0].x - b.tanks[0].x) < 1e-9);
  assert.ok(Math.abs(a.tanks[0].y - b.tanks[0].y) < 1e-9);
  assert.ok(Math.abs(a.tanks[0].angle - b.tanks[0].angle) < 1e-9);
  assert.equal(a.tanks[0].hp, 100);
  assert.equal(b.tanks[0].hp, 100);
});

test("射速对所有坦克一致，只由宿主冷却决定", () => {
  const e = new GameEngine({ bots: makeBots(2) });
  let shots = 0;
  for (let i = 0; i < 120; i++) {
    e.step(DT, [{ throttle: 0, turn: 0, turret: 0, fire: true, fireCooldown: 0, cooldown: -100 }, idle]);
    shots += e.events.filter((ev) => ev.type === "shot" && ev.ownerId === "b0").length;
  }
  assert.equal(shots, 8); // 默认均衡档冷却 0.25s：2 秒内 0、0.25、…、1.75 秒共 8 发
});

test("命中、伤害、击杀与计分走宿主规则", () => {
  // 用 20 伤害（5 发击毁）验证逐步扣血；默认一击必杀见下一个测试
  const e = new GameEngine({ bots: makeBots(3), rules: makeRules({ damage: 20 }) });
  // 使用场地上沿的无遮挡射线，独立于风车布局。
  const hpLog = [];
  Object.assign(e.tanks[1], {x:400,y:40,angle:0});
  Object.assign(e.tanks[2], {x:800,y:40});
  let guard = 0;
  while (e.tanks[2].alive && guard++ < 1200) {
    const a = e.tanks[1];
    const b = e.tanks[2];
    const want = Math.atan2(b.y - a.y, b.x - a.x);
    const err = normAngle(want - (a.angle + a.turretAngle));
    e.step(DT, [
      idle,
      { throttle: 0, turn: 0, turret: Math.max(-1, Math.min(1, err * 5)), fire: Math.abs(err) < 0.02 },
      idle,
    ]);
    const hp = e.tanks[2].hp;
    if (hp !== (hpLog.length ? hpLog[hpLog.length - 1] : 100)) hpLog.push(hp);
  }
  assert.equal(e.tanks[2].alive, false);
  assert.deepEqual(hpLog, [80, 60, 40, 20, 0]);
  assert.equal(e.stats.b1.hits, 5);
  assert.equal(e.stats.b1.damage, 100);
  assert.equal(e.stats.b1.kills, 1);
  assert.equal(e.stats.b1.score, 100); // 5 次命中 ×10 + 击毁 50（b0 还活着，回合未结束）
  assert.equal(e.stats.b2.deaths, 1);
  assert.equal(e.phase, "playing");
});

test("默认参数：子弹伤害等于血量，一击必杀", () => {
  assert.equal(RULES.bullet.damage, 100);
  assert.equal(RULES.tank.maxHp, 100);
  const e = new GameEngine({ bots: makeBots(3) });
  Object.assign(e.tanks[1], {x:400,y:40,angle:0});
  Object.assign(e.tanks[2], {x:800,y:40});
  let guard = 0;
  while (e.tanks[2].alive && guard++ < 600) {
    const a = e.tanks[1];
    const b = e.tanks[2];
    const want = Math.atan2(b.y - a.y, b.x - a.x);
    const err = normAngle(want - (a.angle + a.turretAngle));
    e.step(DT, [
      idle,
      { throttle: 0, turn: 0, turret: Math.max(-1, Math.min(1, err * 5)), fire: Math.abs(err) < 0.02 },
      idle,
    ]);
  }
  assert.equal(e.tanks[2].alive, false);
  assert.equal(e.stats.b1.hits, 1);
  assert.equal(e.stats.b1.damage, 100);
  assert.equal(e.stats.b1.kills, 1);
  assert.equal(e.stats.b1.score, RULES.score.hit + RULES.score.kill); // 命中 10 + 击毁 50
  assert.equal(e.stats.b2.deaths, 1);
  assert.equal(e.phase, "playing");
});

test("回合超时结算、胜者奖励、回合上限与等待/手动开下一回合", () => {
  const e = new GameEngine({ bots: makeBots(3), roundLimit: 1 });
  e.roundTime = RULES.round.timeLimit - DT / 2;
  e.step(DT, [idle, idle, idle]);
  const end = e.events.find((ev) => ev.type === "roundEnd");
  assert.ok(end);
  assert.equal(end.reason, "timeout");
  assert.equal(end.winnerId, null); // 时限到仍有多辆存活：平局，不挑胜者
  assert.equal(end.winnerName, null);
  assert.equal(e.stats.b0.score, 0);
  for (const t of e.tanks) {
    assert.equal(e.stats[t.id].roundsDrawn, 1);
    assert.equal(e.stats[t.id].roundsWon, 0);
    assert.equal(e.stats[t.id].roundsLost, 0);
  }
  assert.equal(e.phase, "finished");
  assert.ok(e.events.some((ev) => ev.type === "matchEnd"));
  e.step(DT, []);
  assert.equal(e.phase, "finished");

  const e2 = new GameEngine({ bots: makeBots(2), roundLimit: 3 });
  e2.roundTime = RULES.round.timeLimit - DT / 2;
  e2.step(DT, [idle, idle]);
  assert.equal(e2.phase, "intermission");
  assert.equal(e2.lastRoundEnd.reason, "timeout");
  const endSnapshot = e2.snapshot();
  assert.equal(endSnapshot.lastRoundEnd.winnerId, null);
  for (let i = 0; i < Math.ceil(RULES.round.intermission * RULES.tickRate) + 2; i++) e2.step(DT, []);
  assert.equal(e2.round, 1);
  assert.equal(e2.phase, "waiting");
  e2.step(DT, [idle, idle]); // waiting 不自动开始
  assert.equal(e2.round, 1);
  assert.equal(e2.startRound(), true);
  assert.equal(e2.round, 2);
  assert.equal(e2.phase, "playing");
  assert.equal(e2.tanks[0].hp, 100);
  assert.equal(e2.tanks[0].cooldown, 0);

  const idleEngine = new GameEngine({ bots: makeBots(2), autoStart: false });
  assert.equal(idleEngine.phase, "idle");
  assert.equal(idleEngine.round, 0);
  const beforeX = idleEngine.tanks[0].x;
  idleEngine.step(DT, [{ throttle: 1, turn: 0, turret: 0, fire: true }, idle]);
  assert.equal(idleEngine.tanks[0].x, beforeX); // 未开始不推进
  assert.equal(idleEngine.startRound(), true);
  assert.equal(idleEngine.round, 1);
  assert.equal(idleEngine.phase, "playing");
});

test("坦克始终不会穿墙或越界", () => {
  const e = new GameEngine({ bots: makeBots(4) });
  const cmds = [
    { throttle: 1, turn: 0.15, turret: 0.3, fire: true },
    { throttle: 1, turn: -0.4, turret: -0.2, fire: true },
    { throttle: 1, turn: 0.7, turret: 0.5, fire: true },
    { throttle: -1, turn: 0.2, turret: 0.1, fire: true },
  ];
  for (let i = 0; i < 900; i++) {
    e.step(DT, cmds);
    for (const t of e.tanks) {
      assert.ok(t.x >= RULES.tank.radius - 1e-6 && t.x <= RULES.width - RULES.tank.radius + 1e-6);
      assert.ok(t.y >= RULES.tank.radius - 1e-6 && t.y <= RULES.height - RULES.tank.radius + 1e-6);
      for (const w of WALLS) {
        const clearance = distPointSegment(t.x, t.y, w) - w.t / 2;
        assert.ok(clearance >= RULES.tank.radius - 1e-3, `tank ${t.id} overlaps wall at tick ${i}: ${clearance}`);
      }
    }
  }
});

test("策略观测只含公开快照，改动观测不影响引擎", () => {
  const e = new GameEngine({ bots: makeBots(2) });
  const before = JSON.stringify(e.snapshot().tanks);
  const obs = e.observationFor(0);
  assert.deepEqual(
    Object.keys(obs).sort(),
    ["aliveCount", "arena", "bullets", "dt", "enemies", "mapSeed", "me", "phase", "round", "roundTime", "rules", "scores", "tick", "time", "timeLeft", "walls", "zone"].sort()
  );
  assert.equal(obs.enemies.length, 1);
  assert.equal("cooldown" in obs.enemies[0], false); // 不暴露对手内部冷却
  assert.throws(() => { obs.walls[0].x1 = 0; }, TypeError);
  obs.me.x = 99999;
  obs.me.hp = 1e9;
  obs.enemies[0].hp = 0;
  obs.scores.b1 = 1e9;
  assert.equal(obs.zone.enabled, false);
  obs.zone.radius = 99999;
  assert.equal(JSON.stringify(e.snapshot().tanks), before);
  assert.equal(e.stats.b1.score, 0);
  assert.equal(e.snapshot().zone.radius, 0);
  assert.equal(JSON.parse(JSON.stringify(obs)).me.speed, RULES.tank.speed);
});

test("相同输入产生完全相同的对局（确定性）", () => {
  function run() {
    const e = new GameEngine({ bots: makeBots(4), roundLimit: 2 });
    for (let i = 0; i < 1800 && e.phase !== "finished"; i++) {
      const cmds = e.tanks.map((t, k) => ({
        throttle: 1,
        turn: Math.sin(i * 0.01 + k) > 0 ? 0.6 : -0.6,
        turret: Math.cos(i * 0.013 + k * 2) > 0 ? 0.8 : -0.8,
        fire: i % 30 < 10,
      }));
      e.step(DT, cmds);
    }
    return JSON.stringify(e.snapshot());
  }
  assert.equal(run(), run());
});

test("机器人数量限制为 2..8", () => {
  assert.throws(() => new GameEngine({ bots: makeBots(1) }));
  assert.throws(() => new GameEngine({ bots: makeBots(9) }));
  const e = new GameEngine({ bots: makeBots(8) });
  assert.equal(e.tanks.length, 8);
});

test("可调参数：裁剪/步进/缺省，改后只影响下一回合且所有坦克共用", () => {
  assert.ok(Object.isFrozen(TUNING));
  assert.equal("speed" in TUNING, true);
  const r = makeRules({ speed: 999, fireCooldown: 0.2, damage: 33, maxHp: 240, bulletSpeed: 600, turnSpeed: "abc" });
  assert.equal(r.tank.speed, 320); // 超上限裁剪
  assert.equal(r.tank.fireCooldown, 0.2);
  assert.equal(r.bullet.damage, 35); // 33 按 step 5 取整
  assert.equal(r.tank.maxHp, 240);
  assert.equal(r.bullet.speed, 600);
  assert.equal(r.tank.turnSpeed, 3.3); // 非法值回退默认均衡档
  assert.equal(tuningValues(r).speed, 320);
  r.tank.speed = 1;
  assert.equal(RULES.tank.speed, 200); // 默认常量不受影响

  const e = new GameEngine({ bots: makeBots(2), autoStart: false });
  e.configure({ rules: makeRules({ speed: 300, fireCooldown: 0.2, damage: 35, maxHp: 240 }), walls: generateMap(12345).walls, mapSeed: 12345 });
  assert.equal(e.tanks[0].hp, 240);
  assert.equal(e.tanks[0].maxHp, 240);
  assert.equal(e.startRound(), true);
  assert.equal(e.mapSeed, 12345);
  const obs = e.observationFor(0);
  assert.equal(obs.rules.tank.speed, 300);
  assert.equal(obs.rules.bullet.damage, 35);
  assert.equal(obs.mapSeed, 12345);
  assert.equal(obs.walls.length, e.walls.length);
  assert.equal(obs.rules.tank.maxHp, 240);

  // 速度、射速在宿主生效（所有坦克一致）
  const fast = new GameEngine({ bots: makeBots(2), rules: makeRules({ speed: 300 }) });
  const base = new GameEngine({ bots: makeBots(2) });
  const fast2 = new GameEngine({ bots: makeBots(2), rules: makeRules({ fireCooldown: 0.2 }) });
  const startFast = { x: fast.tanks[0].x, y: fast.tanks[0].y };
  const startBase = { x: base.tanks[0].x, y: base.tanks[0].y };
  for (let i = 0; i < 12; i++) {
    fast.step(DT, [{ throttle: 1, turn: 0, turret: 0, fire: false }, idle]);
    base.step(DT, [{ throttle: 1, turn: 0, turret: 0, fire: false }, idle]);
  }
  let fastShots = 0;
  for (let i = 0; i < 120; i++) {
    fast2.step(DT, [{ throttle: 0, turn: 0, turret: 0, fire: true }, idle]);
    fastShots += fast2.events.filter((ev) => ev.type === "shot" && ev.ownerId === "b0").length;
  }
  const df = Math.hypot(fast.tanks[0].x - startFast.x, fast.tanks[0].y - startFast.y);
  const db = Math.hypot(base.tanks[0].x - startBase.x, base.tanks[0].y - startBase.y);
  assert.ok(Math.abs(df / db - 300 / RULES.tank.speed) < 0.02);
  assert.equal(fastShots, 10); // 2 秒 / 0.2 秒间隔
  // 同一对局里所有坦克读到同一套规则
  assert.equal(fast.observationFor(0).rules.tank.speed, fast.observationFor(1).rules.tank.speed);
});

test("动态地图：用生成地图跑对抗，坦克不穿墙且不会卡死出生点", () => {
  const map = generateMap(777);
  assert.ok(map.seed === 777);
  const e = new GameEngine({ bots: makeBots(4), walls: map.walls, mapSeed: map.seed });
  const cmds = [
    { throttle: 1, turn: 0.2, turret: 0.3, fire: true },
    { throttle: 1, turn: -0.5, turret: -0.2, fire: true },
    { throttle: 1, turn: 0.9, turret: 0.5, fire: true },
    { throttle: -1, turn: 0.3, turret: 0.1, fire: true },
  ];
  for (let i = 0; i < 600; i++) {
    e.step(DT, cmds);
    for (const t of e.tanks) {
      assert.ok(t.x >= 16 - 1e-6 && t.x <= RULES.width - 16 + 1e-6);
      assert.ok(t.y >= 16 - 1e-6 && t.y <= RULES.height - 16 + 1e-6);
      for (const w of map.walls) {
        assert.ok(distPointSegment(t.x, t.y, w) - w.t / 2 >= 16 - 1e-3);
      }
    }
  }
});

test("配置原子生效，结束后重开清分，非法时间不污染帧", () => {
  const e = new GameEngine({ bots:makeBots(2), roundLimit:1 });
  const map = generateMap(42);
  e.configure({ rules:{ maxHp:160 }, walls:map.walls, mapSeed:42 });
  assert.throws(() => e.configure({rules:{maxHp:220}, walls:[{t:NaN}]}));
  assert.equal(e.mapSeed, 0);
  assert.equal(e.rules.tank.maxHp, 100);
  for (const dt of [0,NaN,Infinity,-1]) assert.throws(() => e.step(dt));
  assert.equal(e.tick, 0);
  e.roundTime = RULES.round.timeLimit-DT;
  e.step(DT);
  assert.equal(e.startRound(), false);
  e.restartMatch();
  assert.equal(e.mapSeed, 42);
  assert.equal(e.tanks[0].hp, 160);
  assert.equal(e.stats.b0.score, 0);
  assert.equal(e.lastRoundEnd, null);
  assert.equal(e.tick, 0);
  assert.deepEqual(e.events.map(v=>v.type), ["roundStart"]);
});

test("同帧互杀为平局，伤害只计实际扣血，每个事件只结算一次", () => {
  const e = new GameEngine({bots:makeBots(2),rules:{damage:400},roundLimit:1});
  Object.assign(e.tanks[0], {x:100,y:350,angle:0});
  Object.assign(e.tanks[1], {x:140,y:350,angle:Math.PI});
  e.step(DT, [{fire:true},{fire:true}]);
  assert.equal(e.lastRoundEnd.reason, "draw");
  assert.equal(e.lastRoundEnd.winnerId, null);
  assert.equal(e.stats.b0.damage, 100);
  for (const [type,count] of Object.entries({shot:2,hit:2,kill:2,roundEnd:1,matchEnd:1})) {
    assert.equal(e.events.filter(v => v.type === type).length, count);
  }
  e.step(DT);
  assert.deepEqual(e.events, []);
  assert.equal(e.stats.b1.score, 60);
});

test("超时按本回合存活者击杀数判胜，并列平局；连开间隔精确到帧", () => {
  const e = new GameEngine({bots:makeBots(2), rules:{timeLimit:30}});
  e.stats.b1.hits = 99; // 命中不等于击杀
  e.stats.b0.kills = 4; // 累计击杀不参与本回合判定
  for (let i=0;i<1800;i++) e.step(DT);
  assert.equal(e.lastRoundEnd.reason, "timeout");
  assert.equal(e.lastRoundEnd.winnerId, null);
  assert.equal(e.lastRoundEnd.decidedBy, null);
  assert.equal(e.stats.b0.score, 0);
  for (let i=0;i<90;i++) e.step(DT);
  assert.equal(e.phase,"waiting");
  assert.equal(e.tick,1830); // 30 帧回合 + 默认 0.5s（30 帧）连开间隔
  e.startRound();
  e.tanks[0].roundKills = 2;
  e.tanks[1].roundKills = 1;
  e.roundTime = RULES.round.timeLimit-DT;
  e.step(DT);
  assert.equal(e.lastRoundEnd.reason, "timeout");
  assert.equal(e.lastRoundEnd.winnerId, "b0");
  assert.equal(e.lastRoundEnd.decidedBy, "kills");
  assert.equal(e.stats.b0.roundsWon, 1);
  assert.equal(e.stats.b1.roundsLost, 1);
  assert.equal(e.stats.b0.score, RULES.score.survive);
});

test("重合车体和贴边挤压能分离，默认均衡档冷却 0.25 秒精确到帧", () => {
  const e = new GameEngine({bots:makeBots(2), rules: makeRules({ bounces: 0 })}); // 关掉反弹，避免子弹折返误伤影响冷却计数
  for (const t of e.tanks) Object.assign(t,{x:16,y:250,angle:Math.PI});
  const shots = [];
  for (let i=0;i<121;i++) {
    e.step(DT,[{fire:true},idle]);
    if (e.events.some(v=>v.type==="shot")) shots.push(i);
  }
  assert.deepEqual(shots,[0,15,30,45,60,75,90,105,120]);
  assert.ok(e.tanks[1].x-e.tanks[0].x >= 31.999);
});

test("子弹反弹：撞墙反射、反弹次数用尽/射程耗尽后消失", () => {
  const wall = [{ x1: 300, y1: 100, x2: 300, y2: 600, t: 16 }]; // 竖墙
  // 1) 反弹 1 次后命中右侧坦克
  const e = new GameEngine({ bots: makeBots(2), rules: makeRules({ bounces: 1, range: 1200 }), walls: wall });
  Object.assign(e.tanks[0], { x: 400, y: 350, angle: Math.PI, turretAngle: 0 });
  Object.assign(e.tanks[1], { x: 520, y: 350, angle: Math.PI, turretAngle: 0 });
  let bounces = 0, shots = 0;
  for (let i = 0; i < 180 && e.phase === "playing"; i++) {
    e.step(DT, [{ fire: i === 0 }, idle]);
    shots += e.events.filter((ev) => ev.type === "shot").length;
    bounces += e.events.filter((ev) => ev.type === "bounce" && ev.ownerId === "b0").length;
  }
  assert.equal(shots, 1);
  assert.equal(bounces, 1);
  assert.equal(e.tanks[1].alive, false);
  assert.equal(e.lastRoundEnd.winnerId, "b0");
  assert.equal(e.stats.b0.hits, 1);
  assert.equal(e.stats.b0.score, 160); // 命中 10 + 击毁 50 + 回合胜者 100

  // 2) 射程耗尽：反弹一次后距离不够，未命中便消失
  const e2 = new GameEngine({ bots: makeBots(2), rules: makeRules({ bounces: 5, range: 250 }), walls: wall });
  Object.assign(e2.tanks[0], { x: 400, y: 350, angle: Math.PI, turretAngle: 0 });
  Object.assign(e2.tanks[1], { x: 520, y: 350, angle: Math.PI, turretAngle: 0 });
  let bounce2 = 0;
  const trajectory = [];
  for (let i = 0; i < 180 && e2.phase === "playing"; i++) {
    e2.step(DT, [{ fire: i === 0 }, idle]);
    trajectory.push(...e2.events);
    bounce2 += e2.events.filter((ev) => ev.type === "bounce" && ev.ownerId === "b0").length;
  }
  assert.equal(e2.tanks[1].alive, true);
  assert.equal(e2.stats.b0.hits, 0);
  assert.equal(bounce2, 1);
  assert.deepEqual(trajectory.map(e => [e.type,e.bulletId,e.bouncesUsed]),
    [["shot",1,0],["bounce",1,1],["rangeEnd",1,1]]);
  assert.equal(e2.bullets.length, 0);

  // 3) 0 次反弹：撞墙直接消失
  const e3 = new GameEngine({ bots: makeBots(2), rules: makeRules({ bounces: 0 }), walls: wall });
  Object.assign(e3.tanks[0], { x: 400, y: 350, angle: Math.PI, turretAngle: 0 });
  Object.assign(e3.tanks[1], { x: 520, y: 350, angle: Math.PI, turretAngle: 0 });
  let wallHits = 0, bounce3 = 0;
  for (let i = 0; i < 120; i++) {
    e3.step(DT, [{ fire: i === 0 }, idle]);
    wallHits += e3.events.filter((ev) => ev.type === "wallHit" && ev.ownerId === "b0").length;
    bounce3 += e3.events.filter((ev) => ev.type === "bounce").length;
  }
  assert.equal(bounce3, 0);
  assert.equal(wallHits, 1);
  assert.equal(e3.tanks[1].alive, true);
});

test("手动结束同按存活者本回合击杀判胜/并列平局与可调回合时限", () => {
  const e = new GameEngine({ bots: makeBots(3), roundLimit: 1, rules: makeRules({ timeLimit: 15 }) });
  assert.equal(e.snapshot().timeLimit, 15);
  assert.equal(e.observationFor(0).rules.round.timeLimit, 15);
  e.tanks[0].hp = 50; e.tanks[1].hp = 80; e.tanks[2].hp = 30;
  e.tanks[0].roundKills = 1; e.tanks[1].roundKills = 1; e.tanks[2].roundKills = 0;
  assert.equal(e.endRound("manual"), true);
  assert.equal(e.phase, "finished");
  assert.equal(e.lastRoundEnd.reason, "manual");
  assert.equal(e.lastRoundEnd.winnerId, null); // 击杀并列：平局
  assert.equal(e.lastRoundEnd.decidedBy, null);
  assert.equal(e.stats.b1.score, 0);
  assert.equal(e.endRound("manual"), false);

  const e3 = new GameEngine({ bots: makeBots(3), roundLimit: 1, rules: makeRules({ timeLimit: 15 }) });
  e3.tanks[0].roundKills = 2; e3.tanks[1].roundKills = 1; e3.tanks[2].roundKills = 0;
  assert.equal(e3.endRound("manual"), true);
  assert.equal(e3.lastRoundEnd.reason, "manual");
  assert.equal(e3.lastRoundEnd.winnerId, "b0");
  assert.equal(e3.lastRoundEnd.decidedBy, "kills");
  assert.equal(e3.stats.b0.roundsWon, 1);
  assert.equal(e3.stats.b1.roundsLost, 1);
  assert.equal(e3.stats.b0.score, RULES.score.survive);

  const idleEngine = new GameEngine({ bots: makeBots(2), autoStart: false });
  assert.equal(idleEngine.endRound("manual"), false);

  // 回合时限到达后按 timeout 结算（无击杀并列平局）
  const e2 = new GameEngine({ bots: makeBots(2), rules: makeRules({ timeLimit: 15 }) });
  for (let i = 0; i < 15 * RULES.tickRate; i++) e2.step(DT, [idle, idle]);
  assert.equal(e2.phase, "intermission");
  assert.equal(e2.lastRoundEnd.reason, "timeout");
  assert.equal(e2.lastRoundEnd.winnerId, null);
  assert.equal(e2.lastRoundEnd.decidedBy, null);
  assert.ok(Math.abs(e2.roundTime - 15) < 1e-6);
});

test("参数表包含反弹次数、子弹射程与回合时限", () => {
  assert.equal(TUNING.bounces.default, 3);
  assert.equal(TUNING.range.default, 1600);
  assert.equal(TUNING.timeLimit.default, 60);
  assert.equal("overtime" in TUNING, false);
  const r = makeRules({ bounces: 99, range: 50, timeLimit: 1000 });
  assert.equal(r.bullet.bounces, 6);
  assert.equal(r.bullet.range, 200);
  assert.equal(r.round.timeLimit, 300);
  assert.equal("overtime" in r.round, false);
  const d = makeRules();
  assert.equal(d.bullet.bounces, 3);
  assert.equal(d.bullet.range, 1600);
  assert.equal(d.round.timeLimit, 60);
  assert.equal("life" in d.bullet, false);
});

test("连开间隔由宿主设置，正在进行的回合和倒计时不受影响", () => {
  const game = new GameEngine({ bots: makeBots(2) });
  game.configure({rules:{intermission: 0.65, timeLimit: 90}});
  game.endRound();
  assert.equal(game.phaseTime, 0.5);
  for (let i=0; i<90; i++) game.step(DT);
  assert.ok(game.startRound());
  assert.equal(game.rules.round.timeLimit, 90);
  game.endRound();
  assert.equal(game.phaseTime, 0.5);
  for (let i=0; i<29; i++) game.step(DT);
  assert.equal(game.phase, "intermission");
  game.step(DT);
  assert.equal(game.phase, "waiting");
});

test("四人出生位随机换角：每回合用满四角且模型位置不固定；平局计入平局数", () => {
  const e = new GameEngine({ bots: makeBots(4), mapSeed: 777 });
  const corners = new Set(["130,130", "770,130", "770,770", "130,770"]);
  const visited = Array.from({ length: 4 }, () => new Set());
  for (let r = 1; r <= 12; r++) {
    if (r > 1) {
      assert.equal(e.endRound("manual"), true);
      for (let i = 0; i < 100 && e.phase !== "waiting"; i++) e.step(DT, []);
      assert.equal(e.startRound(), true);
    }
    const start = e.events.find((ev) => ev.type === "roundStart");
    assert.ok(start, "应有 roundStart");
    const seen = new Set();
    for (const s of start.spawns) {
      const key = Math.round(s.x) + "," + Math.round(s.y);
      assert.ok(corners.has(key), "4 人必须出生在四个角：" + key);
      seen.add(key);
      visited[Number(s.id.slice(1))].add(key);
    }
    assert.equal(seen.size, 4, "每回合四个角各一辆");
  }
  for (const set of visited) assert.ok(set.size >= 2, "模型不应固定在同一角");
  for (const t of e.tanks) {
    assert.equal(e.stats[t.id].roundsDrawn, 11); // 前 11 回合手动结束，第 12 回合仍在进行
    assert.equal(e.stats[t.id].roundsWon, 0);
    assert.equal(e.stats[t.id].roundsLost, 0);
  }
});

for (let count = 2; count <= 8; count++) {
  test(`${count} 人出生位：合法组合、无重复、随机换位、预览与同种子复现`, () => {
    const combinations = new Set();
    const visits = Array.from({ length: count }, () => new Set());
    const positions = (tanks) => tanks.map(({ x, y }) => SPAWN_SLOTS.findIndex((s) => s.x === x && s.y === y));
    for (let seed = 0; seed < 128; seed++) {
      const opts = { bots: makeBots(count), mapSeed: seed, autoStart: false };
      const e = new GameEngine(opts);
      const preview = positions(e.tanks);
      const copy = new GameEngine(opts);
      for (let round = 1; round <= 2; round++) {
        for (const game of [e, copy]) {
          if (round > 1) {
            game.endRound("manual");
            while (game.phase === "intermission") game.step(DT, []);
          }
          assert.ok(game.startRound());
        }
        const slots = positions(e.events[0].spawns);
        assert.deepEqual(slots, positions(copy.tanks));
        if (round === 1) assert.deepEqual(slots, preview);
        assert.equal(new Set(slots).size, count);
        assert.ok(!slots.includes(-1));
        slots.forEach((slot, i) => visits[i].add(slot));
        const corners = slots.filter((s) => s % 2 === 0);
        const edges = slots.filter((s) => s % 2 === 1);
        assert.equal(corners.length, Math.min(count, 4));
        if (count === 2) assert.equal(Math.abs(corners[0] - corners[1]), 4);
        if (count === 6) assert.equal(Math.abs(edges[0] - edges[1]), 4);
        combinations.add(slots.sort().join());
      }
    }
    assert.equal(combinations.size, { 2:2, 3:4, 4:1, 5:4, 6:2, 7:4, 8:1 }[count]);
    for (const seen of visits) assert.equal(seen.size, count <= 4 ? 4 : 8);
  });
}

test("暂停前后的物理帧与连续运行一致，完赛后不能暂停或恢复", () => {
  const options = { bots: makeBots(2), roundLimit: 1 };
  const game = new GameEngine(options);
  const control = new GameEngine(options);
  const commands = [{ throttle: 1, fire: true }, idle];
  for (const engine of [game, control]) engine.step(DT, commands);
  assert.ok(game.bullets.length && game.tanks[0].cooldown > 0);
  assert.equal(game.pause(), true);
  const frozen = game.snapshot();
  game.step(45, commands);
  assert.deepEqual(game.snapshot(), frozen);
  assert.equal(game.resume(), true);
  for (let i = 0; i < 50; i++) {
    game.step(DT, commands);
    control.step(DT, commands);
    assert.deepEqual(game.snapshot(), control.snapshot());
  }
  game.endRound();
  assert.equal(game.phase, "finished");
  assert.equal(game.pause(), false);
  assert.equal(game.resume(), false);
  game.restartMatch();
  assert.equal(game.round, 1);
  assert.equal(game.phase, "playing");
  assert.ok(game.snapshot().tanks.every(t => !t.roundWins && !t.roundsDrawn && !t.roundsLost));
});

test("默认回合时限 60 秒，到点直接按存活者本回合击杀判胜，不再进入加时", () => {
  const game = new GameEngine({ bots: makeBots(4), rules: { damage: 25 } });
  assert.equal(game.rules.round.timeLimit, 60);
  assert.equal("overtime" in game.rules.round, false);
  game.tanks[0].roundKills = 2;
  game.tanks[1].roundKills = 1;
  const idle = { throttle: 0, turn: 0, turret: 0, fire: false };
  for (let i = 0; i < 3600 - 1; i++) {
    assert.equal(game.phase, "playing");
    game.step(DT, [idle, idle, idle, idle]);
  }
  game.step(DT, [idle, idle, idle, idle]);
  assert.equal(game.phase, "intermission");
  assert.equal(game.lastRoundEnd.reason, "timeout");
  assert.equal(game.lastRoundEnd.winnerId, "b0");
  assert.equal(game.lastRoundEnd.decidedBy, "kills");
  assert.equal(game.lastRoundEnd.overtime, undefined);
  assert.equal(game.events.some(e => e.type === "overtimeStart"), false);
  assert.equal(game.stats.b0.roundsWon, 1);
  assert.equal(game.stats.b0.score, RULES.score.survive);
});

test("默认八车连续回合只用回合时限，无加时设置；不同时限下超时并列平局", () => {
  const game = new GameEngine({ bots: makeBots(8), rules: { timeLimit: 10 } });
  for (let round = 1; round <= 3; round++) {
    if (round > 1) assert.ok(game.startRound());
    for (let i = 0; i < 10 * 60 - 1; i++) {
      assert.equal(game.phase, "playing");
      game.step(DT);
    }
    assert.equal(game.phase, "playing");
    game.step(DT);
    assert.equal(game.phase, "intermission");
    assert.equal(game.lastRoundEnd.reason, "timeout");
    assert.equal(game.lastRoundEnd.winnerId, null);
    assert.equal(game.lastRoundEnd.decidedBy, null);
    assert.equal("overtime" in game.lastRoundEnd, false);
    for (let i = 0; i < 90; i++) game.step(DT);
    assert.equal(game.phase, "waiting");
  }
});

for (const timeLimit of [10, 15, 20]) {
  const tick = timeLimit * 60;
  test(`第 ${tick} 帧先结算命中，独胜与同帧全灭均优先于时限`, () => {
    for (const mutual of [true, false]) {
      const game = new GameEngine({ bots: makeBots(2), rules: { timeLimit, damage: 25 } });
      for (let i = 1; i < tick; i++) game.step(DT);
      Object.assign(game.tanks[0], { x: 100, y: 350, angle: 0, hp: 25 });
      Object.assign(game.tanks[1], { x: 140, y: 350, angle: Math.PI, hp: 25 });
      game.step(DT, [{ fire: true }, { fire: mutual }]);
      assert.equal(game.lastRoundEnd.reason, mutual ? "draw" : "elimination");
      assert.equal(game.lastRoundEnd.winnerId, mutual ? null : "b0");
      assert.equal(game.lastRoundEnd.decidedBy, mutual ? null : "elimination");
      assert.equal(game.stats.b0.score, mutual ? 60 : 160);
    }
  });
}

test("手动结束立即结算，按存活者本回合击杀领先判胜或并列平局", () => {
  const game = new GameEngine({ bots: makeBots(2), rules: { timeLimit: 10 } });
  for (let i = 0; i < 9 * 60; i++) game.step(DT);
  assert.ok(game.endRound());
  assert.equal(game.lastRoundEnd.reason, "manual");
  assert.equal(game.lastRoundEnd.winnerId, null);
  assert.equal(game.lastRoundEnd.decidedBy, null);
  assert.equal(game.endRound(), false);
  const game2 = new GameEngine({ bots: makeBots(2), rules: { timeLimit: 10 } });
  for (let i = 0; i < 9 * 60; i++) game2.step(DT);
  game2.tanks[0].roundKills = 3;
  game2.tanks[1].roundKills = 1;
  game2.endRound();
  assert.equal(game2.lastRoundEnd.winnerId, "b0");
  assert.equal(game2.lastRoundEnd.decidedBy, "kills");
  assert.equal(game2.stats.b0.roundsWon, 1);
  assert.equal("overtime" in makeRules(), false);
});


test("本回合击杀实时累计、阵亡者不参与判胜、下一回合清零", () => {
  const g = new GameEngine({ bots: makeBots(2), rules: { timeLimit: 10 }, roundLimit: 2 });
  Object.assign(g.tanks[0], { x: 100, y: 350, angle: 0 });
  Object.assign(g.tanks[1], { x: 140, y: 350, angle: Math.PI });
  g.step(DT, [{ fire: true }, idle]);
  assert.equal(g.tanks[1].alive, false);
  assert.equal(g.tanks[0].roundKills, 1);
  assert.equal(g.stats.b0.kills, 1);
  assert.equal(g.lastRoundEnd.winnerId, "b0");
  assert.equal(g.lastRoundEnd.decidedBy, "elimination");
  for (let i = 0; i < 90; i++) g.step(DT);
  assert.ok(g.startRound());
  assert.ok(g.tanks.every(t => t.roundKills === 0));

  // 阵亡坦克即使本回合击杀更高也不参与判胜，只看存活者；累计击杀不参与
  const g2 = new GameEngine({ bots: makeBots(3), rules: { timeLimit: 10 } });
  g2.tanks[2].alive = false;
  g2.tanks[0].roundKills = 2;
  g2.tanks[1].roundKills = 3;
  g2.tanks[2].roundKills = 99;
  g2.stats.b0.kills = 99;
  g2.roundTime = RULES.round.timeLimit - DT;
  g2.step(DT);
  assert.equal(g2.lastRoundEnd.reason, "timeout");
  assert.equal(g2.lastRoundEnd.winnerId, "b1");
  assert.equal(g2.lastRoundEnd.decidedBy, "kills");
});


test("可选大逃杀模式默认关闭，开启后规则、快照和观测都有安全区", () => {
  assert.equal(RULES.zone.enabled, false);
  assert.equal(RULES.zone.damagePerSecond, 10);
  assert.equal(RULES.zone.damageMax, 30);
  assert.equal(RULES.zone.finalRadius, 0);
  assert.equal(RULES.zone.shrinkTime, 30);
  assert.equal(RULES.zone.triggerAfter, 0);
  assert.ok(Object.isFrozen(RULES.zone));
  const off = makeRules();
  assert.equal(off.zone.enabled, false);
  const on = makeRules({ battleRoyale: true });
  assert.equal(on.zone.enabled, true);
  const custom = makeRules({ zone: { enabled: true, initialRadius: 900, finalRadius: 50, triggerAfter: 2, shrinkTime: 3, damagePerSecond: 50 } });
  assert.equal(custom.zone.initialRadius, 700);
  assert.equal(custom.zone.finalRadius, 50);
  assert.equal(custom.zone.triggerAfter, 2);
  assert.equal(custom.zone.shrinkTime, 3);
  assert.equal(custom.zone.damagePerSecond, 50);
  assert.equal(custom.zone.damageMax, 50);
  assert.equal(makeRules({ battleRoyale: false, zone: { enabled: true } }).zone.enabled, false);
  const e = new GameEngine({ bots: makeBots(2), rules: on });
  const z = e.observationFor(0).zone;
  assert.equal(z.enabled, true);
  assert.equal(z.phase, "waiting");
  assert.equal(z.radius, RULES.zone.initialRadius);
  assert.equal(z.x, 450);
  assert.equal(z.y, 450);
  assert.equal(z.timeToShrink, RULES.zone.triggerAfter);
  assert.equal(e.snapshot().zone.enabled, true);
  const offGame = new GameEngine({ bots: makeBots(2) });
  for (let i = 0; i < 40; i++) offGame.step(DT, [idle, idle]);
  assert.equal(offGame.observationFor(0).zone.phase, "off");
  assert.equal(offGame.observationFor(0).zone.radius, 0);
  assert.equal(offGame.events.some(ev => ev.type.startsWith("zone")), false);
});

test("大逃杀：倒计时触发缩圈，圈外持续掉血并被安全区击杀，圈内不受伤害", () => {
  const e = new GameEngine({
    bots: makeBots(2),
    rules: makeRules({ zone: { enabled: true, triggerAfter: 0, shrinkTime: 0.25, initialRadius: 640, finalRadius: 180, damagePerSecond: 120 }, timeLimit: 60 }),
  });
  Object.assign(e.tanks[0], { x: 450, y: 450 });
  Object.assign(e.tanks[1], { x: 850, y: 850 });
  let seenStart = false, seenFinal = false, zoneKills = 0, playerKills = 0;
  for (let i = 0; i < 120 && e.phase === "playing"; i++) {
    e.step(DT, [idle, idle]);
    seenStart ||= e.events.some(ev => ev.type === "zoneStart");
    seenFinal ||= e.events.some(ev => ev.type === "zoneFinal");
    zoneKills += e.events.filter(ev => ev.type === "kill" && ev.cause === "zone").length;
    playerKills += e.events.filter(ev => ev.type === "kill" && ev.cause !== "zone").length;
  }
  assert.ok(seenStart);
  assert.ok(seenFinal);
  assert.equal(zoneKills, 1);
  assert.equal(playerKills, 0);
  assert.equal(e.tanks[0].alive, true);
  assert.equal(e.tanks[0].hp, 100);
  assert.equal(e.tanks[1].alive, false);
  assert.equal(e.stats.b1.deaths, 1);
  assert.equal(e.stats.b0.kills, 0);
  assert.equal(e.lastRoundEnd.reason, "elimination");
  assert.equal(e.lastRoundEnd.winnerId, "b0");
  assert.equal(e.lastRoundEnd.decidedBy, "elimination");
});

test("大逃杀：回合开始固定倒计时触发缩圈，击杀不重置；缩圈开始后继续到底", () => {
  const e = new GameEngine({
    bots: makeBots(3),
    rules: makeRules({ zone: { enabled: true, triggerAfter: 0.6, shrinkTime: 0.5, initialRadius: 640, finalRadius: 180, damagePerSecond: 20 }, timeLimit: 60 }),
  });
  Object.assign(e.tanks[0], { x: 400, y: 40, angle: 0, turretAngle: 0 });
  Object.assign(e.tanks[1], { x: 470, y: 40, angle: Math.PI, turretAngle: 0 });
  Object.assign(e.tanks[2], { x: 450, y: 450, angle: 0, turretAngle: 0 });
  let killed = false;
  for (let i = 0; i < 10; i++) {
    e.step(DT, [{ throttle: 0, turn: 0, turret: 0, fire: true }, idle, idle]);
    if (e.events.some(ev => ev.type === "kill" && ev.shooterId === "b0")) { killed = true; break; }
  }
  assert.equal(killed, true);
  assert.equal(e.phase, "playing");
  assert.equal(e.observationFor(0).zone.phase, "waiting");
  const left = e.observationFor(0).zone.timeToShrink;
  assert.ok(left > 0.5 && left < 0.6, `timeToShrink=${left}`);
  // 早期击杀不会重置缩圈倒计时：到 0.6s 仍会准时开始。
  let started = false, startTime = null;
  for (let i = 0; i < 50; i++) {
    e.step(DT, [idle, idle, idle]);
    if (e.events.some(ev => ev.type === "zoneStart")) { started = true; startTime = e.roundTime; break; }
  }
  assert.equal(started, true);
  assert.ok(startTime >= 0.6 - 1e-9 && startTime <= 0.6 + DT + 1e-9, `startTime=${startTime}`);
  assert.equal(e.observationFor(0).zone.phase, "shrinking");
  // 缩圈开始后，再发生击杀也不会停止（开始后本轮到底）。
  const before = e.zone.radius;
  e.events = [];
  e.events.push({ type: "kill", shooterId: "b0", targetId: "b2" });
  e.step(DT, [idle, idle, idle]);
  assert.ok(["shrinking", "final"].includes(e.observationFor(0).zone.phase));
  assert.ok(e.zone.radius <= before);
});

test("大逃杀默认终圈半径为0：安全区消失后只有圆心安全，圈外持续掉血", () => {
  const e = new GameEngine({
    bots: makeBots(2),
    rules: makeRules({ zone: { enabled: true, triggerAfter: 0, shrinkTime: 0.2, initialRadius: 640, finalRadius: 0, damagePerSecond: 10 }, timeLimit: 60 }),
  });
  Object.assign(e.tanks[0], { x: 450, y: 450 });
  Object.assign(e.tanks[1], { x: 850, y: 850 });
  for (let i = 0; i < 24 && e.zone.phase !== "final"; i++) e.step(DT, [idle, idle]);
  assert.equal(e.zone.phase, "final");
  assert.equal(e.zone.radius, 0);
  assert.equal(e.observationFor(0).zone.finalRadius, 0);
  assert.equal(e.tanks[0].hp, 100);
  assert.ok(e.tanks[1].hp < 100);
  assert.equal(e.tanks[0].alive, true);
});

test("大逃杀：开局即开始缩圈，圈伤随收缩进度从10线性升到30", () => {
  const e = new GameEngine({
    bots: makeBots(2),
    rules: makeRules({ battleRoyale: true, zone: { triggerAfter: 0, shrinkTime: 0.4, initialRadius: 640, finalRadius: 0, damagePerSecond: 10, damageMax: 30 }, timeLimit: 60 }),
  });
  Object.assign(e.tanks[0], { x: 450, y: 450 });
  Object.assign(e.tanks[1], { x: 850, y: 850 });
  const start = e.observationFor(0).zone;
  assert.equal(start.phase, "waiting");
  assert.equal(start.timeToShrink, 0);
  assert.equal(start.damagePerSecond, 10);
  assert.equal(start.damageMax, 30);
  e.step(DT, [idle, idle]);
  assert.equal(e.zone.phase, "shrinking");
  assert.ok(e.events.some((ev) => ev.type === "zoneStart"));
  for (let i = 0; i < 11; i++) e.step(DT, [idle, idle]); // 12/24 帧，进度约 0.5
  const half = e.observationFor(0).zone.damagePerSecond;
  assert.ok(half > 18 && half < 22, `mid damage=${half}`);
  for (let i = 0; i < 20; i++) e.step(DT, [idle, idle]);
  const fin = e.observationFor(0).zone;
  assert.equal(fin.phase, "final");
  assert.equal(fin.radius, 0);
  assert.equal(fin.damagePerSecond, 30);
  assert.equal(e.tanks[0].hp, 100);
  assert.ok(e.tanks[1].hp < 100);
});
