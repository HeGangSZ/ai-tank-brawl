# AI 坦克大乱斗 · 策略接入文档（BOT_API v1）

> 你只需要写“怎么开坦克”的策略。**规则、地图生成、碰撞、扣血、计分、冷却全部由宿主进程执行**；策略进程只能读取公开观测、提交 4 个意图字段。写完后用校验程序跑一遍，通过即可加入对局。

---

## 0. 先记住三件事

1. **同一局里规则对所有人完全一样，且只能由宿主（观战页/控制接口）调整。**
   - 每回合的坦克参数（移速、转向、炮塔转速、开火间隔、子弹速度、子弹伤害、血量）、地图都由宿主统一下发；**默认参数下子弹伤害 100 = 坦克血量 100，一击必杀**。
   - 这些参数可以在观战页控制区由人调整（有“恢复默认”）；策略文件、命令里都改不了。策略只能读 `obs.rules`、`obs.walls` 并据此决策。
   - 修改参数/地图在**下一回合开始**生效（空闲时立即生效）；同一回合内所有坦克共用同一套数值。
2. **策略进程与宿主隔离。** 每个策略跑在自己的子进程里，和宿主只通过 JSONL（stdin/stdout）通信：
   - 宿主 → 策略：`init` 握手 + 每帧一份 `obs` 观测（纯 JSON 快照，含当前地图与当前规则）。
   - 策略 → 宿主：`ready` + 每帧一条 `cmd`（只有 `throttle / turn / turret / fire` 四个字段）。
   - 宿主只读这四个字段，数值裁剪到 `[-1, 1]`，未知字段直接丢弃。命令里塞 `speed: 999`、`fireCooldown: 0`、`hp: 1e9`、`damage: 999` 之类**不会生效**，校验器还会判不通过。
   - 策略拿不到宿主的内存对象和正在运行的引擎；即使 JS 策略文件里 `import` 了引擎文件，也只是子进程里的另一份副本，改不到宿主里的规则和状态。校验器也会拦下越出 `bots/` 的相对导入。
   - 这是**协议级隔离**，不是操作系统级沙箱：策略以当前用户身份运行。只运行你信任的 AI 写的策略，别执行来路不明的代码。
3. **观测信息对所有人对称且只含公开数据。** 你能看到自己、所有坦克的位置/朝向/血量、所有子弹、当前地图墙体、比分、当前规则；看不到对手的冷却、策略代码/记忆、未来事件。JS 策略的 `think` 每帧（60Hz）同步调用一次，必须快（默认硬上限 80ms/帧）。

> **公平模式（默认关闭）**：观战页在「固定地图」下方开启。公平图用种子生成 16 或 24 段墙，每组墙由同一线段旋转和镜像得到，满足正方形的全部 8 种对称变换（D4）。生成器检查全部 8 个出生点的 28 条连线，确保到每段墙中线的最短距离大于墙半径加 8 px，包含圆头。2–8 车开局均无遮挡，不改变出生分配、朝向和物理规则。保证仅针对开局墙体视线，同线的车辆仍能拦截炮弹。最多尝试 16 组布局，耗尽后使用已校验的对称保底图。复现要同时指定模式和种子，回放始终使用记录中的墙体。

> **大逃杀模式（可选，观战服务默认开启）**：观战页「公平模式」下方的独立开关（默认开启，可关闭），或 `POST /api/settings {"battleRoyale":false}`。开启后，**回合开始 5 秒后**（固定倒计时，击杀不会重置）以场地中心 `(450,450)` 为圆心、初始半径 640px 的安全区会在 18 秒内持续线性收缩到半径 0（安全区完全消失）；收缩期间和达到最终半径后，位于安全区外的所有存活坦克每秒受到 10 点伤害（安全区半径 0 时圆心以外都不安全）；开启时观战页始终显示所有存活坦克的血量条（即使一击必杀也显示）；圈伤害持续扣血，不来自子弹，也不计入任何人的击杀/命中/伤害。缩圈一旦开始，本轮即使再发生击杀也会继续收缩到底；安全区不是墙，坦克和子弹都能穿过，只是圈外会掉血。击杀事件里圈杀为 `type:"kill", shooterId:null, bulletId:null, cause:"zone"`，不计入 `roundKills`、连杀或击杀奖励；只剩 1 辆（无论子弹还是圈伤害造成）或全灭仍按原回合结算。关闭时 `rules.zone.enabled=false`，不产生任何圈伤害/事件。
>
> **模型标记与阵容限制**：模型可在 `meta.battleRoyale = true` 声明自己已适配大逃杀模式（会读取 `obs.zone` 并做进圈/圈边决策）。观战服务在大逃杀开启时：① 阵容列表只显示这些已适配模型并在模型上标注「大逃杀」；② `POST /api/lineup` 拒绝任何未标记模型；③ `POST /api/settings {"battleRoyale":true}` 在当前阵容含未适配模型时拒绝开启。大逃杀关闭时所有模型都可选。**同一模型可以在阵容中重复出现**，引擎按不同实例运行，互不影响。默认四车优先用不同版本：`Codex · v42`、`Codex · v41`、`DeepSeek · v58`、`DeepSeek · v57` 各一辆，默认不堆同一版本；只有版本不够或手动重复同一模型时才需要重复，重名的坦克会在用户可见名称后自动加 `-1` / `-2` … 后缀（如 `Codex · v41-1`、`Codex · v41-2`），用于观战标签、排行、历史与回放。

> **紧凑正方形随机地图（900×900）**：默认每个新回合换一张随机地图——**7~11 个结构**（斜向长条 / L·V 折角 / 之字折线 / Y 三臂 / 丁字 / 十字星）随机散布，共 **16~34 段胶囊墙**（默认图 seed 0 为 25 段），墙长、粗细、角度、位置、数量都变；**不再要求四重旋转对称**。生成器会拒绝贴边、中央过近、出生位过近、互距不足、深 U 口袋、孤立区域与窄支路，并保证宽通道全连通；闸述见 4.1 后的地图约束。观战页勾选「固定地图」则沿用当前地图不再随机；取消勾选后下一回合重新随机。**策略不能写死某一回合的墙位置或规则数值，必须读 `obs.walls` 与 `obs.rules`。**

> **子弹会反弹**：子弹撞到墙体或场地边界会镜面反射，每次反弹消耗 1 次反弹次数，用完后再撞墙才消失；同时受总射程限制（默认反弹 3 次、射程 1600px，均可在观战页调整）。子弹反弹后也不会命中发射者。注意 `obs.bullets` 里的 `vx/vy` 会随反弹改变，`bouncesLeft` 是剩余反弹次数。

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

