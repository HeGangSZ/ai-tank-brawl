#!/usr/bin/env node
// lineup.mjs —— 对局开始前的阵容选择器（不修改游戏引擎；自动选最强最新 + 随机旧版本，或手动指定）
// 用法：
//   node lineup.mjs --auto                 # 默认：两模型最强冠军 + 随机 2 个旧版本 -> config/lineup.active.json
//   node lineup.mjs --auto --seed 123      # 可复现随机
//   node lineup.mjs --manual deepseek-v27,codex-v18,deepseek-v34,codex-v34
//   node lineup.mjs --list                 # 列出 bots/versions 全部版本与评分
// 启动：node server.mjs --match config/lineup.active.json --port 3000   （或直接 node lineup.mjs --auto --start）
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { ROOT } from "./bots.mjs";

const VER_DIR = path.join(ROOT, "bots", "versions");
const OUT_DEFAULT = path.join(ROOT, "config", "lineup.active.json");

function readVersions() {
  const ratings = JSON.parse(readFileSync(path.join(VER_DIR, "ratings.json"), "utf8"));
  const files = readdirSync(VER_DIR).filter((f) => /^[a-z0-9-]+-v\d+\.mjs$/i.test(f)).sort();
  const list = [];
  for (const f of files) {
    const src = readFileSync(path.join(VER_DIR, f), "utf8");
    const name = (src.match(/name:\s*"([^"]+)"/) || [])[1] || f;
    const color = (src.match(/color:\s*"([^"]+)"/) || [])[1] || "#64748b";
    const model = f.split("-v")[0].replace(/^./, (c) => c.toUpperCase());
    const version = Number((f.match(/-v(\d+)\.mjs$/) || [])[1]);
    const meta = ratings.files[f] || {};
    list.push({ file: f, model, version, name, color, rating: meta.rating ?? null });
  }
  return { list, ratings };
}

function champions(ratings, list) {
  const champs = [];
  for (const [model, info] of Object.entries(ratings.models || {})) {
    const file = info.champion;
    const v = list.find((x) => x.file === file);
    if (v) champs.push(v);
    else {
      const pool = list.filter((x) => x.model.toLowerCase() === model.toLowerCase());
      if (pool.length) champs.push(pool.sort((a, b) => b.version - a.version)[0]);
    }
  }
  // 没在 ratings.models 里登记但有版本的模型：各取最新
  const known = new Set(champs.map((c) => c.model.toLowerCase()));
  for (const model of new Set(list.map((x) => x.model))) {
    if (!known.has(model.toLowerCase())) {
      champs.push(list.filter((x) => x.model === model).sort((a, b) => b.version - a.version)[0]);
    }
  }
  return champs;
}

function mulberry32(a) {
  return function () {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function pickOld(pool, count, rng) {
  const arr = [...pool];
  const picked = [];
  while (picked.length < count && arr.length) {
    const idx = Math.floor(rng() * arr.length);
    picked.push(arr.splice(idx, 1)[0]);
  }
  return picked;
}

function writeLineup(selected, outPath, mode) {
  const config = {
    bots: selected.map((v) => ({ module: `./bots/versions/${v.file}`, name: v.name, color: v.color })),
    rounds: 0,
  };
  writeFileSync(outPath, JSON.stringify(config, null, 2) + "\n");
  console.log(`阵容（${mode}）已写入 ${path.relative(ROOT, outPath)}：`);
  for (const v of selected) console.log(`  - ${v.name}  [${v.file}]  评分 ${v.rating ?? "-"}`);
}

function main() {
  const args = process.argv.slice(2);
  if (args.includes("--help") || args.includes("-h")) {
    console.log("用法: node lineup.mjs --auto [--seed N] [--old N] [--out FILE] [--start [--port N]]");
    console.log("      node lineup.mjs --manual file1,file2,... [--out FILE] [--start [--port N]]");
    console.log("      node lineup.mjs --list");
    return;
  }
  const { list, ratings } = readVersions();
  if (args.includes("--list")) {
    for (const v of list) console.log(`${v.file}\t${v.name}\t${v.rating ?? "-"}`);
    return;
  }
  const outIdx = args.indexOf("--out");
  const outPath = outIdx >= 0 ? path.resolve(ROOT, args[outIdx + 1]) : OUT_DEFAULT;
  let selected;
  let mode;
  if (args[0] === "--manual" || args.includes("--manual")) {
    const i = args.indexOf("--manual");
    const raw = args[i + 1] || "";
    const parts = raw.split(",").map((s) => s.trim()).filter(Boolean);
    if (parts.length < 2 || parts.length > 8) throw new Error("手动阵容需要 2~8 个版本文件");
    selected = parts.map((p) => {
      const file = p.endsWith(".mjs") ? path.basename(p) : `${p}.mjs`;
      const v = list.find((x) => x.file === file);
      if (!v) throw new Error(`未知版本: ${p}（用 --list 查看）`);
      return v;
    });
    if (new Set(selected.map((x) => x.file)).size !== selected.length) throw new Error("手动阵容有重复版本");
    mode = "手动选择";
  } else {
    const seedIdx = args.indexOf("--seed");
    const seed = seedIdx >= 0 ? Number(args[seedIdx + 1]) : (Date.now() ^ (Math.random() * 0xffffffff));
    const rng = mulberry32(seed >>> 0);
    const oldIdx = args.indexOf("--old");
    const oldCount = oldIdx >= 0 ? Number(args[oldIdx + 1]) : 2;
    if (!Number.isInteger(oldCount) || oldCount < 1 || oldCount > 6) throw new Error("--old 需要 1~6");
    const champs = champions(ratings, list);
    if (champs.length < 1) throw new Error("没有找到归档版本");
    const champFiles = new Set(champs.map((c) => c.file));
    const oldPool = list.filter((v) => !champFiles.has(v.file));
    // 默认自动：每模型最强冠军 + 随机旧版本
    selected = [...champs, ...pickOld(oldPool, Math.min(oldCount, oldPool.length), rng)];
    mode = `自动选择（seed=${seed >>> 0}，冠军 ${champs.map((c) => c.name).join(" + ")} + 随机 ${oldCount} 个旧版本）`;
  }
  writeLineup(selected, outPath, mode);
  if (args.includes("--start")) {
    const portIdx = args.indexOf("--port");
    const port = portIdx >= 0 ? args[portIdx + 1] : "3000";
    console.log(`启动服务：node server.mjs --match ${path.relative(ROOT, outPath)} --port ${port}`);
    const child = spawn(process.execPath, ["server.mjs", "--match", outPath, "--port", port], { cwd: ROOT, stdio: "inherit" });
    child.on("exit", (code) => process.exit(code ?? 0));
  }
}

try { main(); } catch (err) { console.error("lineup 失败：" + (err.message || err)); process.exitCode = 1; }
