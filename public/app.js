import { award, standings, sameStandings, sameControls, showHealthBar, replayOvertime, timeoutLabel } from "./spectator.mjs";
let W = 900, H = 900;
const TAU = Math.PI * 2;

const canvas = document.getElementById("arena");
const ctx = canvas.getContext("2d");
const stageEl = document.querySelector(".stage");
const wrapEl = document.getElementById("arenaWrap");
const overtimeNotice = document.getElementById("overtimeNotice");
const timerEl = document.getElementById("timer");
const roundLabelEl = document.getElementById("roundLabel");
const overlayEl = document.getElementById("overlay");
const overlayCardEl = document.getElementById("overlayCard");
const statusEl = document.getElementById("status");
const startBtn = document.getElementById("startBtn");
const endBtn = document.getElementById("endBtn");
const resetScoresBtn = document.getElementById("resetScoresBtn");
const autoToggle = document.getElementById("autoToggle");
const fixedMapToggle = document.getElementById("fixedMapToggle");
const fairMapToggle = document.getElementById("fairMapToggle");
const battleRoyaleToggle = document.getElementById("battleRoyaleToggle");
const seedForm = document.getElementById("seedForm");
const fixedSeed = document.getElementById("fixedSeed");
const mapSeedLabel = document.getElementById("mapSeedLabel");
const mapModeLabel = document.getElementById("mapModeLabel");
const applyHint = document.getElementById("applyHint");
const resetRulesBtn = document.getElementById("resetRulesBtn");
const tunablesEl = document.getElementById("tunables");
const scoreboardEl = document.getElementById("scoreboard");
const historyListEl = document.getElementById("historyList");
const historyRefreshBtn = document.getElementById("historyRefreshBtn");
const replayToolsEl = document.getElementById("replayTools");
const replayNoticeEl = document.getElementById("replayNotice");
const replayPauseBtn = document.getElementById("replayPauseBtn");
const replayAgainBtn = document.getElementById("replayAgainBtn");
const replayExitBtn = document.getElementById("replayExitBtn");
const themeToggle = document.getElementById("themeToggle");
const THEME_KEY = "ai-tank-brawl-theme";

function syncThemeToggle() {
  const dark = document.documentElement.dataset.theme === "dark";
  const label = dark ? "切换到明亮模式" : "切换到暗黑模式";
  themeToggle.setAttribute("aria-label", label);
  themeToggle.title = label;
}
function setTheme(theme, persist = true) {
  const dark = theme === "dark";
  document.documentElement.dataset.theme = dark ? "dark" : "light";
  if (persist) {
    try { localStorage.setItem(THEME_KEY, dark ? "dark" : "light"); } catch (e) {}
  }
  syncThemeToggle();
}
themeToggle.addEventListener("click", () => {
  setTheme(document.documentElement.dataset.theme === "dark" ? "light" : "dark");
});
setTheme(document.documentElement.dataset.theme === "dark" ? "dark" : "light", false);

let replay = null;
let replayMode = false;
let historyEntries = [];
let historyTimer = null;
const scoreRows = new Map();

let viewScale = 1;
let field = null;
let framePending = false;
// Playout buffer: network bursts (e.g. Tailscale/Wi-Fi) still arrive as blocks
// of frames. Release them at the game tick cadence so motion and impact events
// stay smooth without asking the network for a steady 60 packets per second.
const pendingStates = [];
const PLAYOUT_CUSHION_FRAMES = 3;
let firstQueuedAt = 0;
let nextReleaseAt = 0;
function requestDraw() {
  if (framePending || document.hidden) return;
  framePending = true;
  requestAnimationFrame(frame);
}
document.addEventListener("visibilitychange", requestDraw);
function enqueueState(s) {
  if (!pendingStates.length) firstQueuedAt = performance.now();
  pendingStates.push(s);
  if (pendingStates.length > 60) pendingStates.splice(0, pendingStates.length - 40);
  requestDraw();
}
function drainPending(now) {
  if (!pendingStates.length) { nextReleaseAt = 0; firstQueuedAt = 0; return; }
  const interval = 1000 / Math.max(1, Number(state?.rules?.tickRate) || 60);
  if (!nextReleaseAt) nextReleaseAt = firstQueuedAt + interval * PLAYOUT_CUSHION_FRAMES;
  let guard = 0;
  while (pendingStates.length && now + 0.5 >= nextReleaseAt && guard++ < 4) {
    const incoming = pendingStates.shift();
    ingest(incoming.settings === undefined && state ? { ...state, ...incoming } : incoming);
    nextReleaseAt += interval;
  }
  if (!pendingStates.length) { nextReleaseAt = 0; firstQueuedAt = 0; }
}
function fit() {
  const availW = Math.max(220, stageEl.clientWidth - 16);
  const availH = Math.max(140, stageEl.clientHeight - 16);
  const scale = Math.min(availW / W, availH / H);
  const cssW = Math.max(220, Math.floor(W * scale));
  const cssH = Math.max(140, Math.floor(H * scale));
  wrapEl.style.width = cssW + "px";
  wrapEl.style.height = cssH + "px";
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  canvas.width = Math.round(cssW * dpr);
  canvas.height = Math.round(cssH * dpr);
  viewScale = canvas.width / W;
  field = null;
  requestDraw();
}
new ResizeObserver(fit).observe(stageEl);
window.addEventListener("resize", fit);
fit();

// ---------- 小工具 ----------
const angleDiff = (a, b) => {
  let d = (b - a + Math.PI) % TAU;
  if (d < 0) d += TAU;
  return d - Math.PI;
};
function hexToRgb(hex) {
  hex = String(hex || "#111318").replace("#", "");
  if (hex.length === 3) hex = hex.split("").map((c) => c + c).join("");
  const n = parseInt(hex, 16);
  if (!Number.isFinite(n)) return [17, 19, 24];
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
function shade(hex, amt) {
  const [r, g, b] = hexToRgb(hex);
  const target = amt < 0 ? 0 : 255;
  const p = Math.min(1, Math.abs(amt));
  return `rgb(${Math.round(r + (target - r) * p)},${Math.round(g + (target - g) * p)},${Math.round(b + (target - b) * p)})`;
}
function readable(hex) {
  const [r, g, b] = hexToRgb(hex);
  const lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  return lum > 0.7 ? shade(hex, -0.55) : shade(hex, -0.08);
}
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
function rr(c, x, y, w, h, r) {
  r = Math.min(r, w / 2, h / 2);
  c.beginPath();
  c.moveTo(x + r, y);
  c.arcTo(x + w, y, x + w, y + h, r);
  c.arcTo(x + w, y + h, x, y + h, r);
  c.arcTo(x, y + h, x, y, r);
  c.arcTo(x, y, x + w, y, r);
  c.closePath();
}
function formatTime(sec) {
  sec = Math.max(0, Number(sec) || 0);
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  const d = Math.floor((sec * 10) % 10);
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}.${d}`;
}
function seedLabel(seed) {
  return "#" + (Number(seed) || 0).toString(16).padStart(6, "0").toUpperCase();
}

// ---------- 状态与插值 ----------
let state = null;
const tankVis = new Map();
const bulletVis = new Map();
const flightPaths = new Map();
const TRAIL_LINGER_MS = 1700; // 击杀/反弹轨迹停留时间（此前 1150ms）
const TRAIL_FADE_MS = 700;    // 尾段淡出时间
let bankHits = [];
let killTrails = [];
const fx = [];
let banner = null;
let lastRoundEnd = null;
let lastMatchEnd = null;
let shake = 0;
let connected = false;
let selfIdle = false;

let lastTimerText = "";
let lastRoundText = "";
let lastCardHtml = "";
let lastStatusText = "";
let lastStatusClass = "";

function setCard(html, show) {
  if (html !== lastCardHtml) { lastCardHtml = html; overlayCardEl.innerHTML = html; }
  overlayEl.classList.toggle("show", !!show);
}

function isKillDecided(re) {
  if (!re) return false;
  if (re.decidedBy) return re.decidedBy === "kills";
  return re.reason === "timeout" && (re.winnerId != null || !!re.winnerName);
}
function winNote(re) {
  return re && re.winnerName && isKillDecided(re) ? "击杀最多" : "";
}
function winnerTitle(roundEnd) {
  if (!roundEnd) return `<div class="ov-title">回合结束</div>`;
  if (roundEnd.winnerName) {
    return `<div class="ov-title" style="color:${readable(roundEnd.winnerColor || "#16181d")}">${esc(roundEnd.winnerName)} <span>获胜</span></div>`;
  }
  return `<div class="ov-title">${roundEnd.reason === "timeout" ? timeoutLabel(roundEnd) : "平局"}</div>`;
}

function overtimeClock() {
  return `加时剩余 ${state.overtime.remaining.toFixed(1)}s`;
}

