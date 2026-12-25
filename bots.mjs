// bots.mjs —— 宿主侧机器人进程管理：只用 JSONL 协议与子进程通信。
// 每条策略都跑在独立子进程里；宿主永远不把内部对象交给策略。
import { spawn } from "node:child_process";
import { existsSync, realpathSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { RULES, WALLS, sanitizeCommand } from "./engine.mjs";

export const ROOT = path.dirname(fileURLToPath(import.meta.url));
export const BOTS_DIR = path.join(ROOT, "bots");
const PALETTE = ["#f59e0b", "#8b5cf6", "#0ea5e9", "#10b981", "#ef4444", "#ec4899", "#eab308", "#64748b"];
const COLOR_RE = /^#[0-9a-fA-F]{6}$/;
const IDLE = Object.freeze({ throttle: 0, turn: 0, turret: 0, fire: false });

function sanitizeName(v) {
  if (typeof v !== "string") return null;
  const s = v.replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, 24);
  return s || null;
}

function sanitizeColor(v) {
  return typeof v === "string" && COLOR_RE.test(v) ? v : null;
}

export function resolveModulePath(modulePath) {
  if (typeof modulePath !== "string" || !modulePath) throw new Error("module 路径为空");
  const abs = path.resolve(ROOT, modulePath);
  const rel = path.relative(BOTS_DIR, abs);
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) {
    throw new Error(`策略模块必须放在 bots/ 目录内: ${modulePath}`);
  }
  if (!/\.(mjs|js)$/.test(abs)) throw new Error(`策略模块必须是 .mjs 或 .js 文件: ${modulePath}`);
  if (!existsSync(abs)) return abs;
  const real = realpathSync(abs);
  const inside = path.relative(realpathSync(BOTS_DIR), real);
  if (inside.startsWith("..") || path.isAbsolute(inside) || !/\.m?js$/.test(real)) {
    throw new Error("策略模块实际路径必须是 bots/ 目录内的 JS 文件");
  }
  return real;
}

export function normalizeSpec(raw, index) {
  if (typeof raw === "string") {
    raw = /\.(mjs|js)$/.test(raw) ? { module: raw } : { cmd: raw };
  }
  if (!raw || typeof raw !== "object") throw new Error(`第 ${index + 1} 个机器人配置格式不对`);
  if ("module" in raw && "cmd" in raw) throw new Error("module 与 cmd 必须二选一");
  const spec = { id: `t${index}` };
  if (typeof raw.module === "string") {
    spec.module = resolveModulePath(raw.module);
    spec.kind = "module";
  } else if (typeof raw.cmd === "string" && raw.cmd.trim()) {
    spec.cmd = raw.cmd.trim();
    spec.kind = "cmd";
  } else {
    throw new Error(`第 ${index + 1} 个机器人必须提供 module 或 cmd`);
  }
  if (raw.name != null) {
    spec.name = sanitizeName(raw.name);
    if (!spec.name) throw new Error(`第 ${index + 1} 个机器人的 name 不合法`);
  }
  if (raw.color != null) {
    spec.color = sanitizeColor(raw.color);
    if (!spec.color) throw new Error(`第 ${index + 1} 个机器人的 color 必须是 #rrggbb`);
  }
  spec.fallbackName = spec.name || (spec.kind === "module"
    ? path.basename(spec.module).replace(/\.(mjs|js)$/, "")
    : `bot-${index + 1}`);
  spec.fallbackColor = spec.color || PALETTE[index % PALETTE.length];
  return spec;
}

const activeBots = new Set();
export function stopBots() {
  for (const bot of activeBots) bot.stop();
}

