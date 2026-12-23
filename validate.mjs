#!/usr/bin/env node
// validate.mjs —— 策略校验器：CLI 与 HTTP 接口共用。
// 只检查“策略能否按固定协议接入并稳定跑完真实引擎对局”，不改规则、不比较强弱。
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { performance } from "node:perf_hooks";
import { GameEngine, RULES, makeRules, tuningValues } from "./engine.mjs";
import { generateMap } from "./maps.mjs";
import { BOTS_DIR, BotProcess, ROOT, createBots, normalizeSpec, parseTimeout, resolveModulePath, stopBots } from "./bots.mjs";

const ALLOWED_KEYS = new Set(["throttle", "turn", "turret", "fire"]);

const round = (v, n = 2) => Math.round(v * 10 ** n) / 10 ** n;

function cleanError(msg) {
  return String(msg ?? "").replace(/\u001b\[[0-9;]*m/g, "").replace(/\s+/g, " ").trim().slice(0, 500) || "未知错误";
}

// 固定命令 schema：只认 4 个字段，数值必须在 [-1,1]，fire 必须是布尔。
export function checkCommand(raw) {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, reason: "命令必须是 JSON 对象（如 {\"throttle\":1,\"fire\":false}）" };
  }
  const errors = [];
  for (const key of Object.keys(raw)) {
    if (!ALLOWED_KEYS.has(key)) errors.push(`未知字段 ${key}（接口固定，只允许 throttle/turn/turret/fire）`);
  }
  for (const key of ["throttle", "turn", "turret"]) {
    if (!(key in raw)) continue;
    const v = raw[key];
    if (typeof v !== "number" || !Number.isFinite(v)) errors.push(`${key} 必须是有限数字`);
    else if (v < -1 || v > 1) errors.push(`${key}=${v} 超出 [-1,1]`);
  }
  if ("fire" in raw && typeof raw.fire !== "boolean") errors.push("fire 必须是 true 或 false");
  return errors.length ? { ok: false, reason: errors.join("；") } : { ok: true };
}