function updateOverlay() {
  if (replayMode && replay) {
    overtimeNotice.hidden = replay.pausedAt != null || !overtimeNotice.textContent;
    if (replay.pausedAt != null) {
      setCard(`<div class="ov-title">回放已暂停</div><div class="ov-sub">${state.overtime?.active ? overtimeClock() + " · " : ""}点击「继续回放」</div>`, true);
    } else if (replay.finished) {
      const rec = replay.record;
      setCard(
        `<div class="ov-kicker">历史回放 · ROUND ${rec.round} 结束</div>${winnerTitle(rec.roundEnd)}<div class="ov-sub">${replayReasonLabel(rec)} · ${Number(rec.roundTime).toFixed(1)}s · 点击「返回实时」回到对局</div>`,
        true
      );
    } else {
      setCard("", false);
    }
    return;
  }
  if (!state) {
    setCard(`<div class="ov-kicker">AI 坦克大乱斗</div><div class="ov-title">正在连接对局…</div>`, true);
    return;
  }
  const phase = state.phase;
  if (phase === "paused") {
    const detail = state.pausedFrom === "intermission" ? `连开倒计时 · ${state.phaseTime.toFixed(1)}s` : state.overtime?.active ? overtimeClock() : `ROUND ${state.round}`;
    setCard(`<div class="ov-kicker">${detail}</div><div class="ov-title">已暂停</div><div class="ov-sub">按 <kbd>空格</kbd> 继续</div>`, true);
  } else if (phase === "idle") {
    setCard(
      `<div class="ov-kicker">AI 坦克大乱斗</div><div class="ov-title">准备就绪</div><div class="ov-sub">按空格键或点击「开始」</div>`,
      true
    );
  } else if (phase === "intermission") {
    const roundEnd = state.lastRoundEnd || lastRoundEnd || null;
    const why = winNote(roundEnd);
    setCard(
      `<div class="ov-kicker">ROUND ${state.round} 结束</div>${winnerTitle(roundEnd)}<div class="ov-sub">${why ? why + " · " : ""}下一回合 ${Math.max(0, state.phaseTime || 0).toFixed(1)}s</div>`,
      true
    );
  } else if (phase === "waiting") {
    const roundEnd = state.lastRoundEnd || lastRoundEnd || null;
    const ended = state.roundLimit > 0 && state.round >= state.roundLimit;
    const why = winNote(roundEnd);
    setCard(
      `<div class="ov-kicker">ROUND ${state.round} 结束</div>${winnerTitle(roundEnd)}<div class="ov-sub">${why ? why + " · " : ""}等待开始 · 点击「${ended ? "重新开始" : "开始下一回合"}」</div>`,
      true
    );
  } else if (phase === "finished") {
    const sorted = [...state.tanks].sort((a, b) => b.score - a.score);
    const top = sorted[0];
    if (!top) { setCard(`<div class="ov-title">比赛结束</div>`, true); return; }
    const leaders = sorted.filter(t => t.score === top.score);
    const lastDraw = state.lastRoundEnd?.reason === "timeout" ? " · " + timeoutLabel(state.lastRoundEnd)
      : state.lastRoundEnd?.reason === "draw" ? " · 末回合平局" : "";
    if (leaders.length > 1) {
      setCard(`<div class="ov-kicker">比赛结束 · 共 ${state.round} 回合${lastDraw}</div>
        <div class="ov-title">并列第一 · ${top.score} 分</div>
        <div class="ov-sub">${leaders.map(t => esc(t.name)).join(" · ")}<br>点击「重新开始」再打一场</div>`, true);
      return;
    }
    const rounds = lastMatchEnd ? lastMatchEnd.round : state.round;
    setCard(
      `<div class="ov-kicker">比赛结束 · 共 ${rounds} 回合${lastDraw}</div><div class="ov-title" style="color:${readable(top.color)}">${esc(top.name)} <span>夺冠</span></div><div class="ov-sub">${top.score} 分 · 击杀 ${top.kills} · 回合胜 ${top.roundWins} · 点击「重新开始」再打一场</div>`,
      true
    );
  } else {
    setCard("", false);
  }
}

function updateStatus() {
  let text;
  let cls = "ok";
  if (replayMode && replay) {
    text = `◀ 历史回放 · ${replayReasonLabel(replay.record)} · ${Number(replay.record.roundTime).toFixed(1)}s · 点击「返回实时」退出`;
  } else if (!connected) {
    text = selfIdle ? "连接已关闭" : "● 连接断开，正在重连…";
    cls = "warn";
  } else if (!state) {
    text = "● 已连接，等待对局数据…";
  } else {
    const s = state.settings || {};
    const mode = s.auto ? "自动连开" : "手动开始";
    const mapMode = s.fixedMap ? "固定地图" : "随机地图";
    if (state.phase === "idle") text = `● 待开始 · ${state.tanks.length} 辆坦克已就绪 · ${mode} · ${mapMode}`;
    else if (state.phase === "paused") text = "已暂停 · 按空格继续";
    else if (state.phase === "playing") {
      const z = state.zone;
      const zoneText = z?.enabled
        ? z.phase === "waiting" ? ` · 大逃杀安全区 ${Math.max(0, Math.ceil(z.timeToShrink))}s 后缩圈`
          : z.phase === "shrinking" ? " · 大逃杀缩圈中"
          : z.phase === "final" ? (z.radius <= 0 ? " · 大逃杀安全区已消失" : " · 大逃杀安全区") : ""
        : "";
      text = `● 实时对局 · ${state.tanks.filter(t => t.alive).length} 辆存活 · 回合 ${state.timeLimit} 秒 · 到点按存活击杀判胜${zoneText}`;
    } else if (state.phase === "intermission") text = `● 回合间隔 · 下一回合自动开始 · ${mode} · ${mapMode}`;
    else if (state.phase === "waiting") text = `● 等待开始下一回合 · ${mode} · ${mapMode}`;
    else if (state.phase === "finished") text = "■ 比赛结束 · 点击「重新开始」再打一场";
    else text = "● 对局状态：" + state.phase;
  }
  if (text !== lastStatusText) { statusEl.textContent = text; lastStatusText = text; }
  if (cls !== lastStatusClass) { statusEl.className = cls; lastStatusClass = cls; }
}

function renderHeader(prev) {
  if (!state) return;
  const ot = state.overtime;
  const tm = ot?.active ? `加时 ${ot.remaining.toFixed(1)}s` : formatTime(state.roundTime || 0);
  let notice = "";
  if (ot?.enabled && (state.phase === "playing" || state.phase === "replay")) {
    if (ot.active && ot.duration - ot.remaining < 1.5) {
      notice = `加时 ${ot.duration} 秒 · 最后存活者胜`;
    } else if (!ot.active && state.roundTime >= state.timeLimit - 3 && state.roundTime < state.timeLimit &&
               state.tanks.filter(t => t.alive).length >= 2 && (!replay || state.roundTime < replay.record.roundTime)) {
      notice = `多人存活将进入 ${ot.duration} 秒加时`;
    }
  }
  if (notice !== overtimeNotice.textContent) {
    overtimeNotice.textContent = notice;
    overtimeNotice.hidden = !notice;
    overtimeNotice.classList.toggle("active", !!ot?.active);
  }
  if (tm !== lastTimerText) { timerEl.textContent = tm; lastTimerText = tm; }
  const rl = state.phase === "idle" ? "待开始"
    : (replayMode ? "历史回放 · " : state.phase === "paused" ? "已暂停 · " : "") + `第 ${state.round} 回合`;
  if (replayMode && (!prev || prev.phase !== "replay" || prev.mapSeed !== state.mapSeed || prev.fairMap !== state.fairMap)) {
    mapSeedLabel.textContent = seedLabel(state.mapSeed);
    mapModeLabel.textContent = state.fairMap ? "公平 · 回放" : "回放";
  }
  if (rl !== lastRoundText) { roundLabelEl.textContent = rl; lastRoundText = rl; }
  renderScoreboard(prev);
}

// ---------- 控制面板 ----------
const tuneInputs = new Map();
let tuningBuilt = false;

// 参数、重置、开始必须按操作顺序到达宿主。
let requests = Promise.resolve();
let posting = 0;
function postJson(url, body) {
  posting++;
  requests = requests.then(() => submit(url, body)).finally(() => {
    posting--;
    if (!posting) syncControls();
  });
  return requests;
}
async function submit(url, body) {
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const data = await res.json();
    if (!res.ok) showHintError(data.error || `请求失败（${res.status}）`);
    return data;
  } catch (err) {
    showHintError("请求失败：" + (err && err.message ? err.message : err));
    return null;
  }
}

let hintErrorTimer = null;
function showHintError(msg) {
  applyHint.textContent = "⚠ " + msg;
  applyHint.classList.add("warn");
  clearTimeout(hintErrorTimer);
  hintErrorTimer = setTimeout(() => { hintErrorTimer = null; if (state) syncTunables(); }, 2600);
}

function buildTunables(tuning) {
  if (tuningBuilt || !Array.isArray(tuning)) return;
  tuningBuilt = true;
  tunablesEl.innerHTML = "";
  let lastGroup = "";
  const groupOf = (key) => {
    if (["speed", "turnSpeed", "turretSpeed"].includes(key)) return "机动";
    if (["fireCooldown", "bulletSpeed", "damage", "maxHp"].includes(key)) return "火力 / 生存";
    return "子弹 / 回合";
  };
  for (const meta of tuning) {
    const group = groupOf(meta.key);
    if (group !== lastGroup) {
      const head = document.createElement("div");
      head.className = "tune-group-title";
      head.textContent = group;
      tunablesEl.appendChild(head);
      lastGroup = group;
    }
    const row = document.createElement("div");
    row.className = "tune";
    row.dataset.key = meta.key;
    row.innerHTML = `
      <div class="tune-top">
        <label class="tune-label"></label>
        <span class="tune-value"><input class="tune-number" type="number" inputmode="decimal"><span class="tune-unit"></span></span>
      </div>
      <input class="tune-range" type="range">`;
    row.querySelector(".tune-label").textContent = meta.label;
    row.querySelector(".tune-unit").textContent = meta.unit || "";
    const range = row.querySelector(".tune-range");
    const number = row.querySelector(".tune-number");
    for (const el of [range, number]) {
      el.setAttribute("aria-label", meta.label + (el === range ? "滑条" : "数值"));
      el.min = meta.min; el.max = meta.max; el.step = meta.step;
    }
    range.addEventListener("input", () => { number.value = range.value; });
    range.addEventListener("change", () => {
      postJson("/api/settings", { rules: { [meta.key]: Number(range.value) } });
    });
    number.addEventListener("change", () => {
      const v = number.valueAsNumber;
      if (!Number.isFinite(v)) { number.value = range.value; showHintError("请输入有效数字"); return; }
      const clamped = Number(Math.max(meta.min, Math.min(meta.max, Math.round(v / meta.step + 1e-10) * meta.step)).toFixed(3));
      number.value = clamped;
      postJson("/api/settings", { rules: { [meta.key]: clamped } });
    });
    number.addEventListener("blur", () => { if (!posting) syncTunables(); });
    tunablesEl.appendChild(row);
    tuneInputs.set(meta.key, { row, range, number, meta });
  }
}

