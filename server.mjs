#!/usr/bin/env node
// server.mjs —— 观战服务：宿主进程跑权威模拟，策略在各自子进程里。
import http from "node:http";
import { readFile, readdir, writeFile, unlink, mkdir, stat } from "node:fs/promises";
import { existsSync, mkdirSync, renameSync, writeFileSync, rmSync } from "node:fs";
import { spawn } from "node:child_process";
import path from "node:path";
import { networkInterfaces } from "node:os";
import { randomInt } from "node:crypto";
import { performance } from "node:perf_hooks";
import { createGzip, constants as zlibConstants } from "node:zlib";
import {
  GameEngine,
  RULES,
  TUNING,
  TUNING_LIST,
  DEFAULT_TUNING,
  makeRules,
  tuningValues,
} from "./engine.mjs";
import { generateMap } from "./maps.mjs";
import { createBots, loadMatchConfig, parseTimeout, ROOT, stopBots } from "./bots.mjs";
import { validateBot } from "./validate.mjs";
import { runBenchmark, SUITES, RULE_PROFILES, REFERENCE_BOTS } from "./bench.mjs";
import { MatchLogger, MATCH_DATA_DIR } from "./matchlog.mjs";

const PUBLIC_DIR = path.join(ROOT, "public");
const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".ico": "image/x-icon",
};

function parseArgs(argv) {
  const out = {
    port: Number(process.env.PORT) || 3000,
    host: process.env.HOST || "0.0.0.0",
    match: "config/lineup.active.json",
    rounds: null,
    timeoutMs: undefined,
    allowRemoteValidate: false,
    help: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (["--port","--host","--match","--rounds","--timeout"].includes(a) &&
        (!argv[i+1]?.trim() || argv[i+1].startsWith("--"))) throw new Error(a + " 缺少值");
    if (a === "--port") out.port = Number(argv[++i]);
    else if (a === "--host") out.host = argv[++i];
    else if (a === "--match") out.match = argv[++i];
    else if (a === "--rounds") out.rounds = Number(argv[++i]);
    else if (a === "--timeout") out.timeoutMs = Number(argv[++i]);
    else if (a === "--allow-remote-validate") out.allowRemoteValidate = true;
    else if (a === "--help" || a === "-h") out.help = true;
    else throw new Error("未知参数 " + a);
  }
  return out;
}

const USAGE = [
  "AI 坦克激荡 观战服务",
  "用法: node server.mjs [--port 3000] [--host 0.0.0.0] [--match config/lineup.active.json] [--rounds 0] [--timeout 80]",
  "  --rounds 0 表示无限回合；>0 表示打满 N 回合后结束",
  "  --allow-remote-validate 允许非本机访问 /api/validate（默认仅 127.0.0.1）",
  "启动后在观战页点「开始」或打开「自动连开」；地图/参数/固定地图都在观战页右侧面板调整。",
].join("\n");

let args;
try { args = parseArgs(process.argv.slice(2)); }
catch (err) { console.error(err.message); process.exit(2); }
if (args.help) { console.log(USAGE); process.exit(0); }
if (!Number.isInteger(args.port) || args.port < 0 || args.port > 65535) {
  console.error("端口不合法");
  process.exit(1);
}

let cfg;
let runtimes;
let timeoutMs;
try {
  cfg = await loadMatchConfig(args.match);
  const roundLimit = args.rounds ?? cfg.rounds;
  if (!Number.isSafeInteger(roundLimit) || roundLimit < 0) throw new Error("rounds 必须为非负整数");
  if (args.timeoutMs !== undefined && !(args.timeoutMs >= 10 && args.timeoutMs <= 5000)) throw new Error("timeout 范围 10..5000");
  args.rounds = roundLimit;
  timeoutMs = parseTimeout(args.timeoutMs);
  args.timeoutMs = timeoutMs;
  runtimes = await createBots(cfg.bots, { timeoutMs });
} catch (err) {
  console.error("启动失败：" + (err && err.message ? err.message : err));
  process.exit(1);
}

// ------------------------------ 对局状态 ------------------------------
// 模式：手动开始 / 自动连开；地图：随机换图 / 固定沿用当前图；参数：待生效（下一回合开始生效）
let autoMode = true;
// 仅持久化公平模式及其锁定种子。普通模式沿用原有的启动默认值。
const mapFile = process.env.TANK_MAP_SETTINGS || path.join(ROOT, "data", "fair-map.json");
const validSeed = n => Number.isInteger(n) && n >= 0 && n <= 0xffffffff;
let fairMap = false;
let fixedSeed = null;
let battleRoyale = true;
try {
  const saved = JSON.parse(await readFile(mapFile, "utf8"));
  fairMap = saved?.fairMap === true;
  if (fairMap && validSeed(saved.fixedSeed)) fixedSeed = saved.fixedSeed;
} catch (err) {
  if (err.code !== "ENOENT") console.warn("无法读取公平地图设置", err.message);
}

// 与内存设置一起同步提交，避免并发请求或开局插入写入过程。
function saveMapSettings(enabled, seed) {
  const tmp = mapFile + "." + process.pid + ".tmp";
  mkdirSync(path.dirname(mapFile), { recursive: true });
  try {
    writeFileSync(tmp, JSON.stringify({ fairMap: enabled, fixedSeed: enabled ? seed : null }));
    renameSync(tmp, mapFile);
  } finally {
    rmSync(tmp, { force: true });
  }
}

let currentFairMap = fairMap;
let currentSeed = fixedSeed ?? 0;
let pendingRules = { ...DEFAULT_TUNING };
const buildRules = () => makeRules({ ...pendingRules, battleRoyale });

const createEngine = (bots, walls, mapSeed = currentSeed) => new GameEngine({
  bots: bots.map((rt) => ({ id: rt.id, name: rt.name, color: rt.color })),
  roundLimit: args.rounds,
  rules: buildRules(),
  walls,
  mapSeed,
  autoStart: false,
});

let engine = createEngine(runtimes, generateMap(currentSeed, { fairMap }).walls);

