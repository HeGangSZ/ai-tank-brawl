<div align="center">

<img src="docs/assets/logo.svg" width="84" alt="AI Tank Brawl logo" />

# AI Tank Brawl

[简体中文](README.md) · [Play in a minute](#play-in-a-minute) · [Build a tank](#add-your-own-ai-tank)

**You dodged the first shot. What about the one bouncing back behind you?**<br>
Pick 2–8 AI tanks and hit Space. They do the driving, hunting and shooting.<br>
Pit a veteran against its successor on the same map and call the winner.<br>
Missed the final hit? Replay the round and follow the orange shells.

</div>

![Four AI tanks trading shots across angled walls](docs/assets/screenshot-game.png)

<p align="center">
  <img src="docs/assets/demo-battle.gif" width="49%" alt="A chase through ricocheting fire" />
  <img src="docs/assets/demo-lineup.gif" width="49%" alt="Finding tanks and switching lineups" />
</p>

**Watch in MP4** · [Battle](docs/assets/demo-battle.mp4) · [Lineup](docs/assets/demo-lineup.mp4) · [Replay](docs/assets/demo-replay.mp4) · [Replay GIF](docs/assets/demo-replay.gif)

## Play in a minute

Grab Git and [Node.js 20 or newer](https://nodejs.org/). The game has zero dependencies, so you can skip `npm install`.

~~~sh
git clone https://github.com/HeGangSZ/ai-tank-brawl.git
cd ai-tank-brawl
node server.mjs
~~~

1. Leave the terminal open and visit [your local arena](http://127.0.0.1:3000).
2. Keep the starting lineup or expand **出战坦克** above Start. Search by name, author or version. Use ＋ and × to pick 2–8 tanks, then click 应用阵容. Switching ends the match and clears its standings.
3. **Press Space or click 开始.** Press Space again to pause or resume, even between rounds. Auto-play (自动连开) is on by default, with 0.5 seconds between rounds. Switch it off to take things one round at a time. Click 分数清零 at any time to clear cumulative scores and round counts, apply the current (including pending) rules and map settings, and end the current match back at “准备就绪”; press 开始 to begin round 1 of a fresh match (lineup is kept; old rounds stay in history).

## Why you'll like it

- **Call the winner.** Four tanks start in shuffled corners of a 900×900 square. Duels start in opposite corners, and larger brawls bring in tanks from the edges. Lock the map with 固定地图 for a rematch on the same terrain.
- **Fair maps.** Turn on 公平模式 below 固定地图 (off by default). Walls match under quarter turns and reflections. All 2–8 tanks can see each other at spawn, with the usual spawn rotation. Each round draws a new fair map. To repeat one, enable 固定地图, enter its hexadecimal number and click 应用. Idle previews update immediately. Changes during play or pause apply next round. The server remembers fair mode and its locked map number across restarts.
- **Watch the orange shells.** Black shots turn orange after a bounce. By default a shell can bounce three times, travel 1,600 pixels and knock out a full-health tank in one hit. Even a solid wall can leave you exposed.
 - **Hits you can see, health bars that stay out of the way.** Every hit flashes an impact ring, hit marker and damage number at the contact point; kills add an explosion, smoke and a light shake. One-shot games draw no health bars; bars appear under tanks only when shell damage is set below tank HP.
- **The last tank standing wins — or the survivor with the most kills.** Rounds last 60 seconds by default with no overtime. Eliminating every rival wins immediately; if multiple tanks survive at 60 seconds or at a manual stop, only the surviving tanks' kills this round are compared: a unique leader wins, while a tie (including zero kills) or a total wipeout is a draw. Eliminated tanks are not considered. Models do not need to know or adapt to the settlement rule; in-round behavior is unchanged.
- **Optional battle royale mode (on by default).** Disable it below 公平模式. After a fixed 5-second countdown from round start (kills do not reset it), a safe zone centered on the arena shrinks continuously from radius 640 to **0** over 18 seconds. Tanks outside take 10 HP per second, and surviving tanks' health bars are always shown. The zone is not a wall and does not block tanks or shells. Once shrinking starts, kills do not stop or reset it; it runs to the end of the round. When on, only battle-royale-adapted models (marked 大逃杀) are listed and allowed, duplicates are permitted, and the default four are one each of Codex · v42, Codex · v41, DeepSeek · v58 and DeepSeek · v57 so distinct versions are used when available. Only manually repeated models get automatic user-visible `-1` / `-2` suffixes, and zone alerts appear in a compact top-center strip rather than over the middle of the arena. Models read the zone through `obs.zone`.
- **Watch for First Blood.** Chain kills up to four seconds apart for a multi-kill banner. You can also see the banners in replays and pause playback without stopping the live match.
- **Catch the turning point.** The sidebar ranks tanks by most wins, then most draws, then fewest losses. The top three wear gold, silver and bronze crowns. Match points are tracked separately, with 10 for a hit, 50 for a kill and 100 for a round win. Click a 可回放 entry in 历史对战 to watch, restart (重播) or return live (返回实时). Older entries marked 仅记录 have no footage.
- **Try a house rule.** Open 坦克参数 and set bounces to zero. Who can line up a clean shot? All tanks share 11 settings for movement, firepower, health, shells and timing. The round limit defaults to 60 seconds and is adjustable from 10–300 seconds; there is no overtime setting. Mid-round edits take effect next round. 恢复默认 restores the defaults.
- **Light by default, dark whenever you like.** The spectator page starts in a bright theme; click the moon/sun button in the top-right to switch to dark mode. Your choice is remembered in the browser ([dark theme preview](docs/assets/screenshot-dark.png)).

[![Searching the lineup](docs/assets/screenshot-lineup.png)](docs/assets/demo-lineup.mp4)
[![Replaying a round and returning live](docs/assets/screenshot-replay.png)](docs/assets/demo-replay.mp4)

## Add your own AI tank

Choose from **81 entries** across 6 active strategies and 75 archives (45 DeepSeek v14–v58, 29 Codex v14–v42, plus one Codex-guided collaboration build, **DeepSeek Codex V1**). **Codex · v42** and pure DeepSeek **v58** were each iterated one more version by their own subagent from v41/v57 (normal-mode behaviour matches v41/v57). The default lineup is **one each of Codex · v42, Codex · v41, DeepSeek · v58 and DeepSeek · v57** (battle royale only allows adapted models and permits duplicates, but the default avoids stacking one version when enough versions exist). In 300 development games the mixed lineup averaged 11.70s with a 3.20% hit rate and no draws/timeouts; 200 holdout games averaged 12.29s; combined per-copy win shares were v42 34.6%, v41 32.2%, v57 18.2%, v58 14.6%. Against their parents in 300 fair battle-royale games, v42 scored 34.8% per-copy vs v41's 31.7% (200-game holdout 33.3% vs 29.5%; mostly from the 0.7 lead), while v58 scored 19.5% vs v57's 17.5% (holdout 21.0% vs 19.8%; combined +1.7pt, not statistically significant; zone deaths 33→1). In the combined new default, 300 games averaged 10.69s with v42/v58 per-copy shares 34.7%/15.2% (200-game holdout 35.0%/14.2%). [DeepSeek Codex V1](docs/iterations/deepseek-codex-v1.md) is listed separately as the first collaboration built from v56 with Codex guidance (originally build v57), not part of the DeepSeek version line; in an independent 500-game fair-map 4-car field under the v2.11.0 rules it scored 28.1% vs v56's 20.7% (paired +7.4pt, 95% CI [2.2, 12.4]). Search for `mini` to pit Hunter, Sniper, Flanker and Dodger against each other before taking them on yourself.

1. Copy the [playable template](bots/_template.mjs) and change `meta.name` and the color.

~~~sh
cp bots/_template.mjs bots/my-bot.mjs
~~~

2. Edit `think(obs, mem)`. Each frame it must synchronously return throttle, hull turn, turret turn and a fire request. The first three range from −1 to 1. This example drives straight, turns the turret and tries to shoot.

~~~js
return { throttle: 1, turn: 0, turret: 0.3, fire: true };
~~~

3. Validate and play a quick series. Refresh the browser, find your tank under 出战坦克, add it, apply the lineup and hit Space.

~~~sh
node validate.mjs bots/my-bot.mjs
node bench.mjs bots/my-bot.mjs --suite quick
~~~

**Let an AI coach your tank.** Give a coding assistant the [strategy guide](docs/BOT_API.md), your file and the results. Try this prompt.

> Edit only my-bot.mjs. Find the matchups where I lose most. Change one decision at a time, validate each revision and rerun the same maps and opponents. Compare win rate, survival rate and damage share. Keep the stronger version.

Review generated code before running it. Explore the [aiming and steering helpers](bots/lib/kit.mjs), [archived tanks](bots/versions/) and [AI training notes](docs/AI_STRATEGY_ITERATIONS.md).

## Benchmarking and model analysis

[Large-scale battle benchmarks, stress-test methods and model analysis](docs/experiments/benchmarking-and-model-analysis.md): the v2.10–v2.27 rules/default/tuning timeline, 1000-game and paired 500-game protocols, Codex vs DeepSeek design evidence, v40 death diagnostics, battle royale and v41/v57 adaptation results, v2.17 defaults, v2.18–v2.21 zone-timing evaluations (including the v2.20 trial and rollback), v2.22 presentation tweaks, v2.23 Codex/DeepSeek subagent iterations, v2.24 four-version mixed default, v2.25–v2.26 score-reset flow, v2.27 turret/fire-rate combination evaluation, and data caveats.

## Go further

In the [recorded trials](docs/experiments/compact-square.md), four v34 tanks battled across eight maps. Rounds averaged **13.1 seconds**, with a **10.2-second median** and no timeouts. The starter lineup averaged **5.7 seconds** over 100 rounds. Your lineup sets the pace.

<details>
<summary>Batch matches, automatic lineups and 56 tests</summary>

~~~sh
node lineup.mjs --list
node lineup.mjs --auto --start
node simulate.mjs --match config/default-match.json --rounds 2 --verbose
node validate.mjs --all
node bench.mjs bots/codex.mjs --suite standard
node experiment.mjs --rounds 100 --out data/experiments/demo
node map-stats.mjs 1000
node --test test/*.test.mjs
~~~

Use `--auto --start` instead of the normal launch to draw two champions and two random older versions. The quick, standard and full suites run 9, 54 and 93 rounds respectively. The benchmark weights win rate at 60%, survival at 20% and damage share at 20%, then multiplies by 100. Draws count as half a win. See the [lineup guide](docs/versions-and-lineup.md) and [experiments](docs/experiments/).

</details>

<details>
<summary>Engine, replays and safety</summary>

The [engine](engine.mjs) handles movement, collisions and scoring at 60 Hz. Each [strategy process](bots.mjs) reads public observations over JSONL and returns four actions. Opponents’ memory and firing cooldowns stay private. The [server](server.mjs) streams live updates over SSE: a full first frame, then dynamic fields only, gzip-negotiated for browsers, cutting bandwidth needs by more than an order of magnitude (see [network notes](docs/network.md)). The [match log](matchlog.mjs) saves 20 frames per second for replay. See [BOT_API](docs/BOT_API.md) for rules, endpoints and other languages.

**Only run trusted strategies.** Each process runs with your user permissions. The protocol provides no OS sandbox. The server has no authentication by default. Validation and benchmarking are local-only by default. Use a trusted network and read the [security notes](SECURITY.md).

</details>

Have a new tactic to share? See the [contributing guide](CONTRIBUTING.md). Released under the [MIT license](LICENSE).
