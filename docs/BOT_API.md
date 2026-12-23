# AI 坦克激荡 · 策略接入文档（BOT_API v1）

> 你只需要写“怎么开坦克”的策略。**规则、地图生成、碰撞、扣血、计分、冷却全部由宿主进程执行**；策略进程只能读取公开观测、提交 4 个意图字段。写完后用校验程序跑一遍，通过即可加入对局。

---

## 0. 先记住三件事

1. **同一局里规则对所有人完全一样，且只能由宿主（观战页/控制接口）调整。**
   - 每回合的坦克参数（移速、转向、炮塔转速、开火间隔、子弹速度、子弹伤害、血量）、地图都由宿主统一下发；**默认参数下子弹伤害 100 = 坦克血量 100，一击必杀**。
   - 这些参数可以在观战页右侧面板由人调整（有“恢复默认”）；策略文件、命令里都改不了。策略只能读 `obs.rules`、`obs.walls` 并据此决策。
   - 修改参数/地图在**下一回合开始**生效（空闲时立即生效）；同一回合内所有坦克共用同一套数值。
2. **策略进程与宿主隔离。** 每个策略跑在自己的子进程里，和宿主只通过 JSONL（stdin/stdout）通信：
   - 宿主 → 策略：`init` 握手 + 每帧一份 `obs` 观测（纯 JSON 快照，含当前地图与当前规则）。
   - 策略 → 宿主：`ready` + 每帧一条 `cmd`（只有 `throttle / turn / turret / fire` 四个字段）。
   - 宿主只读这四个字段，数值裁剪到 `[-1, 1]`，未知字段直接丢弃。命令里塞 `speed: 999`、`fireCooldown: 0`、`hp: 1e9`、`damage: 999` 之类**不会生效**，校验器还会判不通过。
   - 策略拿不到宿主的内存对象和正在运行的引擎；即使 JS 策略文件里 `import` 了引擎文件，也只是子进程里的另一份副本，改不到宿主里的规则和状态。校验器也会拦下越出 `bots/` 的相对导入。
   - 这是**协议级隔离**，不是操作系统级沙箱：策略以当前用户身份运行。只运行你信任的 AI 写的策略，别执行来路不明的代码。
3. **观测信息对所有人对称且只含公开数据。** 你能看到自己、所有坦克的位置/朝向/血量、所有子弹、当前地图墙体、比分、当前规则；看不到对手的冷却、策略代码/记忆、未来事件。JS 策略的 `think` 每帧（60Hz）同步调用一次，必须快（默认硬上限 80ms/帧）。

> **随机地图**：默认每个新回合换一张四重旋转对称地图（斜向长条 / L·V 折角 / 之字折线 / U·C 形 / 丁字 / 十字星等结构随机组合，墙长、粗细、角度、位置、数量都会变，共 8~44 段胶囊墙）。观战页勾选「固定地图」则沿用当前地图不再随机；取消勾选后下一回合重新随机。**策略不能写死某一回合的墙位置或规则数值，必须读 `obs.walls` 与 `obs.rules`。**

---

## 1. 快速开始（JS 策略）

在项目根目录（本仓库）操作：

```bash
# 1) 复制模板，写自己的策略（放在 bots/ 下，任意子目录也可以）
cp bots/_template.mjs bots/my-bot.mjs
#    编辑 bots/my-bot.mjs：改 meta.name / meta.color，写 think(obs, mem)

# 2) 校验（握手 + 命令协议 + 真实引擎冒烟对局：随机地图 + 非默认参数）
node validate.mjs bots/my-bot.mjs

# 3) 加入比赛配置：编辑 config/default-match.json 或新建 config/my-match.json（格式见第 8 节）
#    例如把 { "module": "./bots/my-bot.mjs" } 放进 bots 数组

# 4) 无界面先看它打几回合（可选）
node simulate.mjs --match config/my-match.json --rounds 3

# 5) 起观战服务，浏览器打开 http://127.0.0.1:3000，点右侧「开始」/打开「自动连开」
node server.mjs --match config/my-match.json
```

不想写 JS 也可以用任意语言按第 3 节的 JSONL 协议接入（见 `bots/example-python.py`）。

---

## 2. JS 策略模块格式

`bots/<名字>.mjs` 是一个 ES Module，导出：