export class BotProcess {
  constructor(spec, { timeoutMs = 80, verbose = false, signal } = {}) {
    this.spec = spec;
    this.id = spec.id;
    this.name = spec.fallbackName;
    this.color = spec.fallbackColor;
    this.kind = spec.kind;
    this.author = null;
    this.description = null;
    this.timeoutMs = parseTimeout(timeoutMs);
    this.signal = signal;
    this.onAbort = () => this.stop();
    this.verbose = verbose;
    this.waiters = [];
    this.dead = false;
    this.errors = 0;
    this.timeouts = 0;
    this.lastError = null;
    this.lastCmd = { ...IDLE };
    this.stderrTail = "";
    this.exitInfo = null;
    this.meta = {};
    this.proc = null;
  }

  async start() {
    if (this.proc || this.dead || this.signal?.aborted) throw new Error("进程已启动或已取消");
    try {
      return await this.#start();
    } catch (error) {
      this.stop();
      throw error;
    }
  }

  async #start() {
    const isModule = this.kind === "module";
    let command;
    let args;
    if (isModule) {
      if (!existsSync(this.spec.module)) {
        throw new Error(`找不到策略模块: ${path.relative(ROOT, this.spec.module)}`);
      }
      command = process.execPath;
      args = [path.join(ROOT, "sdk", "run-js-bot.mjs"), this.spec.module];
    } else {
      command = this.spec.cmd;
      args = [];
    }
    try {
      this.proc = spawn(command, args, {
        cwd: ROOT,
        shell: !isModule,
        detached: process.platform !== "win32",
        stdio: ["pipe", "pipe", "pipe"],
        env: { ...process.env, BOT_ID: this.id, BOT_TIMEOUT_MS: String(this.timeoutMs) },
      });
    } catch (err) {
      throw new Error(`启动机器人失败: ${err.message}`);
    }
    activeBots.add(this);
    this.signal?.addEventListener("abort", this.onAbort, { once: true });
    this.proc.on("error", (err) => {
      this.stderrTail += `\n[spawn error] ${err.message}`;
      this.#markDead(`spawn error: ${err.message}`);
    });
    for (const stream of [this.proc.stdin, this.proc.stdout, this.proc.stderr]) {
      stream.on("error", err => this.#markDead("管道异常：" + err.message));
    }
    // readline 对没有换行的输出会无限缓存。按字节限制每条协议消息。
    let pending = Buffer.alloc(0);
    this.proc.stdout.on("data", chunk => {
      let start = 0;
      while (start < chunk.length && !this.dead) {
        const end = chunk.indexOf(10, start);
        const part = chunk.subarray(start, end < 0 ? chunk.length : end);
        if (pending.length + part.length > 65536) return this.#markDead("协议行超过 64 KiB");
        pending = pending.length ? Buffer.concat([pending, part]) : part;
        if (end < 0) break;
        this.#onLine(pending.toString("utf8"));
        pending = Buffer.alloc(0);
        start = end + 1;
      }
    });
    this.proc.stdout.on("end", () => this.#markDead("协议输出已关闭"));
    this.proc.stderr.setEncoding("utf8");
    this.proc.stderr.on("data", (chunk) => {
      const text = chunk;
      this.stderrTail = (this.stderrTail + text).slice(-2000);
      if (this.verbose) process.stderr.write(`[${this.name}] ${text}`);
    });
    this.proc.on("exit", (code, signal) => this.#markDead(`进程退出 (code=${code}, signal=${signal})`));

    const init = {
      type: "init",
      protocol: 1,
      rules: JSON.parse(JSON.stringify(RULES)),
      arena: { width: RULES.width, height: RULES.height },
      walls: JSON.parse(JSON.stringify(WALLS)),
      bot: { id: this.id, name: this.name, color: this.color },
    };
    const res = await this.#request(init, 3000);
    if (res.dead || this.dead) {
      await new Promise((resolve) => setTimeout(resolve, 40));
      const detail = this.stderrTail.trim().slice(-400);
      throw new Error(`${this.name} 启动失败: ${this.exitInfo || "进程提前退出"}${detail ? ` | ${detail}` : ""}`);
    }
    if (res.timeout) throw new Error(`${this.name} 启动超时：3s 内没有返回 ready`);
    if (res.invalid || !res.msg || res.msg.type !== "ready") {
      throw new Error(`${this.name} 握手失败：需要 {"type":"ready","meta":{...}}，收到 ${res.raw ? String(res.raw).slice(0, 120) : "无效消息"}`);
    }
    const meta = res.msg.meta && typeof res.msg.meta === "object" ? res.msg.meta : {};
    this.meta = {
      name: sanitizeName(meta.name) || undefined,
      color: sanitizeColor(meta.color) || undefined,
      author: typeof meta.author === "string" ? meta.author.slice(0, 48) : undefined,
      description: typeof meta.description === "string" ? meta.description.slice(0, 160) : undefined,
      battleRoyale: meta.battleRoyale === true,
    };
    if (!this.spec.name && this.meta.name) this.name = this.meta.name;
    if (!this.spec.color && this.meta.color) this.color = this.meta.color;
    if (this.meta.author) this.author = this.meta.author;
    if (this.meta.description) this.description = this.meta.description;
    return this;
  }

  #markDead(reason) {
    if (this.dead) return;
    this.dead = true;
    this.exitInfo = reason;
    this.signal?.removeEventListener("abort", this.onAbort);
    activeBots.delete(this);
    this.#terminate();
    for (const entry of this.waiters.splice(0)) {
      clearTimeout(entry.timer);
      if (!entry.done) entry.finish({ timeout: false, dead: true, msg: null });
    }
  }

  #onLine(line) {
    const entry = this.waiters.shift();
    if (!entry) return this.#markDead("收到多余的 stdout 输出");
    clearTimeout(entry.timer);
    if (entry.done) return;
    let msg = null;
    try {
      msg = JSON.parse(line);
    } catch {
      entry.finish({ timeout: false, dead: false, msg: null, invalid: true, raw: line });
      return;
    }
    entry.finish({ timeout: false, dead: false, msg });
  }

