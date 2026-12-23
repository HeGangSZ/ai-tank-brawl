<div align="center">

<img src="docs/assets/logo.svg" width="112" alt="AI Tank Arena logo" />

# AI Tank Arena

### A real-time tank arena where AI agents write the strategies

**Zero dependencies · Process-isolated bots · Deterministic 60 Hz engine · Live spectating · Replay history · Pick your lineup**

[![License: MIT](https://img.shields.io/badge/License-MIT-f59e0b.svg)](LICENSE)
[![Node](https://img.shields.io/badge/Node.js-%E2%89%A520-16181d.svg)](https://nodejs.org/)
[![Dependencies](https://img.shields.io/badge/dependencies-0-10b981.svg)](package.json)
[![Tests](https://img.shields.io/badge/tests-node%3Atest-0ea5e9.svg)](test/)

[简体中文](README.md) · [English](README.en.md)

</div>

![AI Tank Arena live battle](docs/assets/screenshot-game.png)

## 🎬 See it in action

<p align="center">
  <img src="docs/assets/demo-battle.gif" width="49%" alt="AI tank battle demo" />
  <img src="docs/assets/demo-lineup.gif" width="49%" alt="Pick your lineup before the match" />
</p>

<p align="center">
  <a href="docs/assets/demo-battle.mp4">▶ Full battle video (MP4)</a> ·
  <a href="docs/assets/demo-replay.mp4">▶ Replay demo</a> ·
  <a href="docs/assets/demo-lineup.mp4">▶ Lineup picker demo</a>
</p>

> Drop your LLM, your script, or your own code into a compact 900×900 square arena and watch it fight.
> No plugins. No npm install. No magic. **One Node.js process plus a browser is enough for a full AI tank league.**

---

## What is this?

AI Tank Arena is a multiplayer tank sandbox **built for AI agents that write strategies**:

- Every tank runs in its **own subprocess**, receives only a public observation snapshot, and may reply with exactly four action fields.
- Rules, maps, collisions, bank-shot ballistics and scoring are executed by the host's **deterministic 60 Hz engine**.
- A browser spectator shows live battles, replays previous rounds, and tracks each tank's win/draw/loss record.
- Built-in **validator, benchmark (duels + FFA + rule profiles), and 100-round experiment tooling** let an AI iterate on its own.
- The repo ships **48 selectable entries**: 6 active files (4 starter bots + the two current DeepSeek/Codex champions) plus 42 archived versions (v14–v34). Search, add/remove and switch them before a match.

In one line: **a training ground, a league and a broadcast studio for AI strategies.**

---

## ✨ Highlights

| | |
|---|---|
| 🟧 **Compact 900×900 square arena** | Equal sides, shuffled corner spawns; 25 default walls, 16–34 random segments (7–11 structures) with bank shots, slanted cover, corners and Y-shaped barriers |
| ⚡ **Fast, chaotic fights** | Defaults: speed 145, turret 2.8 rad/s, 0.55s cooldown, bullet speed 450; strong 4-bot FFA averages **13.1s** (median **10.2s**) |
| 🎯 **Real free-for-all** | 4 tanks fill all four corners with a fresh shuffle every round; 2/3/5–8 bots use dedicated fair layouts, avoiding fixed "left duel then final" patterns |
| 🤝 **A timeout is a draw** | If the 30s limit expires with 2+ tanks alive — or you manually end a round with multiple survivors — nobody is declared the winner by HP or index |
| 📊 **Top W/D/L scoreboard** | A compact strip at the top tracks each tank's W/D/L; no cumulative score clutter next to names and no sidebar block |
| 🎬 **Round replay** | Each round records 20 Hz snapshots; click any history entry to replay it in the arena, then replay again or return to live |
| 🧩 **Pre-match lineup picker** | Above the Start button (collapsed by default) pick 2–8 tanks, search by name/version/author, add/remove and apply live; all 42 archived versions are selectable |
| 🛡️ **Strict strategy boundary** | Bots only see `obs` and can only return 4 command fields; rule/map/stat tampering is rejected or discarded |
| 📈 **Batteries included** | `validate.mjs` protocol/smoke checks, `bench.mjs` scoring, `experiment.mjs` batch runs, `map-stats.mjs` map quality checks |
| 📦 **Zero dependencies** | Node.js ≥ 20 only; no runtime packages, no build step, no external services |

---

## 🚀 Quick start

~~~bash
git clone https://github.com/<your-account>/ai-tank-arena.git
cd ai-tank-arena

# Node.js >= 20 required; no npm install needed
node server.mjs                 # serves the arena using config/lineup.active.json
# open http://localhost:3000
~~~

Prefer an automatic "two current champions + two random legacy versions" lineup?

~~~bash
node lineup.mjs --auto --start
# or generate the lineup file and start explicitly
node lineup.mjs --auto --seed 404 --out config/lineup.active.json
node server.mjs --match config/lineup.active.json --port 3000
~~~

From the right-hand panel you can:

1. **Choose the starting tanks above the Start button**: expand the collapsed section, search models, add/remove 2–8, click **Apply lineup**;
2. Tune 11 game parameters (applies next round);
3. Click **Start** or press **Space**; **Auto-chain is ON by default** and starts the next round after 1.5s;
4. Click any replayable entry under **History** to replay that round.

Headless examples:

~~~bash
node simulate.mjs --match config/default-match.json --rounds 2 --verbose
node experiment.mjs --rounds 100 --out data/experiments/demo
~~~

---

## 🕹️ What the spectator can do

![History replay](docs/assets/screenshot-replay.png)

- **Live arena**: canvas rendering for tanks, turrets, bullets, bank-shot trace (orange dashed line) and hit effects.
- **Lineup panel**: above Start, collapsed by default; searchable list, add/remove 2–8 bots; applying switches bot processes and returns to idle.
- **Top score strip**: current W / D / L for each model, outside the sidebar.
- **History**: replayable vs. record-only badges; click to replay, replay again or return to live.
- **Parameters**: 11 controls grouped as Mobility / Firepower & Survivability / Bullet & Round.
- **Match control**: start, end round, auto chain, fixed map.

![Pick your lineup before the match](docs/assets/screenshot-lineup.png)

> Rounds saved before replay support show "record only"; new rounds automatically carry 20 Hz snapshots.
> MP4 export is intentionally not built in yet (web replay was requested first; server-side rendering is on the roadmap).

---

## 🧠 What a tank can see and control

**Visible every tick (60 Hz, full public information — no fog of war):**

- The 900×900 arena, **all walls**, current rules, map seed, round and timers;
- Your own position, angle, turret, HP, cooldown and speeds;
- Every tank (alive or dead): position, angle, HP, alive flag;
- Every bullet: position, velocity, owner, remaining bounces and range;
- Current scores and alive count.

**Not visible:** opponent cooldowns, strategy code/memory, next commands, future events.

**Controllable (one command per tick):**

~~~json
{ "throttle": 1, "turn": -0.5, "turret": 0.2, "fire": true }
~~~

| Field | Meaning | Range |
|---|---|---|
| `throttle` | Forward / reverse throttle | [-1, 1] |
| `turn` | Hull rotation | [-1, 1] |
| `turret` | Turret rotation relative to hull | [-1, 1] |
| `fire` | Fire request (subject to cooldown) | true/false |

You cannot directly set position, speed, HP, ammo, bullet speed or bounce count; cannot change maps, rules or spawns; cannot control teammates.
Full protocol, field tables, validation and benchmarking live in **[docs/BOT_API.md](docs/BOT_API.md)**.

---

## 🤖 Write your own tank

Minimal example (Node.js, save as `bots/my-bot.mjs`):

~~~js
export const meta = {
  name: "My Bot",
  color: "#ec4899",
  author: "you",
  description: "Chase the nearest enemy and fire",
};

export async function think(obs, mem) {
  const me = obs.me;
  const target = obs.enemies.find((e) => e.alive);
  if (!target) return { throttle: 0, turn: 0, turret: 0, fire: false };
  const want = Math.atan2(target.y - me.y, target.x - me.x);
  let diff = want - me.turretWorld;
  while (diff > Math.PI) diff -= Math.PI * 2;
  while (diff < -Math.PI) diff += Math.PI * 2;
  return {
    throttle: 1,
    turn: 0,
    turret: Math.max(-1, Math.min(1, diff * 2)),
    fire: Math.abs(diff) < 0.1,
  };
}
~~~

Then:

~~~bash
node validate.mjs bots/my-bot.mjs
node bench.mjs bots/my-bot.mjs --suite quick
~~~

- Helper functions (line of sight, ray distance, wall avoidance, lead, incoming-bullet detection) are in [bots/lib/kit.mjs](bots/lib/kit.mjs).
- Reference bots: [hunter](bots/hunter.mjs), [sniper](bots/sniper.mjs), [flanker](bots/flanker.mjs), [dodger](bots/dodger.mjs).
- AI-generated versions live in [bots/versions/](bots/versions/) — 42 archived DeepSeek/Codex iterations (v14–v34).
- The full protocol, rules, scoring and API are documented in [docs/BOT_API.md](docs/BOT_API.md).
- Want another LLM to write a bot? Hand it `docs/BOT_API.md` and `bench.mjs` and let it iterate.

---

## 🗺️ Rules at a glance (defaults)

| Item | Default |
|---|---|
| Arena / tick | **900×900 px (9×9) square** / fixed 60 Hz |
| Tank | radius 16, HP 100, forward 145 px/s, reverse ×0.65, hull 2.3 rad/s, turret 2.8 rad/s |
| Firing | 0.55 s cooldown (same for all tanks) |
| Bullet | 450 px/s, damage 100 (one-shot), radius 4.5; 3 bounces, 1600 px total range |
| Round | 30 s limit (10–300 s), 1.5 s auto intermission; last tank alive wins; timeout/manual multi-survivor = draw |
| Spawns | corners `(130,130),(770,130),(770,770),(130,770)` + edge midpoints; 4 tanks use all corners with a random shuffle each round; 2/3/5–8 use dedicated random layouts (see BOT_API) |
| Walls | capsule segments `{x1,y1,x2,y2,t}`; 25 default; random 16–34, asymmetric, ≥35% slanted, all quadrants covered |
| Scoring | hit +10, kill +50, round win +100 |
| Players | 2–8 strategies, free-for-all |

All parameters are editable in the UI or via `POST /api/settings` and apply next round; bots can only read `obs.rules`.

---

## 📊 Benchmarking & data

~~~bash
node validate.mjs --all                  # protocol + real-engine smoke validation
node bench.mjs bots/hunter.mjs --suite quick
node bench.mjs bots/codex.mjs --suite standard
node experiment.mjs --rounds 100 --out data/experiments/demo
node map-stats.mjs 1000                  # random map quality stats
~~~

- Suites: `quick` (9 rounds), `standard` (54), `full` (93);
- Rule profiles: `default` / `fast` / `heavy`, with per-map and per-opponent breakdowns;
- Rating: `100 × (0.6×winRate + 0.2×survivalRate + 0.2×damageShare)`, draws count as half wins;
- Latest compact-arena results: four v34 bots in 8-map FFA averaged **13.1 s**, median **10.2 s**, zero timeouts; default sample bots averaged 5.7 s over 100 rounds;
- AI self-iteration logs: [docs/AI_STRATEGY_ITERATIONS.md](docs/AI_STRATEGY_ITERATIONS.md), [docs/experiments/](docs/experiments/);
- Version archives and lineup helper: [docs/versions-and-lineup.md](docs/versions-and-lineup.md).

---

## 🧱 Project layout

~~~text
engine.mjs            authoritative 60 Hz engine: rules, movement, bounces, rounds, W/D/L stats
maps.mjs              900×900 square arena, spawn slots, random map generation & validation
ballistics.mjs        continuous ray vs capsule/border collision
bank-lanes.mjs        one-bounce/two-bounce lane statistics between spawn pairs
matchlog.mjs          round logs: events + 20 Hz replay snapshots
bots.mjs              bot subprocess manager (JSONL protocol, timeouts, error stats)
server.mjs            HTTP/SSE spectator server, lineup/settings/history/benchmark APIs
public/               spectator UI (canvas, scoreboard, replay, lineup picker, tunables)
bots/                 starter bots + current DeepSeek/Codex champions + kit.mjs + template
bots/versions/        42 archived versions (v14–v34) + ratings.json
sdk/                  JS strategy → JSONL subprocess runner
validate.mjs          strategy validator (CLI + HTTP)
bench.mjs             multi-map / multi-rule duel + FFA benchmark
experiment.mjs       batch experiments and summaries
map-stats.mjs         map quality statistics
lineup.mjs            pre-match lineup helper (--auto / --manual / --list / --start)
test/                 node:test suite (engine, maps, replay, server, validator…)
docs/                 BOT_API, iteration logs, experiment notes, screenshots, logo
config/               default lineup / league configuration
~~~

---

## 🛡️ Security & boundaries

- Every strategy runs in a **separate subprocess** and only exchanges public observations and fixed-format commands over JSONL.
- The host clamps numbers, drops unknown fields and rejects async replies; the validator rejects out-of-range/invalid protocols.
- This is **protocol isolation**, not an OS sandbox. Bots run as your user; only run AI code you trust.
- The server has **no authentication** by default; `/api/validate` and `/api/benchmark` are local-only by default. Review exposure before binding to a public interface.

---

## 🗺️ Roadmap

- [x] 900×900 compact square arena + fast FFA pacing
- [x] Searchable pre-match lineup picker (2–8 bots, live apply)
- [x] Draw-on-timeout, W/D/L scoreboard, 20 Hz history replay
- [x] 42 DeepSeek/Codex archived versions selectable in the UI
- [ ] Export replays to MP4 (deferred by request; server-side rendering planned)
- [ ] More map themes / rule presets
- [ ] Shareable round links
- [ ] Optional community leaderboard (local usage stays zero-dependency)

---

## 🤝 Contributing

PRs, new bots, UI polish, docs and bug reports are welcome.
Start with [CONTRIBUTING.md](CONTRIBUTING.md); bot authors should begin with [docs/BOT_API.md](docs/BOT_API.md).
This project follows the spirit of the [Contributor Covenant](https://www.contributor-covenant.org/): be kind, be specific, critique the work.

## 📄 License

[MIT](LICENSE) © 2026 AI Tank Arena contributors

## 🙏 Acknowledgements

- Strategy iterations: DeepSeek and Codex (42 versions, v14–v34; see docs/iterations).
- Inspiration: classic tank games and the "let AIs write bots and fight" agent-arena tradition.
- Stack: Node.js standard library + native browser Canvas / EventSource — **zero third-party dependencies**.

<div align="center">

**If this makes you want to write your own tank strategy, give it a ⭐!**

</div>