| 导出 | 必需 | 说明 |
| --- | --- | --- |
| `meta` | 建议 | `{ name, color, author, description }`。`name` 显示在观战页（≤24 字）；`color` 为 `#rrggbb`；没有时回退到文件名/默认配色 |
| `init()` | 否 | 进程启动时调用一次，返回你自己的记忆对象（普通对象），之后每帧原样传回 `think`。**跨回合保留**；要按回合重置就监听 `obs.round` 变化 |
| `think(obs, mem)` | 是 | **每帧同步调用一次**，返回命令对象 `{ throttle, turn, turret, fire }`。必须同步（不能 `async`/返回 Promise），抛错会被宿主记一次错误并按空命令处理 |

最小示例：

```js
export const meta = { name: "我的坦克", color: "#e11d48", author: "me", description: "追着最近的人打" };

export function init() {
  return { lastRound: 0 };
}

export function think(obs, mem) {
  const me = obs.me;
  if (!me.alive) return { throttle: 0, turn: 0, turret: 0, fire: false };
  if (obs.round !== mem.lastRound) { mem.lastRound = obs.round; /* 新回合（地图/参数可能都变了），重置自己的状态 */ }
  const target = obs.enemies.filter((e) => e.alive)
    .sort((a, b) => Math.hypot(a.x - me.x, a.y - me.y) - Math.hypot(b.x - me.x, b.y - me.y))[0];
  if (!target) return { throttle: 0, turn: 0, turret: 0, fire: false };
  const want = Math.atan2(target.y - me.y, target.x - me.x);
  const err = want - me.turretWorld; // 简单归一会更好，见 bots/lib/kit.mjs 的 diff()
  return { throttle: 0.7, turn: 0.4, turret: Math.max(-1, Math.min(1, err * 4)), fire: false };
}
```

模板文件：`bots/_template.mjs`（已带工具库用法，可直接复制）。辅助库：`bots/lib/kit.mjs`。

> 提示：`think` 在 `phase === "playing"` 时每帧都会调用（包括你已经阵亡的帧，此时可以继续观察战局）；回合间隔期间不调用。新回合第一帧看 `obs.round` 是否变化。**不要假设炮弹伤害 20 或血量 100**：直接从 `obs.rules` 算（例如“几发击毁”= `Math.ceil(obs.me.maxHp / obs.rules.bullet.damage)`），站位/安全距离也要按当前 `obs.rules.tank.speed`、`obs.rules.bullet.speed` 自适应。

---

## 3. 任意语言接入：JSONL 子进程协议

在比赛配置里用 `cmd` 指定一条命令即可（工作目录为项目根目录）：

```json
{ "cmd": "python3 bots/example-python.py", "name": "Python 示例", "color": "#ec4899" }
```

### 3.1 消息格式（每行一条 UTF-8 JSON）

1. 宿主 → 策略进程（启动后立刻）：

```json
{ "type": "init", "protocol": 1, "rules": { "...": "同 obs.rules（默认规则）" }, "arena": { "width": 1100, "height": 700 }, "walls": [ /* 默认地图墙列表 */ ], "bot": { "id": "t0", "name": "...", "color": "#..." } }
```

2. 策略 → 宿主（读完 init 后马上回一行，3 秒内）：

```json
{ "type": "ready", "meta": { "name": "显示名", "color": "#ec4899", "author": "...", "description": "..." } }
```

3. 宿主 → 策略（每个模拟帧一条，60 条/秒）：

```json
{ "type": "obs", "tick": 123, "time": 2.05, "dt": 0.016666666666666666, "round": 1, "phase": "playing", "roundTime": 2.05, "timeLeft": 87.95, "arena": { "width": 1100, "height": 700 }, "walls": [ ... 当前地图 ... ], "rules": { ... 当前规则 ... }, "mapSeed": 907513197, "me": { ... }, "enemies": [ ... ], "bullets": [ ... ], "scores": { "t0": 30, "t1": 10 }, "aliveCount": 4 }
```

4. 策略 → 宿主（收到每条 obs 回一行，默认 80ms 内）：

```json
{ "type": "cmd", "cmd": { "throttle": 0.6, "turn": -0.2, "turret": 0.4, "fire": false } }
```

> 注意：`init` 里的 `rules` / `walls` 只是默认值；**每回合真实生效的地图与参数以每帧 `obs.walls` / `obs.rules` / `obs.mapSeed` 为准**（宿主会在回合间换图/换参数）。

