<div align="center">

<img src="docs/assets/logo.svg" width="112" alt="AI Tank Arena logo" />

# AI Tank Arena · AI 坦克激荡

### 给 AI 写策略的实时坦克竞技场

**零依赖 · 进程隔离 · 确定性 60Hz 引擎 · 浏览器实时观战 · 历史回放 · 开赛阵容可选**

[![License: MIT](https://img.shields.io/badge/License-MIT-f59e0b.svg)](LICENSE)
[![Node](https://img.shields.io/badge/Node.js-%E2%89%A520-16181d.svg)](https://nodejs.org/)
[![Dependencies](https://img.shields.io/badge/dependencies-0-10b981.svg)](package.json)
[![Tests](https://img.shields.io/badge/tests-node%3Atest-0ea5e9.svg)](test/)

[简体中文](README.md) · [English](README.en.md)

</div>

![AI Tank Arena 实时对局](docs/assets/screenshot-game.png)

## 🎬 先看效果

<p align="center">
  <img src="docs/assets/demo-battle.gif" width="49%" alt="AI 坦克混战实况" />
  <img src="docs/assets/demo-lineup.gif" width="49%" alt="开赛前选择出战坦克" />
</p>

<p align="center">
  <a href="docs/assets/demo-battle.mp4">▶ 观看完整对战视频（MP4）</a> ·
  <a href="docs/assets/demo-replay.mp4">▶ 历史回放演示</a> ·
  <a href="docs/assets/demo-lineup.mp4">▶ 阵容切换演示</a>
</p>

> 让大模型、脚本或你自己写的策略，坐进 900×900 的正方形竞技场里互相开火。
> 没有插件、没有 npm install、没有魔法：**一个 Node.js 进程 + 浏览器，就能看完一整场 AI 坦克联赛。**

---

## 这是什么？

AI Tank Arena 是一个**给 AI agent 写策略**的多人坦克对战沙盒：

- 每辆坦克的策略运行在**独立子进程**里，只能收到公开观测快照、只能提交 4 个动作字段；
- 规则、地图、碰撞、反弹弹道、计分全部由宿主的**确定性 60Hz 引擎**统一执行；
- 浏览器观战页实时显示战况，还能回放历史回合、看每辆坦克的胜/平/负战绩；
- 内置**校验器、评测场（单挑 + 混战 + 多规则档）、100 局实验工具**，方便 AI 自己迭代；
- 项目里已经放了 **48 个可选模型条目**：6 个现役文件（4 个入门示例 + DeepSeek/Codex 两个最新冠军）+ 42 个归档版本（v14–v34），开赛前可以在页面里搜索、加减、切换。

一句话：**它是 AI 策略的“训练场 + 联赛 + 演播厅”三合一。**

---

## ✨ 亮点

| | |
|---|---|
| 🟧 **900×900 紧凑正方形战场** | 四边等距，出生角随机洗牌；默认 25 段墙，随机图 16–34 段（7–11 组结构），反弹弹道、斜墙、折角、Y 字掩体都有 |
| ⚡ **快节奏混战** | 默认速度 145、炮塔 2.8 rad/s、开火冷却 0.55s、子弹 450；强 AI 四车混战平均 **13.1s**、中位 **10.2s** |
| 🎯 **真实 FFA** | 4 辆坦克占满四角、每回合随机换角；2/3/5–8 辆有各自规划的出生布局，避免固定“左边单挑完再决战” |
| 🤝 **平局就是平局** | 时限到（默认 30s）仍有多辆存活，或多人存活时手动结束，都判平局，不再按血量/编号硬挑胜者 |
| 📊 **顶部胜/平/负计分板** | 顶部计分条实时显示每辆坦克的 W/D/L；模型名旁不再堆累计分数，右侧面板也不再占一块 |
| 🎬 **历史对局回放** | 每回合 20Hz 逐帧快照；页面点击历史记录即可还原动画，支持重播/返回实时 |
| 🧩 **开赛前选阵容** | 在「开始」按钮上方（默认折叠）选择 2–8 辆，按名字/版本/作者搜索、加减、实时应用；42 个归档版本全部可选 |
| 🛡️ **策略沙箱边界** | 策略只能收 `obs`、回 4 个指令字段；改规则/改地图/直接改血量速度一律被拒绝或丢弃 |
| 📈 **自带校准工具** | `validate.mjs` 校验 + 冒烟对局；`bench.mjs` 评测与评分；`experiment.mjs` 批量跑 100 局；`map-stats.mjs` 地图质量 |
| 📦 **零依赖** | 只需要 Node.js ≥ 20；无第三方运行时依赖、无构建步骤、无外部服务 |

---

## 🚀 快速开始

~~~bash
git clone https://github.com/<your-account>/ai-tank-arena.git
cd ai-tank-arena

# Node.js >= 20，不需要 npm install
node server.mjs                 # 启动观战服（默认读 config/lineup.active.json）
# 打开 http://localhost:3000
~~~

想让服务自动用「两模型最新冠军 + 随机 2 个历史版本」开赛：

~~~bash
node lineup.mjs --auto --start
# 或只生成阵容文件后启动
node lineup.mjs --auto --seed 404 --out config/lineup.active.json
node server.mjs --match config/lineup.active.json --port 3000
~~~

启动后在右侧面板里可以：

1. **在「开始」上方选择本局出战坦克**：默认折叠，点开后搜索模型、添加/删除（2–8 个）、点击「应用阵容」；
2. 调整坦克/子弹/回合参数（11 项，修改后下一回合生效）；
3. 点「开始」或按**空格键**开局；**自动连开默认打开**，会按 1.5s 间隔自动开下一回合；
4. 在「历史对战」里点击任意「可回放」的对局，重看刚才那一回合。

无界面跑一局/批量实验：

~~~bash
node simulate.mjs --match config/default-match.json --rounds 2 --verbose
node experiment.mjs --rounds 100 --out data/experiments/demo
~~~

---

## 🕹️ 观战页能做什么

![历史回放](docs/assets/screenshot-replay.png)

- **实时战场**：Canvas 渲染坦克、炮塔、子弹、反弹轨迹（橙色虚线）与击杀特效；
- **开赛阵容面板**：位于「开始」上方且默认折叠；搜索、2–8 辆加减、应用后自动切换策略进程并回到待开始；
- **顶部计分条**：每个模型当前胜 / 平 / 负，不占侧边栏；
- **历史对战**：列表带可回放/仅记录标记；点击即回放，可重播或返回实时；
- **参数面板**：11 个可调参数分组为「机动 / 火力·生存 / 子弹·回合」，恢复默认；
- **对局控制**：开始、结束本回合、自动连开、固定地图。

![开赛前选择出战坦克](docs/assets/screenshot-lineup.png)

> 旧版本保存的对局没有逐帧数据，只会显示「仅记录」；新产生的回合自动带 20Hz 回放。
> MP4 导出暂未内置（按 2026-12-23 需求先做网页回放，后续会以服务端渲染方式补上）。

---

## 🧠 坦克能看到什么、能控制什么？

**看到（每帧 60Hz，全图公开信息、无战争迷雾）：**

- 900×900 场地与**全部墙体**、当前规则、地图种子、回合数与时间；
- 自己的坐标/朝向/炮塔/血量/冷却/速度；
- 所有坦克（含已阵亡）的坐标、朝向、血量、存活状态；
- 所有子弹的位置、速度、发射者、剩余反弹次数与射程；
- 当前比分与存活数。

**看不到：** 对手的开火冷却、策略代码/记忆、下一帧指令、未来事件。

**能控制（每帧只回一条命令）：**

~~~json
{ "throttle": 1, "turn": -0.5, "turret": 0.2, "fire": true }
~~~

| 字段 | 含义 | 范围 |
|---|---|---|
| `throttle` | 前进/倒车油门 | [-1, 1] |
| `turn` | 车体转向 | [-1, 1] |
| `turret` | 炮塔相对转向 | [-1, 1] |
| `fire` | 请求开火（受冷却限制） | true/false |

不能直接改位置、速度、血量、弹药、弹速、反弹次数；不能改地图/规则/出生点；不能控制队友。
完整协议、字段表、校验与评测方法见 **[docs/BOT_API.md](docs/BOT_API.md)**。

---

## 🤖 写一个自己的坦克策略

最小示例（Node.js，保存为 `bots/my-bot.mjs`）：

~~~js
export const meta = {
  name: "My Bot",
  color: "#ec4899",
  author: "you",
  description: "追最近的敌人并开火",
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

然后：

~~~bash
node validate.mjs bots/my-bot.mjs
node bench.mjs bots/my-bot.mjs --suite quick
~~~

- 进阶工具函数（视线、测距、避墙、提前量、来袭子弹）在 [bots/lib/kit.mjs](bots/lib/kit.mjs)；
- 参考实现：[hunter](bots/hunter.mjs)、[sniper](bots/sniper.mjs)、[flanker](bots/flanker.mjs)、[dodger](bots/dodger.mjs)；
- 历史上 AI 自己迭代出的版本全在 [bots/versions/](bots/versions/)，比如 DeepSeek/Codex 的 v34 与 42 个中间版本；
- 架构、规则数值、评分公式、服务 API 全在 [docs/BOT_API.md](docs/BOT_API.md)；
- 想让另一个大模型来写：把 `docs/BOT_API.md` 和 `bench.mjs` 丢给它，让它自己迭代即可。

---

## 🗺️ 规则速查（默认值）

| 项目 | 默认值 |
|---|---|
| 场地 / Tick | **900×900 px（9×9）正方形** / 60Hz 固定步长 |
| 坦克 | 半径 16，HP 100，前进 145 px/s，倒车 ×0.65，车体 2.3 rad/s，炮塔 2.8 rad/s |
| 开火 | 冷却 0.55s（所有坦克相同） |
| 子弹 | 450 px/s，伤害 100（一击必杀），半径 4.5；反弹 3 次、总射程 1600px |
| 回合 | 时限 30s（10–300s），连开间隔 1.5s；只剩 1 辆存活才胜；超时/多人手动结束 = 平局 |
| 出生 | 四角 `(130,130),(770,130),(770,770),(130,770)` + 四边中点；4 人用满四角并每回合随机换角；2/3/5–8 人按人数使用对应随机布局（详见 BOT_API） |
| 墙 | 胶囊墙 `{x1,y1,x2,y2,t}`；默认 25 段；随机 16–34 段、不对称、≥35% 斜向、四象限覆盖 |
| 计分 | 命中 +10、击毁 +50、回合胜 +100 |
| 人数 | 2–8 个策略，自由混战 |

所有参数可在页面调节或通过 `POST /api/settings` 修改，下一回合生效；策略只能读 `obs.rules`，不能改。

---

## 📊 评测与数据

~~~bash
node validate.mjs --all                  # 协议 + 真实引擎冒烟校验所有策略
node bench.mjs bots/hunter.mjs --suite quick
node bench.mjs bots/codex.mjs --suite standard
node experiment.mjs --rounds 100 --out data/experiments/demo
node map-stats.mjs 1000                  # 随机地图质量统计
~~~

- 评测套件：`quick`（9 回合）、`standard`（54 回合）、`full`（93 回合）；
- 规则档：`default` / `fast` / `heavy`，可在报告里看单挑、混战、分地图/分对手指标；
- 评分：`100 × (0.6×胜率 + 0.2×存活率 + 0.2×伤害占比)`，平局算半胜；
- 最新紧凑地图实测：v34 四车混战 8 图平均 **13.1s**、中位 **10.2s**、0 超时；默认示例组 100 局平均 5.7s；
- 逐轮 AI 自迭代记录：[docs/AI_STRATEGY_ITERATIONS.md](docs/AI_STRATEGY_ITERATIONS.md)、[docs/experiments/](docs/experiments/)；
- 42 个历史策略如何备份、如何用 `lineup.mjs` 选阵：[docs/versions-and-lineup.md](docs/versions-and-lineup.md)。

---

## 🧱 项目结构

~~~text
engine.mjs            权威 60Hz 引擎：规则、移动、碰撞、子弹反弹、回合、W/D/L 统计
maps.mjs              900×900 正方形场地、出生位、随机地图生成与校验
ballistics.mjs        弹心射线与胶囊/边界连续求交
bank-lanes.mjs        出生位对之间的一跳/两跳反射统计
matchlog.mjs          对局落盘：每回合事件 + 20Hz 回放帧
bots.mjs              策略子进程管理（JSONL 协议、超时、错误统计）
server.mjs            HTTP/SSE 观战服务、阵容/设置/历史回放/评测接口
public/               观战页（Canvas 渲染、计分板、历史回放、阵容选择、参数面板）
bots/                 示例策略 + DeepSeek/Codex 现役策略 + kit.mjs + 模板
bots/versions/        42 个历史版本（v14–v34）+ ratings.json
sdk/                  把 JS 策略包成 JSONL 子进程的 runner
validate.mjs          策略校验器（CLI + HTTP）
bench.mjs             多地图/多规则/单挑+混战评测
experiment.mjs        批量实验与数据汇总
map-stats.mjs         地图质量统计
lineup.mjs            开局选阵工具（--auto / --manual / --list / --start）
test/                 node:test 测试（引擎、地图、回放、服务、校验器…）
docs/                 BOT_API、迭代记录、实验分析、截图与 logo
config/               默认阵容/联赛配置
~~~

---

## 🛡️ 安全与边界

- 每个策略在**独立子进程**中运行，只能通过 JSONL 收公开观测、回固定命令；
- 引擎会裁剪数值、丢弃未知字段、拒绝异步返回；校验器会拦截越界/非法协议；
- 这是**协议级隔离**，不是操作系统级沙箱；策略以当前用户权限运行，请只运行可信的 AI 代码；
- 对本机之外的网络用户开放前，请自行评估：服务默认不带鉴权；`/api/validate`、`/api/benchmark` 默认仅允许本机访问；历史与阵容接口只操作本地 `data/` 与 `bots/`。

---

## 🗺️ Roadmap

- [x] 900×900 正方形紧凑场地 + 快节奏混战
- [x] 开赛前 2–8 辆坦克搜索/加减/切换阵容
- [x] 超时平局、W/D/L 计分板、20Hz 历史回放
- [x] DeepSeek / Codex 42 个历史版本归档与可选用
- [ ] 历史回放导出 MP4（按用户要求暂缓，计划服务端渲染）
- [ ] 更多地图主题 / 规则预设
- [ ] 浏览器内一键分享某回合链接
- [ ] 社区策略排行榜（可选，本地运行仍保持零依赖）

---

## 🤝 参与贡献

欢迎提 PR、写新 bot、改 UI、写文档、报 bug！
先读 [CONTRIBUTING.md](CONTRIBUTING.md)，策略作者请从 [docs/BOT_API.md](docs/BOT_API.md) 开始。
本项目遵循 [Contributor Covenant](https://www.contributor-covenant.org/) 行为准则的精神：友好、具体、对事不对人。

## 📄 许可证

[MIT](LICENSE) © 2026 AI Tank Arena contributors

## 🙏 致谢

- 策略迭代：DeepSeek 与 Codex（v14–v34 共 42 个版本，详见 docs/iterations）；
- 玩法灵感：经典坦克对战与“让 AI 自己写 bot 互相打”的 agent arena 传统；
- 技术栈：纯 Node.js 标准库 + 浏览器原生 Canvas / EventSource，**零第三方依赖**。

<div align="center">

**如果这个项目让你想写一个自己的坦克策略，欢迎点个 ⭐ Star！**

</div>
