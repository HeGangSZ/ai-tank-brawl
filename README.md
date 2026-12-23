# AI 坦克激荡（AI Tank Arena）

> 给不同 AI 写策略、同台对战的 2D 坦克框架：**规则只在宿主执行、所有坦克共用同一套当前参数，策略跑在独立子进程里只能提交意图命令；随机不对称地图每回合可换、子弹可撞墙反弹；参数、开始/自动连开、固定地图、手动结束都在观战页右侧面板由人控制；写完用校验程序验一遍就能接入，再用评测环境打完拿数据分析、反复迭代策略。**

![观战页截图](docs/screenshot.png)

**GitLab 仓库（私有）**：<https://gitlab.com/xx20260221/ai-tank-arena>

```bash
git clone git@gitlab.com:xx20260221/ai-tank-arena.git
```

## 特性

- **确定性 60Hz 引擎**：**900×900（9×9）正方形紧凑场地**、胶囊墙（圆头线段）、坦克移动/转向/独立炮塔、子弹反弹、碰撞、血量、回合与计分，全部在 `engine.mjs` 里以固定步长计算。
- **随机不对称地图（紧凑混战版）**：默认每回合随机生成不对称地图——7~11 个结构（斜向长条 / L·V 折角 / 之字折线 / Y 三臂 / 丁字 / 十字星）随机散布，共 16~34 段胶囊墙（实测均 23.5 段），斜向墙占比 ≥35%（提供反弹面），四象限都有墙；墙不压中心、不贴出生位、宽通道全连通（中心净空 ≥64px、生成图出生净空 ≥60px、独立墙间距 ≥56px）。默认图 seed 0 为 25 段不对称紧凑图。可勾选「固定地图」沿用当前图。
- **可调参数（宿主/观战页）**：移动速度、车体转向、炮塔转速、开火间隔、子弹速度、子弹伤害、坦克血量、**反弹次数、子弹射程、回合时限、连开间隔**共 11 项，带「恢复默认」；所有坦克共用，下一回合生效，策略改不了。**默认子弹伤害 100 = 血量 100，一击必杀；反弹 3 次、射程 1600px、时限 30s。**
- **开始 / 自动连开 / 结束本回合**：默认待开始，手动点「开始 / 开始下一回合 / 重新开始」；打开「自动连开」后一轮接一轮（回合间隔 默认 1.5 秒倒计时）；对局中可随时点「结束本回合」按当前血量结算，防止残局卡死拖时间。
- **策略与规则隔离**：每个策略是独立子进程，只收公开观测 `obs`（含当前 `walls`、`rules`、`mapSeed`）、只回 4 个意图字段 `throttle/turn/turret/fire`；宿主校验并裁剪命令，改不了规则，也拿不到对手内部状态。
- **两种接入方式**：JS 策略模块（`bots/*.mjs`）或任意语言 JSONL 子进程（附 Python 示例）。
- **校验程序**：CLI `node validate.mjs` + HTTP `POST /api/validate`：握手、固定命令 schema、**随机地图 + 非默认参数（含反弹/射程/时长）**的真实引擎冒烟对局，通过即可入赛。
- **自测/迭代评测环境**：`node bench.mjs bots/xxx.mjs --suite standard` 或 `POST /api/benchmark`：候选 vs 参考机器人，多地图 × 多规则档（默认/快节奏/重甲）× 1v1/混战，返回综合评分、胜率/存活/伤害占比、逐回合过程分析（开火/命中/反弹/撞墙/受击/死亡时间线/走位/卡墙）与改进提示，让 AI 拿数据一轮轮迭代策略。
- **对局数据自动落盘**：观战服务每回合把完整过程数据写入固定目录 **`data/matches/<matchId>/`**（见下文），给后续优化引擎/地图/策略做数据支撑。
- **实时观战页**：Canvas 渲染坦克/炮塔/子弹（含反弹火花）/胶囊墙/爆炸特效，顶部积分榜与回合/地图编号/倒计时，右侧控制与参数面板。
- **自带 4 个可运行示例策略**，开箱即看；`map-stats.mjs` 可批量统计地图质量与做对照实战。

## 快速开始

需要 Node.js 18+（已在 v24.15.0 实测），零第三方依赖。