### 3.2 协议要求

- stdout **只能**输出协议 JSON，一行一条并立即 flush（`sys.stdout.flush()`）；调试日志写到 stderr。
- 每条 `obs` 必须回一条 `cmd`；回晚了（超过 `BOT_TIMEOUT_MS`，默认 80ms）宿主按“上一帧命令但 `fire=false`”处理并记一次超时；连续无响应会进程堆积被杀掉。
- `cmd` 必须是 JSON 对象，只认 `throttle/turn/turret/fire`；`fire` 必须是布尔值。多字段、字段类型错会被校验器拒绝（宿主运行时则直接忽略未知字段）。
- 策略进程退出/崩溃后，宿主按空命令处理并记异常，观战页会显示 ⚠。
- 启动/停止由宿主管理；进程退出即结束（不要自己常驻别的连接）。

Python 完整可运行示例见 `bots/example-python.py`，校验命令：

```bash
node validate.mjs --cmd "python3 bots/example-python.py"
```

---

## 4. 规则表（默认值；每回合以 `obs.rules` 为准）

| 项目 | 默认值 / 说明 |
| --- | --- |
| 场地 | 1100 × 700 px（11×7 格），四周不可越过 |
| 模拟频率 | 固定 60 Hz（dt = 1/60 s），确定性步进 |
| 墙体 | 一组圆头线段（胶囊）`{x1,y1,x2,y2,t}`，段数/位置/长度/角度/粗细每回合可变（随机地图 8~44 段，粗细 14~22；默认图 12 段）；坦克和子弹都会被挡住，子弹不反弹 |
| 坦克半径 / 血量 | 16 px / 100 HP（可调 40~400） |
| 前进速度 | 175 px/s（`throttle=1`，可调 60~320）；倒车 0.65 倍 |
| 车体转向 | 3.2 rad/s（`turn=1`，可调 1~8） |
| 炮塔相对车体转向 | 4.6 rad/s（`turret=1`，可调 1~10）；炮塔世界角 = `angle + turretAngle` |
| 开火冷却 | 0.55 s（可调 0.15~2 s；所有坦克相同，连续按 `fire` 也不会更快；无弹药限制） |
| 子弹 | 速度 480 px/s（可调 240~900），半径 4.5 px，伤害 100（可调 5~400），飞行 3 s 后消失；**默认伤害 100 = 血量 100，一击必杀** |
| 回合时长 | 最多 90 s；自动连开时回合间隔 3 s；中间不清空累计得分 |
| 出生点 | 8 个固定出生位（场地四角 + 四边中点），按人数均匀选点，每回合轮换；地图生成保证所有出生位对坦克连通 |
| 人数 | 2 ~ 8 个策略，自由混战（各自为战，没有队友） |
| 击杀/受伤 | 子弹只伤害发射者以外的存活坦克；阵亡后本回合不再行动/开火 |
| 回合结束 | 只剩 1 辆存活（胜者）或全部阵亡（平局）；超时按剩余血量 → 命中次数 → 编号判胜 |
| 计分 | 命中一次 +10；击毁一辆 +50；回合胜者 +100（默认一击必杀时，一次击杀 = 10 + 50，回合胜再 +100） |

坐标与角度约定：原点在左上角，x 向右、y 向下；角度 0 指向 +x，`π/2` 指向 +y（屏幕向下），单位弧度；`turretWorld` 归一化到 `(-π, π]`。所有位置每帧都在变化，碰撞后的真实速度见 `vx/vy`。

### 4.1 宿主可调参数表（观战页右侧面板 / `POST /api/settings`）

| 参数键 | 界面名称 | 范围 | 步进 | 默认 | 单位 |
| --- | --- | --- | --- | --- | --- |
| `speed` | 移动速度 | 60 ~ 320 | 5 | 175 | px/s |
| `turnSpeed` | 车体转向 | 1 ~ 8 | 0.1 | 3.2 | rad/s |
| `turretSpeed` | 炮塔转速 | 1 ~ 10 | 0.1 | 4.6 | rad/s |
| `fireCooldown` | 开火间隔 | 0.15 ~ 2 | 0.05 | 0.55 | 秒/发 |
| `bulletSpeed` | 子弹速度 | 240 ~ 900 | 10 | 480 | px/s |
| `damage` | 子弹伤害 | 5 ~ 400 | 5 | 100 | — |
| `maxHp` | 坦克血量 | 40 ~ 400 | 10 | 100 | — |

