# Changelog · AI Tank Brawl

## 2.27.0 — 2026-12-26

- Default firing interval (`fireCooldown`) changed from 0.25s to 0.35s;
  movement speed (200 px/s), turret speed (4.4 rad/s), bullet speed and all
  other defaults unchanged. 300-game fair-map battle-royale benchmark with
  the four-version default lineup: average 11.70s → 14.03s, off-front hits
  25.4% → 30.7%, rear hits 13.8% → 19.5%, average movement 1081px → 1268px,
  draws 0 → 4, timeouts 0; per-copy win shares v42 28.0% / v41 27.3% /
  v58 20.3% / v57 23.0% (baseline 36.3% / 31.0% / 13.0% / 19.7%).
- Tested turret-only slowdowns (3.6/3.0/2.4 rad/s) and turret+cooldown
  combinations; they did not improve flanking or model ordering, so only
  the firing interval was adopted. Updated tests, BOT_API defaults/docs and
  the benchmark analysis record.

## 2.26.0 — 2026-12-25

- Fixed 分数清零 semantics per user correction: it now clears all scores and
  **ends the current match** instead of immediately starting round 1. It
  applies the current (including pending) rules, battle-royale/fair-mode
  and fixed/random map settings, rebuilds a fresh engine and fresh strategy
  processes (so per-round model memory cannot leak into the new match),
  closes the old match log as `reason:"reset"`, and leaves the server in
  `idle` (准备就绪) with round 0 and zeroed stats. Pressing 开始 then starts
  round 1 of the new match. Button tooltip/confirm and API docs updated;
  server tests cover applied rules/map, idle state, zero stats and next
  start.

## 2.25.0 — 2026-12-25

- Added a `分数清零` button under the start/end controls and a matching
  `POST /api/control {"action":"reset"}` action. Clicking it asks for
  confirmation, zeroes all cumulative stats (score, kills, hits, damage,
  wins/draws/losses, round count), closes the current match log as
  `reason:"reset"`, and immediately starts a fresh round 1 on the same map
  and with the same lineup/rules/settings. Old match logs remain in history.
- The button is disabled during replay and lineup switching; server tests
  cover the reset response, zeroed stats, round 1 restart, preserved map
  and settings, and history log chaining.

## 2.24.0 — 2026-12-25

- Default lineup now uses four distinct battle-royale-adapted versions instead
  of duplicated champions: Codex · v42, Codex · v41, DeepSeek · v58 and
  DeepSeek · v57, one each. Duplicates remain allowed for manual selection
  or when not enough versions exist, and still get automatic `-1`/`-2`
  suffixes; the default four no longer need suffixes.
- 300-game dev + 200-game holdout fair-map check of the mixed default:
  dev average 11.70s, median 10.93s, P90 20.29s, hit 3.20%, 0 draws, 0
  timeouts; holdout average 12.29s, P90 20.61s, 2 all-dead draws, 0 timeouts.
  Dev per-copy win shares: v42 36.3%, v41 31.0%, v57 19.7%, v58 13.0%;
  holdout: v42 32.0%, v41 34.0%, v57 16.0%, v58 17.0% (combined 500
  games: v42 34.6%, v41 32.2%, v57 18.2%, v58 14.6%). More version
  variety and no timeouts than the duplicated default, with slightly
  longer rounds (duplicated default averaged 10.69s).
- Config, server tests and docs updated.

## 2.23.0 — 2026-12-25

- Codex and DeepSeek subagents each iterated one new battle-royale version:
  `bots/versions/codex-v42.mjs` (from v41: desperate low-HP/final-zone
  all-in logic + battle-royale firing lead 0.7) and
  `bots/versions/deepseek-v58.mjs` (from v57: low-HP/zone/clock desperate
  all-in state machine + clearance-based zone navigation).
- Independent default-lineup checks (same seeds, fair map, 0 errors):
  Codex v42 34.8% vs v41 31.7% per-copy over 300 games and 33.3% vs 29.5%
  on the 200-game holdout; DeepSeek v58 19.5% vs v57 17.5% and 21.0% vs
  19.8% (combined 500 games +1.7pt, not statistically significant; zone
  deaths 33→1). Both keep earlier normal-mode behaviour (v42 100-game
  normal identical; v58 normal frame-equivalent across 8 seeds).
