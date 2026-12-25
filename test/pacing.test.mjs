import { test } from "node:test";
import assert from "node:assert/strict";
import { GameEngine, RULES, DEFAULT_TUNING, makeRules, tuningValues } from "../engine.mjs";
import { ARENA, SPAWN_SLOTS, generateMap, validateMap } from "../maps.mjs";
import { firstSurface } from "../ballistics.mjs";
import { bankLanes } from "../bank-lanes.mjs";

const bots = [{id:"a"}, {id:"b"}];
const vertical = {x1:300, y1:100, x2:300, y2:600, t:16};
const near = (a,b) => assert.ok(Math.abs(a-b) < 1e-6, a+" != "+b);

test("默认值与 11 个面板步进一致，300px 交火一击必杀", () => {
  assert.equal(Object.keys(DEFAULT_TUNING).length, 11);
  assert.equal(DEFAULT_TUNING.timeLimit, 60);
  assert.equal(DEFAULT_TUNING.speed, 200);
  assert.equal(DEFAULT_TUNING.turnSpeed, 3.3);
  assert.equal(DEFAULT_TUNING.turretSpeed, 4.4);
  assert.equal(DEFAULT_TUNING.fireCooldown, 0.35);
  assert.equal(DEFAULT_TUNING.bulletSpeed, 850);
  assert.equal("overtime" in DEFAULT_TUNING, false);
  assert.deepEqual(tuningValues(makeRules(DEFAULT_TUNING)), tuningValues(RULES));
  const game = new GameEngine({bots,walls:[vertical]});
  Object.assign(game.tanks[0], {x:400,y:300,angle:0});
  Object.assign(game.tanks[1], {x:700,y:300});
  for (let i=0; i<120 && game.phase==="playing"; i++) game.step(1/60,[{fire:i===0}]);
  assert.ok(game.roundTime > 0.25 && game.roundTime < 0.8);
  assert.equal(game.lastRoundEnd.winnerId,"a");
});

test("镜像解命中真实车体，遮挡、射程、禁反弹都能排除该面", () => {
  const slots = [{x:400,y:200},{x:400,y:400}];
  const count = (walls,rules=RULES) => bankLanes(walls,slots,ARENA,rules).wallOne;
  assert.equal(count([vertical]),1);
  assert.equal(count([vertical],makeRules({range:200})),0);
  assert.equal(count([vertical],makeRules({bounces:0})),0);
  assert.equal(count([vertical,{x1:338,y1:245,x2:369,y2:245,t:16}]),0);
  const game = new GameEngine({bots,walls:[vertical]});
  Object.assign(game.tanks[0],slots[0],{angle:Math.atan2(100,-87.5)});
  Object.assign(game.tanks[1],slots[1]);
  const events=[];
  for (let i=0; i<150 && game.phase==="playing"; i++) {
    game.step(1/60,[{fire:i===0}]);
    events.push(...game.events);
  }
  const p=events.find(e=>e.type==="bounce");
  near(p.x,312.5); near(p.y,300);
  assert.equal(events.find(e=>e.type==="kill").bouncesUsed,1);
});

test("高速斜面、圆头法线和场角双轴反射精确，首撞不依赖墙数组顺序", () => {
  const ray = (x,y,ux,uy,walls) => firstSurface(x,y,ux,uy,500,4.5,ARENA,walls);
  const slope={x1:200,y1:100,x2:400,y2:300,t:16};
  const s=ray(100,200,1,0,[slope]);
  near(s.d,200-12.5*Math.SQRT2);
  near(1-2*s.nx*s.nx,0); near(-2*s.nx*s.ny,1);
  const cap=ray(200,92.5,1,0,[vertical]);
  near(cap.d,90); near(cap.nx,-0.8); near(cap.ny,-0.6);
  const u=-Math.SQRT1_2;
  const corner=ray(100,100,u,u,[]);
  near(corner.nx,-u); near(corner.ny,-u);
  for (const walls of [[slope,vertical],[vertical,slope]]) near(ray(100,200,1,0,walls).d,s.d);
});

test("一帧内墙面再到边界二次反弹，剩余行程及速度守恒", () => {
  const game=new GameEngine({bots,walls:[vertical],rules:{bulletSpeed:900}});
  Object.assign(game.tanks[0],{x:200,y:300,angle:0});
  game.step(0.5,[{fire:true}]);
  const b=game.bullets[0];
  assert.deepEqual(game.events.filter(e=>e.type==="bounce").map(e=>e.bouncesUsed),[1,2]);
  near(b.traveled,450); near(b.x,4.5+450-(287.5-222)-(287.5-4.5)); near(b.vx,900);
});

test("固定样本的墙面一跳、两跳和多线路覆盖达到下限", () => {
  let pairs=0, one=0, either=0, multi=0, two=0;
  for (let seed=1;seed<=64;seed++) {
    const {walls}=generateMap(seed);
    const v=validateMap(walls,{generated:true});
    assert.ok(v.groups>=8 && v.groups<=12);
    const c=bankLanes(walls,SPAWN_SLOTS,ARENA,RULES);
    pairs+=c.pairs; one+=c.wallOne; either+=c.either; multi+=c.multi; two+=c.wallTwo;
  }
  assert.equal(pairs,64*28);
  assert.ok(one/pairs>=0.09 && two/pairs>=0.27);
  assert.ok(either/pairs>=0.50 && multi/pairs>=0.35);
});

test("默认示例组固定 20 局无地图或协议异常，交火与反弹命中正常（强 AI 阵容的 10~15s 节奏另由 bench 验证）", async (t) => {
  const { mkdtemp, readFile, rm } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { execFileSync } = await import("node:child_process");
  const out = await mkdtemp(join(tmpdir(),"tank-pacing-"));
  t.after(() => rm(out,{recursive:true,force:true}));
  execFileSync(process.execPath, ["experiment.mjs","--rounds","20","--out",out,"--timeout","300"],
    {cwd:new URL("../",import.meta.url),timeout:60000});
  const s = JSON.parse(await readFile(join(out,"summary.json"),"utf8"));
  assert.equal(s.protocol.errors,0);
  assert.equal(s.maps.valid,20);
  assert.equal(s.maps.fallback,0);
  assert.ok(s.movement.stillSecondsTotal < 0.1);
  assert.ok(s.outcomes.roundTime.avg >= 1.5 && s.outcomes.roundTime.avg <= 10);
  assert.ok(s.outcomes.roundTime.median >= 1.5 && s.anomalies.timeouts.length <= 2);
  assert.ok(s.shots.perRound >= 8 && s.shots.hitsAfterBounce >= 2); // 默认开火间隔 0.35s 下示例组反弹命中约为 2
});
