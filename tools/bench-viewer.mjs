// Optional external Playwright installation. Run from the checkout being measured.
// No production instrumentation or network listener. See docs/performance.md.
import { cpSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { Readable } from "node:stream";
import { EventEmitter } from "node:events";
import { monitorEventLoopDelay } from "node:perf_hooks";
import { setTimeout as sleep } from "node:timers/promises";

const [scale = "2", duration = "32", seed = "42", mode = "raf"] = process.argv.splice(2);
if (!["1", "2", "m"].includes(scale) || !["raf", "workload", "trace"].includes(mode) ||
    !(+duration > 0 && +duration <= 300) || !Number.isSafeInteger(+seed) || +seed < 1) {
  throw Error("Usage: node tools/bench-viewer.mjs 1|2|m seconds seed raf|workload|trace");
}
const { chromium } = await import(process.env.PLAYWRIGHT_CORE || "playwright-core");

// Work on an isolated copy, including the match logger and bot subprocesses.
async function start(dir) {
  for (const name of [...readdirSync(".").filter(n => n.endsWith(".mjs")), "public", "bots", "sdk", "config"]) {
    cpSync(name, join(dir, name), { recursive: true });
  }
  const file = join(dir, "server.mjs");
  const source = readFileSync(file, "utf8").split("let listening = false;")[0]
    .replace("generateMap(nextRandomSeed(currentSeed))", `generateMap(${+seed})`)
    .replace("return JSON.stringify(snap);", `
      const t = performance.now(), data = JSON.stringify(snap);
      stats.json.push(performance.now() - t);
      return data;`)
    .replace("let latest =", "export const stats = { json: [], send: [], bytes: 0 }; let latest =")
    .replace("  latest = makeSnapshot();", "  const t = performance.now(); latest = makeSnapshot();")
    .replace("\n}\n\nfunction nextRandomSeed", `
      stats.send.push(performance.now() - t);
      stats.bytes += Buffer.byteLength(latest);
    }

    function nextRandomSeed`);
  writeFileSync(file, source + "\nlet shuttingDown = false; export { handle, stopBots, server };");
  return import(pathToFileURL(file));
}

// Mark the same sections in v2.6.0 and v2.6.1. Fail loudly when the markers move.
function instrument(code) {
  function span(key, from, to) {
    const i = code.indexOf(from), j = code.indexOf(to, i);
    if (i < 0 || j < 0) throw Error("Missing benchmark marker for " + key);
    code = code.slice(0, i) + `const t_${key} = performance.now();\n` +
      code.slice(i, j) + `record("${key}", t_${key});\n` + code.slice(j);
  }
  if (code.includes("function drawField")) {
    span("background", "  ctx.setTransform(viewScale, 0, 0, viewScale, 0, 0);\n  if (!state)", "  drawField(state.walls);");
    span("field", "  drawField(state.walls);", "  if (bankHits.length)");
    span("labels", "  let label = v.label;", "  const bw = 38;");
    span("dom", "  renderHeader(prev);", "  updateStatus();\n  requestDraw();");
  } else {
    span("background", "ctx.setTransform(viewScale", "  for (const w of state.walls)");
    span("field", "  for (const w of state.walls)", "  bankHits = bankHits.filter");
    span("labels", "  const label = readable(t.color);", "  const bw = 38;");
    span("dom", "  renderHeader();\n  syncControls();", "  updateStatus();\n}\n\n// ---------- 绘制");
  }
  span("bullets", "  for (const [, v] of bulletVis) drawBullet", "  for (const t of state.tanks) {\n    if (!t.alive)");
  span("tanks", "  for (const t of state.tanks) {\n    if (!t.alive)", "  for (const p of fx) drawFx");
  span("fx", "  for (const p of fx) drawFx", "  if (banner && now");
  span("interpolation", "  if (replayMode && replay) advanceReplay(now);", "  for (let i = fx.length - 1;");
  span("parse", "s = JSON.parse(e.data);", "} catch { return; }");
  if (mode === "workload") code = code.replaceAll("requestAnimationFrame(frame)", "window.nextDraw = frame");
  return code + `
    function record(key, start) {
      (window.metrics[key] ??= []).push([start, performance.now() - start]);
    }
    function measure(key, fn) {
      return (...args) => {
        const t = performance.now();
        const type = key === "event" && args[0].type;
        if (type === "hit" || type === "kill") {
          impacts.push([t, type]);
          performance.mark("evt-" + type);
        }
        fn(...args);
        record(key, t);
        if (type) record(type, t);
      };
    }
    draw = measure("draw", draw);
    ingest = measure("ingest", ingest);
    handleEvent = measure("event", handleEvent);
    showAward = measure("award", showAward);
    window.liveState = () => state;
  `;
}

function summary(values) {
  const a = values.slice().sort((x, y) => x - y);
  if (!a.length) return { n: 0 };
  const p = q => a[Math.ceil(q * a.length) - 1];
  return { n: a.length, mean: a.reduce((x, y) => x + y) / a.length, p50: p(.5), p95: p(.95), p99: p(.99), max: p(1) };
}

function report({ frames, metrics, impacts, longs, ...page }, { json, send, bytes }, main, lag) {
  const near = ([t, d]) => impacts.some(([hit]) => t <= hit + 300 && t + d >= hit - 300);
  const intervals = frames.slice(1).map((t, i) => [frames[i], t - frames[i]]);
  function cadence(series) {
    const ms = series.map(row => row[1]);
    const result = summary(ms);
    return { ...result, perSecond: 1000 / result.mean, over16_7: ms.filter(x => x > 16.700001).length,
      over33: ms.filter(x => x > 33).length };
  }
  if (!metrics.draw?.length || !send.length || !json.length) throw Error("Missing render or server samples");
  metrics.impactDraw = metrics.draw.filter(near);
  console.log(JSON.stringify({
    mode, scale, duration, seed, ...page, impacts, longs, impactLongs: longs.filter(near),
    all: cadence(intervals), impact: cadence(intervals.filter(near)), main,
    costs: Object.fromEntries(Object.entries(metrics).map(([k, rows]) => [k, summary(rows.map(row => row[1]))])),
    server: { json: summary(json), broadcast: summary(send), bytes, lag95: lag.percentile(95) / 1e6, lagMax: lag.max / 1e6 },
  }, (_, v) => typeof v === "number" ? +v.toFixed(4) : v, 2));
}

const dir = mkdtempSync(join(tmpdir(), "tank-viewer-"));
let browser, host, stream;
try {
  host = await start(dir);
  browser = await chromium.launch({
    executablePath: process.env.CHROME || undefined,
    args: process.env.SINGLE_PROCESS ? ["--single-process", "--disable-crash-reporter", "--disable-crashpad", "--disable-breakpad"] : [],
  });
  const page = await browser.newPage({
    viewport: scale === "m" ? { width: 390, height: 844 } : { width: 1440, height: 900 },
    deviceScaleFactor: scale === "m" ? 2 : +scale,
  });
  page.on("pageerror", e => console.error(e));
  page.on("console", m => { if (m.type() === "error") console.error(m.text()); });
  const request = (url, method = "GET", body = null) => Object.assign(Readable.from(body ? [body] : []),
    { url, method, socket: { remoteAddress: "127.0.0.1" }, headers: {} });
  await page.route("**/*", async route => {
    const r = route.request(), u = new URL(r.url());
    let status, contentType;
    await host.handle(request(u.pathname + u.search, r.method(), r.postDataBuffer()), {
      writeHead(s, h) { status = s; contentType = h["Content-Type"]; },
      end(body) {
        if (u.pathname === "/app.js") body = instrument(body.toString());
        return route.fulfill({ status, contentType, body });
      },
    });
  });
  await page.exposeFunction("subscribe", async () => {
    stream = Object.assign(new EventEmitter(), {
      writeHead() {},
      write(s) {
        if (s.startsWith("data: ")) page.evaluate(data => window.es.onmessage({ data }), s.slice(6, -2))
          .catch(e => { if (!page.isClosed()) console.error(e); });
      },
    });
    await host.handle(request("/api/stream"), stream);
  });
  await page.addInitScript(workload => {
    window.EventSource = class {
      constructor() {
        window.es = this;
        queueMicrotask(() => { this.onopen(); window.subscribe(); });
      }
    };
    window.resetSamples = () => {
      window.metrics = {};
      window.frames = [];
      window.impacts = [];
      window.longs = [];
    };
    window.resetSamples();
    new PerformanceObserver(l => window.longs.push(...l.getEntries().map(e => [e.startTime, e.duration])))
      .observe({ type: "longtask" });
    if (!workload) requestAnimationFrame(function sample(t) {
      window.frames.push(t);
      requestAnimationFrame(sample);
    });
  }, mode === "workload");
  await page.goto("http://localhost:3188/");
  await page.waitForSelector("#startBtn:enabled");
  await sleep(400);
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Performance.enable");
  const perf = async () => Object.fromEntries((await cdp.send("Performance.getMetrics")).metrics.map(m => [m.name, m.value]));
  const trace = [];
  if (mode === "trace") {
    cdp.on("Tracing.dataCollected", e => trace.push(...e.value));
    await cdp.send("Tracing.start", { categories: "devtools.timeline,blink.user_timing,cc,benchmark" });
  }
  const lag = monitorEventLoopDelay({ resolution: 1 });
  lag.enable();
  const before = await perf();
  await page.evaluate(() => window.resetSamples());
  await page.keyboard.press("Space");
  if (mode === "workload") {
    // Exercise the actual frame callback at a prescribed rate. This is NOT presentation FPS.
    const start = performance.now();
    for (let i = 0; i < duration * 60; i++) {
      const wait = start + i * 1000 / 60 - performance.now();
      if (wait > 0) await sleep(wait);
      if (wait < -1000 / 60) continue;
      await page.evaluate(() => {
        const f = window.nextDraw;
        if (!f) return;
        window.nextDraw = null;
        const t = performance.now();
        window.frames.push(t);
        f(t);
      });
    }
  } else await sleep(duration * 1000);
  const after = await perf();
  lag.disable();
  const main = {};
  for (const k of ["ScriptDuration", "RecalcStyleDuration", "LayoutDuration", "TaskDuration", "LayoutCount", "RecalcStyleCount"]) {
    main[k] = (after[k] - before[k]) * (k.endsWith("Duration") ? 1000 : 1);
  }
  const data = await page.evaluate(() => ({
    metrics, frames, impacts, longs, tick: window.liveState().tick, width: document.querySelector("#arena").width,
    overflow: document.documentElement.scrollWidth - innerWidth,
  }));
  const stats = structuredClone(host.stats);
  if (mode === "trace") {
    const done = new Promise(resolve => cdp.once("Tracing.tracingComplete", resolve));
    await cdp.send("Tracing.end");
    await done;
    data.hitTraces = trace.filter(e => e.name === "evt-hit").map(hit => {
      const near = trace.filter(e => Math.abs(e.ts - hit.ts) <= 300000);
      return Object.fromEntries(["Layout", "UpdateLayoutTree", "Paint", "RasterTask", "FunctionCall"].map(name => {
        const times = near.filter(e => e.name === name).map(e => (e.dur || 0) / 1000);
        return [name, { total: times.reduce((a, b) => a + b, 0), ...summary(times) }];
      }));
    });
  }
  report(data, stats, main, lag);
} finally {
  stream?.emit("close");
  host?.server.emit("close");
  host?.stopBots();
  await browser?.close();
  rmSync(dir, { recursive: true, force: true });
}