function syncTunables() {
  if (!state || !state.settings || !state.rules) return;
  const settings = state.settings;
  buildTunables(settings.tuning);
  const pending = settings.pendingRules || {};
  let pendingDiff = false;
  for (const [key, { row, range, number, meta }] of tuneInputs) {
    const val = Number(pending[key]);
    if (!range.matches(":active")) {
      range.value = val;
      if (document.activeElement !== number) number.value = Number(val.toFixed(3));
    }
    const cur = state.rules[meta.target] ? state.rules[meta.target][meta.prop] : val;
    const changed = Math.abs(cur - val) > 1e-6;
    row.classList.toggle("changed", changed);
    row.classList.toggle("custom", Math.abs(val - meta.default) > 1e-6);
    if (changed) pendingDiff = true;
  }
  if (hintErrorTimer) return;
  if (settings.fairMap !== state.fairMap || (settings.fixedMap && settings.fixedSeed !== state.mapSeed)) {
    applyHint.textContent = "下一回合切换为" + (settings.fairMap ? "公平" : "普通") +
      (settings.fixedMap ? "地图 " + seedLabel(settings.fixedSeed) : "随机地图");
    applyHint.classList.add("warn");
    return;
  }
  if (!!settings.battleRoyale !== !!(state.rules.zone?.enabled)) {
    applyHint.textContent = "下一回合" + (settings.battleRoyale ? "开启" : "关闭") + "大逃杀模式";
    applyHint.classList.add("warn");
    return;
  }
  if (state.phase === "idle") {
    applyHint.textContent = "点击「开始」按当前参数开局；修改立即生效";
    applyHint.classList.remove("warn");
  } else if (["playing", "paused", "intermission"].includes(state.phase)) {
    applyHint.textContent = pendingDiff ? "参数已修改，下一回合生效" : "修改参数后下一回合生效";
    applyHint.classList.toggle("warn", pendingDiff);
  } else if (state.phase === "waiting") {
    applyHint.textContent = pendingDiff ? "参数已修改，下一回合开始生效" : "下一回合开始生效";
    applyHint.classList.toggle("warn", pendingDiff);
  } else {
    applyHint.textContent = pendingDiff ? "参数已修改，点「重新开始」后生效" : "点「重新开始」将清零比分";
    applyHint.classList.toggle("warn", pendingDiff);
  }
}

// ---------- 出战阵容：草稿只在应用或实时阵容变化时同步 ----------
const lineupBox = document.getElementById("lineupBox");
const lineupSearch = document.getElementById("lineupSearch");
const lineupChosen = document.getElementById("lineupChosen");
const lineupPool = document.getElementById("lineupPool");
const lineupCount = document.getElementById("lineupCount");
const lineupApply = document.getElementById("lineupApply");
const lineupNote = document.getElementById("lineupNote");
let lineup = null;
let draft = [];
let applying = false;
let lineupReloading = false;

function sameModules(a, b) {
  return a.length === b.length && a.every((bot, i) => bot.module === b[i].module);
}

function renderLineup() {
  if (!lineup) return;
  const { available, selected, min, max } = lineup;
  const changed = !sameModules(draft, selected);
  const valid = draft.length >= min && draft.length <= max && draft.every((b) => available.some((a) => a.module === b.module));
  lineupCount.textContent = draft.length + " / " + max;
  lineupApply.disabled = !valid || !changed || applying;
  lineupApply.textContent = applying ? "正在切换…" : "应用阵容";
  lineupNote.textContent = !valid ? (draft.length < min ? "至少选择 2 辆坦克" : "请移除候选列表外的模型")
    : changed ? "应用后结束当前对局，战绩清零" : "";
  lineupChosen.innerHTML = draft.map((bot, i) => {
    const info = available.find((a) => a.module === bot.module);
    const source = info?.group || "自定义";
    return `<button type="button" data-remove="${i}" title="${esc(bot.module || bot.name)}" aria-label="移除 ${esc(bot.name)}（${source}）">
      <i style="--c:${esc(bot.color)}"></i><span>${esc(bot.name)}<small>${source}${info?.battleRoyale ? " · 大逃杀" : ""}</small></span>×</button>`;
  }).join("");
  const query = lineupSearch.value.trim().toLowerCase();
  lineupPool.innerHTML = available.map((bot, i) => {
    const { name, color, author, description, module, group, battleRoyale } = bot;
    if (![name, author, description, module, group].some((s) => s.toLowerCase().includes(query))) return "";
    const count = draft.filter((b) => b.module === module).length;
    const full = draft.length >= max;
    return `<button type="button" data-add="${i}" aria-label="${count ? "再添加一辆" : "添加"} ${esc(name)}（${esc(group)}）" title="${esc([module, author, description].join(" · "))}"
      ${full ? "disabled" : ""}>
      <i style="--c:${esc(color)}"></i><span>${esc(name)}</span>${battleRoyale ? '<b class="br-tag">大逃杀</b>' : ''}<small>${group}${count ? " · 已选" + count : ""}</small>${full ? "" : "＋"}</button>`;
  }).join("") || '<div class="hint">没有匹配的模型</div>';
}

async function loadLineup() {
  try {
    const res = await fetch("/api/lineup", { cache: "no-store" });
    if (!res.ok) throw new Error("无法加载候选模型");
    lineup = await res.json();
    draft = [...lineup.selected];
    renderLineup();
  } catch (err) {
    lineupNote.textContent = err.message;
  }
}

lineupSearch.addEventListener("input", () => {
  lineupPool.scrollTop = 0;
  renderLineup();
});
lineupBox.addEventListener("click", (event) => {
  const btn = event.target.closest("button");
  if (!btn || btn.disabled || applying || replayMode || !lineup) return;
  if (btn.hasAttribute("data-remove")) draft.splice(Number(btn.dataset.remove), 1);
  else if (btn.hasAttribute("data-add")) draft.push(lineup.available[Number(btn.dataset.add)]);
  else return;
  renderLineup();
});
lineupApply.addEventListener("click", async () => {
  if (applying || replayMode || lineupApply.disabled) return;
  applying = true;
  renderLineup();
  syncControls();
  try {
    const result = await postJson("/api/lineup", { modules: draft.map((b) => b.module) });
    if (!result?.ok) {
      lineupNote.textContent = result?.error || "切换失败，请重试";
      return;
    }
    if (!replayMode) ingest(result.state);
    await Promise.all([loadLineup(), loadHistory(), (async () => {
      const res = await fetch("/api/state", { cache: "no-store" });
      if (!res.ok) throw new Error("无法刷新对局");
      const snapshot = await res.json();
      if (!replayMode) ingest(snapshot);
    })()]);
  } catch (err) {
    showHintError(err.message);
  } finally {
    applying = false;
    const message = lineupNote.textContent;
    renderLineup();
    lineupNote.textContent = message;
    syncControls();
  }
});

function setStartLabel(label) {
  if (startBtn.textContent === label && startBtn.title === label) return;
  startBtn.textContent = startBtn.title = label;
  startBtn.setAttribute("aria-label", label);
}

function syncControls() {
  lineupBox.disabled = replayMode || applying || !state;
  if (posting || !state || !state.settings) return;
  const s = state.settings;
  if (replayMode || applying) {
    setStartLabel(replayMode ? "历史回放中…" : "切换阵容中…");
    startBtn.disabled = true;
    endBtn.disabled = true;
    resetScoresBtn.disabled = true;
    autoToggle.disabled = true;
    fixedMapToggle.disabled = true;
    fairMapToggle.disabled = true;
    battleRoyaleToggle.disabled = true;
    if (replayMode) fairMapToggle.checked = !!state.fairMap;
    seedForm.hidden = true;
    resetRulesBtn.disabled = true;
    for (const { range, number } of tuneInputs.values()) { range.disabled = true; number.disabled = true; }
    return;
  }
  autoToggle.disabled = false;
  fixedMapToggle.disabled = false;
  fairMapToggle.disabled = false;
  battleRoyaleToggle.disabled = false;
  fairMapToggle.checked = !!s.fairMap;
  battleRoyaleToggle.checked = !!s.battleRoyale;
  seedForm.hidden = !s.fixedMap;
  if (document.activeElement !== fixedSeed) fixedSeed.value = seedLabel(s.fixedSeed ?? state.mapSeed).slice(1);
  for (const { range, number } of tuneInputs.values()) { range.disabled = false; number.disabled = false; }
  autoToggle.checked = !!s.auto;
  fixedMapToggle.checked = !!s.fixedMap;
  const label = {
    playing: "暂停", intermission: "暂停", paused: "继续",
    waiting: "开始下一回合", finished: "重新开始",
  }[state.phase] || "开始";
  setStartLabel(label + "（空格）");
  startBtn.disabled = false;
  endBtn.disabled = state.phase !== "playing";
  resetScoresBtn.disabled = false;
  mapSeedLabel.textContent = seedLabel(state.mapSeed);
  const mode = s.fixedMap ? "固定" : state.mapSeed ? "随机" : state.fairMap ? "预览" : "默认";
  mapModeLabel.textContent = (state.fairMap ? "公平 · " : "") + mode;
  resetRulesBtn.disabled = false;
  syncTunables();
}