// JS 策略的静态边界：相对 import 不能越出 bots/ 目录；node: 内置模块允许。
async function checkModuleBoundary(abs) {
  const src = await readFile(abs, "utf8");
  const specs = [...src.matchAll(/(?:from\s*|import\s*(?:\(\s*)?)["']([^"']+)["']/g)].map((m) => m[1]);
  for (const s of specs) {
    if (!s.startsWith(".")) continue;
    const target = path.resolve(path.dirname(abs), s);
    try { resolveModulePath(target); } catch {
      return { ok: false, detail: `不允许从 bots/ 外部导入文件: ${s}` };
    }
  }
  return { ok: true, detail: `相对导入均在 bots/ 内${specs.length ? `（${specs.length} 处）` : ""}` };
}

const DEFAULT_OPPONENTS = [{ module: "./bots/hunter.mjs" }, { module: "./bots/dodger.mjs" }];

export async function validateBot(rawSpec, options = {}) {
  const timeoutMs = parseTimeout(options.timeoutMs);
  const smokeSeconds = Number.isFinite(Number(options.smokeSeconds)) && Number(options.smokeSeconds) > 0
    ? Math.min(60, Number(options.smokeSeconds))
    : 20;
  const checks = [];
  const warnings = [];
  const latencySamples = [];
  const report = {
    ok: false,
    kind: null,
    name: null,
    source: null,
    checks,
    warnings,
    latency: null,
    smoke: null,
  };
  const pass = (id, title, detail) => { checks.push({ id, title, ok: true, detail }); };
  const fail = (id, title, detail) => { checks.push({ id, title, ok: false, detail }); };
  const finish = () => {
    report.ok = checks.length > 0 && checks.every((c) => c.ok);
    if (latencySamples.length) {
      const sorted = [...latencySamples].sort((a, b) => a - b);
      const last = sorted[sorted.length - 1];
      report.latency = {
        samples: sorted.length,
        avgMs: round(sorted.reduce((a, b) => a + b, 0) / sorted.length, 3),
        p95Ms: round(sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * 0.95) - 1)], 3),
        maxMs: round(last, 3),
        timeoutMs,
      };
      if (last >= timeoutMs * 0.6) warnings.push(`最大响应耗时 ${round(last, 1)}ms，已接近超时上限 ${timeoutMs}ms`);
      if (sorted.length >= 20 && report.latency.p95Ms >= timeoutMs * 0.5) {
        warnings.push(`p95 响应耗时 ${report.latency.p95Ms}ms，偏高；建议把重计算放进 init 或降低频率`);
      }
    }
    return report;
  };

  let spec;
  try {
    spec = normalizeSpec(rawSpec, 0);
  } catch (err) {
    fail("spec", "策略配置", cleanError(err.message));
    return finish();
  }
  pass("spec", "策略配置", "配置有效");
  spec.id = "cand";
  report.kind = spec.kind;
  report.source = spec.kind === "module" ? path.relative(ROOT, spec.module) : spec.cmd;
  report.name = spec.fallbackName;

  if (spec.kind === "module") {
    const boundary = await checkModuleBoundary(spec.module).catch((err) => ({ ok: false, detail: cleanError(err.message) }));
    if (!boundary.ok) {
      fail("boundary", "模块边界", boundary.detail);
      return finish();
    }
    pass("boundary", "模块边界", boundary.detail);
  }

  const candidate = new BotProcess(spec, { timeoutMs, verbose: false, signal: options.signal });
  let opponents = [];
  try {
    try {
      await candidate.start();
    } catch (err) {
      fail("handshake", "进程启动与握手", cleanError(err.message));
      return finish();
    }
    report.name = candidate.name;
    pass("handshake", "进程启动与握手", `ready · ${candidate.name}`);
    if (!candidate.meta.name) warnings.push("未提供 meta.name，显示名回退为文件名");
    if (!candidate.meta.color) warnings.push("未提供合法 meta.color (#rrggbb)，使用默认配色");
    if (!candidate.meta.description) warnings.push("建议补充 meta.description，观战页会展示策略说明");

    // 约定测试：真实引擎初始观测连续问 3 次
    const fixtureEngine = new GameEngine({
      bots: [
        { id: "cand", name: candidate.name, color: candidate.color },
        { id: "probe", name: "probe", color: "#111111" },
      ],
    });
    for (let i = 0; i < 30; i++) fixtureEngine.step(1 / RULES.tickRate, []);
    const fixtureObs = fixtureEngine.observationFor(0);
    let contractError = null;
    let sampleRaw = null;
    for (let i = 0; i < 3 && !contractError; i++) {
      const t0 = performance.now();
      const res = await candidate.think(fixtureObs);
      latencySamples.push(performance.now() - t0);
      if (res.timeout) contractError = `第 ${i + 1} 次响应超过 ${timeoutMs}ms`;
      else if (res.dead || candidate.dead) contractError = `进程提前退出：${candidate.exitInfo || "未知原因"}`;
      else if (res.error) contractError = res.error;
      else {
        const verdict = checkCommand(res.raw);
        if (!verdict.ok) contractError = verdict.reason;
        else sampleRaw = res.raw;
      }
    }
    if (contractError) {
      fail("contract", "命令协议", contractError);
      return finish();
    }
    pass("contract", "命令协议", `三次响应均合法：${JSON.stringify(sampleRaw)}`);

    // 冒烟对局：候选 + 参考机器人跑真实规则
    try {
      opponents = await createBots(options.opponents ?? DEFAULT_OPPONENTS, { timeoutMs, verbose: false, signal: options.signal });
    } catch (err) {
      fail("smoke", "冒烟对局", `参考机器人启动失败：${cleanError(err.message)}`);
      return finish();
    }
    // 冒烟对局故意换一张非默认地图 + 非默认参数：策略必须读 obs.walls / obs.rules，不能写死
    const SMOKE_SEED = 20261223;
    const smokeMap = generateMap(SMOKE_SEED);
    const engine = new GameEngine({
      bots: [
        { id: "cand", name: candidate.name, color: candidate.color },
        ...opponents.map((o) => ({ id: o.id, name: o.name, color: o.color })),
      ],
      roundLimit: 1,
      walls: smokeMap.walls,
      mapSeed: smokeMap.seed,
      rules: makeRules({ speed: 190, turnSpeed: 3.0, turretSpeed: 5.0, fireCooldown: 0.6, bulletSpeed: 520, damage: 25, maxHp: 120, bounces: 1, range: 900, timeLimit: 60 }),
    });
    const dt = 1 / RULES.tickRate;
    const maxTicks = Math.round(smokeSeconds * RULES.tickRate);
    let protocolError = null;
    let ticksPlayed = 0;
    while (engine.phase === "playing" && ticksPlayed < maxTicks && !protocolError) {
      const t0 = performance.now();
      const candP = candidate.think(engine.observationFor(0)).then((res) => ({ res, ms: performance.now() - t0 }));
      const oppP = opponents.map((o, i) => o.think(engine.observationFor(i + 1)));
      const [candOut, ...oppOuts] = await Promise.all([candP, ...oppP]);
      const failed = oppOuts.findIndex(o => o.dead || o.timeout || o.error || !checkCommand(o.raw).ok);
      if (failed >= 0) {
        protocolError = `第 ${ticksPlayed} 帧参考机器人 ${opponents[failed].name} 响应异常`;
        break;
      }
      const res = candOut.res;
      latencySamples.push(candOut.ms);
      if (res.timeout) {
        protocolError = `第 ${ticksPlayed} 帧响应超过 ${timeoutMs}ms`;
        break;
      }
      if (res.dead || candidate.dead) {
        protocolError = `对局中进程退出：${candidate.exitInfo || "未知原因"}`;
        break;
      }
      if (res.error) {
        protocolError = `第 ${ticksPlayed} 帧出错：${res.error}`;
        break;
      }
      const verdict = checkCommand(res.raw);
      if (!verdict.ok) {
        protocolError = `第 ${ticksPlayed} 帧命令不合法：${verdict.reason}`;
        break;
      }
      engine.step(dt, [res.cmd, ...oppOuts.map((o) => o.cmd)]);
      ticksPlayed++;
    }

    const st = engine.stats.cand;
    const roundEnd = engine.events.find((e) => e.type === "roundEnd");
    const smoke = {
      ticks: ticksPlayed,
      seconds: round(ticksPlayed / RULES.tickRate, 2),
      finished: !!roundEnd,
      winnerName: roundEnd ? roundEnd.winnerName : null,
      reason: roundEnd ? roundEnd.reason : null,
      kills: st.kills,
      deaths: st.deaths,
      damage: st.damage,
      hits: st.hits,
      score: st.score,
      alive: engine.tanks[0].alive,
      mapSeed: engine.mapSeed,
      rules: tuningValues(engine.rules),
    };
    report.smoke = smoke;
    if (protocolError) {
      fail("smoke", "冒烟对局", protocolError);
    } else {
      const winnerLine = roundEnd
        ? (roundEnd.winnerName ? `胜者 ${roundEnd.winnerName}` : "平局")
        : "达到冒烟时长未分胜负";
      pass(
        "smoke",
        "冒烟对局",
        `${smoke.seconds}s / ${ticksPlayed} 帧无超时、无异常（地图 #${engine.mapSeed.toString(16).toUpperCase()}，非默认参数）；${winnerLine}；候选击杀 ${st.kills}、造成伤害 ${st.damage}、得分 ${st.score}`
      );
    }
    return finish();
  } catch (err) {
    fail("internal", "校验程序", cleanError(err && err.message ? err.message : err));
    return finish();
  } finally {
    candidate.stop();
    for (const o of opponents) o.stop();
  }
}

