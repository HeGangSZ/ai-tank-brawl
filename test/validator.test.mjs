import { test, after } from "node:test";
import assert from "node:assert/strict";
import { writeFile, unlink } from "node:fs/promises";
import path from "node:path";
import { checkCommand, validateBot } from "../validate.mjs";
import { ROOT } from "../bots.mjs";

const tmpFiles = [];
async function tempBot(name, source) {
  const rel = `bots/${name}.mjs`;
  await writeFile(path.join(ROOT, rel), source, "utf8");
  tmpFiles.push(path.join(ROOT, rel));
  return { module: rel };
}
after(async () => {
  for (const f of tmpFiles) await unlink(f).catch(() => {});
});

test("checkCommand 固定 schema", () => {
  assert.equal(checkCommand({ throttle: 1, turn: -0.5, turret: 0, fire: true }).ok, true);
  assert.equal(checkCommand({}).ok, true);
  assert.equal(checkCommand(null).ok, false);
  assert.equal(checkCommand([]).ok, false);
  assert.equal(checkCommand("fire").ok, false);
  const extra = checkCommand({ throttle: 1, speed: 999 });
  assert.equal(extra.ok, false);
  assert.match(extra.reason, /未知字段 speed/);
  assert.match(checkCommand({ throttle: 1.2 }).reason, /超出/);
  assert.match(checkCommand({ throttle: NaN }).reason, /有限数字/);
  assert.match(checkCommand({ turn: "1" }).reason, /有限数字/);
  assert.match(checkCommand({ fire: 1 }).reason, /true 或 false/);
});

test("合法策略通过校验", async () => {
  const spec = await tempBot("_v_ok", `
export const meta = { name: "校验用 · 合法", color: "#123456", description: "test" };
export function init() { return { t: 0 }; }
export function think(obs, mem) {
  mem.t++;
  return { throttle: obs.me.alive ? 0.4 : 0, turn: 0.1, turret: 0, fire: mem.t % 20 === 0 };
}
`);
  const r = await validateBot(spec, { smokeSeconds: 5, timeoutMs: 200 });
  assert.equal(r.ok, true, JSON.stringify(r.checks));
  assert.equal(r.name, "校验用 · 合法");
  assert.ok(r.checks.some((c) => c.id === "smoke" && c.ok));
  assert.ok(r.latency && r.latency.samples > 100);
  assert.equal(r.source, "bots/_v_ok.mjs");
  assert.equal(r.smoke.mapSeed, 20261223);
  assert.equal(r.smoke.rules.speed, 190);
  assert.equal(r.smoke.rules.maxHp, 120);
});

test("越权字段、越界值、抛错、越界导入、超时都会被校验拦下", async () => {
  const cheat = await tempBot("_v_cheat", `
export const meta = { name: "作弊", color: "#123456" };
export function think() { return { throttle: 1, fire: true, speed: 9999 }; }
`);
  const r1 = await validateBot(cheat, { smokeSeconds: 5, timeoutMs: 200 });
  assert.equal(r1.ok, false);
  const c1 = r1.checks.find((c) => c.id === "contract");
  assert.equal(c1.ok, false);
  assert.match(c1.detail, /未知字段 speed/);

  const range = await tempBot("_v_range", `
export const meta = { name: "越界", color: "#123456" };
export function think() { return { throttle: 5 }; }
`);
  const r2 = await validateBot(range, { smokeSeconds: 5, timeoutMs: 200 });
  assert.equal(r2.ok, false);
  assert.match(r2.checks.find((c) => c.id === "contract").detail, /超出/);

  const thrower = await tempBot("_v_throw", `
export const meta = { name: "抛错", color: "#123456" };
export function think() { throw new Error("boom-xyz"); }
`);
  const r3 = await validateBot(thrower, { smokeSeconds: 5, timeoutMs: 200 });
  assert.equal(r3.ok, false);
  assert.match(JSON.stringify(r3.checks), /boom-xyz/);

  const importer = await tempBot("_v_import", `
import { RULES } from "../engine.mjs";
export const meta = { name: "越界导入", color: "#123456" };
export function think() { return { throttle: RULES.tank.speed > 0 ? 0.1 : 1 }; }
`);
  const r4 = await validateBot(importer, { smokeSeconds: 5, timeoutMs: 200 });
  assert.equal(r4.ok, false);
  assert.match(r4.checks.find((c) => c.id === "boundary").detail, /不允许/);

  const slow = await tempBot("_v_slow", `
export const meta = { name: "超时", color: "#123456" };
export function think() { const t = Date.now(); while (Date.now() - t < 150) {} return { throttle: 0 }; }
`);
  const r5 = await validateBot(slow, { smokeSeconds: 5, timeoutMs: 60 });
  assert.equal(r5.ok, false);
  assert.match(JSON.stringify(r5.checks), /超过|超时/);

  const asyncBot = await tempBot("_v_async", `
export const meta = { name: "异步", color: "#123456" };
export async function think() { return { throttle: 0 }; }
`);
  const r5b = await validateBot(asyncBot, { smokeSeconds: 5, timeoutMs: 200 });
  assert.equal(r5b.ok, false);
  assert.match(JSON.stringify(r5b.checks), /同步/);

  const outside = await validateBot({ module: "../engine.mjs" }, { smokeSeconds: 5, timeoutMs: 200 });
  assert.equal(outside.ok, false);
  assert.equal(outside.checks[0].id, "spec");

  const syntax = await tempBot("_v_syntax", "export function think( { return {}; }");
  const r6 = await validateBot(syntax, { smokeSeconds: 5, timeoutMs: 200 });
  assert.equal(r6.ok, false);
  assert.equal(r6.checks.find((c) => c.id === "handshake").ok, false);
});