startBtn.addEventListener("click", async () => {
  if (startBtn.disabled) return;
  startBtn.disabled = true;
  const action = state.phase === "paused" ? "resume" :
    ["playing", "intermission"].includes(state.phase) ? "pause" : "start";
  await postJson("/api/control", { action });
  if (state) syncControls();
});
window.addEventListener("keydown", (event) => {
  if (event.code !== "Space" && event.key !== " ") return;
  const el = event.target;
  const tag = el && el.tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || tag === "BUTTON" || tag === "SUMMARY" || (el && el.isContentEditable)) return;
  if (replayMode || applying || posting || startBtn.disabled || event.isComposing) return;
  event.preventDefault();
  if (!event.repeat) startBtn.click();
});
endBtn.addEventListener("click", async () => {
  if (endBtn.disabled) return;
  endBtn.disabled = true;
  await postJson("/api/control", { action: "end" });
  if (state) syncControls();
});
resetScoresBtn.addEventListener("click", async () => {
  if (resetScoresBtn.disabled || replayMode || applying || posting) return;
  if (!window.confirm("确定清零当前比分，并从第 1 回合重新开始？")) return;
  resetScoresBtn.disabled = true;
  await postJson("/api/control", { action: "reset" });
  if (state) syncControls();
});
autoToggle.addEventListener("change", () => {
  postJson("/api/settings", { auto: autoToggle.checked });
});
fixedMapToggle.addEventListener("change", () => {
  postJson("/api/settings", { fixedMap: fixedMapToggle.checked });
});
fairMapToggle.addEventListener("change", () => {
  postJson("/api/settings", { fairMap: fairMapToggle.checked });
});
battleRoyaleToggle.addEventListener("change", () => {
  postJson("/api/settings", { battleRoyale: battleRoyaleToggle.checked });
});
seedForm.addEventListener("submit", event => {
  event.preventDefault();
  if (replayMode || applying || seedForm.hidden) return;
  fixedSeed.blur();
  postJson("/api/settings", { fixedMap: true, mapSeed: parseInt(fixedSeed.value, 16) });
});
resetRulesBtn.addEventListener("click", () => {
  postJson("/api/settings", { resetRules: true });
});

// ---------- 特效 ----------
function addRing(x, y, color, r0, r1, life) {
  fx.push({ kind: "ring", x, y, color, r0, r1, life, maxLife: life });
}
function addSparks(x, y, color, n, speed, life, size) {
  for (let i = 0; i < n; i++) {
    const a = Math.random() * TAU;
    const s = speed * (0.35 + Math.random() * 0.65);
    const l = life * (0.6 + Math.random() * 0.5);
    fx.push({ kind: "spark", x, y, vx: Math.cos(a) * s, vy: Math.sin(a) * s, life: l, maxLife: l, color, size: size * (0.6 + Math.random() * 0.7) });
  }
}
function addSmoke(x, y, n, spread, life) {
  for (let i = 0; i < n; i++) {
    const a = Math.random() * TAU;
    const s = spread * (0.2 + Math.random() * 0.7);
    const l = life * (0.55 + Math.random() * 0.45);
    fx.push({ kind: "smoke", x: x + (Math.random() - 0.5) * 10, y: y + (Math.random() - 0.5) * 10, vx: Math.cos(a) * s, vy: Math.sin(a) * s, life: l, maxLife: l, r: 6 + Math.random() * 8, grow: 22 + Math.random() * 20, color: i % 3 === 0 ? "#334155" : "#64748b" });
  }
}
function handleEvent(ev, color) {
  if (ev.type === "shot") { addRing(ev.x, ev.y, color, 8, 26, 0.14); addSparks(ev.x, ev.y, color, 3, 80, 0.18, 2); }
  else if (ev.type === "hit") {
    addRing(ev.x, ev.y, color, 8, 46, 0.26);
    addRing(ev.x, ev.y, "#ffffff", 6, 26, 0.2);
    addSparks(ev.x, ev.y, color, 10, 190, 0.34, 2.4);
    addSparks(ev.x, ev.y, "#ffffff", 7, 220, 0.28, 2.2);
    fx.push({ kind: "hitmark", x: ev.x, y: ev.y, color: "#8a4b00", life: 0.26, maxLife: 0.26 });
    fx.push({ kind: "float", x: ev.x, y: ev.y - 16, text: "-" + Math.round(Number(ev.damage) || 0), color: "#8a1c12", life: 0.65, maxLife: 0.65 });
  }
  else if (ev.type === "kill") {
    addRing(ev.x, ev.y, "#fb923c", 14, 100, 0.58);
    addRing(ev.x, ev.y, color, 12, 66, 0.46);
    fx.push({ kind: "flash", x: ev.x, y: ev.y, color: "#fff1b4", life: 0.18, maxLife: 0.18, r: 42 });
    addSparks(ev.x, ev.y, "#fb923c", 18, 280, 0.66, 3.2);
    addSparks(ev.x, ev.y, "#fde047", 12, 200, 0.56, 2.4);
    addSparks(ev.x, ev.y, "#ffffff", 6, 120, 0.4, 2);
    addSmoke(ev.x, ev.y, 7, 30, 0.95);
    shake = Math.max(shake, 5);
  } else if (ev.type === "bounce") { addRing(ev.x, ev.y, color, 4, 18, 0.18); addSparks(ev.x, ev.y, color, 3, 100, 0.2, 1.8); }
  else if (ev.type === "wallHit") { addSparks(ev.x, ev.y, "#4b5563", 4, 95, 0.22, 1.8); }
}

function ingest(s) {
  const now = performance.now();
  const prev = state;
  state = s;
  if (lineup && !sameModules(lineup.selected, s.bots)) {
    lineup.selected = s.bots;
    draft = [...s.bots];
    renderLineup();
    scheduleHistoryRefresh();
  }
  // A paused live match has no follow-up frames to interpolate away replay positions.
  if (prev?.phase === "replay") {
    tankVis.clear();
    bulletVis.clear();
    flightPaths.clear();
    killTrails = [];
  }
  if (s.phase === "idle" && prev?.phase !== "idle") {
    tankVis.clear();
    banner = lastMatchEnd = lastRoundEnd = null;
    fx.length = 0;
    flightPaths.clear();
    bankHits = [];
    killTrails = [];
  }
  if (s.arena && (s.arena.width !== W || s.arena.height !== H)) {
    W = s.arena.width;
    H = s.arena.height;
    fit();
  }
  const repeated = prev && prev.tick === s.tick && prev.round === s.round && prev.phase === s.phase;
  const events = !repeated && Array.isArray(s.events) ? s.events : [];
  const roundJustStarted = events.some((e) => e.type === "roundStart");
  if (roundJustStarted || prev?.round !== s.round || s.phase === "idle") clearAward();
  const kills = s.roundKills || [];
  // Joining mid-round establishes a baseline. Never replay an old banner on reconnect.
  const seen = prev?.round === s.round && prev.phase !== "replay" ? prev.roundKills?.length : undefined;
  if (seen != null && kills.length > seen) showAward(kills, kills.length - 1);

  for (const t of s.tanks) {
    let v = tankVis.get(t.id);
    if (!v) {
      v = { x: t.x, y: t.y, angle: t.angle, turretAngle: t.turretAngle, tx: t.x, ty: t.y, ta: t.angle, tt: t.turretAngle };
      tankVis.set(t.id, v);
    } else {
      const jumped = roundJustStarted || Math.hypot(t.x - v.tx, t.y - v.ty) > 70 || Math.abs(angleDiff(v.angle, t.angle)) > 1.4;
      if (jumped) { v.x = t.x; v.y = t.y; v.angle = t.angle; v.turretAngle = t.turretAngle; }
      v.tx = t.x; v.ty = t.y; v.ta = t.angle; v.tt = t.turretAngle;
    }
  }
  for (const id of [...tankVis.keys()]) if (!s.tanks.some((t) => t.id === id)) tankVis.delete(id);

  if (roundJustStarted) {
    fx.length = 0;
    bulletVis.clear();
    flightPaths.clear();
    bankHits = [];
    killTrails = [];
    lastRoundEnd = null;
  }
  for (const b of s.bullets) {
    const bounced = b.bouncesLeft < s.rules.bullet.bounces;
    let v = bulletVis.get(b.id);
    if (!v) {
      bulletVis.set(b.id, { bounced, x: b.x, y: b.y, tx: b.x, ty: b.y, vx: b.vx, vy: b.vy });
    } else {
      if (Math.hypot(b.x - v.tx, b.y - v.ty) > 90) { v.x = b.x; v.y = b.y; }
      v.bounced = bounced;
      v.tx = b.x; v.ty = b.y; v.vx = b.vx; v.vy = b.vy;
    }
  }
  for (const id of [...bulletVis.keys()]) if (!s.bullets.some((b) => b.id === id)) bulletVis.delete(id);

  const colorOf = (id) => (s.tanks.find((t) => t.id === id) || {}).color || "#f59e0b";
  for (const ev of events) {
    // 只回放收到的真实事件。断线漏掉折点时跳过，避免画出穿墙假轨迹。
    if (ev.type === "shot") flightPaths.set(ev.bulletId, [ev]);
    if (ev.type === "bounce") flightPaths.get(ev.bulletId)?.push(ev);
    if (ev.type === "hit" && ev.bouncesUsed > 0 && ev.hp > 0) {
      const path = flightPaths.get(ev.bulletId);
      if (path?.length === ev.bouncesUsed + 1) bankHits.push({points:[...path,ev], until:now+TRAIL_LINGER_MS});
    }
    if (ev.type === "kill") {
      const path = flightPaths.get(ev.bulletId);
      if (path?.length) killTrails.push({ points: [...path, { x: ev.x, y: ev.y }], until: now + TRAIL_LINGER_MS, color: colorOf(ev.shooterId) });
    }
    if (ev.type === "shot") handleEvent(ev, ev.color || colorOf(ev.ownerId));
    else if (ev.type === "hit") handleEvent(ev, colorOf(ev.targetId));
    else if (ev.type === "kill") handleEvent(ev, ev.color || colorOf(ev.targetId));
    else if (ev.type === "bounce") handleEvent(ev, colorOf(ev.ownerId));
    else if (ev.type === "wallHit") handleEvent(ev, "#4b5563");
    else if (ev.type === "roundStart") banner = { text: `ROUND ${ev.round}`, start: now, until: now + 1400 };
    else if (ev.type === "zoneStart") banner = { text: "安全区收缩", kind: "zone", start: now, until: now + 1300 };
    else if (ev.type === "zoneFinal") banner = { text: ev.radius > 0 ? "最终安全区" : "安全区消失", kind: "zone", start: now, until: now + 1300 };
    else if (ev.type === "roundEnd") lastRoundEnd = ev;
    else if (ev.type === "matchEnd") lastMatchEnd = ev;
  }
  for (const id of flightPaths.keys()) if (!bulletVis.has(id)) flightPaths.delete(id);
  if (s.phase === "playing" && prev && prev.phase !== "playing") lastRoundEnd = null;
  if (s.phase === "playing") lastMatchEnd = null;
  if (lineup && !replayMode && s.settings && lineup.battleRoyale !== !!s.settings.battleRoyale && !lineupReloading) {
    lineupReloading = true;
    loadLineup().finally(() => { lineupReloading = false; });
  }

  if (events.some((e) => e.type === "roundEnd")) scheduleHistoryRefresh();
  renderHeader(prev);
  if (!sameControls(prev, s)) syncControls();
  if (prev?.phase !== s.phase || s.phase !== "playing") updateOverlay();
  updateStatus();
  requestDraw();
}

