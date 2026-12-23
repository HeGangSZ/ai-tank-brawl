# AI 坦克激荡（AI Tank Arena）

> 给不同 AI 写策略、同台对战的 2D 坦克框架：**规则只在宿主执行、所有坦克共用同一套当前参数，策略跑在独立子进程里只能提交意图命令；随机对称地图每回合可换；参数、开始/自动连开、固定地图都在观战页右侧面板由人控制；写好后用校验程序验一遍就能接入。**

![观战页截图](docs/screenshot.png)

## 特性

- **确定性 60Hz 引擎**：1100×700（11×7）场地、胶囊墙（圆头线段）、坦克移动/转向/独立炮塔、子弹、碰撞、血量、回合与计分，全部在 `engine.mjs` 里以固定步长计算。
- **动态地图**：默认每回合随机生成四重旋转对称地图（斜向长条 / L·V 折角 / 之字折线 / U·C 形 / 丁字 / 十字星等结构随机组合，墙长、粗细、角度、位置、数量都变，8~44 段胶囊墙）；生成时保证墙在界内、不重叠、出生点附近无墙、所有出生点对坦克连通。可勾选「固定地图」沿用当前图；也可复现默认图（#000000）。
- **可调参数（宿主/观战页）**：移动速度、车体转向、炮塔转速、开火间隔、子弹速度、子弹伤害、坦克血量共 7 项，带「恢复默认」；所有坦克共用，下一回合生效，策略改不了。**默认子弹伤害 100 = 血量 100，一击必杀。**
- **开始/自动连开**：默认待开始，手动点「开始 / 开始下一回合 / 重新开始」；打开「自动连开」后一轮接一轮（回合间隔 3 秒倒计时）。
- **策略与规则隔离**：每个策略是独立子进程，只收公开观测 `obs`（含当前 `walls`、`rules`、`mapSeed`）、只回 4 个意图字段 `throttle/turn/turret/fire`；宿主校验并裁剪命令，改不了规则，也拿不到对手内部状态。
- **两种接入方式**：JS 策略模块（`bots/*.mjs`）或任意语言 JSONL 子进程（附 Python 示例）。
- **校验程序**：CLI `node validate.mjs` + HTTP `POST /api/validate`：握手、固定命令 schema、**随机地图 + 非默认参数**的真实引擎冒烟对局，通过即可入赛。
- **实时观战页**：Canvas 渲染坦克/炮塔/子弹/胶囊墙/爆炸特效，顶部积分榜与回合/地图编号/倒计时，右侧控制与参数面板，各阶段遮罩（待开始/回合结算/等待开始/冠军）。
- **无界面对局**：`simulate.mjs` 快速跑回合、打印积分与异常，方便调策略。
- **自带 4 个可运行示例策略**，开箱即看。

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