// 每场对局自动落盘到固定目录 data/matches/<matchId>/（meta.json / round-*.json / summary.json）
const createLogger = (previousWrites) => new MatchLogger({
  bots: runtimes.map((rt) => rt.info()),
  matchPath: args.match,
  roundLimit: args.rounds,
  timeoutMs: args.timeoutMs,
}, previousWrites);

let matchLogger = createLogger();
let roundKills = [];
let pendingCommands = null;

function makeSnapshotData() {
  const snap = engine.snapshot();
  snap.fairMap = currentFairMap;
  snap.roundKills = roundKills;
  snap.bots = runtimes.map((rt) => ({ ...rt.info(), module: moduleName(rt) }));
  snap.timeoutMs = args.timeoutMs;
  snap.roundLimit = args.rounds;
  snap.settings = {
    auto: autoMode,
    fixedMap: fixedSeed !== null, fairMap, fixedSeed,
    battleRoyale,
    mapSeed: currentSeed,
    pendingRules: { ...pendingRules },
    defaults: { ...DEFAULT_TUNING },
    tuning: TUNING_LIST,
  };
  return snap;
}

function makeSnapshot() {
  return JSON.stringify(makeSnapshotData());
}

// SSE: first frame is full; later frames carry dynamic fields only, and static
// groups are re-sent when they change. HTTP clients may negotiate gzip.
const STREAM_STATIC_KEYS = ["settings", "bots", "walls", "arena", "rules", "timeLimit", "timeoutMs", "roundLimit"];
function pickStatic(snap) {
  return Object.fromEntries(STREAM_STATIC_KEYS.map((key) => [key, snap[key]]));
}
function streamDynamic(snap) {
  const dynamic = { ...snap };
  for (const key of STREAM_STATIC_KEYS) delete dynamic[key];
  return dynamic;
}
let latestData = makeSnapshotData();
let latest = JSON.stringify(latestData);
let streamStaticJson = JSON.stringify(pickStatic(latestData));
let streamStaticRev = 1;
function updateStreamStatic(snap) {
  const staticData = pickStatic(snap);
  const json = JSON.stringify(staticData);
  if (json !== streamStaticJson) {
    streamStaticJson = json;
    streamStaticRev++;
  }
  return staticData;
}

// res -> { res, gz, rev }
const clients = new Map();
const dt = 1 / RULES.tickRate;
const TICK_MS = 1000 / RULES.tickRate;

function broadcast() {
  const snap = makeSnapshotData();
  latestData = snap;
  latest = JSON.stringify(snap);
  const staticData = updateStreamStatic(snap);
  const dynamic = streamDynamic(snap);
  let compact = null;
  for (const [res, client] of clients) {
    if (res.writableLength > 1_000_000) {
      // 让 EventSource 重连获取最后一帧，避免恰好错过 waiting / finished 后一直停在旧状态。
      clients.delete(res);
      if (client.gz) client.gz.destroy();
      res.destroy();
      continue;
    }
    let payload;
    if (client.rev !== streamStaticRev) {
      payload = JSON.stringify({ ...staticData, ...dynamic });
      client.rev = streamStaticRev;
    } else {
      payload = compact ??= JSON.stringify(dynamic);
    }
    try {
      (client.gz || res).write(`data: ${payload}\n\n`);
    } catch {
      clients.delete(res);
      if (client.gz) client.gz.destroy();
    }
  }
}

function nextRandomSeed(prev) {
  let s;
  do { s = randomInt(1, 0x7fffffff); } while (s === prev);
  return s;
}

function mapForSeed(seed) {
  if (seed === currentSeed && fairMap === currentFairMap) return { seed, walls: engine.walls };
  return generateMap(seed, { fairMap });
}

// 开始下一回合（或比赛结束后重新开始）。手动「开始」按钮与自动连开都走这里。
function startNextRound() {
  if (!["idle", "waiting", "finished"].includes(engine.phase)) return false;
  const wasFinished = engine.phase === "finished";
  const map = mapForSeed(fixedSeed ?? nextRandomSeed(currentSeed));
  engine.configure({ rules: buildRules(), walls: map.walls, mapSeed: map.seed });
  currentSeed = map.seed;
  currentFairMap = fairMap;
  if (wasFinished) {
    matchLogger = createLogger(matchLogger.chain);
    engine.restartMatch();
  } else engine.startRound();
  roundKills = [];
  pendingCommands = null;
  matchLogger.beginRound(engine, { fairMap: currentFairMap });
  broadcast();
  return true;
}

async function tickOnce() {
  if (engine.phase === "playing") {
    const activeLogger = matchLogger;
    const activeRound = engine.round;
    // 暂停可能恰好发生在等待 AI 时。保留这一帧的决策，恢复后不重复发送观测。
    const commands = pendingCommands ?? (await Promise.all(
      runtimes.map((rt, i) => rt.think(engine.observationFor(i)))
    )).map(r => r.cmd);
    if (switching || engine.round !== activeRound || matchLogger !== activeLogger) return false;
    if (engine.phase === "paused" && engine.pausedFrom === "playing") {
      pendingCommands = commands;
      return false;
    }
    if (engine.phase !== "playing") return false;
    pendingCommands = null;
    engine.step(dt, commands);
    for (const { type, shooterId, targetId } of engine.events) {
      if (type === "kill" && shooterId) roundKills.push({ tick: engine.tick, shooterId, targetId });
    }
    matchLogger.ingest(engine);
    if (engine.phase === "intermission" && !autoMode) {
      // 手动模式：不等待连开倒计时，直接进入“等待开始下一回合”
      engine.phase = "waiting";
      engine.phaseTime = 0;
    }
    broadcast();
    return true;
  }
  if (engine.phase === "intermission") {
    engine.step(dt, []);
    matchLogger.ingest(engine);
    if (engine.phase === "waiting") {
      if (autoMode) startNextRound();
      else broadcast();
    } else {
      broadcast();
    }
    return true;
  }
  return false;
}