  #request(payload, timeoutMs) {
    return new Promise((resolve) => {
      if (this.dead || !this.proc) {
        resolve({ timeout: false, dead: true, msg: null });
        return;
      }
      const entry = { done: false, timer: null, finish: null };
      entry.finish = (result) => {
        if (entry.done) return;
        entry.done = true;
        clearTimeout(entry.timer);
        resolve(result);
      };
      entry.timer = setTimeout(() => {
        entry.finish({ timeout: true, dead: false, msg: null });
      }, timeoutMs);
      this.waiters.push(entry);
      if (this.waiters.length > 8) {
        this.#markDead("策略持续无响应，请求堆积");
        this.stop();
        return;
      }
      try {
        this.proc.stdin.write(JSON.stringify(payload) + "\n");
      } catch (err) {
        entry.finish({ timeout: false, dead: true, msg: null });
        this.#markDead(`写入失败: ${err.message}`);
      }
    });
  }

  async think(obs) {
    if (this.dead) return { cmd: { ...IDLE }, dead: true };
    const res = await this.#request({ type: "obs", ...obs }, this.timeoutMs);
    if (res.dead || this.dead) return { cmd: { ...IDLE }, dead: true };
    if (res.timeout) {
      this.timeouts += 1;
      this.lastError = "响应超时";
      return { cmd: { ...this.lastCmd, fire: false }, timeout: true };
    }
    const msg = res.msg;
    if (!msg || msg.type !== "cmd" || msg.error != null || !msg.cmd || typeof msg.cmd !== "object" || Array.isArray(msg.cmd)) {
      this.errors += 1;
      this.lastError = String(
        typeof msg?.error === "string" && msg.error ? msg.error : res.invalid ? "返回了非 JSON" : "返回格式错误（需要 {type:'cmd',cmd:{...}}）"
      ).slice(0, 200);
      return { cmd: { ...IDLE }, error: this.lastError, raw: msg ? msg.cmd : undefined };
    }
    const cmd = sanitizeCommand(msg.cmd);
    this.lastCmd = cmd;
    return { cmd, raw: msg.cmd };
  }

  stop() {
    this.#markDead("已停止");
  }

  #terminate() {
    // POSIX 的 shell 先退出时，仍需回收本次 detached 启动的进程组。
    if (!this.proc?.pid) return;
    try {
      if (process.platform !== "win32") process.kill(-this.proc.pid, "SIGKILL");
      else this.proc.kill("SIGKILL");
    } catch {
      try { this.proc.kill("SIGKILL"); } catch {}
    }
  }

  info() {
    return {
      id: this.id,
      name: this.name,
      color: this.color,
      kind: this.kind,
      author: this.author,
      description: this.description,
      errors: this.errors,
      timeouts: this.timeouts,
      dead: this.dead,
      lastError: this.lastError,
      exitInfo: this.exitInfo,
    };
  }
}