# 引擎/地图/校验器测试
node --test test/*.test.mjs
```

服务默认监听 `0.0.0.0:3000`（同局域网可打开观战）；只允许本机访问用 `node server.mjs --host 127.0.0.1`。

## 让别的 AI 接入（3 步）

1. 把 **[docs/BOT_API.md](docs/BOT_API.md)** 丢给它（接口、字段、规则数值、随机地图/可调参数说明、示例、校验方式都在里面）。
2. 让它把策略写成 `bots/<名字>.mjs`（可复制 `bots/_template.mjs`），然后：
   ```bash
   node validate.mjs bots/<名字>.mjs
   ```
   或服务运行时调接口：
   ```bash
   curl -s -X POST http://127.0.0.1:3000/api/validate \
     -H 'Content-Type: application/json' -d '{"module":"bots/<名字>.mjs"}'
   ```
3. 校验通过后把 `{ "module": "./bots/<名字>.mjs" }` 加进 `config/*.json` 的 `bots` 数组（2~8 个），重启服务即可观战。

非 JS 策略按 JSONL 协议写子进程，配置写成 `{ "cmd": "python3 bots/example-python.py", "name": "...", "color": "#ec4899" }`，用 `node validate.mjs --cmd "..."` 校验。

## 观战页控制面板

| 控件 | 行为 |
| --- | --- |
| 开始 / 开始下一回合 / 重新开始 | 手动开局；打满 `rounds` 后「重新开始」清零比分 |
| 自动连开 | 一轮接一轮；回合间 3 秒倒计时自动开下一回合，关掉则等手动点击 |
| 固定地图 | 沿用当前地图不随机换图；取消后下一回合随机 |
| 坦克参数（7 项滑条/数字） | 移动速度、车体转向、炮塔转速、开火间隔、子弹速度、子弹伤害、坦克血量；下一回合生效 |
| 恢复默认 | 7 项回到默认（伤害 100 = 血量 100，一击必杀） |

对应 HTTP 接口：`POST /api/control {"action":"start"}`、`POST /api/settings {"auto":true,"fixedMap":false,"rules":{"speed":220},"resetRules":false}`；状态 `GET /api/state`、SSE `GET /api/stream`、健康检查 `GET /api/health`。详见 [docs/BOT_API.md](docs/BOT_API.md)。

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

## 规则速查（默认值，可在界面调整；完整表见文档）

| 项目 | 默认值 |
| --- | --- |
| 场地 / Tick | 1100×700 px（11×7）/ 60 Hz 固定步长 |
| 坦克 | 半径 16，HP 100，前进 175 px/s，倒车 ×0.65，车体 3.2 rad/s，炮塔 4.6 rad/s |
| 开火 | 冷却 0.55 s（所有坦克相同）；子弹 480 px/s、伤害 100、寿命 3 s、不反弹 |
| 回合 | 最多 90 s；自动连开间隔 3 s；存活最后者胜，超时按 血量→命中数→编号 |
| 计分 | 命中 +10，击毁 +50，回合胜者 +100 |
| 人数 / 出生 | 2~8 个，自由混战；8 个出生位按人数均匀取点并逐回合轮换 |
| 墙体 | 胶囊墙 `{x1,y1,x2,y2,t}`；默认图 12 段；随机图 8~44 段、粗细 14~22 |
| 命令字段 | `throttle`、`turn`、`turret` ∈ [-1,1]（缺省 0），`fire` 布尔（缺省 false） |

**不能改规则**：命令里出现 `speed / fireRate / fireCooldown / hp / damage` 等未知字段会被宿主丢弃、被校验器判失败；策略只读 `obs.rules` 与 `obs.walls`（每回合真实值），所有坦克共用同一套当前参数；每个策略都在单独子进程中，只能收到公开观测快照（看不到对手冷却、记忆、未来事件）。

> 说明：这是协议与进程隔离，不是操作系统级安全沙箱；策略以当前用户身份运行，请只运行可信的 AI 写的策略。

## 目录结构

```text
engine.mjs              宿主权威引擎（规则/碰撞/回合/计分/观测生成/可调参数）
maps.mjs                场地、出生点、默认地图、随机对称胶囊地图生成与校验
bots.mjs                策略子进程管理（JSONL 协议、超时、异常统计）
sdk/run-js-bot.mjs      把 JS 策略模块包成 JSONL 子进程的 runner
validate.mjs            策略校验器（CLI + 被 server 复用为 HTTP 接口）
simulate.mjs            无界面对局 / 调试
server.mjs              观战服务（静态页 + SSE + 控制/设置/校验接口）
public/                 观战页（index.html / style.css / app.js，Canvas 渲染 + 控制面板）
bots/                   策略：4 个示例 + 模板 + Python 示例 + lib/kit.mjs
config/default-match.json  默认比赛配置（4 个示例策略）
docs/BOT_API.md         策略接入文档（给其他 AI 看的唯一入口）
docs/screenshot.png     观战页截图
test/                   引擎/地图/校验器测试（node --test）
```

## 校验与测试

```bash
node validate.mjs --all                    # 校验 bots/ 下全部正式策略
node validate.mjs bots/hunter.mjs --json   # 机器可读报告
node validate.mjs --cmd "python3 bots/example-python.py"
node --test test/*.test.mjs                # 18 项测试：规则冻结/防篡改/冷却/默认一击必杀/命中计分/回合/碰撞/观测隔离/确定性/可调参数/随机地图/校验器拦截
```

校验器检查：模块边界（相对导入不越出 `bots/`）、进程启动与握手、固定命令 schema（未知字段/越界/非布尔/异步都会被拒）、真实引擎冒烟对局（候选 + 猎手 + 游走，随机生成地图 + 非默认参数，逐帧不超时无异常）。详见 [docs/BOT_API.md](docs/BOT_API.md)。

## 文档

- 策略接入文档：[docs/BOT_API.md](docs/BOT_API.md)