- Promoted both to champions in ratings.json and changed the default
  lineup to two Codex · v42 + two DeepSeek · v58. Combined 300-game dev
  run: average 10.69s, P90 18.45s, 1 all-dead draw, hit 3.63%, per-copy
  Codex v42 34.7% / DeepSeek v58 15.2%; 200-game holdout 35.0% / 14.2%.
  Caveat: v42's gain mainly comes from the 0.7 firing lead (the desperate
  rule rarely triggers in default play), and v58's small gain does not
  clearly persist against the stronger v42 opponent; v42 is now clearly
  ahead. Tests/docs updated for four adapted models and 81 entries.

## 2.22.0 — 2026-12-25

- Duplicate model instances now get automatic user-visible numbered names
  (`-1`, `-2`, ...) across arena labels, standings, lineup selection, history and
  replays; the default four become `Codex · v41-1`, `Codex · v41-2`,
  `DeepSeek · v57-1`, `DeepSeek · v57-2`. Single instances keep their name.
- Zone alerts (`安全区收缩` / `最终安全区` / `安全区消失`) moved from the
  center of the arena to a compact pill at top-center so they no longer
  cover active fights; the `ROUND N` banner remains centered.
- UI/docs/tests updated.

## 2.21.0 — 2026-12-25

- Rolled back the v2.20.0 immediate-shrink / ramping-damage experiment and
  micro-adjusted the v2.19.0 rules instead: shrink now starts after a 5s
  countdown (was 10s) and takes 18s to shrink from radius 640 to 0 (was
  11.13s). Zone damage stays constant 10 HP/s; final radius 0, intermission
  0.5s and default lineup are unchanged.
- 300-game benchmark: average 12.70s, median 11.46s, P90 23.58s, max 28.02s;
  0 timeouts, 5 all-dead draws; 32 rounds reach final radius, 33 zone kills;
  hit rate 2.82%. Win shares per copy: Codex v41 31.7% / DeepSeek v57
  17.5%, versus 35.3% / 13.7% in v2.19 and 25.3% / 24.2% in v2.20.
- v2.20.0 tag remains for history; UI hints, docs, BOT_API and tests updated.

## 2.20.0 — 2026-12-25 (superseded by 2.21.0)

- Experiment: shrink starts immediately over 30s with zone damage ramping
  10→30 HP/s. 300-game benchmark: average 10.76s, P90 20.73s, 3 all-dead
  draws, hit rate 3.42%, but model win shares collapsed toward parity.
- Reverted in 2.21.0 after confirming the loss of win-rate separation.

## 2.19.0 — 2026-12-25

- Battle royale zone no longer stops at radius 180. The default final radius
  is now 0 and shrink time 11.13s, preserving the same shrink rate: about 8s
  to reach 180, then continuing to 0 by about 11.13s after shrink starts
  (21.13s after round start). At radius 0 only the exact center is safe; all
  other surviving tanks take 10 HP/s, so the last tank still alive wins under
  the unchanged elimination rule; simultaneous all-dead remains a draw.
- 300-game default-lineup check: average 13.91s, median 13.09s, P90 23.64s,
  max 28.02s, no round ≥30s, no timeouts; 42 rounds reached radius 0, 27 zone
  kills; 6 all-dead draws. Codex v41 35.3% per-copy win share, DeepSeek v57
  13.7% (two copies each).
- UI now shows “安全区已消失” at radius 0; tests and BOT_API/README updated.

## 2.18.0 — 2026-12-25

- Battle royale now starts shrinking on a fixed 10-second countdown from
  round start instead of waiting for 10 seconds without a kill; kills no
  longer reset or postpone it. Shrink time (8s), radii (640→180) and zone
  damage (10 HP/s) are unchanged. `obs.zone` drops the obsolete `noKillTime`
  field; `timeToShrink` is now the fixed countdown remaining.
- 300-game evaluation of the new default lineup: fixed countdown (215/300
  rounds shrink) averaged 14.14s / P90 23.56s with 2 rounds ≥30s, compared
  with 15.09s / 26.41s / 16 under the old trigger, while keeping Codex v41
  ahead of DeepSeek v57. Remaining draws are all four-tank simultaneous
  wipeouts before/independently of zone timing, not timeouts.
- Updated engine tests, BOT_API, README, UI hint and the benchmark analysis
  record. Default lineup and model files are unchanged.
- Default auto-continue intermission shortened from 1.5s to 0.5s (still
  adjustable 0.5–10s); docs and server test expectations updated.

## 2.17.0 — 2026-12-25