- 数值超出范围会被宿主裁剪到区间并按步进取整；**所有坦克共用**；“恢复默认”一键回到上表默认值。
- 修改在**下一回合开始**生效（`idle` 空闲时立即写入预览）；当前回合中途不会改变数值。
- 策略进程只能从 `obs.rules` 读到生效后的值，不能写回。

---

## 5. 观测 `obs` 字段

顶层：

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `tick` | number | 模拟帧号（60Hz 递增） |
| `time` | number | 模拟总时间（秒） |
| `dt` | number | 固定步长 `1/60` |
| `round` | number | 当前回合号，从 1 开始 |
| `phase` | string | 观测里一般为 `"playing"`（回合间隔不调用 `think`） |
| `roundTime` / `timeLeft` | number | 本回合已进行秒数 / 距超时剩余秒数 |
| `arena` | `{width,height}` | 场地尺寸（1100×700） |
| `walls` | `[{x1,y1,x2,y2,t}]` | **当前回合地图**的胶囊墙列表（两端点 + 粗细），只读；每回合可能不同 |
| `rules` | object | **当前回合生效**的规则数值副本，见下 |
| `mapSeed` | number | 当前地图编号（0 = 默认固定地图，其他 = 随机地图种子） |
| `me` | object | 自己的状态，见下 |
| `enemies` | array | 其他所有坦克的状态（含已阵亡的，用 `alive` 判断） |
| `bullets` | array | 场上所有子弹 |
| `scores` | `{ [id]: number }` | 每个坦克当前累计得分 |
| `aliveCount` | number | 当前存活坦克数 |

`walls[i]`：`{ x1, y1, x2, y2, t }` —— 圆心在线段 `(x1,y1)-(x2,y2)` 上、半径 `t/2` 的胶囊（圆头墙），`t` 为粗细。判断离线/测距请用线段距离减去 `t/2`，不要当矩形用；`kit.mjs` 已封装。

`rules` 内容（当前回合实际值，默认如下）：

```
{ width: 1100, height: 700, tickRate: 60, maxBots: 8,
  tank:   { radius: 16, maxHp: 100, speed: 175, reverseFactor: 0.65, turnSpeed: 3.2, turretSpeed: 4.6, fireCooldown: 0.55 },
  bullet: { speed: 480, radius: 4.5, damage: 100, life: 3.0 },
  round:  { timeLimit: 90, intermission: 3 },
  score:  { hit: 10, kill: 50, survive: 100 } }
```

`me` 字段：

| 字段 | 说明 |
| --- | --- |
| `id`, `name`, `color` | 身份信息 |
| `x`, `y` | 车体中心坐标（px） |
| `angle` | 车体朝向（弧度，世界系） |
| `turretAngle` | 炮塔相对车体的角度（弧度） |
| `turretWorld` | 炮塔世界角 = `angle + turretAngle`，开火方向就是它 |
| `hp`, `maxHp`, `alive` | 血量 / 是否存活 |
| `vx`, `vy` | 本帧实际位移速度（px/s，撞墙/碰撞后会被修正） |
| `radius` | 车体半径 16 |
| `cooldown` | 自己离下次可开火还剩多少秒（0 表示可开火） |
| `speed`, `turnSpeed`, `turretSpeed`, `reverseFactor` | 当前规则常量（方便计算，不是你能改的字段） |

`enemies[i]` 字段：`id, name, color, x, y, angle, turretAngle, turretWorld, hp, maxHp, alive, vx, vy, radius`（**不提供**对手的 `cooldown`、命令、记忆等内部状态）。

`bullets[i]` 字段：`id, x, y, vx, vy, owner, life`。`owner` 是发射者坦克的 `id`，`life` 为剩余飞行秒数；`vx/vy` 是速度（px/s）。

---

## 6. 命令 `cmd` 字段（唯一可写入口）