// ------------------------------ CLI ------------------------------
function parseCli(argv) {
  const out = { json: false, all: false, smokeSeconds: 20, timeoutMs: undefined, target: null, cmd: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (["--smoke","--timeout","--cmd"].includes(a) &&
        (!argv[i+1]?.trim() || argv[i+1].startsWith("--"))) throw new Error(a + " 缺少值");
    if (a === "--json") out.json = true;
    else if (a === "--all") out.all = true;
    else if (a === "--smoke") out.smokeSeconds = Number(argv[++i]);
    else if (a === "--timeout") out.timeoutMs = Number(argv[++i]);
    else if (a === "--cmd") out.cmd = argv[++i];
    else if (a === "--help" || a === "-h") out.help = true;
    else if (!out.target && !a.startsWith("-")) out.target = a;
    else throw new Error("未知或多余参数 " + a);
  }
  if (!out.help && ([out.target, out.cmd, out.all].filter(Boolean).length !== 1 ||
      !(out.smokeSeconds >= 5 && out.smokeSeconds <= 60) ||
      (out.timeoutMs !== undefined && !(out.timeoutMs >= 10 && out.timeoutMs <= 5000)))) {
    throw new Error("请选择一个目标，smoke 5..60 秒，timeout 10..5000 毫秒");
  }
  return out;
}

