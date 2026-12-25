import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { generateMap } from "../maps.mjs";
import http from "node:http";
import { EventEmitter, once } from "node:events";
import { PassThrough } from "node:stream";

// 只替换 listen，不绑定端口。实际路由、请求体解析、引擎及策略子进程照常运行。
test("HTTP 设置原子性、固定地图、SSE、并发评测锁与异常释放", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "tank-map-"));
  const file = join(dir, "settings.json");
  const previous = process.env.TANK_MAP_SETTINGS;
  process.env.TANK_MAP_SETTINGS = file;
  t.after(async () => {
    if (previous === undefined) delete process.env.TANK_MAP_SETTINGS;
    else process.env.TANK_MAP_SETTINGS = previous;
    await rm(dir, { recursive:true, force:true });
  });
  let server;
  async function boot(restart = false) {
    const listen = http.Server.prototype.listen;
    http.Server.prototype.listen = function (port, host, ready) {
      server = this;
      this.address = () => ({port:0});
      ready();
      return this;
    };
    const argv = process.argv;
    try {
      if (restart) process.argv = [...argv.slice(0, 2), "--rounds", "1"];
      await import(restart ? "../server.mjs?restart" : "../server.mjs");
    } finally {
      process.argv = argv;
      http.Server.prototype.listen = listen;
    }
  }
  await boot();
  t.after(() => server.close());
  function open(url, method = "POST", remoteAddress = "127.0.0.1") {
    const req = Object.assign(new PassThrough(), {url,method,headers:{},socket:{remoteAddress}});
    const res = new EventEmitter();
    res.data = "";
    res.writeHead = status => { res.status = status; };
    res.write = text => { res.data += text; res.emit("data"); return true; };
    res.end = text => { res.data += text; res.emit("close"); };
    const done = once(res,"close").then(() => ({status:res.status,body:url === "/api/stream" ? res.data : JSON.parse(res.data)}));
    server.emit("request",req,res);
    return {req,res,done};
  }
  function send(url, body, method, addr) {
    const request = open(url,method,addr);
    request.req.end(JSON.stringify(body));
    return request.done;
  }
  const state = async () => (await send("/api/state",{},"GET")).body;
  const settings = body => send("/api/settings",body);
  assert.equal((await state()).fairMap, false);
  assert.equal((await state()).settings.battleRoyale, true);
  assert.equal((await state()).rules.zone.enabled, true);
  assert.equal((await state()).zone.enabled, true);
  assert.equal((await state()).zone.damagePerSecond, 10);
  const initialLineup = (await send("/api/lineup", {},"GET")).body;
  assert.equal(initialLineup.battleRoyale, true);
  assert.equal(initialLineup.available.length, 4);
  assert.ok(initialLineup.available.every((m) => m.battleRoyale === true));
  assert.deepEqual(initialLineup.selected.map((b) => b.module), [
    "bots/versions/codex-v42.mjs", "bots/versions/codex-v41.mjs",
    "bots/versions/deepseek-v58.mjs", "bots/versions/deepseek-v57.mjs",
  ]);
  assert.equal((await settings({battleRoyale:1})).status, 400);
  const royaleOff = (await settings({battleRoyale:false})).body;
  assert.equal(royaleOff.settings.battleRoyale, false);
  assert.equal(royaleOff.current.battleRoyale, false);
  assert.equal((await state()).rules.zone.enabled, false);
  assert.equal((await state()).zone.enabled, false);
  const royalePreview = (await settings({battleRoyale:true})).body;
  assert.equal(royalePreview.settings.battleRoyale, true);
  assert.equal(royalePreview.current.battleRoyale, true);
  assert.equal((await state()).rules.zone.enabled, true);
  assert.equal((await state()).zone.enabled, true);
  await settings({battleRoyale:false});
  assert.equal((await state()).rules.zone.enabled, false);
  assert.equal((await settings({fairMap:1})).status, 400);
  assert.equal((await settings({fairMap:true, mapSeed:12})).status, 400);
  assert.equal((await settings({fairMap:true, fixedMap:true, mapSeed:-1})).status, 400);
  assert.equal((await state()).settings.fairMap, false);
  const preview = (await settings({fairMap:true, fixedMap:true, mapSeed:42})).body;
  assert.equal(preview.current.fairMap, true);
  assert.deepEqual((await state()).walls, generateMap(42, {fairMap:true}).walls);
  assert.deepEqual(JSON.parse(await readFile(file)), {fairMap:true, fixedSeed:42});
  await settings({fairMap:false, mapSeed:0});
  assert.deepEqual((await state()).walls, generateMap(0).walls);
  const spec = {module:"bots/hunter.mjs"};
  assert.equal((await send("/api/state",{})).status,405);
  assert.equal((await send("/api/validate",spec,"POST","192.0.2.1")).status,403);
  for (const rules of [{damage:null},{constructor:2},{speed:"100"}]) {
    assert.equal((await settings({auto:true,rules})).status,400);
  }
  assert.equal((await state()).phase,"idle");
  assert.equal((await state()).settings.auto, true);
  assert.equal((await settings({rules:{speed:800}})).body.current.rules.speed,320);
  assert.equal((await settings({rules:{speed:60},resetRules:true,fixedMap:true})).body.current.rules.speed,200);
  assert.equal((await settings({text:"a".repeat(65536)})).status,413);
  const stream = open("/api/stream","GET");
  t.after(() => stream.res.emit("close"));
  assert.match(stream.res.data,/data: .*"phase":"idle"/);
  // 两个请求都先进入读 body 状态，模拟慢上传造成的锁竞争。
  const first = open("/api/validate"), second = open("/api/benchmark");
  first.req.end(JSON.stringify({...spec,smokeSeconds:5}));
  second.req.end(JSON.stringify(spec));
  assert.equal((await second.done).status,429);
  assert.equal((await first.done).body.ok,true);
  assert.equal((await send("/api/benchmark",{...spec,includeRounds:"false"})).status,400);
  assert.equal((await send("/api/benchmark",{...spec,mode:"wrong"})).status,400);
  const plan = {...spec,maps:[0],mode:"duel",opponents:["hunter"]};
  assert.equal((await send("/api/benchmark",plan)).body.rounds,undefined);
  assert.equal((await send("/api/benchmark",{...plan,includeRounds:true})).body.rounds.length,1);
  assert.equal((await settings({auto:false})).body.current.phase,"idle");
  await t.test("暂停冻结在途子弹和整局时钟，恢复后正常超时，连开倒计时可单独暂停", async () => {
    const control = async action => (await send("/api/control", {action})).body;
    const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
    async function until(predicate, timeout) {
      const deadline = Date.now() + timeout;
      while (Date.now() < deadline) {
        const s = await state();
        if (predicate(s)) return s;
        await sleep(20);
      }
      assert.fail("等待状态超时");
    }
    assert.equal((await control("pause")).changed, false);
    assert.equal((await control("resume")).changed, false);
    await settings({auto:true, fixedMap:true, rules:{timeLimit:10, damage:5, maxHp:400, intermission:1}});
    await control("start");
    await until(s => s.bullets.length && s.tanks.some(t => t.cooldown > 0), 8000);
    assert.equal((await control("pause")).changed, true);
    const frozen = await state();
    assert.equal(frozen.phase, "paused");
    assert.equal(frozen.pausedFrom, "playing");
    assert.ok(frozen.bullets.length);
    assert.equal((await control("pause")).changed, false);
    assert.equal((await control("start")).started, false);
    assert.equal((await control("end")).ended, false);
    await sleep(10100);
    assert.deepEqual(await state(), frozen);
    assert.equal((await control("resume")).changed, true);
    assert.equal((await control("resume")).changed, false);
    const resumed = await until(s => s.tick > frozen.tick, 1500);
    assert.ok(resumed.roundTime < frozen.roundTime + 0.5);
    await control("pause");
    const paused = await state();
    assert.equal(paused.phase, "paused");
    assert.equal(paused.pausedFrom, "playing");
    await sleep(120);
    assert.deepEqual(await state(), paused);
    await control("resume");
    const end = await until(s => s.phase === "intermission", 15000);
    assert.ok(Math.abs(end.roundTime - 10) < 0.2);
    assert.equal(end.lastRoundEnd.reason, "timeout");
    assert.equal("overtime" in end.lastRoundEnd, false);
    assert.equal(end.rules.round.overtime, undefined);
    assert.equal((await control("pause")).changed, true);
    const interval = await state();
    assert.equal(interval.pausedFrom, "intermission");
    await sleep(1100);
    assert.deepEqual(await state(), interval);
    const pending = (await settings({fairMap:true})).body;
    assert.equal(pending.settings.fairMap, true);
    assert.equal(pending.current.fairMap, false);
    assert.deepEqual((await state()).walls, interval.walls);
    assert.equal((await control("resume")).phase, "intermission");
    assert.equal((await until(s => s.phase === "playing", 3000)).round, frozen.round + 1);
    assert.deepEqual((await state()).walls, generateMap(0, {fairMap:true}).walls);
    await control("end");
    await control("pause");
    await settings({auto:false, resetRules:true});
    assert.equal((await state()).phase, "paused");
    assert.equal((await control("resume")).phase, "waiting");
    assert.equal((await control("pause")).changed, false);
  });

  assert.equal((await settings({auto:true})).body.current.phase,"playing");
  assert.match(stream.res.data,/"roundStart"/);
  assert.equal((await send("/api/control",{action:"start"})).body.started,false);
  const changed = (await settings({rules:{speed:230,intermission:2.5}})).body;
  assert.equal(changed.current.mapSeed,0);
  assert.equal(changed.current.rules.speed,200);
  assert.equal(changed.settings.pendingRules.speed,230);
  assert.equal(changed.current.rules.intermission,0.5);
  assert.equal(changed.settings.pendingRules.intermission,2.5);
  await settings({auto:false});
  assert.equal((await send("/api/control",{action:"end"})).body.ended,true);
  assert.equal((await state()).phase,"waiting");
  assert.equal((await send("/api/control",{action:"start"})).body.started,true);
  assert.equal((await state()).rules.round.intermission,2.5);
  assert.equal((await state()).mapSeed,0);


  const lineup = async () => (await send("/api/lineup", {}, "GET")).body;
  const initial = await lineup();
  assert.deepEqual([initial.min, initial.max], [2, 8]);
  assert.equal(initial.selected.length, 4);
  assert.deepEqual(initial.selected.map((b) => b.module), [
    "bots/versions/codex-v42.mjs", "bots/versions/codex-v41.mjs",
    "bots/versions/deepseek-v58.mjs", "bots/versions/deepseek-v57.mjs",
  ]);
  assert.deepEqual(initial.selected.map((b) => b.name), [
    "Codex · v42", "Codex · v41", "DeepSeek · v58", "DeepSeek · v57",
  ]);
  const pool = initial.available.map((b) => b.module);
  assert.ok(initial.available.filter((b) => b.group === "历史版本").length >= 42);
  assert.ok(initial.available.find((b) => b.module === spec.module && b.author && b.description));
  assert.equal(initial.battleRoyale, false);
  assert.equal(initial.available.find((b) => b.module === "bots/versions/codex-v41.mjs").battleRoyale, true);
  assert.equal(initial.available.find((b) => b.module === "bots/versions/deepseek-v57.mjs").battleRoyale, true);
  assert.equal(initial.available.find((b) => b.module === "bots/versions/codex-v42.mjs").battleRoyale, true);
  assert.equal(initial.available.find((b) => b.module === "bots/versions/deepseek-v58.mjs").battleRoyale, true);
  assert.equal(initial.available.find((b) => b.module === "bots/versions/codex-v39.mjs").battleRoyale, false);
  assert.ok(!pool.includes("bots/_template.mjs"));
  for (const modules of [[pool[0]], pool.slice(0, 9),
    ...["bots/../server.mjs", "bots/lib/kit.mjs", "bots/_template.mjs", "bots/missing.mjs", null].map((m) => [m, pool[0]])]) {
    assert.equal((await send("/api/lineup", { modules })).status, 400);
  }
  // 大逃杀关闭时可以选未适配模型；重复模型允许（默认4辆也可同模型）。
  const unaware = await send("/api/lineup", { modules: ["bots/versions/codex-v39.mjs", "bots/versions/codex-v39.mjs"] });
  assert.equal(unaware.status, 200);
  assert.equal((await settings({ battleRoyale: true })).status, 400);
  assert.equal((await state()).settings.battleRoyale, false);
  // 大逃杀开启时只允许标记 battleRoyale:true 的模型，且阵容列表只返回它们。
  const aware = await send("/api/lineup", { modules: [
    "bots/versions/codex-v41.mjs", "bots/versions/codex-v41.mjs",
    "bots/versions/deepseek-v57.mjs", "bots/versions/deepseek-v57.mjs",
  ] });
  assert.equal(aware.status, 200);
  assert.equal((await settings({ battleRoyale: true })).status, 200);
  const lineupOn = await lineup();
  assert.equal(lineupOn.battleRoyale, true);
  assert.ok(lineupOn.available.length > 0 && lineupOn.available.every((b) => b.battleRoyale === true));
  assert.deepEqual(lineupOn.selected.map((b) => b.name), [
    "Codex · v41-1", "Codex · v41-2", "DeepSeek · v57-1", "DeepSeek · v57-2",
  ]);
  assert.equal((await send("/api/lineup", { modules: ["bots/versions/codex-v39.mjs", "bots/versions/codex-v39.mjs"] })).status, 400);
  await settings({ battleRoyale: false });
  await settings({ auto:true });
  const modules = pool.slice(0, 8);
  const results = await Promise.all([modules, pool.slice(0, 2)].map((list) => send("/api/lineup", { modules:list })));
  assert.deepEqual(results.map((r) => r.status).sort(), [200, 409]);
  const next = results.find((r) => r.status === 200).body.state;
  assert.equal(next.phase, "idle");
  assert.equal(next.round, 0);
  assert.equal(next.settings.auto, true);
  assert.equal(next.fairMap, true);
  assert.equal(next.settings.fixedMap, true);
  assert.equal(next.settings.pendingRules.speed, 230);
  assert.ok(next.tanks.every((t) => !t.score && !t.roundWins && !t.roundsLost && !t.roundsDrawn));
  assert.deepEqual(await state(), next);
  assert.deepEqual((await lineup()).selected, next.bots.map(({ module, name, color }) => ({ module, name, color })));
  assert.equal((await send("/api/control", { action:"start" })).body.started, true);

  for (let count = 2; count <= 8; count++) {
    const modules = pool.slice(0, count).reverse();
    const result = await send("/api/lineup", {modules});
    assert.equal(result.status, 200);
    await settings({auto:false, fixedMap:false});
    await send("/api/control", {action:"start"});
    const round = await state();
    assert.equal(round.tanks.length, count);
    assert.ok(round.mapSeed);
    assert.deepEqual(round.walls, generateMap(round.mapSeed, {fairMap:true}).walls);
    await settings({fixedMap:true});
    await send("/api/control", {action:"end"});
    await send("/api/control", {action:"start"});
    assert.deepEqual((await state()).walls, round.walls);
  }
  await settings({fairMap:false});
  await send("/api/control", {action:"end"});
  await send("/api/control", {action:"start"});
  const ordinary = await state();
  assert.equal(ordinary.fairMap, false);
  assert.deepEqual(ordinary.walls, generateMap(ordinary.mapSeed).walls);

  await t.test("分数清零：应用新配置、清零统计并结束比赛", async () => {
    await settings({ auto:false, fixedMap:true, fairMap:true, mapSeed:0x123456, rules:{ speed:215 } });
    // 先结束当前对局：清零统计、应用待生效配置，停在待开始而不是自动开局。
    const firstReset = await send("/api/control", { action:"reset" });
    assert.equal(firstReset.status, 200);
    assert.equal(firstReset.body.reset, true);
    assert.equal(firstReset.body.phase, "idle");
    assert.equal(firstReset.body.round, 0);
    const idle = await state();
    assert.equal(idle.phase, "idle");
    assert.equal(idle.round, 0);
    assert.equal(idle.rules.tank.speed, 215);
    assert.equal(idle.settings.pendingRules.speed, 215);
    assert.equal(idle.mapSeed, 0x123456);
    assert.deepEqual(idle.walls, generateMap(0x123456, { fairMap:true }).walls);
    assert.ok(idle.tanks.every((t) =>
      t.score === 0 && t.kills === 0 && t.damage === 0 && t.hits === 0 &&
      (t.roundWins ?? 0) === 0 && (t.roundsDrawn ?? 0) === 0 && (t.roundsLost ?? 0) === 0));
    // 再制造一个平局统计与第 2 回合，然后在局中清零并切换下一套配置。
    await send("/api/control", { action:"start" });
    await send("/api/control", { action:"end" }); // 全员存活手动结束 → 平局
    const drawn = await state();
    assert.equal(drawn.tanks.every((t) => (t.roundsDrawn ?? 0) === 1), true);
    assert.equal((await send("/api/control", { action:"start" })).body.started, true);
    const before = await state();
    assert.equal(before.phase, "playing");
    assert.equal(before.round, 2);
    await settings({ fixedMap:false, fairMap:true, rules:{ speed:225 } });
    const reset = await send("/api/control", { action:"reset" });
    assert.equal(reset.status, 200);
    assert.equal(reset.body.ok, true);
    assert.equal(reset.body.reset, true);
    assert.equal(reset.body.phase, "idle");
    assert.equal(reset.body.round, 0);
    const after = await state();
    assert.equal(after.phase, "idle");
    assert.equal(after.round, 0);
    assert.equal(after.lastRoundEnd, null);
    assert.equal(after.rules.tank.speed, 225);
    assert.equal(after.settings.fixedMap, false);
    assert.equal(after.settings.auto, false);
    assert.notEqual(after.mapSeed, before.mapSeed);
    assert.deepEqual(after.walls, generateMap(after.mapSeed, { fairMap:true }).walls);
    assert.ok(after.tanks.every((t) =>
      t.score === 0 && t.kills === 0 && t.damage === 0 && t.hits === 0 &&
      (t.roundWins ?? 0) === 0 && (t.roundsDrawn ?? 0) === 0 && (t.roundsLost ?? 0) === 0));
    // 下一次开始才真正进入新比赛第 1 回合，并沿用刚应用的新规则。
    assert.equal((await send("/api/control", { action:"start" })).body.started, true);
    const started = await state();
    assert.equal(started.phase, "playing");
    assert.equal(started.round, 1);
    assert.equal(started.rules.tank.speed, 225);
    assert.deepEqual(started.walls, generateMap(started.mapSeed, { fairMap:true }).walls);
  });

  await t.test("重新加载服务恢复锁定的公平图，比赛重开应用待选地图号", async () => {
    await settings({fairMap:true, fixedMap:true, mapSeed:0xffffffff});
    server.close();
    await boot(true);
    const restored = await state();
    assert.equal(restored.settings.fixedMap, true);
    assert.equal(restored.fairMap, true);
    assert.equal(restored.mapSeed, 0xffffffff);
    assert.deepEqual(restored.walls, generateMap(0xffffffff, {fairMap:true}).walls);
    const control = action => send("/api/control", {action});
    await control("start");
    await control("pause");
    await settings({mapSeed:123});
    assert.deepEqual((await state()).walls, restored.walls);
    await control("resume");
    await control("end");
    assert.equal((await state()).phase, "finished");
    await control("start");
    assert.deepEqual((await state()).walls, generateMap(123, {fairMap:true}).walls);
  });
});