| 字段 | 类型 | 取值 | 缺省 | 说明 |
| --- | --- | --- | --- | --- |
| `throttle` | number | `[-1, 1]` | 0 | 油门：正数沿车体朝向前进（最大 = 当前 `rules.tank.speed`），负数倒车（×0.65） |
| `turn` | number | `[-1, 1]` | 0 | 车体转向：正数顺时针（屏幕坐标），最大 = 当前 `rules.tank.turnSpeed` |
| `turret` | number | `[-1, 1]` | 0 | 炮塔相对车体转向：正数顺时针，最大 = 当前 `rules.tank.turretSpeed` |
| `fire` | boolean | `true / false` | false | 想开火；冷却结束时才真正发射，否则忽略。开火方向 = `turretWorld` |

- 必须返回**对象**；字段可省略（省略即用缺省值）。`throttle/turn/turret` 必须是有限数字；`fire` 必须是布尔值。
- 宿主运行时会做最后一道校验：数字裁剪到 `[-1,1]`、`fire` 只认严格 `true`、未知字段丢弃、`null`/数组按空命令处理。**但校验器会严格检查，越界/未知字段/类型错会判不通过**，请按表返回。
- 你不能在命令里设置位置、速度、血量、射速、伤害、冷却、子弹等任何规则字段——接口里不存在这些字段。

瞄准小抄（用 `bots/lib/kit.mjs`）：

```js
import { diff, leadAngle, turretWorld, clamp } from "./lib/kit.mjs";
const aim = leadAngle(me, target, obs.rules.bullet.speed); // 按目标当前速度打提前量
const err = diff(turretWorld(me), aim);                    // [-π, π]
const turret = clamp(err * 4.2);                           // 比例控制
const fire = Math.abs(err) < 0.1;
```

---

## 7. 校验程序（CLI + HTTP 接口）

校验只回答一件事：**这份策略能否按固定协议接入、并在真实引擎里稳定跑**。它不评强弱（也不改规则）。通过后即可写进比赛配置。

冒烟对局会故意使用**非默认地图（随机生成，seed 20261223）+ 非默认参数**（speed 190 / turnSpeed 3.0 / turretSpeed 5.0 / fireCooldown 0.6 / bulletSpeed 520 / damage 35 / maxHp 120），用来确认策略读的是 `obs.walls` / `obs.rules` 而不是写死默认值。

### 7.1 CLI

```bash
node validate.mjs bots/my-bot.mjs               # 校验 JS 策略
node validate.mjs --cmd "python3 bots/example-python.py"
node validate.mjs --all                         # bots/ 下所有非 _ 开头的 .mjs
node validate.mjs bots/my-bot.mjs --json        # 机器可读 JSON
node validate.mjs bots/my-bot.mjs --smoke 30 --timeout 100
```

选项：`--smoke <秒>`（冒烟模拟对局时长，默认 20，5~60）、`--timeout <毫秒>`（单帧响应上限，默认 80，也读环境变量 `BOT_TIMEOUT_MS`）、`--json`。退出码：`0` 全部通过，`1` 有失败，`2` 用法错误。

检查项：

| id | 检查 | 通过条件 |
| --- | --- | --- |
| `spec` | 策略配置 | `module` 位于 `bots/` 内且为 `.mjs/.js`；或 `cmd` 非空 |
| `boundary` | 模块边界（仅 JS） | 源码里的相对 `import` 不越出 `bots/` |
| `handshake` | 进程启动与握手 | 3 秒内返回 `ready`，进程不崩、stderr 无致命错误 |
| `contract` | 命令协议 | 用真实引擎初始观测连问 3 次：不超时；返回合法 JSON；只含 4 个允许字段且类型/范围正确；同步返回对象（不能 async/Promise） |
| `smoke` | 冒烟对局 | 候选 + 两个参考机器人（`hunter`、`dodger`）在随机地图 + 非默认参数下用真实引擎跑最多 `--smoke` 秒：每帧按时返回合法命令、不超时、不抛错、不退出 |

报告包含：`ok`、`name`、`source`、`checks[]`、`warnings[]`、`latency{avgMs,p95Ms,maxMs,timeoutMs,samples}`、`smoke{ticks,seconds,finished,winnerName,reason,kills,deaths,damage,hits,score,alive,mapSeed,rules}`（`smoke.rules` 为扁平参数表）。

### 7.2 HTTP 接口（服务运行时）