function printReport(report) {
  const head = report.ok ? "✅ 通过" : "❌ 未通过";
  console.log(`${head}  ${report.name ?? "(未命名)"}  [${report.source ?? "?"}]`);
  for (const c of report.checks) {
    console.log(`  ${c.ok ? "✓" : "✗"} ${c.title}：${c.detail}`);
  }
  if (report.latency) {
    console.log(`  延迟：平均 ${report.latency.avgMs}ms / p95 ${report.latency.p95Ms}ms / 最大 ${report.latency.maxMs}ms（上限 ${report.latency.timeoutMs}ms）`);
  }
  for (const w of report.warnings) console.log(`  ! 提醒：${w}`);
  console.log(report.ok
    ? "  结论：可以接入对局。把该条目加入 config/*.json 的 bots 列表后重启服务即可。"
    : "  结论：暂不能接入，请按上面的失败项修正后重新校验。");
}

const USAGE = [
  "用法:",
  "  node validate.mjs bots/<你的策略>.mjs            校验 JS 策略",
  "  node validate.mjs --cmd \"python3 bots/xxx.py\"    校验任意语言的 JSONL 策略进程",
  "  node validate.mjs --all                          校验 bots/ 下全部 .mjs 策略",
  "选项: --smoke <秒>（默认 20）  --timeout <毫秒>（默认 80）  --json",
].join("\n");

async function main() {
  const args = parseCli(process.argv.slice(2));
  if (args.help) { console.log(USAGE); return; }
  const options = { smokeSeconds: args.smokeSeconds, timeoutMs: args.timeoutMs ?? parseTimeout() };
  const targets = [];
  if (args.cmd) targets.push({ cmd: args.cmd });
  if (args.target) {
    const t = args.target;
    if (/\.(mjs|js)$/.test(t) || t.startsWith("bots/")) targets.push({ module: t });
    else targets.push({ cmd: t });
  }
  if (args.all) {
    const files = (await readdir(BOTS_DIR)).filter((f) => /\.mjs$/.test(f) && !f.startsWith("_")).sort();
    for (const f of files) targets.push({ module: `bots/${f}` });
  }
  if (!targets.length) { console.log(USAGE); process.exitCode = 2; return; }
  const reports = [];
  for (const target of targets) {
    const report = await validateBot(target, options);
    reports.push(report);
    if (!args.json) {
      printReport(report);
      console.log("");
    }
  }
  if (args.json) console.log(JSON.stringify(reports.length === 1 ? reports[0] : reports, null, 2));
  process.exitCode = reports.every((r) => r.ok) ? 0 : 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.once("SIGINT", () => { stopBots(); process.exit(130); });
  process.once("SIGTERM", () => { stopBots(); process.exit(143); });
  try { await main(); } catch (err) {
    if (process.argv.includes("--json")) console.log(JSON.stringify({ ok:false, error:err.message }));
    else console.error(err.message, USAGE);
    process.exitCode = 2;
  }
}