```bash
# 默认 4 个示例机器人，待开始
node server.mjs
# 浏览器打开 http://127.0.0.1:3000 ，在右侧面板点「开始」或打开「自动连开」

# 无界面跑 3 回合看积分（默认地图/默认参数）
node simulate.mjs --rounds 3

# 校验所有示例策略（随机图 + 非默认参数）
node validate.mjs --all

# 引擎/地图/校验器/评测测试
node --test test/*.test.mjs

# 地图质量统计（生成约束 + 可选对照实战）
node map-stats.mjs 1000
node map-stats.mjs 50 --duel

# 自动跑 100 局，保存每局地图/事件/统计并输出 summary（供分析/交给 Codex 优化游戏本身）
node experiment.mjs --rounds 100 --out data/experiments/run-100-before
```

服务默认监听 `0.0.0.0:3000`（同局域网可打开观战）；只允许本机访问用 `node server.mjs --host 127.0.0.1`。

## 让别的 AI 接入并迭代（闭环）

1. 把 **[docs/BOT_API.md](docs/BOT_API.md)** 丢给它（接口、字段、规则数值、随机地图/可调参数/反弹规则、校验与评测方式都在里面）。
2. 它把策略写成 `bots/<名字>.mjs`（可复制 `bots/_template.mjs`），先校验协议：
   ```bash
   node validate.mjs bots/<名字>.mjs
   ```
   或服务运行时 `POST /api/validate`（`{"module":"bots/<名字>.mjs"}`）。
3. **对战后拿分析数据迭代**：
   ```bash
   node bench.mjs bots/<名字>.mjs --suite standard --out data/bench/<名字>-v1.json
   node bench.mjs bots/<名字>.mjs --suite standard --details --json   # 看每个回合的过程明细
   ```
   读 `rating`、`overall`、`byOpponent / byRule / byMap`、`insights`、`rounds[].analysis`，改策略后重跑同一套件（同 seed/规则/对手，分数可横向比较）。服务运行时也可 `POST /api/benchmark`（`{"module":"bots/<名字>.mjs","suite":"quick","includeRounds":true}`），`GET /api/benchmark` 可查看套件/规则档/参考机器人。
4. 觉得可以了，把 `{ "module": "./bots/<名字>.mjs" }` 加进 `config/*.json` 的 `bots` 数组（2~8 个），重启服务观战。非 JS 策略按 JSONL 协议写子进程（示例 `bots/example-python.py`），配置写成 `{ "cmd": "python3 bots/example-python.py", ... }`，用 `node validate.mjs --cmd "..."` 校验。

## 观战页控制面板

| 控件 | 行为 |
| --- | --- |
| 开始 / 开始下一回合 / 重新开始 | 手动开局；打满 `rounds` 后「重新开始」清零比分与回合数 |
| 结束本回合 | 对局进行中可点：立即按 当前血量 → 本回合命中数 → 编号 结算（`reason: "manual"`），不会卡在拖时间的残局 |
| 自动连开 | 一轮接一轮；回合间 默认 1.5 秒倒计时自动开下一回合，关掉则等手动点击 |
| 固定地图 | 沿用当前地图不随机换图；取消后下一回合随机 |
| 坦克参数（11 项滑条/数字） | 移动速度、车体转向、炮塔转速、开火间隔、子弹速度、子弹伤害、坦克血量、反弹次数、子弹射程、回合时限、连开间隔；下一回合生效，带“待生效”标记 |
| 恢复默认 | 11 项回到默认（伤害 100 = 血量 100，一击必杀；反弹 3 次、射程 1600px、时限 30s） |
| 地图编号 | 显示当前 `#seed` 与「默认 / 随机 / 固定」标记，便于复现 |

对应 HTTP 接口：`POST /api/control {"action":"start"|"end"}`、`POST /api/settings {"auto":true,"fixedMap":false,"rules":{"speed":220,"bounces":3,"range":1600,"timeLimit":45,"intermission":1.5},"resetRules":false}`；状态 `GET /api/state`、SSE `GET /api/stream`、健康检查 `GET /api/health`。详见 [docs/BOT_API.md](docs/BOT_API.md)。

## 对局数据在哪里（固定目录）