# 5) 起观战服务，浏览器打开 http://127.0.0.1:3000；自动连开默认打开，点「开始」或按空格键开第一局
node server.mjs --match config/my-match.json
```

不想写 JS 也可以用任意语言按第 3 节的 JSONL 协议接入（见 `bots/example-python.py`）。

---

## 2. JS 策略模块格式

`bots/<名字>.mjs` 是一个 ES Module，导出：

| 导出 | 必需 | 说明 |
| --- | --- | --- |
| `meta` | 建议 | `{ name, color, author, description, battleRoyale? }`。`name` 显示在观战页（≤24 字）；`color` 为 `#rrggbb`；没有时回退到文件名/默认配色。`battleRoyale: true` 表示已适配可选大逃杀模式（读取 `obs.zone` 决策）；只有带此标记的模型能在观战服务开启大逃杀时被选择 |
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

> 提示：`think` 在 `phase === "playing"` 时每帧都会调用（包括你已经阵亡的帧，此时可以继续观察战局）；回合间隔及暂停期间不调用。新回合第一帧看 `obs.round` 是否变化。**不要假设炮弹伤害 20 或血量 100**：直接从 `obs.rules` 算（例如“几发击毁”= `Math.ceil(obs.me.maxHp / obs.rules.bullet.damage)`），站位/安全距离也要按当前 `obs.rules.tank.speed`、`obs.rules.bullet.speed` 自适应。

---

## 3. 任意语言接入：JSONL 子进程协议

在比赛配置里用 `cmd` 指定一条命令即可（工作目录为项目根目录）：

```json
{ "cmd": "python3 bots/example-python.py", "name": "Python 示例", "color": "#ec4899" }
```

### 3.1 消息格式（每行一条 UTF-8 JSON）

1. 宿主 → 策略进程（启动后立刻）：

```json
{ "type": "init", "protocol": 1, "rules": { "...": "同 obs.rules（默认规则）" }, "arena": { "width": 900, "height": 900 }, "walls": [ /* 默认地图墙列表 */ ], "bot": { "id": "t0", "name": "...", "color": "#..." } }
```

2. 策略 → 宿主（读完 init 后马上回一行，3 秒内）：

```json
{ "type": "ready", "meta": { "name": "显示名", "color": "#ec4899", "author": "...", "description": "..." } }
```

3. 宿主 → 策略（每个模拟帧一条，60 条/秒）：

```json
{ "type": "obs", "tick": 123, "time": 2.05, "dt": 0.016666666666666666, "round": 1, "phase": "playing", "roundTime": 2.05, "timeLeft": 57.95, "arena": { "width": 900, "height": 900 }, "walls": [ ... 当前地图 ... ], "rules": { ... 当前规则 ... }, "mapSeed": 907513197, "me": { ... }, "enemies": [ ... ], "bullets": [ ... ], "scores": { "t0": 30, "t1": 10 }, "aliveCount": 4 }
```

4. 策略 → 宿主（收到每条 obs 回一行，默认 80ms 内）：

```json
{ "type": "cmd", "cmd": { "throttle": 0.6, "turn": -0.2, "turret": 0.4, "fire": false } }
```

> 注意：`init` 里的 `rules` / `walls` 只是默认值；**每回合真实生效的地图与参数以每帧 `obs.walls` / `obs.rules` / `obs.mapSeed` 为准**（宿主会在回合间换图/换参数）。

### 3.2 协议要求

- 每行响应最多 64 KiB，多余的无请求输出或超长行会终止进程。JS 适配器将 console.log/info/debug 转到 stderr。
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
| 场地 | **900 × 900 px（9×9 格，正方形）**，四周不可越过 |
| 模拟频率 | 固定 60 Hz（dt = 1/60 s），确定性步进 |
| 墙体 | 一组圆头线段（胶囊）`{x1,y1,x2,y2,t}`，段数/位置/长度/角度/粗细每回合可变（普通随机地图 16~34 段、不对称、四象限分布、≥35% 斜向面，粗细 16~22；默认图 25 段）；坦克被挡住，子弹撞墙/边界会反弹 |
| 坦克半径 / 血量 | 16 px / 100 HP（可调 40~400） |
| 前进速度 | **200 px/s**（v2.14.0 默认均衡档；`throttle=1`，可调 60~320）；倒车 0.65 倍 |
| 车体转向 | **3.3 rad/s**（`turn=1`，可调 1~8） |
| 炮塔相对车体转向 | **4.4 rad/s**（`turret=1`，可调 1~10）；炮塔世界角 = `angle + turretAngle` |
| 开火冷却 | **0.35 s**（可调 0.15~2 s；所有坦克相同，连续按 `fire` 也不会更快；无弹药限制） |
| 子弹 | 速度 **850 px/s**（可调 120~900），半径 4.5 px，伤害 100（可调 5~400）；默认可反弹 3 次（可调 0~6），总射程 1600 px（可调 200~2400）；撞墙/边界镜面反射并扣 1 次反弹次数，次数用完后再撞墙消失，飞行距离达到射程也消失；**默认伤害 100 = 血量 100，一击必杀** |
| 回合时长 | 默认 **60 s**（可调 10~300 s，步进 5 s），无加时；自动连开时回合间隔默认 0.5 s（可调 0.5~10 s）；进行中可由观战页「结束本回合」/ `POST /api/control {"action":"end"}` 手动结束；中间不清空累计得分 |
| **大逃杀模式（可选）** | 观战服务默认开启（`battleRoyale=true`）；底层 `RULES.zone.enabled` 默认 false、由服务启动/设置显式传入 true，直接调用 `makeRules()` 的库/评测默认关闭。开启后回合开始 **5 s** 固定倒计时触发（不受击杀影响），圆心 `(450,450)`，安全区半径 **640 → 0 px**（18 s 缩完），缩圈 **18 s**，圈外固定 **10 HP/s**；开启时强制显示血条。数值是规则常量，不占 11 个滑条参数，本轮结果以 `obs.zone` 为准 |
| 出生点 | 8 个固定位置（四角 `(130,130),(770,130),(770,770),(130,770)` + 四边中点）。按人数规划并每回合随机洗牌：2 人随机对角；3 人随机三角；4 人四角全用；5 人四角+随机 1 个边中点；6 人四角+随机一对**相对**边中点；7 人四角+随机 3 个边中点；8 人全部 8 个位置。地图生成保证所有出生位对坦克连通 |
| 人数 | 2 ~ 8 个策略，自由混战（各自为战，没有队友） |
| 击杀/受伤 | 子弹只伤害发射者以外的存活坦克；阵亡后本回合不再行动/开火 |
| 回合结束 | 只剩 1 辆存活（胜者）或全部阵亡（平局）；**超时（`reason: "timeout"`）/手动结束仍有多辆存活时比较存活坦克本回合击杀数**：唯一最高者获胜（`decidedBy: "kills"`），并列/全灭为平局（`winnerId/winnerName/winnerColor = null`）。平局所有车计平局，胜者 +100 回合奖励。所有回合计入每车的胜/平/负 |
| 计分 | 命中一次 +10；击毁一辆 +50；回合胜者 +100（默认一击必杀时，一次击杀 = 10 + 50，回合胜再 +100） |