- Turned battle royale on by default in the spectator service (still an
  optional toggle). Zone damage is now 10 HP/s (was 20), and health bars are
  always shown while the mode is on, including under one-shot damage.
- Models now declare `meta.battleRoyale: true` when adapted. Codex · v41 and
  DeepSeek · v57 carry the marker. With battle royale on, the lineup API/UI
  only lists and accepts marked models, shows a 大逃杀 badge, and rejects
  enabling the mode while an unmarked model is in the active lineup. With it
  off, every model remains selectable. Duplicate models are now allowed in a
  lineup; the default four are two Codex · v41 and two DeepSeek · v57, and the
  default BR-on lineup therefore contains only aware models.
- Updated tests (lineup restrictions/marks/duplicates, health bars, default
  mode and DPS) and BOT_API/README documentation.

## 2.16.0 — 2026-12-25

- Added battle-royale-adapted model versions: **DeepSeek · v57** (pure
  DeepSeek, based on v56, developed in isolation from Codex/V1 source) and
  **Codex · v41** (based on v40). Both read `obs.zone`, pre-position ahead of
  shrinking, keep evasive paths inside the safe area and leave normal mode
  identical game-for-game to their parent versions. With battle royale on,
  DeepSeek v57 improved its 4-car fair-map win share from 11.7% to 17.7% in
  the 300-game dev set and from 7.8% to 12.5% in the 400-game holdout; Codex
  v41 rose from 43.7% to 48.3% (300 games; combined 400 games +3.8pt, McNemar
  z≈2.10), with zero zone deaths and lower out-of-zone time. All runs had zero
  protocol errors; validation latency <3ms.
- Promoted the new versions: default lineup is now Codex v41, Codex v39,
  DeepSeek v57, DeepSeek Codex V1; ratings champions updated; README model
  count 77→79. Existing v56/v40 remain archived. Added replay-frame zone
  regression test.

## 2.15.0 — 2026-12-25

- Added an optional **battle royale mode** (大逃杀模式, off by default). After
  10 seconds without a kill, a safe zone centered at (450,450) shrinks linearly
  from radius 640 to 180 over 8 seconds; surviving tanks outside take 20 HP/s.
  The zone is not a wall: movement and shells pass through, only HP is affected.
  Kills reset the no-kill timer before shrinking starts; once shrinking starts it
  runs to the end of the round. Zone kills have `shooterId:null`/`cause:"zone"`
  and do not count as player kills or kill streaks. At most one survivor, timeout
  kill-leader settlement and scoring are unchanged.
- Engine exposes live `zone` state in every observation, snapshot and health
  response (`obs.zone`: enabled, x, y, radius, phase, noKillTime, timeToShrink,
  shrinkRemaining, damagePerSecond, initial/final radius); snapshots, SSE, match
  logs and replay frames record the zone so history replays render it. Added the
  sidebar toggle, API setting (`battleRoyale`), safe-zone overlay/status and
  tests. Default rules and model lineup are unchanged when the mode is off.
- Version/tests update. Existing models can read `obs.zone` but need iteration
  to learn to enter the zone and contest the endgame; the mode stays optional.

## 2.14.0 — 2026-12-25

- Replaced the 2.13 max-fire/max-shell "fast-cadence" defaults with a
  balanced middle tier: tank speed 190→200, turnSpeed 3.2→3.3, fireCooldown
  0.15→0.25s, bulletSpeed 900→850; turretSpeed stays 4.4. Time limit stays
  60s with no overtime and kill-leader settlement.
- Why: 2.13 compressed every default-four model into a bullet-spam band
  (win-rate SD 6.1pt in 400 games, pure DeepSeek v56 jumping 8.5→17.0% and
  rounds averaging 9.7s with 9.19 shots/s). The 2.14 tier keeps the
  anti-drag gain without maxing either dial: shots/s 5.84 (2.12) → 6.31
  (2.14) → 9.19 (2.13); average round 39.1s → 21.4s → 9.7s.
- 400 paired default-four games (seeds 1700001–1700075 × 4 rotations plus
  held-out 1800001–1800025 × 4) vs 2.12: hit rate 1.19%→2.16%, hits per
  round 2.71→2.91, average longest no-hit gap 27.8s→16.0s, rounds with a
  ≥30s no-hit gap 45.3%→16.5%, elimination endings 72.8%→92.3%, timeouts
  27.3%→7.8%, draws 7.5%→1.5%.