let switching = false;
let busy = false;
let lastTime = performance.now();
let acc = 0;
const timer = setInterval(async () => {
  if (busy || switching || engine.phase === "paused") return;
  busy = true;
  try {
    const now = performance.now();
    acc = Math.min(acc + (now - lastTime), 240);
    lastTime = now;
    const steps = Math.min(4, Math.floor(acc / TICK_MS));
    if (steps <= 0) return;
    acc -= steps * TICK_MS;
    for (let i = 0; i < steps; i++) {
      const more = await tickOnce();
      if (!more) { acc = 0; break; }
    }
  } catch (err) {
    console.error("[loop] 对局循环异常:", err);
  } finally {
    busy = false;
  }
}, 4);

// ------------------------------ HTTP 工具 ------------------------------
let evaluating = false;

function isLoopback(req) {
  const addr = req.socket.remoteAddress || "";
  return addr === "127.0.0.1" || addr === "::1" || addr === "::ffff:127.0.0.1";
}

function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
  });
  res.end(body);
}

function readBody(req, limit = 64 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on("data", (c) => {
      size += c.length;
      if (size > limit) {
        reject(Object.assign(new Error("请求体过大（上限 64KB）"), { status:413 }));
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

async function readJsonBody(req, res) {
  try {
    const body = JSON.parse(await readBody(req));
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      sendJson(res, 400, { error: "请求体必须是 JSON 对象" });
      return null;
    }
    return body;
  } catch (err) {
    sendJson(res, err.status || 400, { error: "请求体必须是 JSON：" + err.message });
    return null;
  }
}

// ------------------------------ 历史对战 / 回放 / MP4 ------------------------------
function readRawBody(req, limit = 300 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on("data", (c) => {
      size += c.length;
      if (size > limit) {
        reject(Object.assign(new Error("录制文件过大（上限 300MB）"), { status: 413 }));
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

const MATCH_ID_RE = /^match-\d{8}-\d{6}-\d{3}$/;
const ROUND_FILE_RE = /^round-\d{4}\.json$/;

function historyRoundPath(matchId, file) {
  if (!MATCH_ID_RE.test(matchId || "") || !ROUND_FILE_RE.test(file || "")) return null;
  const root = path.resolve(MATCH_DATA_DIR);
  const p = path.resolve(root, matchId, file);
  return p.startsWith(root + path.sep) ? p : null;
}

async function listHistory(limit = 40) {
  let dirs = [];
  try {
    dirs = (await readdir(MATCH_DATA_DIR, { withFileTypes: true }))
      .filter((d) => d.isDirectory() && MATCH_ID_RE.test(d.name))
      .map((d) => d.name)
      .sort()
      .reverse();
  } catch {
    return [];
  }
  const out = [];
  for (const matchId of dirs) {
    let files = [];
    try {
      files = (await readdir(path.join(MATCH_DATA_DIR, matchId)))
        .filter((f) => ROUND_FILE_RE.test(f))
        .sort()
        .reverse();
    } catch { continue; }
    for (const file of files) {
      let r;
      try { r = JSON.parse(await readFile(path.join(MATCH_DATA_DIR, matchId, file), "utf8")); }
      catch { continue; }
      if (r.incomplete || !r.roundEnd || !(r.roundTime > 0.05)) continue;
      const mp4 = path.join(MATCH_DATA_DIR, matchId, "videos", file.replace(/\.json$/, ".mp4"));
      out.push({
        matchId, file,
        round: r.round,
        startedAt: r.startedAt,
        endedAt: r.endedAt,
        roundTime: r.roundTime,
        timeLimit: r.timeLimit,
        mapSeed: r.mapSeed,
        fairMap: r.fairMap === true,
        reason: r.roundEnd.reason,
        decidedBy: r.roundEnd.decidedBy ?? (r.roundEnd.winnerId != null ? (r.roundEnd.reason === "manual" ? "elimination" : r.roundEnd.reason === "timeout" ? "kills" : null) : null),
        overtime: r.roundEnd.overtime ?? false,
        overtimeDuration: r.roundEnd.overtimeDuration ?? 0,
        overtimeElapsed: r.roundEnd.overtimeElapsed ?? 0,
        overtimeStartTick: r.roundEnd.overtimeStartTick ?? null,
        winnerId: r.roundEnd.winnerId || null,
        winnerName: r.roundEnd.winnerName || null,
        winnerColor: r.roundEnd.winnerColor || null,
        wallCount: Array.isArray(r.walls) ? r.walls.length : 0,
        players: (r.tanks || []).map((t) => ({ id: t.id, name: t.name, color: t.color })),
        replayable: Array.isArray(r.replay?.frames) && r.replay.frames.length >= 2,
        hasVideo: existsSync(mp4),
      });
      if (out.length >= limit) return out;
    }
  }
  return out;
}

function runFfmpeg(args, timeoutMs = 180000) {
  const cands = [process.env.FFMPEG, "/opt/homebrew/bin/ffmpeg", "/usr/local/bin/ffmpeg", "/usr/bin/ffmpeg", "ffmpeg"].filter(Boolean);
  const bin = cands.find((c) => !c.includes("/") || existsSync(c));
  return new Promise((resolve, reject) => {
    let child;
    try { child = spawn(bin || "ffmpeg", args, { stdio: ["ignore", "ignore", "pipe"] }); }
    catch (err) { reject(err); return; }
    let stderr = "";
    child.stderr.on("data", (d) => { stderr = (stderr + d.toString()).slice(-4000); });
    const timer = setTimeout(() => { try { child.kill("SIGKILL"); } catch {} reject(new Error("ffmpeg 转换超时")); }, timeoutMs);
    child.on("error", (err) => { clearTimeout(timer); reject(err); });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (code === 0) resolve();
      else reject(new Error("ffmpeg 转换失败：" + (stderr.trim().split("\n").slice(-3).join(" ") || "exit " + code)));
    });
  });
}

async function handleHistory(req, res, url) {
  const pathname = url.pathname;
  if (pathname === "/api/history") {
    if (req.method !== "GET") return sendJson(res, 405, { error: "只支持 GET" });
    const limitRaw = Number(url.searchParams.get("limit") || 40);
    const limit = Number.isFinite(limitRaw) ? Math.min(100, Math.max(1, Math.floor(limitRaw))) : 40;
    return sendJson(res, 200, { entries: await listHistory(limit) });
  }
  const matchId = url.searchParams.get("matchId") || "";
  const file = url.searchParams.get("file") || "";
  const roundPath = historyRoundPath(matchId, file);
  if (!roundPath) return sendJson(res, 400, { error: "matchId / file 不合法" });
  if (pathname === "/api/history/round") {
    if (req.method !== "GET") return sendJson(res, 405, { error: "只支持 GET" });
    try {
      const text = await readFile(roundPath, "utf8");
      res.writeHead(200, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
      return res.end(text);
    } catch {
      return sendJson(res, 404, { error: "历史回合不存在" });
    }
  }
  if (pathname === "/api/history/video") {
    if (req.method !== "GET") return sendJson(res, 405, { error: "只支持 GET" });
    const mp4 = path.join(path.dirname(roundPath), "videos", file.replace(/\.json$/, ".mp4"));
    try {
      const data = await readFile(mp4);
      res.writeHead(200, {
        "Content-Type": "video/mp4",
        "Content-Length": data.length,
        "Content-Disposition": `attachment; filename="tank-${matchId}-${file.replace(/\.json$/, ".mp4")}"`,
        "Cache-Control": "no-store",
      });
      return res.end(req.method === "HEAD" ? undefined : data);
    } catch {
      return sendJson(res, 404, { error: "该回合还没有生成 MP4" });
    }
  }
  if (pathname === "/api/history/convert") {
    if (req.method !== "POST") return sendJson(res, 405, { error: "只支持 POST（body 为浏览器录制的 WebM）" });
    let webm;
    try { webm = await readRawBody(req); }
    catch (err) { return sendJson(res, err.status || 400, { error: err.message }); }
    if (!webm.length) return sendJson(res, 400, { error: "录制内容为空" });
    const dir = path.join(path.dirname(roundPath), "videos");
    const name = file.replace(/\.json$/, "");
    const tmp = path.join(dir, `.upload-${name}-${Date.now()}.webm`);
    const out = path.join(dir, name + ".mp4");
    try {
      await mkdir(dir, { recursive: true });
      await writeFile(tmp, webm);
      await runFfmpeg(["-y", "-i", tmp, "-an", "-c:v", "libx264", "-preset", "veryfast", "-crf", "23", "-pix_fmt", "yuv420p", "-movflags", "+faststart", out]);
      const { size } = await stat(out);
      return sendJson(res, 200, { ok: true, url: `/api/history/video?matchId=${encodeURIComponent(matchId)}&file=${encodeURIComponent(file)}`, bytes: size, file: name + ".mp4" });
    } catch (err) {
      return sendJson(res, 500, { error: "MP4 转换失败：" + (err.message || err) });
    } finally {
      try { await unlink(tmp); } catch {}
    }
  }
  return sendJson(res, 404, { error: "Not Found" });
}

// ------------------------------ 控制 / 设置接口 ------------------------------
function moduleName(rt) {
  return rt.spec.module ? path.relative(ROOT, rt.spec.module).split(path.sep).join("/") : null;
}

// 只枚举两个目录的普通文件，不跟随符号链接，也不在宿主进程执行策略。
async function listModules() {
  const root = await readdir(path.join(ROOT, "bots"), { withFileTypes: true });
  const files = (entries, dir) => entries
    .filter((e) => e.isFile() && !e.name.startsWith("_") && e.name.endsWith(".mjs"))
    .map((e) => dir + "/" + e.name).sort();
  const active = files(root, "bots");
  if (!root.some((e) => e.name === "versions" && e.isDirectory())) return active;
  const versions = await readdir(path.join(ROOT, "bots/versions"), { withFileTypes: true });
  return active.concat(files(versions, "bots/versions").reverse());
}

async function describeModule(module) {
  const source = await readFile(path.join(ROOT, module), "utf8");
  const metaBlock = source.match(/export\s+const\s+meta\s*=\s*\{([\s\S]*?)\}/)?.[1] || "";
  const meta = metaBlock;
  const fields = {};
  for (const [, key, , value] of meta.matchAll(/\b(name|color|author|description)\s*:\s*(["'])(.*?)\2/g)) {
    fields[key] = value;
  }
  return {
    module, name: fields.name || path.basename(module, ".mjs"),
    color: /^#[\da-f]{6}$/i.test(fields.color) ? fields.color : "#64748b",
    author: fields.author || "", description: fields.description || "",
    battleRoyale: /\bbattleRoyale\s*:\s*true\b/.test(metaBlock),
    group: module.startsWith("bots/versions/") ? "历史版本" : "现役",
  };
}

async function activeLineupSupportsRoyale() {
  for (const rt of runtimes) {
    const mod = moduleName(rt);
    if (!mod) return false;
    try {
      if (!(await describeModule(mod)).battleRoyale) return false;
    } catch {
      return false;
    }
  }
  return true;
}

async function handleLineup(req, res) {
  if (req.method === "GET") {
    const all = await Promise.all((await listModules()).map(describeModule));
    const available = battleRoyale ? all.filter((m) => m.battleRoyale) : all;
    const selected = runtimes.map((rt) => ({ module: moduleName(rt), name: rt.name, color: rt.color }));
    return sendJson(res, 200, { available, selected, min: 2, max: RULES.maxBots, battleRoyale });
  }
  if (req.method !== "POST") return sendJson(res, 405, { error: "只支持 GET / POST" });
  const body = await readJsonBody(req, res);
  if (!body) return;
  const { modules } = body;
  if (Object.keys(body).length !== 1 || !Array.isArray(modules) || modules.length < 2 || modules.length > RULES.maxBots) {
    return sendJson(res, 400, { error: "请用 modules 数组选择 2~8 个模型" });
  }
  const described = await Promise.all((await listModules()).map(describeModule));
  const allowed = new Set(described.map((m) => m.module));
  if (modules.some((m) => !allowed.has(m))) return sendJson(res, 400, { error: "模型不存在或不在候选列表中" });
  if (battleRoyale) {
    const aware = new Set(described.filter((m) => m.battleRoyale).map((m) => m.module));
    const bad = modules.filter((m) => !aware.has(m));
    if (bad.length) return sendJson(res, 400, { error: "大逃杀模式只支持已适配模型（meta 中标记 battleRoyale: true）：" + bad.join(", ") });
  }
  if (switching || shuttingDown) return sendJson(res, 409, { error: "服务正在切换阵容或关闭" });
  if (modules.length === runtimes.length && modules.every((m, i) => m === moduleName(runtimes[i]))) {
    return sendJson(res, 409, { error: "阵容没有变化" });
  }

  switching = true;
  let nextBots;
  try {
    nextBots = await createBots(modules.map((module) => ({ module })), { timeoutMs });
    if (shuttingDown || nextBots.some((rt) => rt.dead)) throw new Error("策略进程已停止");
    const map = mapForSeed(fixedSeed ?? currentSeed);
    const nextEngine = createEngine(nextBots, map.walls, map.seed);
    await matchLogger.close(engine, "lineup");
    for (const rt of runtimes) rt.stop();
    runtimes = nextBots;
    engine = nextEngine;
    currentFairMap = fairMap;
    currentSeed = map.seed;
    roundKills = [];
    pendingCommands = null;
    matchLogger = createLogger();
    broadcast();
    sendJson(res, 200, { ok: true, state: JSON.parse(latest) });
  } catch (err) {
    if (nextBots && runtimes !== nextBots) for (const rt of nextBots) rt.stop();
    sendJson(res, 500, { error: "切换阵容失败：" + err.message });
  } finally {
    acc = 0;
    lastTime = performance.now();
    switching = false;
  }
}

async function handleControl(req, res) {
  if (req.method !== "POST") {
    sendJson(res, 405, { error: "请用 POST /api/control，body: {\"action\":\"start\"}" });
    return;
  }
  const body = await readJsonBody(req, res);
  if (!body) return;
  if (switching) return sendJson(res, 409, { error: "正在切换阵容" });
  if (["pause", "resume"].includes(body.action) && Object.keys(body).length === 1) {
    const changed = body.action === "pause" ? engine.pause() : engine.resume();
    if (changed) {
      acc = 0;
      lastTime = performance.now();
      if (engine.phase === "intermission" && !autoMode) {
        engine.phase = "waiting";
        engine.phaseTime = 0;
      }
      broadcast();
    }
    return sendJson(res, 200, { ok: true, changed, phase: engine.phase, round: engine.round });
  }
  if (body.action === "start" && Object.keys(body).length === 1) {
    const started = startNextRound();
    sendJson(res, 200, { ok: true, started, phase: engine.phase, round: engine.round, mapSeed: currentSeed });
    return;
  }
  if (body.action === "end" && Object.keys(body).length === 1) {
    const ended = engine.endRound("manual");
    if (ended) {
      matchLogger.ingest(engine);
      if (engine.phase === "intermission" && !autoMode) {
        engine.phase = "waiting";
        engine.phaseTime = 0;
      }
      if (engine.phase === "finished") matchLogger.finish(engine, "finished");
      broadcast();
    }
    sendJson(res, 200, { ok: true, ended, phase: engine.phase, round: engine.round });
    return;
  }
  if (body.action === "reset" && Object.keys(body).length === 1) {
    switching = true;
    let nextBots;
    try {
      // 重新创建干净的策略进程，避免新比赛又从第 1 回合开始时沿用旧内存。
      const specs = runtimes.map((rt) => rt.spec.module
        ? { module: moduleName(rt), name: rt.name, color: rt.color }
        : { cmd: rt.spec.cmd, name: rt.name, color: rt.color });
      nextBots = await createBots(specs, { timeoutMs });
      if (shuttingDown || nextBots.some((rt) => rt.dead)) throw new Error("策略进程已停止");
      // 应用当前（含待生效）规则、公平模式与固定地图设置，只预览新比赛，不自动开局。
      const map = mapForSeed(fixedSeed ?? nextRandomSeed(currentSeed));
      const nextEngine = createEngine(nextBots, map.walls, map.seed);
      await matchLogger.close(engine, "reset");
      for (const rt of runtimes) rt.stop();
      runtimes = nextBots;
      engine = nextEngine;
      currentSeed = map.seed;
      currentFairMap = fairMap;
      roundKills = [];
      pendingCommands = null;
      matchLogger = createLogger(matchLogger.chain);
      broadcast();
      sendJson(res, 200, { ok: true, reset: true, phase: engine.phase, round: engine.round, mapSeed: currentSeed });
    } catch (err) {
      if (nextBots && runtimes !== nextBots) for (const rt of nextBots) rt.stop();
      sendJson(res, 500, { error: "比分清零失败：" + (err && err.message ? err.message : err) });
    } finally {
      acc = 0;
      lastTime = performance.now();
      switching = false;
    }
    return;
  }
  sendJson(res, 400, { error: "未知 action，目前支持 start / pause / resume / end / reset" });
}

async function handleSettings(req, res) {
  if (req.method !== "POST") {
    sendJson(res, 405, { error: "请用 POST /api/settings，body 例：{\"auto\":true} 或 {\"rules\":{\"speed\":220}} 或 {\"battleRoyale\":true} 或 {\"resetRules\":true}" });
    return;
  }
  const body = await readJsonBody(req, res);
  if (!body) return;
  if (switching) return sendJson(res, 409, { error: "正在切换阵容" });

  if (Object.keys(body).some(k => !["auto","fixedMap","fairMap","mapSeed","rules","resetRules","battleRoyale"].includes(k))) {
    return sendJson(res, 400, { error:"未知设置字段" });
  }
  // 先校验所有字段，再统一应用
  const next = { auto: autoMode, fixedMap: fixedSeed !== null };
  if (body.auto !== undefined) {
    if (typeof body.auto !== "boolean") return sendJson(res, 400, { error: "auto 必须是 true/false" });
    next.auto = body.auto;
  }
  if (body.fixedMap !== undefined) {
    if (typeof body.fixedMap !== "boolean") return sendJson(res, 400, { error: "fixedMap 必须是 true/false" });
    next.fixedMap = body.fixedMap;
  }
  if (body.fairMap !== undefined && typeof body.fairMap !== "boolean") {
    return sendJson(res, 400, { error: "fairMap 必须是 true/false" });
  }
  if (body.mapSeed !== undefined && (!next.fixedMap || !validSeed(body.mapSeed))) {
    return sendJson(res, 400, { error: "mapSeed 需要固定地图且为 0..4294967295 的整数" });
  }
  const nextFair = body.fairMap ?? fairMap;
  const nextSeed = next.fixedMap ? body.mapSeed ?? fixedSeed ?? currentSeed : null;
  if (body.battleRoyale !== undefined && typeof body.battleRoyale !== "boolean") {
    return sendJson(res, 400, { error: "battleRoyale 必须是 true/false" });
  }
  const nextBattleRoyale = body.battleRoyale ?? battleRoyale;
  if (nextBattleRoyale && !battleRoyale && !(await activeLineupSupportsRoyale())) {
    return sendJson(res, 400, { error: "当前阵容包含未适配大逃杀模式的模型；请先只选择已适配的模型，再开启大逃杀模式" });
  }
  let nextRules = { ...pendingRules };
  if (body.resetRules === true) nextRules = { ...DEFAULT_TUNING };
  else if (body.resetRules !== undefined && body.resetRules !== false) {
    return sendJson(res, 400, { error: "resetRules 必须是 true/false" });
  }
  if (body.rules !== undefined) {
    if (!body.rules || typeof body.rules !== "object" || Array.isArray(body.rules)) {
      return sendJson(res, 400, { error: "rules 必须是 { 参数名: 数字 } 对象" });
    }
    for (const [key, val] of Object.entries(body.rules)) {
      if (!Object.hasOwn(TUNING, key)) {
        return sendJson(res, 400, { error: `未知参数 ${key}；可调参数：${Object.keys(TUNING).join(", ")}` });
      }
      if (!Number.isFinite(val)) return sendJson(res, 400, { error: `参数 ${key} 必须是数字` });
      if (!body.resetRules) nextRules[key] = val;
    }
    nextRules = tuningValues(makeRules(nextRules));
  }

  if (nextFair !== fairMap || (nextFair && nextSeed !== fixedSeed)) {
    try { saveMapSettings(nextFair, nextSeed); }
    catch { return sendJson(res, 500, { error: "无法保存公平地图设置" }); }
  }
  fixedSeed = nextSeed;
  fairMap = nextFair;
  battleRoyale = nextBattleRoyale;
  const autoWas = autoMode;
  pendingRules = nextRules;
  autoMode = next.auto;

  // 参数：空闲时立即同步到预览；对局中/间隔中只影响下一回合
  if (engine.phase === "idle") {
    const map = mapForSeed(fixedSeed ?? currentSeed);
    engine.configure({ rules: buildRules(), walls: map.walls, mapSeed: map.seed });
    currentSeed = map.seed;
    currentFairMap = fairMap;
  }

  if (!autoMode && engine.phase === "intermission") {
    engine.phase = "waiting";
    engine.phaseTime = 0;
  }
  if (autoMode && !autoWas && (engine.phase === "idle" || engine.phase === "waiting")) {
    startNextRound();
  } else broadcast();
  sendJson(res, 200, {
    ok: true,
    settings: {
      auto: autoMode,
      fixedMap: fixedSeed !== null, fairMap, fixedSeed,
      battleRoyale,
      mapSeed: currentSeed,
      pendingRules: { ...pendingRules },
    },
    current: {
      phase: engine.phase,
      round: engine.round,
      fairMap: currentFairMap,
      mapSeed: engine.mapSeed,
      rules: tuningValues(engine.rules),
      battleRoyale: engine.rules.zone.enabled,
    },
  });
}

async function evaluate(res, run, opts, benchmark = false) {
  // 读取请求体会让出事件循环，必须在最后一次 await 后原子地检查并占用。
  if (evaluating) return sendJson(res, 429, { error:"已有校验/评测在进行中" });
  if (res.destroyed) return;
  evaluating = true;
  const controller = new AbortController();
  opts.signal = controller.signal;
  res.once("close", () => controller.abort());
  try {
    const result = await run();
    if (!res.destroyed) sendJson(res, 200, result);
  } catch (err) {
    if (!res.destroyed) {
      sendJson(res, benchmark ? 400 : 500, { ok: false, error: err.message });
    }
  } finally {
    evaluating = false;
  }
}

async function handleValidate(req, res) {
  if (!isLoopback(req) && !args.allowRemoteValidate) {
    sendJson(res, 403, { error: "校验接口默认只允许本机调用；远程调用请用 --allow-remote-validate 启动" });
    return;
  }
  if (req.method !== "POST") {
    sendJson(res, 405, {
      error: "请用 POST /api/validate，JSON 请求体二选一：{\"module\":\"bots/xxx.mjs\"} 或 {\"cmd\":\"python3 bots/xxx.py\"}",
    });
    return;
  }
  if (evaluating) {
    sendJson(res, 429, { error: "已有校验/评测在进行中，请稍后再试" });
    return;
  }
  const body = await readJsonBody(req, res);
  if (!body) return;
  const hasModule = typeof body.module === "string" && body.module.trim().length > 0;
  const hasCmd = typeof body.cmd === "string" && body.cmd.trim().length > 0;
  if (hasModule === hasCmd || ("module" in body && "cmd" in body)) {
    sendJson(res, 400, { error: "module 与 cmd 必须二选一" });
    return;
  }
  if (Object.keys(body).some(k => !["module","cmd","timeoutMs","smokeSeconds"].includes(k))) {
    return sendJson(res, 400, { error:"未知校验字段" });
  }
  const opts = {};
  if (body.smokeSeconds !== undefined) {
    const n = body.smokeSeconds;
    if (!Number.isFinite(n) || n < 5 || n > 60) {
      sendJson(res, 400, { error: "smokeSeconds 需在 5..60 之间" });
      return;
    }
    opts.smokeSeconds = n;
  }
  if (body.timeoutMs !== undefined) {
    const n = body.timeoutMs;
    if (!Number.isInteger(n) || n < 20 || n > 1000) {
      sendJson(res, 400, { error: "timeoutMs 需在 20..1000 之间" });
      return;
    }
    opts.timeoutMs = n;
  }
  const spec = hasModule ? { module: body.module.trim() } : { cmd: body.cmd.trim() };
  return evaluate(res, () => validateBot(spec, opts), opts);
}

// ------------------------------ 评测 / 迭代环境接口 ------------------------------
async function handleBenchmark(req, res) {
  if (req.method === "GET") {
    sendJson(res, 200, {
      description: "策略自测/迭代环境：POST 同一路径提交候选策略，按套件跑多地图×多规则×1v1/混战，返回评分、分组指标、分析提示与逐回合过程数据",
      suites: SUITES,
      ruleProfiles: RULE_PROFILES,
      references: Object.keys(REFERENCE_BOTS),
      usage: {
        method: "POST",
        body: {
          module: "bots/xxx.mjs（与 cmd 二选一）",
          cmd: "可选：任意语言 JSONL 策略进程命令（仅本机）",
          suite: "quick | standard | full，默认 quick",
          maps: "可选：覆盖地图种子数组，如 [0, 20261223]",
          rules: "可选：覆盖规则档位数组，如 [\"default\",\"fast\",\"heavy\"]",
          opponents: "可选：参考机器人数组，如 [\"hunter\",\"dodger\"]",
          mode: "可选：duel | ffa | both",
          ffaMaps: "可选：混战地图种子数组",
          timeoutMs: "可选：单帧响应上限（20..1000）",
          includeRounds: "可选：是否返回 rounds[] 逐回合明细（默认 false，CLI 默认包含）",
        },
      },
    });
    return;
  }
  if (!isLoopback(req) && !args.allowRemoteValidate) {
    sendJson(res, 403, { error: "评测接口默认只允许本机调用；远程调用请用 --allow-remote-validate 启动" });
    return;
  }
  if (req.method !== "POST") {
    sendJson(res, 405, { error: "请用 POST /api/benchmark；GET 同一路径可查看套件/规则/参考机器人列表" });
    return;
  }
  if (evaluating) {
    sendJson(res, 429, { error: "已有校验/评测在进行中，请稍后再试" });
    return;
  }
  const body = await readJsonBody(req, res);
  if (!body) return;
  const hasModule = typeof body.module === "string" && body.module.trim().length > 0;
  const hasCmd = typeof body.cmd === "string" && body.cmd.trim().length > 0;
  if (hasModule === hasCmd || ("module" in body && "cmd" in body)) {
    sendJson(res, 400, { error: "module 与 cmd 必须二选一" });
    return;
  }
  if (Object.keys(body).some(k => !["module","cmd","suite","maps","ffaMaps","mode","rules","opponents","timeoutMs","includeRounds"].includes(k) || body[k] === null) ||
      ("includeRounds" in body && typeof body.includeRounds !== "boolean")) {
    return sendJson(res, 400, { error:"未知字段或字段类型错误" });
  }
  const opts = { suite: body.suite ?? "quick", verbose: false };
  if (body.suite != null && (typeof body.suite !== "string" || !Object.hasOwn(SUITES,body.suite))) {
    sendJson(res, 400, { error: `未知 suite: ${body.suite}（可选：${Object.keys(SUITES).join(", ")}）` });
    return;
  }
  if (body.maps != null) {
    if (!Array.isArray(body.maps) || !body.maps.every(Number.isInteger)) return sendJson(res, 400, { error: "maps 必须是数字数组" });
    opts.maps = body.maps;
  }
  if (body.ffaMaps != null) {
    if (!Array.isArray(body.ffaMaps) || !body.ffaMaps.every(Number.isInteger)) return sendJson(res, 400, { error: "ffaMaps 必须是数字数组" });
    opts.ffaMaps = body.ffaMaps;
  }
  if (body.rules != null) {
    if (!Array.isArray(body.rules)) return sendJson(res, 400, { error: "rules 必须是规则档位名数组" });
    opts.rules = body.rules;
  }
  if (body.opponents != null) {
    if (!Array.isArray(body.opponents)) return sendJson(res, 400, { error: "opponents 必须是参考机器人名数组" });
    opts.opponents = body.opponents;
  }
  if (body.mode != null) {
    if (typeof body.mode !== "string") return sendJson(res, 400, { error: "mode 必须是 duel / ffa / both" });
    opts.mode = body.mode;
  }
  if (body.timeoutMs !== undefined) {
    const n = body.timeoutMs;
    if (!Number.isInteger(n) || n < 20 || n > 1000) return sendJson(res, 400, { error: "timeoutMs 需在 20..1000 之间" });
    opts.timeoutMs = n;
  }
  const spec = hasModule ? { module: body.module.trim() } : { cmd: body.cmd.trim() };
  return evaluate(res, async () => {
    const report = await runBenchmark(spec, opts);
    if (!body.includeRounds) delete report.rounds;
    return report;
  }, opts, true);
}

// ------------------------------ 静态文件与路由 ------------------------------
async function handleStatic(req, res, pathname) {
  if (req.method !== "GET" && req.method !== "HEAD") {
    sendJson(res, 405, { error: "只支持 GET" });
    return;
  }
  let rel = pathname === "/" ? "/index.html" : pathname;
  try {
    rel = decodeURIComponent(rel);
  } catch {
    sendJson(res, 400, { error: "路径不合法" });
    return;
  }
  const file = path.resolve(PUBLIC_DIR, "." + rel);
  if (!file.startsWith(PUBLIC_DIR + path.sep)) {
    sendJson(res, 403, { error: "禁止访问" });
    return;
  }
  try {
    const data = await readFile(file);
    res.writeHead(200, {
      "Content-Type": MIME[path.extname(file).toLowerCase()] || "application/octet-stream",
      "Cache-Control": "no-cache",
    });
    res.end(req.method === "HEAD" ? undefined : data);
  } catch {
    sendJson(res, 404, { error: "Not Found" });
  }
}

async function handle(req, res) {
  let url;
  try { url = new URL(req.url || "/", "http://localhost"); }
  catch { return sendJson(res, 400, { error: "路径不合法" }); }
  const pathname = url.pathname;

  if (["/api/state","/api/stream","/api/health"].includes(pathname) && req.method !== "GET") {
    return sendJson(res, 405, { error:"只支持 GET" });
  }
  if (req.method === "POST" && pathname.startsWith("/api/") && req.headers.origin) {
    const origin = req.headers.origin;
    if (origin !== "http://" + req.headers.host && origin !== "https://" + req.headers.host) {
      return sendJson(res, 403, { error:"不接受跨站控制或评测请求" });
    }
  }
  if (pathname === "/api/stream") {
    if (req.socket?.setNoDelay) req.socket.setNoDelay(true);
    const gzip = /\bgzip\b/i.test(String(req.headers["accept-encoding"] || ""));
    const headers = {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      "Connection": "keep-alive",
      "X-Accel-Buffering": "no",
    };
    let gz = null;
    if (gzip) {
      headers["Content-Encoding"] = "gzip";
      headers["Vary"] = "Accept-Encoding";
      res.writeHead(200, headers);
      gz = createGzip({ level: zlibConstants.Z_BEST_SPEED, flush: zlibConstants.Z_SYNC_FLUSH });
      gz.on("error", () => { clients.delete(res); res.destroy(); });
      gz.pipe(res);
    } else {
      res.writeHead(200, headers);
    }
    const client = { res, gz, rev: streamStaticRev };
    clients.set(res, client);
    if (res.flushHeaders) res.flushHeaders();
    const write = (text) => {
      try { (gz || res).write(text); }
      catch { clients.delete(res); if (gz) gz.destroy(); }
    };
    write("retry: 500\n\n");
    write(`data: ${latest}\n\n`);
    const heartbeat = setInterval(() => {
      if (!res.writableNeedDrain) write(": keepalive\n\n");
    }, 15000);
    res.on("close", () => {
      clearInterval(heartbeat);
      clients.delete(res);
      if (gz) gz.destroy();
    });
    return;
  }
  if (pathname === "/api/state") {
    res.writeHead(200, {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    });
    res.end(latest);
    return;
  }
  if (pathname === "/api/health") {
    sendJson(res, 200, {
      ok: true,
      tick: engine.tick,
      round: engine.round,
      phase: engine.phase,
      auto: autoMode,
      fixedMap: fixedSeed !== null, fairMap: currentFairMap,
      mapSeed: engine.mapSeed,
      rules: tuningValues(engine.rules),
      battleRoyale: engine.rules.zone.enabled,
      zone: engine.snapshot().zone,
      bots: runtimes.map((rt) => ({ id: rt.id, name: rt.name, dead: rt.dead, errors: rt.errors, timeouts: rt.timeouts })),
    });
    return;
  }
  if (pathname === "/api/lineup") return handleLineup(req, res);
  if (pathname === "/api/control") {
    await handleControl(req, res);
    return;
  }
  if (pathname === "/api/settings") {
    await handleSettings(req, res);
    return;
  }
  if (pathname === "/api/validate") {
    await handleValidate(req, res);
    return;
  }
  if (pathname === "/api/benchmark") {
    await handleBenchmark(req, res);
    return;
  }
  if (pathname === "/api/history" || pathname === "/api/history/round" || pathname === "/api/history/video" || pathname === "/api/history/convert") {
    await handleHistory(req, res, url);
    return;
  }
  await handleStatic(req, res, pathname);
}

const server = http.createServer((req, res) => {
  handle(req, res).catch((err) => {
    console.error("[http]", err);
    try { sendJson(res, 500, { error: "服务器内部错误" }); } catch {}
  });
});
// SSE writes one small frame per tick. Nagle + delayed ACK would batch them
// into ~100 ms bursts on Wi-Fi/Tailscale links even though bytes are tiny.
server.on("connection", (socket) => {
  socket.setNoDelay(true);
  socket.setKeepAlive(true, 30000);
});

server.once("close", () => {
  clearInterval(timer);
  for (const rt of runtimes) rt.stop();
});

let listening = false;
server.on("error", (err) => {
  if (!listening) {
    console.error(`监听失败（${args.host}:${args.port}）：${err.message}`);
    for (const rt of runtimes) rt.stop();
    process.exit(1);
  }
  console.error("[server]", err.message);
});

await new Promise((resolve, reject) => {
  server.listen(args.port, args.host, () => {
    args.port = server.address().port;
    listening = true;
    resolve();
  });
  server.once("error", reject);
});

function lanUrls(port) {
  const urls = [];
  const ifaces = networkInterfaces();
  for (const list of Object.values(ifaces)) {
    for (const iface of list || []) {
      if (iface.family === "IPv4" && !iface.internal) urls.push(`http://${iface.address}:${port}`);
    }
  }
  return urls;
}

console.log("AI 坦克激荡 已启动（待开始）");
console.log("  对局：" + runtimes.map((rt) => rt.name).join(" vs "));
console.log("  回合上限：" + (args.rounds > 0 ? `${args.rounds} 回合` : "无限"));
console.log("  本机观战：" + `http://127.0.0.1:${args.port}`);
for (const u of lanUrls(args.port)) console.log("  局域网观战：" + u);
console.log("  观战页右侧面板：开始 / 自动连开 / 固定地图 / 公平模式 / 坦克参数 / 恢复默认");
console.log("  控制接口：POST /api/control {\"action\":\"start\"}  ·  POST /api/settings {\"auto\":true,\"fixedMap\":false,\"rules\":{...}}");
console.log("  对局数据：每回合自动落盘到 " + MATCH_DATA_DIR + "/<matchId>/（round-*.json 含完整事件时间线与统计）");
console.log("  校验接口：POST /api/validate  （默认仅本机；body: {\"module\":\"bots/xxx.mjs\"}）");
console.log("  评测接口：POST /api/benchmark （默认仅本机；GET 同路径看套件/规则/参考机器人）");
console.log("  实时数据：GET /api/state  ·  SSE /api/stream  ·  健康检查 /api/health");
console.log("  策略超时上限：" + args.timeoutMs + "ms/帧（BOT_TIMEOUT_MS 可调）");
console.log("  按 Ctrl+C 结束");

let shuttingDown = false;
async function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  clearInterval(timer);
  try { await matchLogger.close(engine, "shutdown"); } catch {}
  stopBots();
  for (const client of clients.values()) { try { (client.gz || client.res).end(); } catch {} }
  clients.clear();
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 400).unref();
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
