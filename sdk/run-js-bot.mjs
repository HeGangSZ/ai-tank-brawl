// sdk/run-js-bot.mjs —— 把 JS 策略模块包成 JSONL 子进程（由宿主启动）。
// 策略只能通过 stdin 收到观测、通过 stdout 提交命令；它接触不到宿主引擎。
import readline from "node:readline";
import path from "node:path";
import { pathToFileURL } from "node:url";

const file = process.argv[2];
if (!file) {
  process.stderr.write("用法: node sdk/run-js-bot.mjs <bots/xxx.mjs>\n");
  process.exit(2);
}

// 模块加载、init 和 think 中的普通日志都写到 stderr，stdout 专供 JSONL。
console.log = console.info = console.debug = console.error.bind(console);
let mod;
try {
  mod = await import(pathToFileURL(path.resolve(file)).href);
} catch (err) {
  process.stderr.write(`[runner] 加载策略失败: ${err && err.stack ? err.stack : err}\n`);
  process.exit(2);
}

const holder = mod.default && typeof mod.default === "object" ? mod.default : mod;
const meta = { ...(holder.meta ?? {}), ...(mod.meta ?? {}) };
const think = mod.think ?? holder.think;
const init = mod.init ?? holder.init;

if (typeof think !== "function") {
  process.stderr.write("[runner] 策略模块必须导出 think(obs, memory) 函数\n");
  process.exit(2);
}

let memory = {};
try {
  if (typeof init === "function") memory = init() ?? {};
} catch (err) {
  process.stderr.write(`[runner] init() 抛错: ${err && err.stack ? err.stack : err}\n`);
  process.exit(2);
}

function send(obj) {
  try {
    process.stdout.write(JSON.stringify(obj) + "\n");
  } catch (err) {
    process.stderr.write(`[runner] 命令无法序列化: ${err && err.message ? err.message : err}\n`);
    process.stdout.write(JSON.stringify({ type: "cmd", cmd: {}, error: "返回的命令无法序列化为 JSON" }) + "\n");
  }
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on("line", (line) => {
  if (!line.trim()) return;
  let msg;
  try {
    msg = JSON.parse(line);
  } catch {
    process.stderr.write("[runner] 收到非 JSON 行\n");
    return;
  }
  if (msg.type === "init") {
    send({
      type: "ready",
      meta: {
        name: meta.name,
        color: meta.color,
        author: meta.author,
        description: meta.description,
      },
    });
    return;
  }
  if (msg.type !== "obs") return;
  const { type, ...obs } = msg;
  let cmd;
  try {
    cmd = think(obs, memory);
  } catch (err) {
    process.stderr.write(`[runner] think() 抛错: ${err && err.stack ? err.stack : err}\n`);
    send({ type: "cmd", cmd: {}, error: String(err && err.message ? err.message : err) });
    return;
  }
  if (typeof cmd?.then === "function") {
    Promise.resolve(cmd).catch(() => {});
    send({ type: "cmd", cmd: {}, error: "think() 必须同步返回命令对象，不能返回 Promise（不要用 async）" });
    return;
  }
  if (!cmd || typeof cmd !== "object" || Array.isArray(cmd)) {
    send({ type: "cmd", cmd: {}, error: "think() 必须返回形如 { throttle, turn, turret, fire } 的对象" });
    return;
  }
  // 原样回传，由宿主校验与裁剪（未知字段会被宿主忽略）
  send({ type: "cmd", cmd });
});
rl.on("close", () => process.exit(0));