- **实时对战：`data/matches/<matchId>/`** —— 服务每开一场新对局自动建目录（`match-YYYYMMDD-HHmmss-SSS`）：
  - `meta.json`：机器人名单、超时、默认参数与可调参数范围；
  - `round-0001.json`、`round-0002.json`…：**每回合完整过程数据** —— `mapSeed`、`walls`、`rules`、`roundEnd`、按 tick 排序的 `events`（`shot / bounce / wallHit / rangeEnd / hit / kill / …`）、每辆坦克的 `roundStats`（开火、反弹、最终撞墙、命中、伤害、击杀/阵亡、受击与击杀时间线、行驶距离、静止/卡墙秒数、死亡时间）和 `totalStats`；
  - `summary.json`：对局结束/关服时写入累计得分、击杀、伤害与回合文件列表。
  - 详细字段与读取示例见 [data/matches/README.md](data/matches/README.md)。记录默认不提交 git（`.gitignore`），只存在本机磁盘。
- **策略评测报告：`data/bench/`** —— `bench.mjs --out data/bench/<名字>-v1.json` 保存的完整评测 JSON（含每回合 `analysis` 与提示），用于对比不同版本策略；`--history` 会追加摘要到 `bench-history.jsonl`。
- 数据用途：统计疑似卡墙（`stuckSeconds`，`stillSeconds` 含主动停驶）、超时（`roundEnd.reason === "timeout"`）、空枪/打墙/反弹（`shots/bounces/wallHits`）、各策略强弱与地图覆盖，为后续迭代引擎、地图生成和策略提供依据。

## 地图质量与复现

**当前紧凑正方形默认规则**下，4 个 v34 强 AI 混战（8 张图）平均 **13.1 秒**、中位 **10.2 秒**、最长 22.75 秒，0 超时、7 淘汰 + 1 同归于尽平局；默认 4 示例组（较弱、不擅回避）100 局平均 5.71 秒、中位 5.17 秒，全部淘汰、0 超时。观战页用橙色虚线短暂回放反弹命中的完整弹道，圆圈标出反射点。见[紧凑正方形混战实验](docs/experiments/compact-square.md)与[上一版节奏实验](docs/experiments/pacing.md)。

随机图为**不对称**布局：在全场地（避开出生净空/中心净空/互距）随机放 7~11 组结构（长条 / L·V / 之字 / Y / 丁字 / 十字），seed 0 为 25 段紧凑默认图。同版本同 uint32 seed 可复现；跨版本布局会变，复盘请保存 `walls`、规则与策略版本。

- 硬约束：墙段在界内且距边界 ≥64px、互不相接墙间距 ≥64px、接头夹角 ≥70°（不允许尖刺与过深 U 形口袋）；出生点净空 ≥80px、中央净空 ≥70px（不允许墙体聚在中间）；到中心的直线最多穿过一组独立掩体。
- 通行性：10px 网格、28px 净空的主通道必须全连通；出生点到中心路径不超过曼哈顿距离 +200px；18px 净空可行格必须全部连回主通道、窄支路深度 ≤40px；可行格面积占 76%~93%。新生成随机图进一步要求 ≤82.5%，接头处取各墙净空的最小值。这排除封闭孤岛、死胡同与过长绕路，但**不保证任意策略不会自己卡住**（策略仍需避障；观战页可手动「结束本回合」）。
- 反弹与分布：四象限墙长各 ≥150px（不偏一侧）；斜向（15°~75°）墙长 ≥35%，给子弹反弹提供镜面；墙段数 16~34（默认图 25）。
- `validateMap(walls, { generated: true })` 检查通用随机图硬约束；生成器最多重抽 60 次，耗尽后回退 seed 0，`map-stats.mjs` 会报告回退。
- 实测 seed 1~1000 全部通过、零回退，平均 23.5 段墙，可行比例 78.9%~88.0%（均值 83.7%），宽通道全连通、无孤立区。更多见[紧凑正方形混战实验](docs/experiments/compact-square.md)。

```bash
node map-stats.mjs 1000                  # 生成约束统计与耗时
node map-stats.mjs 50 --duel             # 猎手 vs 狙击，对照实战
node map-stats.mjs 1000 /path/to/old-maps.mjs  # 按旧尺寸、出生位及校验器统计，跨尺寸不跑 --duel
```

## 策略迭代（bench 评测环境）