坐标与角度约定：原点在左上角，x 向右、y 向下；角度 0 指向 +x，`π/2` 指向 +y（屏幕向下），单位弧度；`turretWorld` 归一化到 `[-π, π)`。所有位置每帧都在变化，碰撞后的真实速度见 `vx/vy`。

普通随机图与默认紧凑图约束：出生净空 ≥60px、中央净空 ≥64px（墙不聚中心）、独立墙间及边界净距 ≥56px/44px、接头夹角 ≥70°；宽通道全连通、出生点到中心路径至多比曼哈顿距离多 200px；10px 网格可行比例 76%~93%（生成器限制 ≤90%），窄支路深度 ≤40px；四象限墙长各 ≥150px、斜向（15°~75°）≥35%。生成器最多重抽 60 次，失败回退 seed 0。详见 [地图质量与复现](../README.md#地图质量与复现) 与 [紧凑正方形实验](experiments/compact-square.md)。

`hit.damage`、累计伤害和评测均按目标实际损失的 HP 统计，最后一发超过剩余 HP 的部分不计入。命中、击杀、胜者奖励不变。默认回合 3600 帧（60 秒），连开间隔 30 帧（0.5 秒），默认射击间隔 21 帧（0.35s）。超时/多人存活手动结束时按存活坦克本回合击杀数判定：唯一最高者获胜（`roundsWon+1`），并列或全灭平局（`roundsDrawn+1`）；胜者另加回合存活奖励。

出生位顺时针为 (130,130)、(450,130)、(770,130)、(770,450)、(770,770)、(450,770)、(130,770)、(130,450)，均朝向中心。出生位按 0=左上角、1=上边中点、2=右上角、3=右边中点、4=右下角、5=下边中点、6=左下角、7=左边中点 编号。每回合按人数取出对应集合后用 mapSeed/round 的确定性 RNG 洗牌分配给各坦克：

| 人数 | 使用的出生位 |
|---|---|
| 2 | 随机一对对角（0+4 或 2+6） |
| 3 | 四角中随机 3 个 |
| 4 | 四角 0,2,4,6 全部 |
| 5 | 四角 + 1 个随机边中点 |
| 6 | 四角 + 一对相对边中点（1+5 或 3+7，随机） |
| 7 | 四角 + 3 个随机边中点 |
| 8 | 全部 8 个位置 |

每辆坦克拿到的位置互不重复；没有固定编号位置。`roundStart.spawns` 记录实际坐标，`spawnForRound` 负责生成。快照和事件字段沿用原协议。宿主按弹心射线求最早接触，平面偏移为墙厚一半加弹半径，圆头按径向法线反射，场角同时翻转两轴。贴墙时炮口截到首个接触面，反射后继续走完该帧剩余距离。同帧可消耗多次反弹。跨版本复盘请保留引擎版本、实际墙段和规则。见[反弹指标和实测](experiments/pacing.md)。

**结算顺序**（v2.11.0 起）

每帧先处理全部炮弹和伤害。仅一辆存活立即获胜（`reason="elimination"`、`decidedBy="elimination"`），全灭立即平局（`reason="draw"`）。到回合时限（默认 60 秒，无加时）仍有多辆存活：只比较**仍存活坦克本回合的击杀数**（`roundKills`），唯一最高者获胜（`reason="timeout"`、`decidedBy="kills"`）；并列（包括都是 0 击杀）平局；已阵亡坦克不参与。手动结束直接结算（`reason="manual"`），剩 1 辆存活直接获胜，多辆存活按同一击杀规则判胜/平局。暂停冻结模拟及所有计时；旧记录里的加时字段仍可回放。

### 4.1 宿主可调参数表（观战页控制区 / `POST /api/settings`）

| 参数键 | 界面名称 | 范围 | 步进 | 默认 | 单位 |
| --- | --- | --- | --- | --- | --- |
| `speed` | 移动速度 | 60 ~ 320 | 5 | **200** | px/s |
| `turnSpeed` | 车体转向 | 1 ~ 8 | 0.1 | **3.3** | rad/s |
| `turretSpeed` | 炮塔转速 | 1 ~ 10 | 0.1 | **4.4** | rad/s |
| `fireCooldown` | 开火间隔 | 0.15 ~ 2 | 0.05 | **0.35** | 秒/发 |
| `bulletSpeed` | 子弹速度 | 120 ~ 900 | 10 | **850** | px/s |
| `damage` | 子弹伤害 | 5 ~ 400 | 5 | 100 | — |
| `maxHp` | 坦克血量 | 40 ~ 400 | 10 | 100 | — |
| `bounces` | 反弹次数 | 0 ~ 6 | 1 | 3 | 次 |
| `range` | 子弹射程 | 200 ~ 2400 | 50 | 1600 | px |
| `timeLimit` | 回合时限 | 10 ~ 300 | 5 | **60** | 秒 |
| `intermission` | 自动连开间隔 | 0.5 ~ 10 | 0.5 | 0.5 | 秒 |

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
| `roundTime` / `timeLeft` | number | 本回合累计秒数 / 回合剩余秒数（`max(0, timeLimit - roundTime)`） |
| `arena` | `{width,height}` | 场地尺寸（900×900 正方形） |
| `walls` | `[{x1,y1,x2,y2,t}]` | **当前回合地图**的胶囊墙列表（两端点 + 粗细），只读；每回合可能不同 |
| `rules` | object | **当前回合生效**的规则数值副本，见下 |
| `mapSeed` | number | 当前地图编号（普通模式 0 为默认图，公平模式 0 也是有效种子） |
| `me` | object | 自己的状态，见下 |
| `enemies` | array | 其他所有坦克的状态（含已阵亡的，用 `alive` 判断） |
| `bullets` | array | 场上所有子弹 |
| `scores` | `{ [id]: number }` | 每个坦克当前累计得分 |
| `aliveCount` | number | 当前存活坦克数 |
| `zone` | object | **大逃杀安全区状态**（关闭时 `enabled:false, phase:"off"`）。字段：`enabled, x, y, radius, initialRadius, finalRadius, phase, shrinking, triggerAfter, timeToShrink, shrinkRemaining, damagePerSecond`；`phase` 为 `off / waiting / shrinking / final`。`triggerAfter` 是从回合开始到缩圈启动的固定倒计时秒数；`waiting` 时 `timeToShrink` 是距缩圈开始的剩余秒数（= triggerAfter - roundTime，击杀不会重置）；`shrinking` 时 `shrinkRemaining` 是剩余缩圈秒数；`radius` 是当前（实时）安全区半径，圈外即 `Math.hypot(me.x-zone.x, me.y-zone.y) > zone.radius`（存活时每秒掉 `damagePerSecond`） |

`walls[i]`：`{ x1, y1, x2, y2, t }` —— 圆心在线段 `(x1,y1)-(x2,y2)` 上、半径 `t/2` 的胶囊（圆头墙），`t` 为粗细。判断离线/测距请用线段距离减去 `t/2`，不要当矩形用；`kit.mjs` 已封装。

`rules` 内容（当前回合实际值，默认如下）：

```
{ width: 900, height: 900, tickRate: 60, maxBots: 8,
  tank:   { radius: 16, maxHp: 100, speed: 200, reverseFactor: 0.65, turnSpeed: 3.3, turretSpeed: 4.4, fireCooldown: 0.35 },
  bullet: { speed: 850, radius: 4.5, damage: 100, bounces: 3, range: 1600 },
  round:  { timeLimit: 60, intermission: 0.5 },
  zone:   { enabled: true, initialRadius: 640, finalRadius: 0, triggerAfter: 5, shrinkTime: 18, damagePerSecond: 10 },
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

`bullets[i]` 字段：`id, x, y, vx, vy, owner, bouncesLeft, traveled, range`。`owner` 是发射者坦克的 `id`；`bouncesLeft` 是剩余反弹次数（0 表示再撞墙就消失）；`traveled` 是已飞行距离；`range` 是当前子弹的射程上限；`vx/vy` 是当前速度（px/s，反弹后会改变方向）。观战与日志的 `shot / bounce / hit / kill / wallHit / rangeEnd` 事件都含 `bulletId` 和累计 `bouncesUsed`。`bounce.angle` 是反射后的世界角，`rangeEnd` 表示射程耗尽。观战页以橙色标出已反弹弹丸。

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

冒烟对局会故意使用**非默认地图（随机生成，seed 20261223）+ 非默认参数**（speed 190 / turnSpeed 3.0 / turretSpeed 5.0 / fireCooldown 0.6 / bulletSpeed 520 / damage 25 / maxHp 120 / bounces 1 / range 900 / timeLimit 60），用来确认策略读的是 `obs.walls` / `obs.rules` 而不是写死默认值。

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
| `handshake` | 进程启动与握手 | 3 秒内返回 `ready`，进程不崩，stderr 仅用于诊断 |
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
- 校验与评测同时只运行一个任务；HTTP 校验不会暂停正在进行的对局。

### 7.3 策略评测与迭代

`validate` 检查协议，`bench` 让候选和参考策略在独立的权威引擎里实战。评测规则只用于本次评测，不改变观战中的比赛。只运行可信策略，`cmd` 会由系统 shell 执行。两个 POST 默认仅本机可用，`--allow-remote-validate` 会同时放开两者，包括命令执行能力。

```bash
node bench.mjs bots/hunter.mjs --suite quick --details
node bench.mjs bots/hunter.mjs --mode duel --maps 7,42 --rules default,heavy --opponents sniper --json
node bench.mjs --cmd "python3 bots/example-python.py" --suite quick --out report.json --history
node bench.mjs --all --suite quick --json

curl -s http://127.0.0.1:3000/api/benchmark
curl -s -X POST http://127.0.0.1:3000/api/benchmark \
  -H 'Content-Type: application/json' \
  -d '{"module":"bots/hunter.mjs","suite":"quick","includeRounds":true}'
```

| 套件 | 单挑地图 seed | 混战地图 seed | 规则档 | 总回合 |
| --- | --- | --- | --- | --- |
| quick | 0, 20261223 | 0 | default | 9 |
| standard | 0, 20261223, 7, 42 | 0, 20261223 | default, fast, heavy | 54 |
| full | 0, 20261223, 7, 42, 777, 123456, 314159 | 0, 20261223, 777 | default, fast, heavy | 93 |

- 单个目标的 CLI 默认 standard，`--all` 和 HTTP 默认 quick。GET 返回套件、规则参数和参考策略列表。POST 必须提供 `module` 或 `cmd` 之一，可选 `suite`、`mode`（duel / ffa / both）、`maps`、`ffaMaps`（uint32 数组）、`rules`、`opponents`、`timeoutMs`（20~1000 整数）、`includeRounds`（布尔，默认 false）。
- 每个规则档按对手、地图展开单挑，再按混战地图让所有对手同场。默认对手为 hunter、sniper、flanker、dodger，可给 `bots/*.mjs` 路径。对手标签、规则名称各自唯一，最多 7 个参考策略，混战至少 2 个，单次最多 256 回合。覆盖 maps 后未指定 ffaMaps 时，取 maps 前两张。CLI 对应 `--maps`、`--ffa-maps`、`--opponents`、`--rules` 均为逗号分隔列表。HTTP 还支持自定义规则项，如 `{"name":"耐久","values":{"damage":35,"maxHp":120}}`，参数按 4.1 节处理。
- 单个目标 CLI 的 `--json` 和 `--out` 含逐回合明细，`--history` 追加摘要到项目根目录 `bench-history.jsonl`。`--timeout` 单位毫秒（10~5000），`--verbose` 透传 stderr。每个策略进程在套件中复用，计时和比分逐局清零，`obs.round` 按计划递增并轮换出生位。策略需要自行清除上一局记忆。
- HTTP 校验与评测共享一个任务位。请求体上限 64 KiB，超限 413，错误参数或评测启动失败 400，禁止访问 403，方法不符 405，占用中 429。浏览器携带 Origin 时要求匹配 Host。断开请求会取消任务。运行中任一方超时、退出或命令非法，评测中止，返回 HTTP 200、`ok:false`、`error` 和 `rating:null`，仅保留已完成局。CLI 失败退出非零。

**如何读报告**

1. 检查 `ok` 和 `suite.rounds / suite.plannedRounds`。`protocol` 的延迟、超时和运行错误计数来自候选进程，严格字段检查及参考策略异常另见 `error` 和 `protocol.lastError`。p95 取升序第 ⌈0.95n⌉ 项。
2. `rating = 100 × (0.6 × winRate + 0.2 × survivalRate + 0.2 × damageShare)`，最后保留一位小数。平局算半胜，存活率按结束时是否存活，伤害占比为候选累计实际扣血量除以全场累计实际扣血量（分母为零时取零）。超时且多辆存活时按存活者本回合击杀数唯一最高判胜；并列或无击杀才平局（半胜）。结合 `timeoutRounds` 解读分数。默认、快速、重甲档的回合时限分别为 60、20、60 秒，无加时；保护上限按回合时限帧数再留 20 帧。历史评分未重算。
3. `overall` 和 `byMode/byOpponent/byMap/byRule` 用相同聚合口径，对手分组只计单挑。排名先看引擎胜者，再依次看存活、血量、分数、击杀、伤害、命中，完全相同则并列。`deathCauses` 按击杀者显示名汇总。`insights` 是启发式提示，比较分组至少要有两组各含两局。
4. `rounds[].analysis` 中 `fireAttempts` 是存活时请求开火的帧数。`shotsBounced` 是子弹反弹事件次数，`bounceRate` 为该局反弹事件数除以发射数，可大于 1；`shotsFired = shotsHit + shotsWall + shotsUnresolved`，`shotsWall` 是反弹次数用完后最终撞墙/出界消失的子弹数，`shotsUnresolved` 拆成射程耗尽的 `rangeEnds` 和局末在途的 `inFlightAtEnd`。`bouncedShots` 统计至少反弹过一次的弹数，`hitsAfterBounce` 统计反弹后命中数。命中率、最终撞墙率按总发射数加权，`avgBounces` 为每回合平均反弹次数。`hitsLanded/hitsTaken/kills/death` 给出事件时序，tick 从 1 开始。`stuckSeconds` 统计绝对油门大于 0.3 且单帧移动不足 0.05px 的时间，也可能是车体互挤。`reverseSeconds` 统计油门小于 −0.2 的时间。`distance` 为实际位移累计，`avgSpeed` 按存活帧数计算。评测规则档：default（默认一击必杀/反弹3/射程1600）、fast（高速速射/反弹4/射程1500）、heavy（慢速/4发击毁/反弹1/射程900/时限60s）。

---

### 7.4 自动实验（100 局数据分析）

`experiment.mjs` 用当前游戏引擎自动跑 N 局（默认 4 示例机器人、随机地图、默认规则），把每局完整过程数据、地图生成指标和汇总写到 `data/experiments/<实验名>/`：

```bash
node experiment.mjs --rounds 100 --out data/experiments/run-100-after
node experiment.mjs --rules '{"timeLimit":90,"intermission":3}' --rounds 100 --out data/experiments/run-100-control
```

- 每局 `round-XXX.json`：`seed/mapSeed/walls/mapMetrics`（墙数、斜向占比、四象限、出生/中央净空、freeRatio/maxRoute/maxDepth）、`rules`、`events`（含 bulletId/bouncesUsed/rangeEnd）、每车 `roundStats` 与延迟；`summary.json` 汇总回合时长、胜负原因、开火/反弹/命中/撞墙/卡墙、地图指标与异常局（超时/长局/高卡墙/0 命中）。
- 同 `--rounds` 与 `--seed-base`（默认 20261223）生成相同 seed 序列，便于改完引擎/地图后复跑对比（Before/After 示例见 `docs/experiments/100-rounds.md`）。
- 数据目录默认不提交 git（见 `.gitignore`），格式详见 `data/experiments/README.md`。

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

服务启动后默认 **待开始（idle）**，在观战页控制区操作：

| 控件 | 说明 |
| --- | --- |
| **开始 / 开始下一回合 / 重新开始** | 手动开始下一回合（快捷键 **空格**）；比赛打满 `rounds` 后变成「重新开始」（清零比分与回合数，从第 1 回合开始） |
| **暂停 / 继续** | 空格或主按钮控制实时对局和连开倒计时。输入框、按钮、折叠标题、可编辑区域和回放模式保留原有按键行为 |
| **结束本回合** | 对局进行中可点：立即结算本回合（`reason: "manual"`）；只剩 1 辆存活直接获胜，多人存活时按存活者本回合击杀数唯一最高判胜（并列/全灭平局） |
| **分数清零** | 随时可点（回放/切换阵容时禁用，点击后需确认）：清空累计得分、击杀、命中、伤害、胜/平/负与回合数，关闭当前对局，**应用当前（含待生效）规则、大逃杀/公平模式、固定地图或随机地图设置**并结束比赛，回到 `idle`（准备就绪），不自动开局；再点「开始」才从新比赛第 1 回合开始。保留当前阵容与自动连开开关；策略进程会重新启动以清空旧比赛内存，旧对局日志以 `reason:"reset"` 归档 |
| **自动连开** | **默认打开**：回合结束 → 默认 0.5 秒倒计时 → 自动开下一回合；空闲/等待时打开会立即开局；关闭后当前回合打完就停在“等待开始” |
| **公平模式** | 开启后每回合随机生成对称且开局全员互见的地图。锁定后可输入 1–8 位十六进制地图号，点「应用」换图 |
| **大逃杀模式** | 观战服务默认开启；回合开始 5 秒固定倒计时后安全区从中心收缩（18 秒缩到 0，不受击杀影响），圈外每秒 10 HP 并始终显示血量。只显示/允许已适配模型（模型带「大逃杀」标记）；可重复选择同一模型。对局中切换从下一回合生效，空闲时立即生效；不回写旧回放。安全区「收缩/消失」提示显示在画面顶部小条，不挡中央战区；重复模型名自动加 `-1`/`-2` 后缀 |
| **固定地图** | 勾选后每回合沿用当前地图（初始为默认图 #000000；随机回合中勾选则锁住当前随机图）；取消勾选后下一回合重新随机 |
| **坦克参数（默认折叠）** | 11 个滑条 + 数字输入：移动速度、车体转向、炮塔转速、开火间隔、子弹速度、子弹伤害、坦克血量、反弹次数、子弹射程、回合时限、连开间隔；改动下一回合生效，带“待生效”标记 |
| **恢复默认** | 全部参数恢复默认值（默认伤害 100 = 血量 100 一击必杀；反弹 3 次、射程 1600、回合时限 60 秒；无加时） |
| **出战坦克（在开始按钮上方，默认折叠）** | 打开后可搜索现役/历史模型，添加或移除 2~8 辆；「应用阵容」会重启策略进程、关闭旧对局回到待开始（保留规则与自动连开设置） |
| **侧栏本场排行** | 按胜场多、平局多、负场少（`roundWins / roundsDrawn / roundsLost`）排序，完全相同保留阵容顺序。前三名显示金、银、铜冠，空心圆表示已淘汰 |
| **历史对战** | 列出最近回合（回合、时间、胜者/平局、时长，悬停查看阵容），**点击可回放**该回合的逐帧动画；旧版本保存的、没有逐帧数据的回合标记「仅记录」；回放时有「暂停回放 / 继续回放、重播、返回实时」按钮，实时控件锁定 |
| **地图编号** | 显示当前 `#seed` 与「默认 / 随机 / 固定 / 回放」标记，便于复现 |

连开间隔使用本回合开始时的设置。中途修改不会重置当前倒计时，下一回合开始采用新值，结束后按新值等待。手动模式直接进入等待。全灭时 `roundEnd.reason="draw"`；超时/多人存活手动结束分别为 `reason="timeout"/"manual"`：按存活者本回合击杀数，唯一最高者获胜（`decidedBy="kills"`），并列/全灭为平局（`winnerId=null`，所有车 `roundsDrawn+1`，无胜者奖励）。最终总分相同时观战页显示并列第一。

对局阶段：`idle`（待开始）→ `playing`（进行中）→ `intermission`（自动连开倒计时默认 0.5s）或 `waiting`（手动等待开始）→ 下一回合；打满回合上限为 `finished`。回合间隔/等待期间 `think` 不调用。

### 8.4 数据与控制接口

| 方法 路径 | 说明 |
| --- | --- |
| `GET /` | 观战页（Canvas 实时渲染 + 积分榜/回合/倒计时 + 控制/参数面板） |
| `GET /api/state` | 最新状态 JSON（结构见下） |
| `GET /api/history?limit=N` | 最近 N 条历史回合列表：`matchId,file,round,startedAt,roundTime,reason,winnerName,players[],replayable,wallCount`（旧回合 `replayable:false`） |
| `GET /api/history/round?matchId=&file=` | 取该回合完整记录（含 `replay.frames` 20Hz 逐帧快照；无回放数据时仅返回结果/事件） |
| `GET /api/lineup` | 列出可选出战模型（现役 + 历史版本，含 name/color/author/description/group/module/battleRoyale）、当前已选阵容、数量上下限（2~8）与 `battleRoyale` 状态。大逃杀开启时 `available` 只返回 `battleRoyale:true` 的已适配模型；关闭时返回全部并带标记 |
| `POST /api/lineup` | `{"modules":["bots/versions/codex-v42.mjs", ...]}` 切换阵容：校验 2~8 个合法模块（**允许重复**），大逃杀开启时拒绝未标记 `battleRoyale:true` 的模型；启动新策略进程/引擎，关闭旧对局并回到待开始（自动连开/规则/固定地图/公平模式保留）；返回 `{ok,state}` 或错误 |
| `GET /api/stream` | SSE 实时流，每个模拟帧一条 `data: <JSON>\n\n`。每个连接的首帧是完整状态（同 `/api/state`）；后续帧只含动态字段，`settings / bots / walls / arena / rules / timeLimit / timeoutMs / roundLimit` 仅在变化时随帧重发。请求带 `Accept-Encoding: gzip` 时响应为逐帧 flush 的 `Content-Encoding: gzip` 流（浏览器 EventSource 自动协商并解压）。接入第三方客户端时请把后续帧合并到最后一份完整状态上，或直接轮询 `/api/state` |
| `GET /api/health` | 健康检查：`{ok,tick,round,phase,auto,fixedMap,fairMap,battleRoyale,mapSeed,rules,zone,bots[]}` |
| `POST /api/control` | `{ "action": "start" }`：手动开始下一回合（`finished` 时清零重新开始；`playing`/`intermission`/`paused` 中返回 `started:false`）；`{ "action": "end" }`：手动结束当前回合（仅 `playing` 有效，返回 `ended`）；`{ "action": "reset" }`：清零累计比分与回合数、关闭当前对局，应用当前/待生效规则与地图/公平模式配置并回到 `idle` 待开始（不自动开局；任意阶段可用，返回 `{ok:true,reset:true,phase:"idle",round:0,mapSeed}`；重建策略进程与日志，旧对局以 `reason:"reset"` 归档；随后 `start` 从第 1 回合开始）。另支持 `pause` 和 `resume`，见下文 |
| `POST /api/settings` | 见下 |
| `GET /api/benchmark` / `POST /api/benchmark` | 套件信息 / 自测评测（见第 7.3 节） |
| `POST /api/validate` | 策略校验（见第 7.2 节） |

`POST /api/settings` 请求体（字段都可选，可组合）：

```json
{ "auto": true, "fixedMap": true, "fairMap": true, "battleRoyale": true, "mapSeed": 42, "rules": { "speed": 220, "fireCooldown": 0.4, "damage": 60, "timeLimit": 60 }, "resetRules": false }
```

- `fairMap` 为布尔值。待开始时立即预览，其他阶段从下一回合（含自动连开、重新开始）生效。切换阵容后按新设置预览。解除固定后下一局重新抽种子，关闭公平模式后恢复普通生成器。
- `mapSeed` 仅在固定地图开启时可传，取整数 0–4294967295，例如 42 对应页面的 #00002A。固定时切换模式保留编号。服务将公平开关与锁定的公平种子原子写入 `data/fair-map.json`（可用 `TANK_MAP_SETTINGS` 指定路径），普通模式的固定状态仍只在进程内保留。
- `settings.fairMap` 和 `settings.fixedSeed` 表示下一局设置（未固定时为 null 的是 fixedSeed）。`current.fairMap`、状态快照和健康检查顶层的 `fairMap` 表示当前地图。原有 `mapSeed` 始终表示当前地图号。
- `auto`：自动连开开关（布尔）；`fixedMap`：固定地图开关（布尔）。
- `battleRoyale`：大逃杀模式开关（布尔）；待开始时立即生效，其他阶段从下一回合开始生效；观战服务默认 true，服务重启后回到开启；`resetRules` 不会关闭它，需显式传 `battleRoyale:false`。若当前阵容含未适配模型，把 false 切成 true 会返回 400，需先切换到全部带 `battleRoyale:true` 标记的模型。
- `rules`：任意可调参数键 → 数字（键见 4.1 表，未知键返回 400）；越界值由宿主裁剪并按步进取整；**下一回合生效**。
- `resetRules: true`：全部参数恢复默认（与 `rules` 同时给时以 `resetRules` 为准）。
- 返回 `{ ok: true, settings: {auto,fixedMap,fairMap,fixedSeed,battleRoyale,mapSeed,pendingRules}, current: {phase,round,fairMap,mapSeed,rules,battleRoyale} }`；参数或方法错误返回 400/405，保存失败返回 500。

设置接口只接受参数表中的 11 个键；`overtime` 已移除（传未知参数返回 400）。`timeLimit` 默认 60 秒。设置接口按字段更新，省略的键保留待生效值。

**实时暂停与继续** 通过 `POST /api/control` 发送 `{"action":"pause"}` 或 `{"action":"resume"}`，影响所有实时观众。返回 `{ok:true,changed,phase,round}`。仅 `playing` 和 `intermission` 可暂停，仅 `paused` 可继续。阶段不适用或重复请求返回 HTTP 200、`changed:false`，不推进回合。暂停时 start 和 end 均无效。

- 暂停后 `phase="paused"`，快照的 `pausedFrom` 记录原阶段，其他时候为 `null`。SSE 保持连接。停止推进 tick、比赛时间、回合时间和间隔倒计时，不发送新观测。已发出的策略请求可完成，结果留给恢复后的同一帧。日志和回放只记录模拟时间的推进。
- 继续时回到原阶段。若暂停连开倒计时后关闭了自动连开，继续时进入 `waiting`。暂停期间修改规则仍在下一回合生效。
- `roundKills` 是本回合按发生顺序累积的 `{tick,shooterId,targetId}` 数组，新回合清空。观战页按首条判定首杀，同一射手相邻击杀间隔不超过 4 秒即连杀。回放使用日志里的 `kill` 事件和回合起始 tick，暂停回放仅影响本地。

状态 JSON（`/api/state` 全量；SSE 见上）：`engine.snapshot()` + `bots[]`（name/color/author/description/errors/timeouts/dead/lastError）+ `timeoutMs` + `roundLimit` + `settings{auto,fixedMap,fairMap,fixedSeed,battleRoyale,mapSeed,pendingRules,defaults,tuning}`。快照包含：`phase`、`round`、`mapSeed`、`walls`、`rules`（当前生效，含 `zone`）、`tanks[]`（含 score/kills/roundWins/hits/damage）、`bullets[]`（含 bouncesLeft/traveled/range）、`scores`、`lastRoundEnd`、`zone`（安全区状态，同 `obs.zone`）、`events`（`shot / bounce / hit / kill / wallHit / rangeEnd / roundStart / zoneStart / zoneFinal / roundEnd / intermissionOver / matchEnd`）。

### 8.5 对局数据落盘（固定目录 `data/matches/`）

服务每开一场对局，自动在固定目录新建 `data/matches/<matchId>/`：

| 文件 | 内容 |
| --- | --- |
| `meta.json` | 对局配置：机器人名单（名称/颜色/来源/作者）、超时、回合上限、默认参数与可调参数范围 |
| `round-0001.json` … | **每回合完整过程数据**：`fairMap`（旧记录缺省为 false）、`mapSeed`、`walls`、`rules`（含 `zone`）、`roundTime`、`roundEnd`（reason/winner/scores）、按 tick 排序的 `events[]`、每辆坦克的 `roundStats` 与 `totalStats`（含 `roundsWon/roundsDrawn/roundsLost`），以及 `replay`（20Hz 逐帧快照：坦克位置/炮塔/存活/HP、子弹位置/速度/是否反弹；大逃杀回合的帧还带 `z:[radius, phase]`；供网页历史回放） |
| `summary.json` | 对局结束（打满回合上限或服务关闭）时写入：总览、各机器人累计统计、回合文件列表；中途关服时进行中的回合记为 `round-XXXX-incomplete.json` |

直播快照与观测里的 `roundTime` / `timeLeft` 按回合时限计算，v2.11.0 起不再产生顶层 `overtime`。SSE 每帧携带动态时钟。

- `roundEnd`、`lastRoundEnd`、回合文件、汇总回合和历史列表包含 `decidedBy`：`"elimination"`（最后独活）、`"kills"`（多车存活时存活者本回合击杀唯一最高）或 `null`（平局）。`winnerId/winnerName/winnerColor` 在 `timeout`/`manual` 击杀判胜时也有值；平局仍为 `null` 且 `roundsDrawn+1`，胜者 `roundsWon+1`（其他车 `roundsLost+1`）。
- 加时参数、`overtimeStart` 事件和 `overtime` 观测字段在 v2.11.0 移除；旧对局记录中的加时字段不回写，历史回放仍按记录恢复旧加时画面，显示「加时到点 · 平局」等旧标签。新对局超时标签按记录区分「超时 · 击杀最多获胜」与「超时 · 平局」。

目录说明见 [data/matches/README.md](../data/matches/README.md)。这些记录默认不提交 git（见 `.gitignore`），是后续分析地图质量、卡墙、空枪、超时与迭代策略的数据来源；评测环境 `bench.mjs` 的报告可用 `--out data/bench/<名字>.json` 存到旁边的 `data/bench/`。

---

## 9. 辅助库 `bots/lib/kit.mjs`（可直接 import）

| 函数 | 说明 |
| --- | --- |
| `clamp(v, lo=-1, hi=1)` | 数值裁剪（非法数字归 0） |
| `norm(a)` / `diff(from, to)` | 角度归一化到 `[-π, π)` / 从 from 到 to 的最短角差 |
| `dist(a, b)` | 两点距离（对象需有 x,y） |
| `turretWorld(t)` | `norm(t.angle + t.turretAngle)` |
| `steerTo(current, target, gain=2.4)` | 比例控制转向量 |
| `leadAngle(me, enemy, bulletSpeed)` | 按目标当前速度求截击点并返回瞄准世界角（`bulletSpeed` 请传 `obs.rules.bullet.speed`） |
| `nearestOnSegment(px,py,x1,y1,x2,y2)` / `distPointSegment(px,py,w)` / `segmentDistance(a,b)` | 点到线段最近点、点到胶囊中心线距离、两线段最短距离 |
| `hasLOS(walls, x1, y1, x2, y2, pad=0)` | 两点连线是否被胶囊墙挡住（小于等于 `t/2 + pad` 算挡住） |
| `rayDist(walls, arena, x, y, angle, maxDist=120, bodyRadius=16)` | 沿角度到最近墙/边界的距离（胶囊墙按 `t/2 + bodyRadius` 扩张） |
| `wallAvoid(walls, arena, me, desired, look=80)` | 朝 desired 被挡时挑最空偏角，返回 `{turn, heading, blocked, clearance}` |
| `incomingThreat(me, bullets, radius=16, horizon=0.9)` | 扫描来袭子弹，返回最危险的一枚或 `null`（`{bullet,time,miss,danger,score}`） |

辅助库只是数学/几何工具，不提供任何规则特权；你可以不用它，甚至用别的语言重写（墙体格式 `{x1,y1,x2,y2,t}` 即可）。

---

## 10. 策略思路与注意事项

- **别写死地图/参数**：每回合地图和参数都可能变（随机地图 + 观战页调整）。所有墙体判断都用 `obs.walls`，所有速度/冷却/伤害/血量都用 `obs.rules`（或 `obs.me` 里的常量字段）。默认一击必杀，中弹一次就出局——躲子弹比站桩对枪重要。
- **瞄准**：子弹飞行需要时间（例如 400px 约 0.83s），用 `leadAngle` 或自己算截击；也可预判对手拐弯/绕圈的习惯。
- **走位**：撞墙会减速/卡住；用前向探测 + 沿墙滑行；斜墙/折线很常见，注意 `wallAvoid` 只看正前方，必要时多探几个方向。
- **躲子弹与反弹**：`incomingThreat` 按相对速度找最近会命中你的子弹，提前横向闪或反向；子弹会沿斜墙/边界反弹最多 `obs.rules.bullet.bounces` 次、总射程 `rules.bullet.range`，可以算折射角打拐角目标，也要防对手的反弹弹道；`bullets[i].bouncesLeft` 告诉你该子弹还能弹几次，`traveled/range` 可判断它还剩多少射程。
- **地形与卡墙**：墙是圆头胶囊（`{x1,y1,x2,y2,t}`），随机图不对称、斜墙多，是天然的反弹镜面；虽然生成器已排除死胡同/口袋与孤立区，策略仍要自己避障。真被卡住/拖时间时，操作者可以点「结束本回合」或调低「回合时限」。
- **性能**：`think` 每帧只有 80ms 预算（实测几毫秒就够），重计算/搜索放到 `init` 或缓存；不要同步 sleep；不要做阻塞 I/O。
- **健壮**：处理没有敌人/自己已阵亡/目标在墙后等情况；不要让 `think` 抛错。每帧返回完整对象更清晰。
- **记忆**：`init()` 返回的对象会一直传回给你，可存目标 id、巡逻方向、上帧位置等；换回合记得检查 `obs.round`（地图、参数可能都换了）。
- **确定性**：引擎完全确定；随机地图由宿主按种子生成；策略里用 `Math.random()` 也可以，但固定种子/无随机更容易复盘调试。
- **不要输出到 stdout（非 JS 进程）**：那会污染协议；日志写 stderr。

---

## 11. 常见问题

**Q：能不能改射速/移速/血量，或带“强化”进场？**
不能。规则只在宿主的 `engine.mjs` 里；命令只有 4 个字段，越界值被裁剪，未知字段被丢弃，校验器直接判不过。每回合生效的参数只能由人在观战页控制区或宿主控制接口统一调整，且所有坦克共用同一套值。

**Q：为什么我一发就死 / 一发就赢？**
默认 `damage = 100`、`maxHp = 100`，命中一次就击毁。想多扛几发，在观战页把「坦克血量」调高或把「子弹伤害」调低（下一回合生效）；策略请读 `obs.rules` 自适应，不要假设 5 发才死。

**Q：地图为什么和上一回合不一样？怎么固定？**
默认每个新回合随机换一张不对称地图（斜墙/折线/丁字/十字等结构散在四个象限，见第 0 节）；勾选观战页「固定地图」后沿用当前地图，取消勾选后重新随机。手动点「开始」也会按当前模式换图。策略必须读 `obs.walls`。

**Q：子弹怎么反弹？默认能弹几次？**
撞到胶囊墙或场地边界时按法线镜面反射（`vx/vy` 更新），每次消耗 1 次 `bouncesLeft`；`bouncesLeft=0` 时再撞墙/出界就消失（事件 `wallHit`），总飞行距离达到 `range` 也会消失。默认 `bounces=3`、`range=1600`，可在观战页或 `POST /api/settings` 的 `rules.bounces` / `rules.range` 调整（下一回合生效，所有坦克相同）。

**Q：坦克被墙卡住 / 一局拖太久怎么办？**
观战页右侧「结束本回合」按钮（或 `POST /api/control {"action":"end"}`）会立刻结算：只剩 1 辆存活直接获胜；多人存活按存活者本回合击杀数唯一最高判胜（并列/全灭平局）。也可以把「回合时限」`timeLimit` 调短（默认 60s，可调 10~300s，下一回合生效）；没有加时参数。地图生成器已通过连通性、口袋深度、出生净空和覆盖分布约束尽量避免地形困车。

**Q：对局过程数据存在哪里？**
在固定目录 `data/matches/<matchId>/`：`meta.json`、`round-XXXX.json`（完整事件时间线 + 每辆车 process 统计）、`summary.json`；说明见 [data/matches/README.md](../data/matches/README.md) 与第 8.5 节。

**Q：校验失败了怎么看原因？**
CLI 会逐项打 ✓/✗；HTTP 返回 `checks[]`，看 `ok:false` 那项的 `detail`。常见：`未知字段 speed`、`throttle=5 超出 [-1,1]`、`think() 必须同步返回…`、`响应超过 80ms`、`不允许从 bots/ 外部导入文件`、`think 抛错 …`。

**Q：怎么本地找问题？**
`node simulate.mjs --match config/xxx.json --rounds 1 --verbose`（默认图/默认参数；`--verbose` 会把策略 stderr 打出来）；或把策略加到测试配置后用 `validate.mjs` 的冒烟对局（随机图 + 非默认参数）看伤害/击杀统计。`node validate.mjs --cmd "..."` 对 Python 等同样适用。

**Q：可以超过 4 个 AI 一起打吗？**
可以，2~8 个，自由混战；4 人每回合随机换四角（免费混战），2/3 人随机角，5~8 人随机四角+边中点；地图生成保证出生点附近无墙且连通。

**Q：服务重启后策略文件/参数会热加载或保留吗？**
不会。修改策略/配置后重启服务。启动时会把所有策略子进程拉起并握手；任何一个失败，服务会报错退出（先用校验程序排查）。启动后状态为待开始、默认地图、默认参数、手动模式。

**Q：端口被占用？**
`--port 3010` 换一个；服务默认监听 `0.0.0.0`，只允许本机访问用 `--host 127.0.0.1`。校验接口始终默认只允许本机调用（除非显式 `--allow-remote-validate`）。

**Q：这是安全沙箱吗？**
不是操作系统级沙箱。策略子进程以当前用户身份运行；协议上它无法修改宿主里的规则/状态、也无法看到未公开数据，但请不要运行来源不明的代码。