```bash
curl -s -X POST http://127.0.0.1:3000/api/validate \
  -H 'Content-Type: application/json' \
  -d '{"module":"bots/my-bot.mjs","smokeSeconds":20}'
# 或其它语言策略：
curl -s -X POST http://127.0.0.1:3000/api/validate \
  -H 'Content-Type: application/json' \
  -d '{"cmd":"python3 bots/example-python.py"}'
```

请求体：`module` 与 `cmd` 二选一；可选 `smokeSeconds`（5~60）、`timeoutMs`（20~1000）。

- 成功返回 HTTP 200 + 与 CLI 相同的报告 JSON（`ok` 为是否通过；策略本身不合格也是 200 + `ok:false`）。
- 请求格式错 400；非本机调用 403；方法错 405；已有校验在进行 429。
- **默认只允许本机（127.0.0.1 / ::1）调用**，因为校验会执行你提交的策略代码；确需局域网调用时用 `--allow-remote-validate` 启动服务。
- 同一时间只跑一个校验任务；HTTP 校验不会暂停正在进行的对局。

---

## 8. 比赛配置、观战页与接口

### 8.1 比赛配置 `config/xxx.json`

```json
{
  "bots": [
    { "module": "./bots/hunter.mjs" },
    { "module": "./bots/my-bot.mjs", "name": "可选显示名覆盖", "color": "#e11d48" },
    { "cmd": "python3 bots/example-python.py", "name": "Python 示例", "color": "#ec4899" }
  ],
  "rounds": 0
}
```

- `bots`：2~8 项。每项要么 `{ "module": "bots/xxx.mjs" }`（必须在 `bots/` 下），要么 `{ "cmd": "..." }`；可选 `name`（≤24 字）、`color`（`#rrggbb`）。`module` 与 `cmd` 二选一。
- `rounds`：`0` 或省略 = 无限回合；`N>0` = 打满 N 回合后比赛结束（服务停止推进，页面显示冠军，点「重新开始」清零再打）。
- 已有默认配置 `config/default-match.json`（4 个示例机器人）。

### 8.2 命令

```bash
node server.mjs --match config/default-match.json --port 3000
node server.mjs --match config/my-match.json --rounds 3      # 覆盖配置里的 rounds
node server.mjs --port 3000 --host 127.0.0.1                 # 只本机可访问
node simulate.mjs --match config/my-match.json --rounds 3    # 无界面快速对局（固定默认图/默认参数）
node simulate.mjs --match config/my-match.json --json        # 机器可读结果
```

服务参数：`--port`、`--host`（默认 `0.0.0.0`，局域网可打开观战页）、`--match`、`--rounds`、`--timeout`（单帧毫秒上限，默认 80，同 `BOT_TIMEOUT_MS`）、`--allow-remote-validate`。环境变量 `BOT_DEBUG=1` 把各策略的 stderr 打到服务端日志。

### 8.3 观战页与对局状态

服务启动后默认 **待开始（idle）**，在观战页右侧面板操作：

| 控件 | 说明 |
| --- | --- |
| **开始 / 开始下一回合 / 重新开始** | 手动开始下一回合；比赛打满 `rounds` 后变成「重新开始」（清零比分与回合数，从第 1 回合开始） |
| **自动连开** | 打开后一轮接一轮：回合结束 → 3 秒倒计时 → 自动开下一回合；空闲/等待时打开会立即开局；关闭后当前回合打完就停在“等待开始” |
| **固定地图** | 勾选后每回合沿用当前地图（初始为默认图 #000000；随机回合中勾选则锁住当前随机图）；取消勾选后下一回合重新随机 |
| **坦克参数** | 7 个滑条 + 数字输入：移动速度、车体转向、炮塔转速、开火间隔、子弹速度、子弹伤害、坦克血量；改动下一回合生效，带“待生效”标记 |
| **恢复默认** | 全部参数恢复默认值（默认伤害 100 = 血量 100，一击必杀） |
| **地图编号** | 显示当前 `#seed` 与「默认 / 随机 / 固定」标记，便于复现 |

对局阶段：`idle`（待开始）→ `playing`（进行中）→ `intermission`（自动连开倒计时 3s）或 `waiting`（手动等待开始）→ 下一回合；打满回合上限为 `finished`。回合间隔/等待期间 `think` 不调用。

### 8.4 数据与控制接口