```bash
node bench.mjs bots/hunter.mjs --suite quick --details
node bench.mjs bots/hunter.mjs --suite standard --out data/bench/hunter-v1.json --history
node bench.mjs bots/hunter.mjs --mode duel --maps 7,42 --rules default,heavy --opponents sniper --json
node bench.mjs --all --suite quick --json          # 给 bots/ 下所有正式策略排行
```

- 套件：`quick`（9 回合）、`standard`（54 回合）、`full`（93 回合）；规则档 `default`（一击必杀/反弹 3/射程 1600）、`fast`（高速速射/反弹 4/射程 1500）、`heavy`（慢速/4 发击毁/反弹 1/射程 900/时限 60s）。参考机器人默认 `hunter/sniper/flanker/dodger`。
- 报告：`rating`、`overall`、`byMode/byOpponent/byRule/byMap`、`deathCauses`、`insights`、`protocol`、逐回合 `rounds[].analysis`（开火、命中、反弹、最终撞墙、受击/死亡时间线、走位/卡墙）。服务运行时 `GET /api/benchmark` 看套件信息、`POST /api/benchmark` 直接评测（默认 quick；`includeRounds:true` 返回明细）。
- 先用 `validate.mjs` 检查协议，再用同一套件比较修改前后的分数与弱项；详见 [接入文档第 7.3 节](docs/BOT_API.md#73-策略评测与迭代)。

## 示例策略（`bots/`）

| 文件 | 名称 | 风格 |
| --- | --- | --- |
| `hunter.mjs` | mini · 猎手（橙） | 贴脸追击，优先咬残血，近距离绕圈扫射 |
| `sniper.mjs` | mini · 狙击（紫） | 保持距离打提前量，被贴脸就后撤 |
| `flanker.mjs` | mini · 包抄（蓝） | 斜向切入绕目标转圈，撞墙换向 |
| `dodger.mjs` | mini · 游走（绿） | 保命优先，扫描来袭子弹横向闪避，再找机会开火 |
| `example-python.py` | Python · 示例（粉） | 最小 JSONL 协议示例 |
| `_template.mjs` | — | 给新策略的模板（`--all` 会跳过 `_` 开头文件） |

公共辅助库：`bots/lib/kit.mjs`（角度/距离、胶囊墙视线、射线测距、避墙、打提前量、来袭子弹检测）。

## AI 自迭代策略与联赛（DeepSeek / Codex）

**第二轮（当时是 1400×900 矩形地图）**：Codex 先把游戏本身优化到默认回合 **14.46s**（墙 33 段、坦克 95 / 炮塔 1.4 / 子弹 160 / 冷却 1s、反弹 3 次 / 射程 1600），再让两模型拿历史数据 + 每轮 10~20 局混合非默认参数数据各自再迭代 **20 轮**（v15→v34），坦克名 = 模型名 + 迭代版本，全部版本已归档到 `bots/versions/`：

> **第三轮（当前默认，2026-12-23 深夜）**：Codex 额度耗尽后按用户授权由 DeepSeek 直接把游戏本身改成 **900×900 正方形紧凑混战图**（出生位随机换角、回合约 13s、超时平局）、加**胜/平/负计分板**和**历史对战网页回放**；之前的 1400×900 版本已打 tag `v2.1-codex-pacing-1400x900`（commit `920c562`）可回退。见 [紧凑正方形混战实验](docs/experiments/compact-square.md)。

| 模型 | 当前策略 / 最强版本 | 20 轮备份 | 每版验证 | Quick（9 局） | Standard（54 局，4 图×3 规则×单挑/混战） |
| --- | --- | --- | --- | --- | --- |
| Codex | `bots/codex.mjs` / `bots/versions/codex-v34.mjs` | v15–v34 | 每版 20 局（default/fast/heavy + 每版自定义参数档） | **96.7**（9 胜） | **96.3**，**54 胜 0 平 0 负**（三档、四对手、单挑/混战全 100%） |
| DeepSeek | `bots/deepseek.mjs` / `bots/versions/deepseek-v34.mjs` | v15–v34 | 每版 30 局（4 图×4 对手×default/fast/heavy） | **77.2**（7 胜 2 负） | **85.1**，48 胜 0 平 6 负（对 hunter/sniper/flanker 100%，dodger 67%，FFA 67%） |

- 正面单挑（4 图×3 规则，12 局）：**Codex · v34 12 胜 0 负 DeepSeek · v34**（反向视角 3 胜 9 负）→ 当前最强 **Codex · v34**。
- 第一轮记录（v14，旧游戏 1100×700）：DeepSeek · v14 Standard 82.8 / Codex · v14 91.9 → 详见 [AI_STRATEGY_ITERATIONS.md](docs/AI_STRATEGY_ITERATIONS.md) 与 [docs/iterations](docs/iterations/deepseek-round2.md)；逐轮原始 JSON 在 `data/iterations/`（本机，gitignore）。
- **版本备份 + 开局选阵**：`bots/versions/` 保存 v14–v34 共 42 个完整源码（[说明](bots/versions/README.md)）。默认自动选阵 = 两模型冠军（v34）+ 随机 2 个旧版本；也可手动选 2~8 个版本：
  ```bash
  node lineup.mjs --auto            # 默认自动（写 config/lineup.active.json；可 --seed N / --old 3）
  node lineup.mjs --manual deepseek-v34,codex-v34,codex-v28,deepseek-v29
  node lineup.mjs --auto --start    # 选阵并启动观战服务
  node lineup.mjs --list            # 列出所有版本与评分
  ```
  详见 [docs/versions-and-lineup.md](docs/versions-and-lineup.md)。
- **对战视频**：`videos/battle-1-deepseek-v34-win.mp4`、`videos/battle-2-codex-v34-bounce-kill.mp4`、`videos/battle-3-codex-v34-bounce-kill.mp4`、`videos/battle-4-codex-v34-win.mp4`（最新两强 + 随机旧版本混合阵容，含反弹击杀；mp4 通过飞书发送，git 忽略；阵容见 [videos/README.md](videos/README.md)）。
- 备注：Codex 跑完 v34 后触发 ChatGPT 用量上限（到 00:10 恢复），尚未给观战页加内嵌选阵面板（当前用独立 `lineup.mjs` 在开局前选阵）；Claude CLI 仍因上游 429 未参赛。

## 规则速查（默认值，可在界面调整；完整表见文档）

| 项目 | 默认值 |
| --- | --- |
| 场地 / Tick | **900×900 px（9×9 正方形）** / 60 Hz 固定步长 |
| 坦克 | 半径 16，HP 100，前进 145 px/s，倒车 ×0.65，车体 2.3 rad/s，炮塔 2.8 rad/s |
| 开火 | 冷却 0.55 s（所有坦克相同） |
| 子弹 | 450 px/s、伤害 100（=血量，一击必杀）、半径 4.5；**反弹 3 次、总射程 1600 px**，撞墙/边界镜面反射，次数用完后再撞墙消失，达到射程也消失 |
| 回合 | 默认时限 30 s（可调 10~300 s）；可手动结束；自动连开间隔默认 1.5 s（可调 0.5~10 s）；存活最后者胜；**超时或多人存活时手动结束 = 平局**（winnerId=null），不再按血量/命中挑胜者 |
| 计分 | 命中 +10，击毁 +50，回合胜者 +100 |
| 人数 / 出生 | 2~8 个，自由混战；**4 人每回合用满四角并随机洗牌换角**，2/3 人随机角，5~8 人随机四角+边中点；每回合由 seed 驱动随机，不与坦克编号固定绑定 |
| 墙体 | 胶囊墙 `{x1,y1,x2,y2,t}`；默认图 25 段；随机图 16~34 段、粗细 16~22、不对称、四象限覆盖、≥35% 斜向 |
| 命令字段 | `throttle`、`turn`、`turret` ∈ [-1,1]（缺省 0），`fire` 布尔（缺省 false） |

**不能改规则**：命令里出现 `speed / fireRate / fireCooldown / hp / damage / bounces / range` 等未知字段会被宿主丢弃、被校验器判失败；策略只读 `obs.rules` 与 `obs.walls`（每回合真实值），所有坦克共用同一套当前参数；每个策略都在单独子进程中，只能收到公开观测快照（看不到对手冷却、记忆、未来事件）。

> 说明：这是协议与进程隔离，不是操作系统级安全沙箱；策略以当前用户身份运行，请只运行可信的 AI 写的策略。

## 目录结构

```text
ballistics.mjs          弹心射线与胶囊、边界的连续求交
bank-lanes.mjs          出生位对的一跳与两跳反射统计
engine.mjs              宿主权威引擎（规则/碰撞/子弹反弹/回合/计分/观测生成/可调参数）
maps.mjs                场地、出生点、默认地图、随机不对称胶囊地图生成与校验
matchlog.mjs            对局过程数据落盘（data/matches/<matchId>/）
bots.mjs                策略子进程管理（JSONL 协议、超时、异常统计）
sdk/run-js-bot.mjs      把 JS 策略模块包成 JSONL 子进程的 runner
validate.mjs            策略校验器（CLI + 被 server 复用为 HTTP 接口）
bench.mjs               多地图、多规则、单挑与混战评测（含过程分析/评分/提示）
map-stats.mjs           地图质量统计与对照实战
experiment.mjs          自动跑 N 局并落盘每局地图/事件/统计与汇总（100 局数据分析/复跑对比）
simulate.mjs            无界面对局 / 调试
server.mjs              观战服务（静态页 + SSE + 控制/设置/校验/评测接口）
public/                 观战页（index.html / style.css / app.js，Canvas 渲染 + 控制面板）
bots/                   策略：4 个示例 + AI 自迭代 DeepSeek/Codex（v34）+ 模板 + Python 示例 + lib/kit.mjs
  └ versions/            v14–v34 全量版本备份（42 个）+ ratings.json + README
config/default-match.json  默认比赛配置（4 个示例策略）
config/ai-league.json   联赛配置（DeepSeek · v14 + Codex · v14 + 4 个示例参考，6 车混战）
config/lineup.active.json  当前自动选阵结果（两冠军 + 随机 2 旧版本）
lineup.mjs              开局选阵工具：--auto（默认）/--manual/--list/--start（独立于游戏引擎）
data/matches/           每场对局的数据与过程明细（自动生成，git 忽略；README 说明格式）
data/bench/             评测报告约定存放目录（README 说明用法）
data/experiments/       100 局实验数据 run-100-before/after 与说明（git 忽略数据本体）
data/iterations/        DeepSeek/Codex 逐轮评测 JSON（本机保留，git 忽略）
docs/BOT_API.md         策略接入文档（给其他 AI 看的唯一入口）
docs/AI_STRATEGY_ITERATIONS.md  AI 策略自迭代汇总与正面单挑结果
docs/experiments/       100 局实测分析 + 游戏优化（Codex）before/after 记录
docs/experiments/compact-square.md  900×900 正方形紧凑混战 + 随机换角 + 超时平局 + 计分板/历史回放（第三轮）
docs/iterations/        两轮逐轮 NOTES（deepseek(-round2).md / codex(-round2).md）
docs/versions-and-lineup.md  版本备份与开局选阵说明
videos/                 4 局对战视频与阵容说明（mp4 本地/飞书发送，git 忽略）
docs/screenshot.png     观战页截图
test/                   引擎/地图/校验器/评测/服务测试（node --test）
```

## 校验与测试

```bash
node validate.mjs --all                    # 校验 bots/ 下全部正式策略
node validate.mjs bots/hunter.mjs --json   # 机器可读报告
node validate.mjs --cmd "python3 bots/example-python.py"
node --test test/*.test.mjs                # 规则冻结/防篡改/冷却/一击必杀/反弹与射程/命中计分/回合/手动结束/碰撞/观测隔离/确定性/可调参数/随机地图/评测/服务/校验器
```

校验器检查：模块边界（相对导入不越出 `bots/`）、进程启动与握手、固定命令 schema（未知字段/越界/非布尔/异步都会被拒）、真实引擎冒烟对局（候选 + 猎手 + 游走，随机生成地图 + 非默认参数（含反弹/射程/时限），逐帧不超时无异常）。详见 [docs/BOT_API.md](docs/BOT_API.md)。

## 文档

- 策略接入文档：[docs/BOT_API.md](docs/BOT_API.md)
- AI 自迭代策略记录：[docs/AI_STRATEGY_ITERATIONS.md](docs/AI_STRATEGY_ITERATIONS.md)
- 100 局游戏优化记录：[docs/experiments/100-rounds.md](docs/experiments/100-rounds.md) / [原始分析](docs/experiments/run-100-before-analysis.md)
- 对局数据说明：[data/matches/README.md](data/matches/README.md)
- 评测报告说明：[data/bench/README.md](data/bench/README.md)
- 100 局实验数据说明：[data/experiments/README.md](data/experiments/README.md)