// ---------- 绘制 ----------
function drawWall(ctx, w) {
  ctx.lineCap = "round";
  ctx.strokeStyle = "#23262d";
  ctx.lineWidth = w.t;
  ctx.beginPath();
  ctx.moveTo(w.x1, w.y1);
  ctx.lineTo(w.x2, w.y2);
  ctx.stroke();
  ctx.strokeStyle = "rgba(255,255,255,.06)";
  ctx.lineWidth = Math.max(1, w.t * 0.26);
  ctx.beginPath();
  ctx.moveTo(w.x1, w.y1);
  ctx.lineTo(w.x2, w.y2);
  ctx.stroke();
}

function drawBullet(v) {
  const sp = Math.hypot(v.vx, v.vy) || 1;
  const ux = v.vx / sp;
  const uy = v.vy / sp;
  const tail = 24;
  const grad = ctx.createLinearGradient(v.x - ux * tail, v.y - uy * tail, v.x, v.y);
  grad.addColorStop(0, "rgba(20,24,32,0)");
  grad.addColorStop(1, v.bounced ? "rgba(220,90,8,.85)" : "rgba(20,24,32,.42)");
  ctx.strokeStyle = grad;
  ctx.lineWidth = 2.6;
  ctx.lineCap = "round";
  ctx.beginPath();
  ctx.moveTo(v.x - ux * tail, v.y - uy * tail);
  ctx.lineTo(v.x, v.y);
  ctx.stroke();
  ctx.fillStyle = v.bounced ? "#c14c00" : "#15171c";
  ctx.beginPath();
  ctx.arc(v.x, v.y, 4.4, 0, TAU);
  ctx.fill();
  ctx.fillStyle = "rgba(255,255,255,.78)";
  ctx.beginPath();
  ctx.arc(v.x - 1.2, v.y - 1.4, 1.1, 0, TAU);
  ctx.fill();
}

function makeLabel(t) {
  const image = document.createElement("canvas");
  const c = image.getContext("2d");
  const font = '700 13px -apple-system, BlinkMacSystemFont, "PingFang SC", "Noto Sans SC", "Microsoft YaHei", sans-serif';
  c.font = font;
  const width = c.measureText(t.name).width;
  image.width = 2 * Math.ceil((width / 2 + 6) * viewScale);
  image.height = Math.ceil(28 * viewScale);
  const baseline = Math.ceil(18 * viewScale);
  c.setTransform(viewScale, 0, 0, viewScale, image.width / 2, baseline);
  c.font = font;
  c.textAlign = "center";
  c.lineJoin = "round";
  c.lineWidth = 4;
  c.strokeStyle = "rgba(255,255,255,.94)";
  c.strokeText(t.name, 0, 0);
  c.fillStyle = readable(t.color);
  c.fillText(t.name, 0, 0);
  return { image, baseline, margin: width / 2 + 12, name: t.name, color: t.color, scale: viewScale };
}

function drawTank(t, v) {
  const r = t.radius || 16;
  const x = v.x;
  const y = v.y;
  ctx.save();
  ctx.fillStyle = "rgba(15,23,42,.12)";
  ctx.beginPath();
  ctx.ellipse(x + 2, y + 4, r * 1.12, r * 0.95, 0, 0, TAU);
  ctx.fill();
  ctx.translate(x, y);

  ctx.save();
  ctx.rotate(v.angle);
  ctx.fillStyle = shade(t.color, -0.56);
  rr(ctx, -r * 1.02, -r * 0.96, r * 2.04, r * 0.42, 5);
  ctx.fill();
  rr(ctx, -r * 1.02, r * 0.54, r * 2.04, r * 0.42, 5);
  ctx.fill();
  ctx.strokeStyle = "rgba(255,255,255,.26)";
  ctx.lineWidth = 1.2;
  ctx.beginPath();
  for (let i = -4; i <= 4; i++) {
    const xx = i * r * 0.23;
    ctx.moveTo(xx, -r * 0.92);
    ctx.lineTo(xx, -r * 0.58);
    ctx.moveTo(xx, r * 0.58);
    ctx.lineTo(xx, r * 0.92);
  }
  ctx.stroke();
  ctx.fillStyle = t.color;
  rr(ctx, -r * 0.88, -r * 0.6, r * 1.76, r * 1.2, r * 0.26);
  ctx.fill();
  ctx.lineWidth = 1.6;
  ctx.strokeStyle = shade(t.color, -0.42);
  ctx.stroke();
  ctx.strokeStyle = "rgba(255,255,255,.4)";
  ctx.lineWidth = 1.4;
  ctx.beginPath();
  ctx.moveTo(-r * 0.62, -r * 0.38);
  ctx.lineTo(r * 0.48, -r * 0.38);
  ctx.stroke();
  ctx.fillStyle = shade(t.color, -0.32);
  rr(ctx, -r * 0.72, r * 0.16, r * 0.36, r * 0.2, 2);
  ctx.fill();
  ctx.restore();

  ctx.save();
  ctx.rotate(v.angle + v.turretAngle);
  ctx.fillStyle = shade(t.color, -0.5);
  rr(ctx, r * 0.12, -3.5, r * 1.58, 7, 3);
  ctx.fill();
  ctx.strokeStyle = shade(t.color, -0.66);
  ctx.lineWidth = 1;
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(0, 0, r * 0.56, 0, TAU);
  ctx.fillStyle = shade(t.color, 0.06);
  ctx.fill();
  ctx.lineWidth = 1.8;
  ctx.strokeStyle = shade(t.color, -0.45);
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(0, 0, r * 0.19, 0, TAU);
  ctx.fillStyle = shade(t.color, -0.28);
  ctx.fill();
  ctx.beginPath();
  ctx.arc(0, 0, r * 0.36, Math.PI * 0.95, Math.PI * 1.45);
  ctx.strokeStyle = "rgba(255,255,255,.5)";
  ctx.lineWidth = 1.5;
  ctx.stroke();
  ctx.restore();
  ctx.restore();

  // Keep one native-resolution label per visual tank, including the white outline.
  let label = v.label;
  if (!label || label.name !== t.name || label.color !== t.color || label.scale !== viewScale) {
    label = v.label = makeLabel(t);
  }
  const lx = Math.max(label.margin, Math.min(W - label.margin, x));
  const ly = Math.max(20, y - r - 12);
  const { image } = label;
  ctx.drawImage(image, (Math.round(lx * viewScale) - image.width / 2) / viewScale,
    (Math.round(ly * viewScale) - label.baseline) / viewScale,
    image.width / viewScale, image.height / viewScale);

  if (!showHealthBar(t, state.rules)) return;
  const bw = 38;
  const bh = 4.5;
  const bx = Math.max(8, Math.min(W - 8 - bw, x - bw / 2));
  const by = Math.min(H - 12, y + r + 8);
  ctx.fillStyle = "rgba(15,23,42,.14)";
  rr(ctx, bx, by, bw, bh, 2.2);
  ctx.fill();
  const ratio = Math.max(0, Math.min(1, t.hp / t.maxHp));
  if (ratio > 0) {
    ctx.fillStyle = ratio > 0.5 ? "#22c55e" : ratio > 0.25 ? "#f59e0b" : "#ef4444";
    rr(ctx, bx, by, Math.max(2, bw * ratio), bh, 2.2);
    ctx.fill();
  }
}

