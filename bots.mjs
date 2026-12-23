// bots.mjs —— 宿主侧机器人进程管理：只用 JSONL 协议与子进程通信。
// 每条策略都跑在独立子进程里；宿主永远不把内部对象交给策略。
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import readline from "node:readline";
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
  return abs;
}

export function normalizeSpec(raw, index) {
  if (typeof raw === "string") {
    raw = /\.(mjs|js)$/.test(raw) ? { module: raw } : { cmd: raw };
  }
  if (!raw || typeof raw !== "object") throw new Error(`第 ${index + 1} 个机器人配置格式不对`);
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

export class BotProcess {
  constructor(spec, { timeoutMs = 80, verbose = false } = {}) {
    this.spec = spec;
    this.id = spec.id;
    this.name = spec.fallbackName;
    this.color = spec.fallbackColor;
    this.kind = spec.kind;
    this.author = null;
    this.description = null;
    this.timeoutMs = timeoutMs;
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
    this.proc.on("error", (err) => {
      this.stderrTail += `\n[spawn error] ${err.message}`;
      this.#markDead(`spawn error: ${err.message}`);
    });
    this.proc.stdin.on("error", () => {});
    const rl = readline.createInterface({ input: this.proc.stdout, crlfDelay: Infinity });
    rl.on("line", (line) => this.#onLine(line));
    this.proc.stderr.on("data", (chunk) => {
      const text = chunk.toString("utf8");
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
    const res = await this.#request(init, Math.max(3000, this.timeoutMs));
    if (res.dead) {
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
    for (const entry of this.waiters.splice(0)) {
      clearTimeout(entry.timer);
      if (!entry.done) entry.finish({ timeout: false, dead: true, msg: null });
    }
  }

  #onLine(line) {
    const entry = this.waiters.shift();
    if (!entry) {
      if (this.verbose) process.stderr.write(`[${this.name}] 忽略多余输出: ${line.slice(0, 120)}\n`);
      return;
    }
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
    if (res.dead) return { cmd: { ...IDLE }, dead: true };
    if (res.timeout) {
      this.timeouts += 1;
      this.lastError = "响应超时";
      return { cmd: { ...this.lastCmd, fire: false }, timeout: true };
    }
    const msg = res.msg;
    if (!msg || msg.type !== "cmd" || msg.error != null) {
      this.errors += 1;
      this.lastError = String(
        msg && msg.error != null ? msg.error : res.invalid ? "返回了非 JSON" : "返回格式错误（需要 {type:'cmd',cmd:{...}}）"
      ).slice(0, 200);
      return { cmd: { ...IDLE }, error: this.lastError, raw: msg ? msg.cmd : undefined };
    }
    const cmd = sanitizeCommand(msg.cmd);
    this.lastCmd = cmd;
    return { cmd, raw: msg.cmd };
  }

  stop() {
    if (!this.proc || this.proc.exitCode !== null) return;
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
  const runtimes = specs.map((spec) => new BotProcess(spec, { timeoutMs, verbose }));
  try {
    await Promise.all(runtimes.map((rt) => rt.start()));
  } catch (err) {
    for (const rt of runtimes) rt.stop();
    throw err;
  }
  return runtimes;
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
  const rounds = cfg.rounds == null ? 0 : Number(cfg.rounds);
  return { ...cfg, bots: cfg.bots, rounds: Number.isFinite(rounds) && rounds > 0 ? Math.floor(rounds) : 0 };
}