- Strategy preservation in the same 400 games: finish order stays Codex v40
  > Codex v39 > DeepSeek Codex V1 > DeepSeek v56 in both 2.12 and 2.14.
  Win rates 2.12 vs 2.14: v40 36.0→45.5%, v39 31.5→31.8%, V1 16.5→13.0%,
  v56 8.5→8.3%; win-rate SD 11.1→14.9pt (2.13: 6.1pt), top-two share
  67.5→77.3% (2.13: 61.3%). V1 stays ahead of pure v56, so the 2.13 bullet
  lottery effect is not reintroduced. K/D 2.12 vs 2.14: v40 1.56→1.86,
  v39 1.37→1.07, V1 0.71→0.66, v56 0.69→0.77.
- Only default tuning plus matching tests/docs/panel fallbacks changed; no
  engine mechanics, bots, maps or lineup changes.

## 2.13.0 — 2026-12-24

- Made the fast-cadence / lower-speed tier the default rules: tank speed
  240→190, turnSpeed 3.6→3.2, fireCooldown 0.35→0.15s, bulletSpeed 720→900;
  turretSpeed stays 4.4, time limit stays 60s with no overtime and kill-leader
  settlement. Movement 240/720 and the old 145/450 tier remain available via
  the rules panel.
- Why: under the 2.12 high-speed default the default four-tank lineup averaged
  219.6 shots but only 2.7 hits (1.23% accuracy), 38.0s rounds, a 27.4s average
  longest no-hit gap, 41% of rounds with a ≥30s no-hit gap, and 27.7% timeouts
  (300 paired games, seeds 1800001–1800075 × 4 seat rotations). Lower target
  speed plus faster shells cuts the target's displacement during flight, and
  the shorter cooldown lets follow-up shots land in the same dodge window.
- Paired 300-game result for the new default: 88.2 shots and 2.97 hits per
  round (3.37% accuracy), 9.7s average round, 6.9s average longest no-hit gap,
  3.7% of rounds with a ≥30s gap, 96.3% decided by elimination, 2.7% timeouts,
  1.3% draws. Held-out 100-game check (seeds 1900001–1900025 × 4): 10.6s rounds,
  3.04% accuracy, 7.5s no-hit gap, 3.0% timeouts, 2.0% draws. No engine
  mechanics, bots, maps or lineup changed; only default tuning plus matching
  tests/docs/panel fallbacks.

## 2.12.0 — 2026-12-24

- Made the high-speed tier the default rules: tank speed 145→240, turnSpeed
  2.3→3.6, turretSpeed 2.8→4.4, fireCooldown 0.55→0.35s, bulletSpeed
  450→720. Time limit stays 60s with no overtime and kill-leader settlement.
  Based on paired 500-game tiers: default avg 50.5s / 14.6% draws, high-speed
  avg 38.0s / 7.4% draws (chosen for spectacle; model-gap tradeoff documented).
- Spectator UI: added persistent kill trajectories for every kill (actual shot
  and bounce points + hit point, shooter colour) and lengthened bounce/kill
  trail linger from 1.15s to 1.7s (fade 0.7s), so viewers can see how a tank
  was killed. Works in live matches; replay trajectory is unchanged.
- Docs and tests updated for new speed defaults; selector unchanged (77
  entries; default Codex v40/v39 + DeepSeek v56 + DeepSeek Codex V1).

## 2.11.4 — 2026-12-24

- Renamed the Codex-guided collaboration entry from DeepSeek Codex V57 to
  **DeepSeek Codex V1** (bots/versions/deepseek-codex-v1.mjs; meta.name
  `DeepSeek Codex V1`), keeping the lineage note "based on v56; original build
  v57" in meta/docs/ratings. Default lineup names updated accordingly (Codex
  v40, Codex v39, DeepSeek v56, DeepSeek Codex V1).

## 2.11.3 — 2026-12-24

- Default lineup is now the four requested entries: Codex v40, Codex v39,
  DeepSeek v56 (pure DeepSeek) and DeepSeek Codex V57 (Codex-guided build).
  Rounds remain unlimited; server lineup test updated accordingly.

## 2.11.2 — 2026-12-24

- Renamed the Codex-guided DeepSeek v57 build to **DeepSeek Codex V57**
  (bots/versions/deepseek-codex-v57.mjs; meta.name `DeepSeek Codex V57`) and
  listed it separately from the pure DeepSeek version line. Pure DeepSeek
  champion, bots/deepseek.mjs and the default lineup revert to v56
  (DeepSeek v56, Codex v40, v34, v28). Selector remains 77 entries: 43 DeepSeek
  (v14–v56), 27 Codex (v14–v40), and one collaboration build.
