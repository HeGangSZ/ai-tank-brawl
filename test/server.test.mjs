import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { EventEmitter, once } from "node:events";
import { PassThrough } from "node:stream";

// 只替换 listen，不绑定端口。实际路由、请求体解析、引擎及策略子进程照常运行。
test("HTTP 设置原子性、固定地图、SSE、并发评测锁与异常释放", async (t) => {
  let server;
  const listen = http.Server.prototype.listen;
  http.Server.prototype.listen = function (port, host, ready) {
    server = this;
    this.address = () => ({port:0});
    ready();
    return this;
  };
  try {
    await import("../server.mjs");
  } finally {
    http.Server.prototype.listen = listen;
  }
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
  const spec = {module:"bots/hunter.mjs"};
  assert.equal((await send("/api/state",{})).status,405);
  assert.equal((await send("/api/validate",spec,"POST","192.0.2.1")).status,403);
  for (const rules of [{damage:null},{constructor:2},{speed:"100"}]) {
    assert.equal((await settings({auto:true,rules})).status,400);
  }
  assert.equal((await state()).phase,"idle");
  assert.equal((await state()).settings.auto, true);
  assert.equal((await settings({rules:{speed:800}})).body.current.rules.speed,320);
  assert.equal((await settings({rules:{speed:60},resetRules:true,fixedMap:true})).body.current.rules.speed,145);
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
  assert.equal((await settings({auto:true})).body.current.phase,"playing");
  assert.match(stream.res.data,/"roundStart"/);
  assert.equal((await send("/api/control",{action:"start"})).body.started,false);
  const changed = (await settings({rules:{speed:230,intermission:2.5}})).body;
  assert.equal(changed.current.mapSeed,0);
  assert.equal(changed.current.rules.speed,145);
  assert.equal(changed.settings.pendingRules.speed,230);
  assert.equal(changed.current.rules.intermission,1.5);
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
  assert.ok(initial.selected.some((b) => b.module === "bots/versions/codex-v34.mjs"));
  const pool = initial.available.map((b) => b.module);
  assert.ok(initial.available.filter((b) => b.group === "历史版本").length >= 42);
  assert.ok(initial.available.find((b) => b.module === spec.module && b.author && b.description));
  assert.ok(!pool.includes("bots/_template.mjs"));
  for (const modules of [[pool[0]], pool.slice(0, 9), [pool[0], pool[0]],
    ...["bots/../server.mjs", "bots/lib/kit.mjs", "bots/_template.mjs", "bots/missing.mjs", null].map((m) => [m, pool[0]])]) {
    assert.equal((await send("/api/lineup", { modules })).status, 400);
  }
  await settings({ auto:true });
  const modules = pool.slice(0, 8);
  const results = await Promise.all([modules, pool.slice(0, 2)].map((list) => send("/api/lineup", { modules:list })));
  assert.deepEqual(results.map((r) => r.status).sort(), [200, 409]);
  const next = results.find((r) => r.status === 200).body.state;
  assert.equal(next.phase, "idle");
  assert.equal(next.round, 0);
  assert.equal(next.settings.auto, true);
  assert.equal(next.settings.fixedMap, true);
  assert.equal(next.settings.pendingRules.speed, 230);
  assert.ok(next.tanks.every((t) => !t.score && !t.roundWins && !t.roundsLost && !t.roundsDrawn));
  assert.deepEqual(await state(), next);
  assert.deepEqual((await lineup()).selected, next.bots.map(({ module, name, color }) => ({ module, name, color })));
  assert.equal((await send("/api/control", { action:"start" })).body.started, true);
});