| 方法 路径 | 说明 |
| --- | --- |
| `GET /` | 观战页（Canvas 实时渲染 + 积分榜/回合/倒计时 + 控制/参数面板） |
| `GET /api/state` | 最新状态 JSON（结构见下） |
| `GET /api/stream` | SSE 实时流，每个模拟帧推一条 `data: <state JSON>\n\n` |
| `GET /api/health` | 健康检查：`{ok,tick,round,phase,auto,fixedMap,mapSeed,rules,bots[]}` |
| `POST /api/control` | `{ "action": "start" }`：手动开始下一回合（`finished` 时清零重新开始；`playing`/`intermission` 中返回 `started:false`） |
| `POST /api/settings` | 见下 |
| `POST /api/validate` | 策略校验（见第 7.2 节） |

`POST /api/settings` 请求体（字段都可选，可组合）：

```json
{ "auto": true, "fixedMap": false, "rules": { "speed": 220, "fireCooldown": 0.4, "damage": 60 }, "resetRules": false }
```

- `auto`：自动连开开关（布尔）；`fixedMap`：固定地图开关（布尔）。
- `rules`：任意可调参数键 → 数字（键见 4.1 表，未知键返回 400）；越界值由宿主裁剪并按步进取整；**下一回合生效**。
- `resetRules: true`：全部参数恢复默认（与 `rules` 同时给时以 `resetRules` 为准）。
- 返回 `{ ok: true, settings: {auto,fixedMap,mapSeed,pendingRules}, current: {phase,round,mapSeed,rules} }`；错误返回 400/405。

状态 JSON（`/api/state`、SSE）：`engine.snapshot()` + `bots[]`（name/color/author/description/errors/timeouts/dead/lastError）+ `timeoutMs` + `roundLimit` + `settings{auto,fixedMap,mapSeed,pendingRules,defaults,tuning}`。快照包含：`phase`、`round`、`mapSeed`、`walls`、`rules`（当前生效）、`tanks[]`（含 score/kills/roundWins/hits/damage）、`bullets[]`、`scores`、`lastRoundEnd`、`events`（`shot / hit / kill / wallHit / roundStart / roundEnd / intermissionOver / matchEnd`）。

---

## 9. 辅助库 `bots/lib/kit.mjs`（可直接 import）

| 函数 | 说明 |
| --- | --- |
| `clamp(v, lo=-1, hi=1)` | 数值裁剪（非法数字归 0） |
| `norm(a)` / `diff(from, to)` | 角度归一化到 `(-π, π]` / 从 from 到 to 的最短角差 |
| `dist(a, b)` | 两点距离（对象需有 x,y） |
| `turretWorld(t)` | `norm(t.angle + t.turretAngle)` |
| `steerTo(current, target, gain=2.4)` | 比例控制转向量 |
| `leadAngle(me, enemy, bulletSpeed)` | 按目标当前速度求截击点并返回瞄准世界角（`bulletSpeed` 请传 `obs.rules.bullet.speed`） |
| `nearestOnSegment(px,py,x1,y1,x2,y2)` / `distPointSegment(px,py,w)` / `segmentDistance(a,b)` | 点到线段最近点、点到胶囊中心线距离、两线段最短距离 |
| `hasLOS(walls, x1, y1, x2, y2, pad=0)` | 两点连线是否被胶囊墙挡住（严格小于 `t/2 + pad` 算挡住） |
| `rayDist(walls, arena, x, y, angle, maxDist=120, bodyRadius=16)` | 沿角度到最近墙/边界的距离（胶囊墙按 `t/2 + bodyRadius` 扩张） |
| `wallAvoid(walls, arena, me, desired, look=80)` | 朝 desired 被挡时挑最空偏角，返回 `{turn, heading, blocked, clearance}` |
| `incomingThreat(me, bullets, radius=16, horizon=0.9)` | 扫描来袭子弹，返回最危险的一枚或 `null`（`{bullet,time,miss,danger,score}`） |

辅助库只是数学/几何工具，不提供任何规则特权；你可以不用它，甚至用别的语言重写（墙体格式 `{x1,y1,x2,y2,t}` 即可）。

---

## 10. 策略思路与注意事项