export function parseTimeout(value) {
  const env = process.env.BOT_TIMEOUT_MS ? Number(process.env.BOT_TIMEOUT_MS) : undefined;
  const n = Number(value ?? env ?? 80);
  return Number.isFinite(n) && n >= 10 && n <= 5000 ? Math.round(n) : 80;
}

export async function createBots(rawSpecs, opts = {}) {
  if (!Array.isArray(rawSpecs) || rawSpecs.length < 2) throw new Error("至少需要 2 个机器人（match.bots）");
  if (rawSpecs.length > RULES.maxBots) throw new Error(`最多支持 ${RULES.maxBots} 个机器人`);
  const specs = rawSpecs.map((raw, i) => normalizeSpec(raw, i));
  const timeoutMs = parseTimeout(opts.timeoutMs);
  const verbose = opts.verbose ?? process.env.BOT_DEBUG === "1";
  const runtimes = specs.map((spec) => new BotProcess(spec, { timeoutMs, verbose, signal: opts.signal }));
  try {
    await Promise.all(runtimes.map((rt) => rt.start()));
  } catch (err) {
    for (const rt of runtimes) rt.stop();
    throw err;
  }
  numberDuplicateNames(runtimes);
  return runtimes;
}

// 同一模型重复上场时，给用户可见的坦克名加 -1 / -2 … 后缀，避免重名无法区分。
function numberDuplicateNames(runtimes) {
  const groups = new Map();
  for (const rt of runtimes) {
    const list = groups.get(rt.name) || [];
    list.push(rt);
    groups.set(rt.name, list);
  }
  for (const [base, list] of groups) {
    if (list.length < 2) continue;
    list.forEach((rt, index) => {
      const suffix = `-${index + 1}`;
      rt.name = base.slice(0, Math.max(1, 24 - suffix.length)) + suffix;
    });
  }
}

export async function loadMatchConfig(file) {
  const abs = path.resolve(ROOT, file);
  let raw;
  try {
    raw = await readFile(abs, "utf8");
  } catch (err) {
    throw new Error(`读取比赛配置失败 ${file}: ${err.message}`);
  }
  let cfg;
  try {
    cfg = JSON.parse(raw);
  } catch (err) {
    throw new Error(`比赛配置不是合法 JSON ${file}: ${err.message}`);
  }
  if (!cfg || typeof cfg !== "object" || !Array.isArray(cfg.bots)) {
    throw new Error("比赛配置需要 { \"bots\": [ ... ] }");
  }
  if (cfg.bots.length < 2) throw new Error("比赛配置 bots 至少需要 2 项");
  if (cfg.bots.length > RULES.maxBots) throw new Error(`比赛配置最多 ${RULES.maxBots} 个机器人`);
  const rounds = cfg.rounds ?? 0;
  if (!Number.isSafeInteger(rounds) || rounds < 0) throw new Error("rounds 必须是非负整数");
  return { ...cfg, rounds };
}