function drawFx(p) {
  const t = Math.max(0, Math.min(1, p.life / p.maxLife));
  if (p.kind === "spark") {
    ctx.globalAlpha = t;
    ctx.fillStyle = p.color;
    ctx.beginPath();
    ctx.arc(p.x, p.y, p.size * (0.35 + 0.65 * t), 0, TAU);
    ctx.fill();
  } else if (p.kind === "ring") {
    ctx.globalAlpha = t * 0.9;
    ctx.strokeStyle = p.color;
    ctx.lineWidth = 2 + 2.5 * t;
    ctx.beginPath();
    ctx.arc(p.x, p.y, p.r0 + (p.r1 - p.r0) * (1 - t), 0, TAU);
    ctx.stroke();
  } else if (p.kind === "smoke") {
    ctx.globalAlpha = t * 0.28;
    ctx.fillStyle = p.color;
    ctx.beginPath();
    ctx.arc(p.x, p.y, p.r + p.grow * (1 - t), 0, TAU);
    ctx.fill();
  } else if (p.kind === "hitmark") {
    const grow = 1 + (1 - t) * 0.6;
    ctx.globalAlpha = t;
    ctx.strokeStyle = p.color;
    ctx.lineWidth = 2.6;
    ctx.lineCap = "round";
    const s = 7.5 * grow;
    ctx.beginPath();
    for (const [sx, sy] of [[1, 1], [1, -1], [-1, 1], [-1, -1]]) {
      ctx.moveTo(p.x + sx * s * 0.42, p.y + sy * s * 0.42);
      ctx.lineTo(p.x + sx * s, p.y + sy * s);
    }
    ctx.stroke();
  } else if (p.kind === "flash") {
    const radius = p.r * (1.4 - 0.4 * t);
    const grad = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, radius);
    grad.addColorStop(0, p.color);
    grad.addColorStop(1, "rgba(255,255,255,0)");
    ctx.globalAlpha = t;
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(p.x, p.y, radius, 0, TAU);
    ctx.fill();
  } else if (p.kind === "float") {
    ctx.globalAlpha = Math.min(1, t * 1.8);
    ctx.font = '800 15px -apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", sans-serif';
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.lineWidth = 4;
    ctx.strokeStyle = "rgba(255,255,255,.96)";
    const y = p.y - (1 - t) * 18;
    ctx.strokeText(p.text, p.x, y);
    ctx.fillStyle = p.color;
    ctx.fillText(p.text, p.x, y);
  }
  ctx.globalAlpha = 1;
}

// SSE sends fresh objects each tick. Compare geometry, since replay maps can share a seed.
function drawField(walls) {
  if (!field || field.walls.length !== walls.length || walls.some((w, i) => {
    const old = field.walls[i];
    return w.x1 !== old.x1 || w.y1 !== old.y1 || w.x2 !== old.x2 || w.y2 !== old.y2 || w.t !== old.t;
  })) {
    const image = document.createElement("canvas");
    image.width = canvas.width;
    image.height = canvas.height;
    paintField(image.getContext("2d"), walls);
    field = { image, walls };
  }
  ctx.drawImage(field.image, 0, 0, W, H);
}

function paintField(ctx, walls) {
  ctx.setTransform(viewScale, 0, 0, viewScale, 0, 0);
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, W, H);
  ctx.fillStyle = "rgba(20,24,32,.05)";
  for (let gx = 100; gx < W; gx += 100) {
    for (let gy = 100; gy < H; gy += 100) {
      ctx.beginPath();
      ctx.arc(gx, gy, 1.2, 0, TAU);
      ctx.fill();
    }
  }

  for (const w of walls) drawWall(ctx, w);

  ctx.strokeStyle = "#23262d";
  ctx.lineWidth = 3.4;
  rr(ctx, 2, 2, W - 4, H - 4, 16);
  ctx.stroke();
}

function drawZone(now) {
  const z = state?.zone;
  if (!z || !z.enabled || z.phase === "off") return;
  const x = Number(z.x) || W / 2;
  const y = Number(z.y) || H / 2;
  const radius = Math.max(0, Number(z.radius) || 0);
  const active = z.phase === "shrinking" || z.phase === "final";
  ctx.save();
  if (radius < Math.hypot(W, H)) {
    ctx.beginPath();
    ctx.rect(0, 0, W, H);
    ctx.arc(x, y, radius, 0, TAU);
    ctx.fillStyle = active ? "rgba(220,38,38,.13)" : "rgba(245,158,11,.04)";
    ctx.fill("evenodd");
  }
  ctx.beginPath();
  ctx.arc(x, y, radius, 0, TAU);
  ctx.strokeStyle = active ? "rgba(239,68,68,.92)" : "rgba(245,158,11,.85)";
  ctx.lineWidth = active ? 3 : 2;
  if (z.phase === "waiting") ctx.setLineDash([10, 8]);
  ctx.stroke();
  ctx.restore();
}

function draw(now) {
  ctx.setTransform(viewScale, 0, 0, viewScale, 0, 0);
  if (!state) return;
  if (shake > 0.05) {
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, W, H);
    ctx.translate((Math.random() - 0.5) * shake * 2, (Math.random() - 0.5) * shake * 2);
  }
  drawField(state.walls);
  drawZone(now);
  ctx.lineCap = "round";

  if (bankHits.length) bankHits = bankHits.filter(hit => hit.until > now);
  for (const {points, until} of bankHits) {
    ctx.save();
    ctx.globalAlpha = Math.max(0, Math.min(0.9, (until-now)/TRAIL_FADE_MS));
    ctx.strokeStyle = "#ea680c";
    ctx.lineWidth = 3;
    ctx.setLineDash([9, 6]);
    ctx.beginPath();
    ctx.moveTo(points[0].x, points[0].y);
    for (const p of points.slice(1)) ctx.lineTo(p.x,p.y);
    ctx.stroke();
    ctx.setLineDash([]);
    for (const p of points.slice(1,-1)) {
      ctx.beginPath();
      ctx.arc(p.x,p.y,8,0,TAU);
      ctx.stroke();
    }
    ctx.restore();
  }
  if (killTrails.length) killTrails = killTrails.filter(trail => trail.until > now);
  for (const trail of killTrails) {
    const points = trail.points;
    ctx.save();
    ctx.globalAlpha = Math.max(0, Math.min(0.95, (trail.until - now) / TRAIL_FADE_MS));
    ctx.strokeStyle = trail.color;
    ctx.fillStyle = trail.color;
    ctx.lineWidth = 2.8;
    ctx.lineJoin = "round";
    ctx.beginPath();
    ctx.moveTo(points[0].x, points[0].y);
    for (const p of points.slice(1)) ctx.lineTo(p.x, p.y);
    ctx.stroke();
    for (const p of points.slice(1, -1)) {
      ctx.beginPath();
      ctx.arc(p.x, p.y, 3.4, 0, TAU);
      ctx.fill();
    }
    const end = points[points.length - 1];
    ctx.beginPath();
    ctx.arc(end.x, end.y, 5.2, 0, TAU);
    ctx.lineWidth = 2;
    ctx.strokeStyle = "#fb923c";
    ctx.stroke();
    ctx.restore();
  }
  for (const [, v] of bulletVis) drawBullet(v);
  for (const t of state.tanks) {
    if (!t.alive) continue;
    const v = tankVis.get(t.id);
    if (v) drawTank(t, v);
  }
  for (const p of fx) drawFx(p);

  if (banner && now < banner.until) {
    const p = (now - banner.start) / (banner.until - banner.start);
    const alpha = p < 0.12 ? p / 0.12 : p > 0.78 ? (1 - p) / 0.22 : 1;
    ctx.save();
    ctx.globalAlpha = Math.max(0, Math.min(1, alpha));
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    if (banner.kind === "zone") {
      // 安全区提示放在顶部，避免挡在场地中央的交战区。
      ctx.font = '800 26px -apple-system, BlinkMacSystemFont, "PingFang SC", "Noto Sans SC", "Microsoft YaHei", sans-serif';
      if ("letterSpacing" in ctx) ctx.letterSpacing = "3px";
      const tw = ctx.measureText(banner.text).width;
      const ph = 40, pw = tw + 36, bx = W / 2 - pw / 2, by = 28;
      ctx.fillStyle = "rgba(27,30,36,.82)";
      ctx.beginPath();
      if (ctx.roundRect) ctx.roundRect(bx, by, pw, ph, ph / 2);
      else ctx.rect(bx, by, pw, ph);
      ctx.fill();
      ctx.fillStyle = "#fff";
      ctx.fillText(banner.text, W / 2, by + ph / 2 + 1);
      ctx.restore();
    } else {
    ctx.font = '800 58px -apple-system, BlinkMacSystemFont, "PingFang SC", "Noto Sans SC", "Microsoft YaHei", sans-serif';
    if ("letterSpacing" in ctx) ctx.letterSpacing = "4px";
    const ty = H / 2 - 12;
    ctx.lineJoin = "round";
    ctx.lineWidth = 10;
    ctx.strokeStyle = "rgba(255,255,255,.88)";
    ctx.strokeText(banner.text, W / 2, ty);
    ctx.fillStyle = "#1b1e24";
    ctx.fillText(banner.text, W / 2, ty);
    ctx.font = '700 14px -apple-system, BlinkMacSystemFont, "PingFang SC", "Noto Sans SC", "Microsoft YaHei", sans-serif';
    if ("letterSpacing" in ctx) ctx.letterSpacing = "6px";
    ctx.fillStyle = "rgba(27,30,36,.5)";
    ctx.fillText("FIGHT", W / 2, ty + 46);
    ctx.restore();
    }
  }
  if (shake > 0.05) ctx.setTransform(viewScale, 0, 0, viewScale, 0, 0);
}