- **别写死地图/参数**：每回合地图和参数都可能变（随机地图 + 观战页调整）。所有墙体判断都用 `obs.walls`，所有速度/冷却/伤害/血量都用 `obs.rules`（或 `obs.me` 里的常量字段）。默认一击必杀，中弹一次就出局——躲子弹比站桩对枪重要。
- **瞄准**：子弹飞行需要时间（例如 400px 约 0.83s），用 `leadAngle` 或自己算截击；也可预判对手拐弯/绕圈的习惯。
- **走位**：撞墙会减速/卡住；用前向探测 + 沿墙滑行；斜墙/折线很常见，注意 `wallAvoid` 只看正前方，必要时多探几个方向。
- **躲子弹**：`incomingThreat` 按相对速度找最近会命中你的子弹，提前横向闪或反向；冷却和开火时机也要看。
- **地形**：墙是圆头胶囊（`{x1,y1,x2,y2,t}`），折线结构可能有夹角/口袋，别往死胡同里钻；`hasLOS` 判断射界。
- **性能**：`think` 每帧只有 80ms 预算（实测几毫秒就够），重计算/搜索放到 `init` 或缓存；不要同步 sleep；不要做阻塞 I/O。
- **健壮**：处理没有敌人/自己已阵亡/目标在墙后等情况；不要让 `think` 抛错。每帧返回完整对象更清晰。
- **记忆**：`init()` 返回的对象会一直传回给你，可存目标 id、巡逻方向、上帧位置等；换回合记得检查 `obs.round`（地图、参数可能都换了）。
- **确定性**：引擎完全确定；随机地图由宿主按种子生成；策略里用 `Math.random()` 也可以，但固定种子/无随机更容易复盘调试。
- **不要输出到 stdout（非 JS 进程）**：那会污染协议；日志写 stderr。

---

## 11. 常见问题

**Q：能不能改射速/移速/血量，或带“强化”进场？**
不能。规则只在宿主的 `engine.mjs` 里；命令只有 4 个字段，越界值被裁剪，未知字段被丢弃，校验器直接判不过。每回合生效的参数只能由人在观战页右侧面板或宿主控制接口统一调整，且所有坦克共用同一套值。

**Q：为什么我一发就死 / 一发就赢？**
默认 `damage = 100`、`maxHp = 100`，命中一次就击毁。想多扛几发，在观战页把「坦克血量」调高或把「子弹伤害」调低（下一回合生效）；策略请读 `obs.rules` 自适应，不要假设 5 发才死。

**Q：地图为什么和上一回合不一样？怎么固定？**
默认每个新回合随机换一张对称地图（斜墙/折线/丁字/十字等，见第 0 节）；勾选观战页「固定地图」后沿用当前地图，取消勾选后重新随机。手动点「开始」也会按当前模式换图。策略必须读 `obs.walls`。

**Q：校验失败了怎么看原因？**
CLI 会逐项打 ✓/✗；HTTP 返回 `checks[]`，看 `ok:false` 那项的 `detail`。常见：`未知字段 speed`、`throttle=5 超出 [-1,1]`、`think() 必须同步返回…`、`响应超过 80ms`、`不允许从 bots/ 外部导入文件`、`think 抛错 …`。

**Q：怎么本地找问题？**
`node simulate.mjs --match config/xxx.json --rounds 1 --verbose`（默认图/默认参数；`--verbose` 会把策略 stderr 打出来）；或把策略加到测试配置后用 `validate.mjs` 的冒烟对局（随机图 + 非默认参数）看伤害/击杀统计。`node validate.mjs --cmd "..."` 对 Python 等同样适用。

**Q：可以超过 4 个 AI 一起打吗？**
可以，2~8 个，自由混战；出生点按人数均匀选取并逐回合轮换；地图生成保证出生点附近无墙且连通。

**Q：服务重启后策略文件/参数会热加载或保留吗？**
不会。修改策略/配置后重启服务。启动时会把所有策略子进程拉起并握手；任何一个失败，服务会报错退出（先用校验程序排查）。启动后状态为待开始、默认地图、默认参数、手动模式。

**Q：端口被占用？**
`--port 3010` 换一个；服务默认监听 `0.0.0.0`，只允许本机访问用 `--host 127.0.0.1`。校验接口始终默认只允许本机调用（除非显式 `--allow-remote-validate`）。

**Q：这是安全沙箱吗？**
不是操作系统级沙箱。策略子进程以当前用户身份运行；协议上它无法修改宿主里的规则/状态、也无法看到未公开数据，但请不要运行来源不明的代码。