- Docs: docs/iterations/deepseek-codex-v1.md (the build's validation data is
  unchanged: +7.4pt over v56 in an independent 500-game field; still below
  Codex v40/v39).

## 2.11.1 — 2026-12-24

- Added DeepSeek v57 and made it the DeepSeek champion; default lineup is now
  DeepSeek v57, Codex v40, v34 and v28 (77 selector entries). v57 replaces
  DeepSeek's single-target orbit with all-enemy short-horizon maneuver
  planning, removes multi-enemy parking, and adds arcs/lead blending, a
  distance-scaled firing gate and kill-time target selection.
- In a 500-game fair-map 4-car holdout under the v2.11.0 rules (field: v57,
  v56, Codex v40, v39), v57 scored 27.0% vs v56's 19.8% (paired +7.2pt, 95%
  CI [2.6, 11.8]); an independent 500-game final test on reserved seeds scored
  28.1% vs 20.7% (paired +7.4pt, 95% CI [2.2, 12.4]), with lower deaths per
  game. It has not beaten Codex v40 or v39 yet. Details:
  docs/iterations/deepseek-codex-v1.md.

## 2.11.0 — 2026-12-24

- Default round limit is now 60 seconds; the overtime setting and mechanic are
  removed (11 tunables, no `overtime` rule key).
- Multi-survivor settlement now compares surviving tanks' kills in the current
  round: a unique highest kill count wins; ties (including zero kills) and a
  total wipeout remain draws. Eliminating to the last survivor is unchanged;
  manual round end follows the same kill rule. On-shot models are not retrained
  and their in-round behavior is untouched.
- `roundEnd` now carries `decidedBy` (`elimination` / `kills` / `null`). Old
  replays with recorded overtime fields still render; new games have none.
- Benchmarks guard by round limit only and no longer emit overtime fields.

## 2.10.0 — 2026-12-24

- Added optional fair maps with quarter-turn and mirror symmetry. All 2–8
  tanks have unobstructed sight lines to one another at spawn.
- Fixed maps now accept a hexadecimal map number. The server remembers fair
  mode and its locked seed across restarts. Replays retain the original walls.
- Ordinary map generation, spawn rotation, physics and overtime are unchanged.
- Added DeepSeek v56 as the DeepSeek champion. It scored 57.5% against
  v55 over 200 duels but missed the old 60% gate; in a 43-version
  DeepSeek-only FFA arena (1075 games, 100 appearances per version) it placed
  4th at 37-35-28, tied with the top three and ahead of v55 (8th). Default
  lineup is now DeepSeek v56, Codex v40, v34 and v28; 76 selector entries.

## 2.9.0 — 2026-12-24

- Added Codex v39 and v40. Each cleared a 60% score threshold against its
  predecessor over 160 mirrored duels with draws worth half a point.
- Promoted v40 after additional duels against v37 and a four-tank comparison.
- Added DeepSeek v55 after it scored 63.5% over 200 duels against v54 and
  improved the fixed four-tank benchmark (26.5% vs 17.5%). DeepSeek v56
  candidates peaked at 57.5% and stayed below the 60% gate, so v56 was not
  archived. The default lineup now includes DeepSeek v55 and Codex v40, v34
  and v28. The selector offers 75 entries. Rules and physics are unchanged.

## 2.8.0 — 2026-12-24

- Rounds now continue on the same map for up to 15 extra seconds if multiple
  tanks survive 30 seconds. The last survivor wins. A wipeout or multiple
  survivors at 45 seconds means a draw. Physics and scoring are unchanged.
- Added a twelfth setting for overtime (0–30 seconds in five-second steps).
  Set it to zero to restore the previous time limit.
- Live matches and replays show a warning, countdown and distinct overtime
  draw label. Observations keep `phase="playing"` and `timeLeft=0` in overtime.
  Events and logs record when overtime began and how long it lasted.
- Benchmarks allow the full overtime period. Existing ratings are unchanged.

## 2.7.0 — 2026-12-24

- Low-bandwidth SSE: the first frame is a full snapshot; later frames carry
  only dynamic fields, resend static groups on change, and negotiate gzip.
  Browser stream traffic drops from ~440 KB/s to ~18 KB/s (~304 bytes/frame).
  TCP_NODELAY is on for server sockets; the client also uses a 3-frame playout
  buffer so bursty Wi-Fi/Tailscale delivery still renders smoothly. See
  docs/network.md for measurements.