let lastFrame = performance.now();
function frame(now) {
  framePending = false;
  if (!replayMode) drainPending(now);
  const paused = replayMode ? replay?.pausedAt != null : state?.phase === "paused";
  const dt = paused ? 0 : Math.max(0, Math.min(0.05, (now - lastFrame) / 1000));
  lastFrame = now;
  if (replayMode && replay) advanceReplay(now);
  // Keep tanks and shells at the same visual delay in pixels so impacts line up
  // with the server collision instead of shells visibly crossing a tank sprite.
  const tankSpeed = Math.max(30, Number(state?.rules?.tank?.speed) || 200);
  const bulletSpeed = Math.max(30, Number(state?.rules?.bullet?.speed) || 850);
  const k = 1 - Math.exp(-dt * 30);
  for (const [, v] of tankVis) {
    v.x += (v.tx - v.x) * k;
    v.y += (v.ty - v.y) * k;
    v.angle += angleDiff(v.angle, v.ta) * k;
    v.turretAngle += angleDiff(v.turretAngle, v.tt) * k;
  }
  const kb = 1 - Math.exp(-dt * 30 * Math.min(6, Math.max(0.5, bulletSpeed / tankSpeed)));
  for (const [, v] of bulletVis) {
    v.x += (v.tx - v.x) * kb;
    v.y += (v.ty - v.y) * kb;
  }
  for (let i = fx.length - 1; i >= 0; i--) {
    const p = fx[i];
    p.life -= dt;
    if (p.life <= 0) { fx.splice(i, 1); continue; }
    if (p.kind === "spark" || p.kind === "smoke") {
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      const drag = Math.pow(p.kind === "spark" ? 0.02 : 0.2, dt);
      p.vx *= drag;
      p.vy *= drag;
    }
  }
  shake *= Math.pow(0.001, dt);
  if (shake < 0.04) shake = 0;
  draw(now);
  if (paused && !pendingStates.length) return;
  const animating = state?.phase === "playing" || fx.length || shake || bankHits.length || killTrails.length || banner?.until > now;
  if (replayMode ? replay?.playing : (animating || pendingStates.length)) requestDraw();
}

// ---------- 计分板 / 历史回放 / 导出 MP4 ----------
const celebration = document.getElementById("celebration");
let awardTimer;
function clearAward() {
  clearTimeout(awardTimer);
  celebration.replaceChildren();
}

function showAward(kills, index) {
  clearAward();
  banner = null;
  // Pick the less crowded edge once, so the banner never chases moving tanks.
  const nearEdge = state.tanks.filter(t => t.alive && Math.abs(t.x - W / 2) < W * .4);
  celebration.classList.toggle("lower", nearEdge.filter(t => t.y < H * .25).length >
    nearEdge.filter(t => t.y > H * .75).length);
  const { shooterId, targetId } = kills[index];
  const { title, subtitle, level } = award(kills, index, state.rules.tickRate);
  const player = id => {
    const tank = state.tanks.find(t => t.id === id);
    return `<span style="--c:${esc(tank?.color || "#fff")}">${esc(tank?.name || id)}</span>`;
  };
  celebration.innerHTML = `<div class="award level-${level}">
    <div class="ribbon"><strong>${title}</strong><small>${subtitle}</small></div>
    <div class="duel">${player(shooterId)}
      <svg viewBox="0 0 24 24" aria-label="击毁"><circle cx="12" cy="12" r="7"/><path d="M12 1v7m0 8v7M1 12h7m8 0h7"/></svg>
      ${player(targetId)}</div>
  </div>`;
  awardTimer = setTimeout(clearAward, matchMedia("(prefers-reduced-motion: reduce)").matches ? 1200 : 1750);
}

function rankIcon(rank) {
  if (rank > 3) return "#" + rank;
  const [edge, light, base] = [
    ["#a86104", "#fff6a4", "#ffaf09"], ["#687b93", "#fcffff", "#a7b9cf"],
    ["#94491f", "#ffdfae", "#df8954"],
  ][rank - 1];
  return `<svg aria-hidden="true" viewBox="0 0 36 30">
    <linearGradient id="metal${rank}" x2=".3" y2="1">
      <stop stop-color="${light}"/><stop offset=".65" stop-color="${base}"/><stop offset="1" stop-color="${light}"/>
    </linearGradient>
    <path fill="url(#metal${rank})" stroke="${edge}" d="M6 24 2 7l9 5 7-10 7 10 9-5-4 17zM7 27h22"/>
    <path stroke="${light}" d="m6 12 2 9m20 0 2-9"/>
    <text x="18" y="22" text-anchor="middle" fill="#402913" stroke="none" font-size="13" font-weight="900">${rank}</text>
  </svg>`;
}

function renderScoreboard(prev) {
  if (sameStandings(prev, state)) {
    // A mid-round kill changes one status dot, not the rank or its SVG crown.
    state.tanks.forEach((t, i) => {
      if (t.alive === prev.tanks[i].alive) return;
      const row = scoreRows.get(t.id);
      row.classList.toggle("dead", !t.alive && state.phase !== "idle");
      row.querySelector(".sdot").title = t.alive ? "存活" : "淘汰";
    });
    return;
  }
  const ranked = standings(state.tanks);
  const rows = ranked.map((t, i) => {
    const won = t.roundWins ?? t.roundsWon ?? 0;
    const drawn = t.roundsDrawn ?? 0;
    const lost = t.roundsLost ?? 0;
    return `<div role="listitem" class="score-row${!t.alive && state.phase !== "idle" ? " dead" : ""}" title="${esc(t.name)}" style="--c:${esc(t.color || "#111")}">
      <span class="rank" aria-label="第 ${i + 1} 名">${rankIcon(i + 1)}</span>
      <span class="sdot" title="${t.alive ? "存活" : "淘汰"}"></span><span class="sname">${esc(t.name)}</span>
      <span class="wdl" aria-label="${won}胜 ${drawn}平 ${lost}负"><b>${won}</b><b>${drawn}</b><b>${lost}</b></span>
    </div>`;
  }).join("");
  scoreboardEl.innerHTML = rows || '<div class="hint">暂无选手</div>';
  scoreRows.clear();
  ranked.forEach((t, i) => scoreRows.set(t.id, scoreboardEl.children[i]));
}

const REASON_LABELS = { elimination: "淘汰", draw: "平局" };
function endReasonLabel(re) {
  if (!re) return "平局";
  if (re.reason === "timeout") return timeoutLabel(re);
  if (re.reason === "manual") {
    if (!re.winnerId && !re.winnerName) return "手动结束 · 平局";
    return "手动结束 · " + (isKillDecided(re) ? "击杀最多获胜" : "最后存活");
  }
  return REASON_LABELS[re.reason] || re.reason || "平局";
}
function replayReasonLabel(rec) {
  return endReasonLabel(rec && rec.roundEnd);
}
function replayEntryLabel(entry) {
  if (entry.winnerName) {
    if (entry.reason === "timeout") return `${entry.winnerName} 胜 · ${timeoutLabel(entry)}`;
    if (entry.reason === "manual") return `${entry.winnerName} 胜 · 手动结束 · ${isKillDecided(entry) ? "击杀最多" : "最后存活"}`;
    return `${entry.winnerName} 胜`;
  }
  return endReasonLabel(entry);
}
function setReplayNote(text, hidden = false) {
  if (!replayNoticeEl) return;
  replayNoticeEl.textContent = text || "";
  replayNoticeEl.hidden = hidden || !text;
}
function fmtHistoryTime(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const pad = (n) => String(n).padStart(2, "0");
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}
function historyKey(entry) { return `${entry.matchId}|${entry.file}`; }

function renderHistory() {
  if (!historyEntries.length) {
    historyListEl.innerHTML = '<div class="hint">打完第一局，就能在这里回看精彩瞬间。</div>';
    return;
  }
  historyListEl.innerHTML = "";
  for (const entry of historyEntries) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "history-item" + (entry.replayable ? "" : " legacy") + (replay && replay.entry && historyKey(replay.entry) === historyKey(entry) ? " active" : "");
    btn.dataset.key = historyKey(entry);
    btn.title = (entry.players || []).map(p => p.name).join(" / ");
    btn.setAttribute("aria-description", btn.title);
    btn.innerHTML = `<span class="hi-top">
        <span class="hi-round">第 ${entry.round} 回合</span>
        <span>${esc(fmtHistoryTime(entry.startedAt))}</span>
        <span class="hi-badge${entry.replayable ? " live" : ""}">${entry.replayable ? "可回放" : "仅记录"}</span>
      </span>
      <span class="hi-title">${esc(replayEntryLabel(entry))} <span class="duration">· ${Number(entry.roundTime).toFixed(1)}s</span></span>`;
    btn.addEventListener("click", () => openReplay(entry));
    historyListEl.appendChild(btn);
  }
}

let historyRequestSeq = 0;
async function loadHistory() {
  const seq = ++historyRequestSeq;
  try {
    const res = await fetch("/api/history?limit=40", { cache: "no-store" });
    const data = await res.json();
    if (seq !== historyRequestSeq) return;
    if (!res.ok) throw new Error(data.error || "加载历史失败");
    historyEntries = Array.isArray(data.entries) ? data.entries : [];
    renderHistory();
  } catch (err) {
    if (seq !== historyRequestSeq) return;
    historyListEl.innerHTML = '<div class="hint">历史记录加载失败：' + esc(err && err.message ? err.message : err) + "</div>";
  }
}
function scheduleHistoryRefresh() {
  clearTimeout(historyTimer);
  historyTimer = setTimeout(() => { if (!replayMode) loadHistory(); }, 650);
}

