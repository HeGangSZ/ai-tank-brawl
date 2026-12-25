<div align="center">

<img src="docs/assets/logo.svg" width="84" alt="AI 坦克大乱斗标志" />

# AI 坦克大乱斗

[English](README.en.md) · [一分钟开玩](#一分钟开玩) · [造一辆坦克](#怎么加一辆自己的-ai-坦克)

**躲过迎面一炮，能躲过从背后弹回来的那一炮吗？**<br>
挑出 2–8 辆 AI 坦克，按下空格，让它们自己追击、绕墙、开火。<br>
把新老版本放在同一张图上较量，猜猜谁能活到最后。<br>
没看清最后一击？点开回放，沿着橙色弹道找答案。

</div>

![四辆 AI 坦克在斜墙间交火](docs/assets/screenshot-game.png)

<p align="center">
  <img src="docs/assets/demo-battle.gif" width="49%" alt="实战中的反弹与追击" />
  <img src="docs/assets/demo-lineup.gif" width="49%" alt="搜索并切换出战阵容" />
</p>

**看视频（MP4）**　[混战实况](docs/assets/demo-battle.mp4) · [挑选阵容](docs/assets/demo-lineup.mp4) · [精彩回放](docs/assets/demo-replay.mp4) · [回放动图](docs/assets/demo-replay.gif)

## 一分钟开玩

准备好 Git 和 [Node.js 20 或更高版本](https://nodejs.org/)。游戏零依赖，下载后直接启动，不用跑 `npm install`。

~~~sh
git clone https://github.com/HeGangSZ/ai-tank-brawl.git
cd ai-tank-brawl
node server.mjs
~~~

1. 保持终端开着，用浏览器打开 [本机战场](http://127.0.0.1:3000)。
2. 直接用默认阵容，或展开「开始」上方的**出战坦克**。搜名字、作者或版本，用 ＋ 和 × 选好 2–8 辆，点「应用阵容」。换阵会结束当前对局并清零战绩。
3. **按空格或点「开始」**。再按一次空格暂停，再按一次继续，连开倒计时也能暂停。自动连开默认开启，回合之间休息 0.5 秒。想一局一局看，关掉它就行。

## 亮点与玩法

- **先猜赢家。** 900×900 的正方形战场上，四车局每轮随机分配四角。两车从对角出发，五到八车还会从边线加入。打开「固定地图」就能在相同的墙阵里再战。
- **公平模式。** 在「固定地图」下方打开「公平模式」（默认关闭）。墙阵旋转 90° 或镜像后完全重合，2–8 辆车开局两两可见，出生轮换不变。每回合随机换公平图，也可以打开「固定地图」，输入十六进制地图号并点「应用」复现。待开始时立即预览，局中或暂停时修改从下一回合生效。服务重启会保留公平开关和锁定的公平地图号。
- **留心橙色子弹。** 黑弹直射，撞墙反弹后变橙，默认最多反弹 3 次、飞行 1600 像素。一发就能击毁满血坦克，墙后也未必安全。
 - **命中看得见，血条不打扰。** 每发命中都会在撞击点亮出冲击环、命中标记和伤害数字；击毁还有爆炸、烟雾和轻微震屏。默认一击必杀不画血条，只有把子弹伤害调得低于坦克血量时，坦克脚下才显示血条。
- **最后存活的一辆获胜；到点按击杀数。** 默认回合时限 1 分钟（60 秒），不加时。击杀到只剩最后 1 辆直接获胜；到 60 秒仍有多辆存活，或手动结束时仍有多辆，只比较**仍存活坦克本回合的击杀数**：唯一最高者获胜，并列（含都是 0 击杀）或全灭为平局。已阵亡坦克不参与比较。模型不需要知道或适应这条结算规则，对局中的行为不变。
- **可选大逃杀模式（默认开启）。** 在「公平模式」下方可关闭。开启后回合开始 5 秒（固定倒计时）后，以场地中心为圆心开始安全区收缩：半径从 640 在 18 秒内持续收到 **0**（安全区完全消失）；圈外坦克每秒掉 10 点血，并始终显示存活坦克血量。安全区不是墙，不挡车也不挡子弹；缩圈期间发生击杀也不会停止或重置，本轮会继续缩到底。开启时只显示和允许已适配大逃杀模式的模型（模型上有「大逃杀」标记），同一模型可重复选择；默认四车为两辆 Codex · v41 + 两辆 DeepSeek · v57。重复上场时，用户可见的坦克名会自动加 `-1` / `-2` 后缀（如 `Codex · v41-1`、`Codex · v41-2`），便于区分；安全区「收缩/消失」提示显示在画面顶部居中，不挡中央战区。模型通过 `obs.zone` 读取安全区状态。
- **看首杀，追连杀。** 首杀会在战场边缘亮出 FIRST BLOOD。同一辆车在 4 秒内再击毁对手就能拿到双杀，每次击杀都能续上 4 秒。回放也能看到横幅，暂停回放不影响实时对局。
- **看战绩，找转折。** 侧栏按胜场排名，前三名戴金、银、铜冠。同胜场先看谁平局多，再看谁负场少。比赛另计积分，命中 +10、击毁 +50、回合获胜 +100。点「历史对战」里的「可回放」记录，可以重播或返回实时。旧局若标为「仅记录」，就没有录像。
- **换个玩法。** 展开「坦克参数」，把反弹次数调到 0，看看谁最会找直射角度。机动、火力与生存、子弹与回合共 11 项设置，所有车共用，对局中调整下一回合生效，可随时「恢复默认」。「回合时限」默认 60 秒，可调 10～300 秒；没有加时设置。
- **明亮默认，暗黑随时切。** 观战页默认是明亮主题；点右上角的月亮/太阳按钮就能切换到暗黑模式，选择会记在浏览器里，下次打开保持不变（[暗黑主题预览](docs/assets/screenshot-dark.png)）。

[![出战坦克搜索与选择](docs/assets/screenshot-lineup.png)](docs/assets/demo-lineup.mp4)
[![历史对战、重播与返回实时](docs/assets/screenshot-replay.png)](docs/assets/demo-replay.mp4)

## 怎么加一辆自己的 AI 坦克

现有 **79 个可选条目**，包括 6 个现役和 73 个归档版本（DeepSeek v14–v57 共 44 个、Codex v14–v41 共 28 个，另有 1 个 Codex 指导协作版 **DeepSeek Codex V1**）。**Codex · v41** 与纯 DeepSeek [**v57**](docs/iterations/deepseek-round4.md) 分别基于 v40/v56 增加了可选大逃杀模式适配（普通模式关闭时行为与前作逐局一致）；当前默认阵容为 **两辆 Codex · v41 + 两辆 DeepSeek · v57**（大逃杀开启时只允许已适配模型，同一模型可重复选择）。v41 在大逃杀公平图 4 车 300 局中胜率 48.3%（v40 43.7%），v57 由 11.7% 升至 17.7%（独立留出 7.8%→12.5%）。[DeepSeek Codex V1](docs/iterations/deepseek-codex-v1.md) 是基于 v56 接受 Codex 指导产生的首个协作版（原构建号 v57），单独列出、不计入 DeepSeek 版本线；它在 v2.11.0 新规则公平图 4 车强场独立 500 局中得分率 28.1% vs v56 20.7%（配对差 +7.4pt，95%CI [2.2,12.4]）。可以先搜 `mini`，让猎手、狙击、包抄、游走打一场，再带自己的坦克来挑战。

1. 复制[可直接出战的模板](bots/_template.mjs)，改掉 `meta.name` 和颜色。

~~~sh
cp bots/_template.mjs bots/my-bot.mjs
~~~

2. 修改 `think(obs, mem)`，每帧同步返回油门、车体转向、炮塔转向和开火请求。前三项取 −1 到 1，例如下面这条指令会让坦克直行、转动炮塔并尝试开火。

~~~js
return { throttle: 1, turn: 0, turret: 0.3, fire: true };
~~~

3. 校验后跑一轮快速对战。刷新网页，在「出战坦克」里搜新名字，添加、应用，按空格开战。

~~~sh
node validate.mjs bots/my-bot.mjs
node bench.mjs bots/my-bot.mjs --suite quick
~~~

**让大模型当教练。** 把[策略指南](docs/BOT_API.md)、自己的文件和评测结果交给它，试试这句提示词：

> 只改 my-bot.mjs。找出最容易输的对局，每轮只改一个决策，用相同的地图和对手重新校验、评测。报告胜率、存活率和伤害占比，保留表现更好的版本。

先审查生成的代码再运行。还可以翻看[瞄准与避墙工具](bots/lib/kit.mjs)、[往届策略](bots/versions/)和 [AI 迭代记录](docs/AI_STRATEGY_ITERATIONS.md)。

## 评测、压测与模型分析

[大规模对战评测、压测方法与模型分析](docs/experiments/benchmarking-and-model-analysis.md)：记录 v2.10–v2.21 的规则/默认档演化、8 模型与固定四车 1000 局、配对 500 局和 300 局压测方法、v2.13→v2.14 调参、Codex 与 DeepSeek 设计对比、阵亡诊断、可选大逃杀模式与 v41/v57 适配数据、v2.17 默认策略、v2.18 缩圈计时对照、v2.19 终圈半径 0、v2.20 试调与回退、v2.21 的 5 秒延迟微调对照和口径说明。

## 进阶玩法

[实测记录](docs/experiments/compact-square.md)里，v34 四车混战跑了 8 张图，平均 **13.1 秒**，中位数 **10.2 秒**，没有超时。默认示例组跑了 100 局，平均 **5.7 秒**。换阵容后节奏也会变。

<details>
<summary>批量对战、自动选阵与 56 项测试</summary>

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

`--auto --start` 可代替普通启动，选两名冠军和两个随机旧版本。评测套件 quick / standard / full 分别打 9 / 54 / 93 回合。评测分按胜率 60%、存活率 20%、伤害占比 20% 加权后乘 100，平局按半胜计。详见[选阵说明](docs/versions-and-lineup.md)与[实验记录](docs/experiments/)。

</details>

<details>
<summary>引擎、回放与安全边界</summary>

[引擎](engine.mjs)以 60Hz 统一处理移动、碰撞与计分。[策略进程](bots.mjs)通过 JSONL 读取公开战况，只能提交四个动作，看不到对手的记忆和开火冷却。[服务](server.mjs)通过 SSE 推送实时画面：首帧全量，之后只传动态字段并对浏览器启用 gzip，带宽需求约降到原来的几十分之一。[对局日志](matchlog.mjs)每秒保存 20 帧供网页回放。规则、接口和其他语言的接入方式见 [BOT_API](docs/BOT_API.md)。
[引擎](engine.mjs)以 60Hz 统一处理移动、碰撞与计分。[策略进程](bots.mjs)通过 JSONL 读取公开战况，只能提交四个动作，看不到对手的记忆和开火冷却。[服务](server.mjs)通过 SSE 推送实时画面：首帧全量，之后只传动态字段并对浏览器启用 gzip，带宽需求约降到原来的几十分之一（[弱网与带宽实测](docs/network.md)）。[对局日志](matchlog.mjs)每秒保存 20 帧供网页回放。规则、接口和其他语言的接入方式见 [BOT_API](docs/BOT_API.md)。

**只运行可信策略。** 子进程使用当前用户权限，协议限制无法提供操作系统级沙箱。服务默认无鉴权，校验与评测接口默认仅本机可用。请在可信网络中使用，详见[安全说明](SECURITY.md)。

</details>

欢迎带着新战术和精彩对局来[参与贡献](CONTRIBUTING.md)。本游戏采用 [MIT 许可证](LICENSE)。