- Clearer hit feedback: bigger impact rings, a hit marker and floating damage
  number at the contact point; kills add a brief flash to the existing burst.
- Health bars are hidden under one-shot rules and appear automatically when
  shell damage is configured below tank max HP. No setting needed.
- Shell and tank interpolation now share the same pixel lag, so visible
  impacts line up with server collision instead of looking like near misses.

## 2.6.1 — 2026-12-24

- Cache arena artwork and outlined tank names at the current canvas resolution.
  Hit effects, camera shake and kill banners retain their original settings.
- Skip unchanged sidebar updates and stop redrawing paused matches and replays.
  See [performance measurements](docs/performance.md) for results and limitations.

## 2.6.0 — 2026-12-24

- Space and the main button now start, pause and resume live play, including
  the countdown between rounds. Paused time stays out of replay footage.
- First Blood and multi-kill banners appear in the arena during live play and
  replays. Replays have a separate pause control.
- The sidebar ranks tanks by wins, draws and losses, with gold, silver and
  bronze crowns for the top three.

## 2.5.0 — 2026-12-24

- **Light theme is now the default**, with a moon/sun toggle in the top bar to
  switch to the original dark spectator theme. The choice persists per browser
  via localStorage; first visits always start light.
- Full CSS variable palette for both themes; all controls, scoreboard, panels,
  lineup picker, history/replay states and mobile layout keep working in both.
- Refreshed screenshots and demo videos/GIFs in the default light theme.

## 2.4.0 — 2026-12-24

- DeepSeek third iteration: **20 new archived versions v35–v54**, each clearing
  the same fixed 252-round gate; **DeepSeek · v54** becomes DeepSeek champion.
- On a held-out 16-map validation v54 improved over v37 (1v1 win rate
  37.5% → 40.6%, FFA rating 40.6 → 44.9) but still trails **Codex · v38**
  (1v1 59.4%, FFA rating 46.2), which remains the overall champion.
- Selectable models: **72 entries** (6 active + 66 archives). Default lineup:
  DeepSeek · v54 / Codex · v38 / Codex · v34 / Codex · v28.

## 2.3.0 — 2026-12-24

- Renamed the game **AI Tank Brawl / AI 坦克大乱斗** and rewrote both READMEs
  as player-first quick starts with hero screenshots, GIFs and demo videos.
- Combined names and W/D/L records in one top strip. Added a dark spectator
  view, compact replay list and collapsible tuning controls.
- **Codex · v38** is the new Codex champion (v35–v38 archived, 52 selectable
  entries total): less wall-hugging, fewer bounce hits taken, more open-space
  fights, and clearly better results than v34/v28 on the compact arena.

## 2.2.0 — 2026-12-24

### Game
- Compact **900×900 square arena** (was 1400×900) with a denser, fairer
  barrier layout for immediate, intense free-for-all fights.
- Fast default pacing: speed 145, turret 2.8, cooldown 0.55 s, bullet 450,
  30 s round limit. Four v34 bots average **~13 s** per round.
- Randomized corner spawns: 4 tanks use all four corners with a fresh shuffle
  every round; 2/3/5–8 bots follow dedicated fair layouts.
- Timeout and multi-survivor manual endings are **draws** (no more picking a
  winner by HP or index).
- Per-tank **W / D / L** stats and a scoreboard; history replays at 20 Hz.

### UI
- Card-based control panel, two-column grouped tunables, **top W/D/L
  scoreboard**, collapsed lineup picker above the Start button with search
  (2–8 bots, live switch), replay viewer, no noisy timeout warnings.
- **Auto-chain ON by default**; press **Space** to start the next round.

### Tooling & docs
- 42 archived strategy versions (DeepSeek / Codex v14–v34) under
  `bots/versions/`; lineup helper `lineup.mjs`.
- Bilingual README, architecture/API docs, CI workflow, contributing guide.

## 1.0.0 — 2026-12-23

- Initial deterministic 60 Hz engine, process-isolated JSONL bot protocol,
  validator, benchmark/experiment tools, live SSE spectator, maps, bounces,
  four sample bots and first AI league iteration.

## Earlier snapshots

- `v2.1-codex-pacing-1400x900` — Codex pacing + 1400×900 bounce-map pass.
- `v2.2-deepseek-square900-ffa` — compact 900×900 square FFA, draws,
  scoreboard, history replay.