function makeReplayState(frameData) {
  const rec = replay.record;
  const tanks = rec.tanks.map((t, i) => {
    const k = frameData.tks[i] || [t.x, t.y, t.angle, t.turretAngle, t.alive ? 1 : 0, t.hp];
    const ts = t.totalStats || {};
    return {
      id: t.id, name: t.name, color: t.color, index: i,
      x: k[0], y: k[1], angle: k[2], turretAngle: k[3],
      turretWorld: k[2] + k[3],
      alive: !!k[4], hp: k[5], maxHp: rec.rules.tank.maxHp, radius: rec.rules.tank.radius,
      score: ts.score ?? 0, kills: ts.kills ?? 0,
      roundWins: ts.roundsWon ?? 0, roundsDrawn: ts.roundsDrawn ?? 0, roundsLost: ts.roundsLost ?? 0,
      hits: ts.hits ?? 0, damage: ts.damage ?? 0,
    };
  });
  const bullets = (frameData.bs || []).map((b, j) => ({
    id: "replay-" + j, x: b[0], y: b[1], vx: b[2], vy: b[3],
    bouncesLeft: b[4] ? 0 : rec.rules.bullet.bounces,
    traveled: 0, range: rec.rules.bullet.range, ownerId: null,
  }));
  return {
    tick: replay.idx, time: frameData.t, round: rec.round, phase: "replay",
    roundTime: frameData.t, phaseTime: 0,
    overtime: replayOvertime(rec, frameData.t, replay.startTick),
    timeLimit: rec.timeLimit || rec.rules.round.timeLimit,
    arena: { width: rec.rules.width, height: rec.rules.height },
    walls: rec.walls, rules: rec.rules, mapSeed: rec.mapSeed, fairMap: !!rec.fairMap,
    zone: (() => {
      const rz = rec.rules.zone;
      const zf = frameData.z;
      if (!rz?.enabled) return { enabled: false, phase: "off", radius: 0 };
      const phase = Array.isArray(zf) ? zf[1] : "waiting";
      return {
        enabled: true, x: (rec.rules.width || W) / 2, y: (rec.rules.height || H) / 2,
        radius: Array.isArray(zf) ? zf[0] : rz.initialRadius,
        initialRadius: rz.initialRadius, finalRadius: rz.finalRadius, phase,
        shrinking: phase === "shrinking", damagePerSecond: rz.damagePerSecond,
      };
    })(),
    tanks, bullets,
    scores: Object.fromEntries(tanks.map((t) => [t.id, t.score])),
    lastRoundEnd: null, events: [], bots: [],
    settings: state ? state.settings : undefined, roundLimit: 0,
  };
}

function applyReplayFrame(reset) {
  if (!replay) return;
  const f = replay.frames[replay.idx];
  if (!f) return;
  if (reset) {
    clearAward();
    replay.killIndex = 0;
  }
  const prev = state;
  const ns = makeReplayState(f);
  state = ns;
  const { kills, startTick } = replay;
  const tick = startTick + Math.round(f.t * ns.rules.tickRate);
  const before = replay.killIndex;
  while (kills[replay.killIndex]?.tick <= tick) replay.killIndex++;
  if (replay.killIndex > before) showAward(kills, replay.killIndex - 1);
  if (ns.arena.width !== W || ns.arena.height !== H) {
    W = ns.arena.width; H = ns.arena.height; fit();
  }
  for (const t of ns.tanks) {
    let v = tankVis.get(t.id);
    if (!v) {
      v = { x: t.x, y: t.y, angle: t.angle, turretAngle: t.turretAngle, tx: t.x, ty: t.y, ta: t.angle, tt: t.turretAngle };
      tankVis.set(t.id, v);
    }
    if (reset) { v.x = t.x; v.y = t.y; v.angle = t.angle; v.turretAngle = t.turretAngle; }
    v.tx = t.x; v.ty = t.y; v.ta = t.angle; v.tt = t.turretAngle;
  }
  for (const id of [...tankVis.keys()]) if (!ns.tanks.some((t) => t.id === id)) tankVis.delete(id);
  bulletVis.clear();
  for (const b of ns.bullets) {
    bulletVis.set(b.id, { bounced: b.bouncesLeft < ns.rules.bullet.bounces, x: b.x, y: b.y, tx: b.x, ty: b.y, vx: b.vx, vy: b.vy });
  }
  fx.length = 0;
  bankHits = [];
  killTrails = [];
  banner = null;
  lastRoundEnd = null;
  lastMatchEnd = null;
  renderHeader(reset ? null : prev);
  updateOverlay();
}

function advanceReplay(now) {
  if (!replay || !replay.playing) return;
  const elapsed = (now - replay.startWall) / 1000;
  if (elapsed < 0) {
    if (replay.idx !== 0) { replay.idx = 0; applyReplayFrame(true); }
    return;
  }
  const idx = Math.min(replay.frames.length - 1, Math.floor(elapsed * replay.fps));
  if (idx !== replay.idx) {
    replay.idx = idx;
    applyReplayFrame(false);
  }
  const total = replay.frames.length / replay.fps + 0.1;
  if (elapsed >= total) {
    replay.playing = false;
    replay.finished = true;
    replayPauseBtn.disabled = true;
    updateOverlay();
  }
}

function restartReplay(leadMs = 0) {
  if (!replay) return;
  requestDraw();
  shake = 0;
  replay.idx = 0;
  replay.pausedAt = null;
  replayPauseBtn.disabled = false;
  replayPauseBtn.textContent = "暂停回放";
  replay.finished = false;
  replay.playing = true;
  replay.startWall = performance.now() + leadMs;
  applyReplayFrame(true);
  updateOverlay();
}

async function openReplay(entry) {
  setReplayNote(`正在加载第 ${entry.round} 回合…`);
  try {
    const res = await fetch(`/api/history/round?matchId=${encodeURIComponent(entry.matchId)}&file=${encodeURIComponent(entry.file)}`, { cache: "no-store" });
    const rec = await res.json();
    if (!res.ok) throw new Error(rec.error || "历史回合不存在");
    if (!rec.replay || !Array.isArray(rec.replay.frames) || rec.replay.frames.length < 2) {
      setReplayNote("该记录是旧版本保存的，只有结果/事件、没有逐帧数据，无法还原动画。新产生的对局都会自动录制，可点击回放。");
      return;
    }
    replay = {
      entry, record: rec, frames: rec.replay.frames,
      kills: (rec.events || []).filter(e => e.type === "kill"),
      startTick: rec.events?.find(e => e.type === "roundStart")?.tick ?? 0,
      fps: Number(rec.replay.fps) || (Number(rec.replay.tickRate) / Number(rec.replay.everyTicks || 3)) || 20,
      idx: 0, playing: true, finished: false, startWall: performance.now(),
    };
    replayMode = true;
    pendingStates.length = 0;
    nextReleaseAt = 0;
    firstQueuedAt = 0;
    replayToolsEl.hidden = false;
    setReplayNote(`历史回放 · ROUND #${rec.round} · ${replayReasonLabel(rec)} · ${Number(rec.roundTime).toFixed(1)}s`);
    renderHistory();
    restartReplay();
    const active = historyListEl.querySelector(".active");
    if (active) historyListEl.scrollTop += active.getBoundingClientRect().top - historyListEl.getBoundingClientRect().top;
    syncControls();
    updateStatus();
  } catch (err) {
    setReplayNote("打开历史回放失败：" + (err && err.message ? err.message : err));
  }
}

async function exitReplay() {
  clearAward();
  replayMode = false;
  pendingStates.length = 0;
  nextReleaseAt = 0;
  firstQueuedAt = 0;
  replay = null;
  replayToolsEl.hidden = true;
  setReplayNote("", true);
  renderHistory();
  try {
    const res = await fetch("/api/state", { cache: "no-store" });
    const s = await res.json();
    if (!replayMode && state.phase === "replay") ingest(s);
  } catch (err) {
    showHintError("返回实时失败：" + (err && err.message ? err.message : err));
  }
  syncControls();
  updateOverlay();
  updateStatus();
  loadHistory();
}

historyRefreshBtn.addEventListener("click", () => loadHistory());
replayPauseBtn.addEventListener("click", () => {
  if (!replay || replay.finished) return;
  if (replay.playing) {
    replay.pausedAt = performance.now();
    clearAward();
  } else {
    replay.startWall += performance.now() - replay.pausedAt;
    replay.pausedAt = null;
  }
  replay.playing = !replay.playing;
  if (replay.playing) requestDraw();
  replayPauseBtn.textContent = replay.playing ? "暂停回放" : "继续回放";
  updateOverlay();
});
replayAgainBtn.addEventListener("click", () => { if (replay) restartReplay(); });
replayExitBtn.addEventListener("click", () => exitReplay());

// ---------- 连接 ----------
function connect() {
  const es = new EventSource("/api/stream");
  es.onopen = () => { connected = true; pendingStates.length = 0; nextReleaseAt = 0; firstQueuedAt = 0; updateStatus(); };
  es.onerror = () => { connected = false; updateStatus(); };
  es.onmessage = (e) => {
    connected = true;
    if (replayMode) return;
    let s;
    try { s = JSON.parse(e.data); } catch { return; }
    enqueueState(s);
  };
}
window.addEventListener("beforeunload", () => { selfIdle = true; });
connect();
loadLineup();
loadHistory();
updateOverlay();
updateStatus();
