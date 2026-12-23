# data/experiments —— 自动实验数据集（固定目录）

`experiment.mjs` 自动跑 N 局，把每局过程数据、地图生成指标与汇总写到 `data/experiments/<实验名>/`：

```bash
node experiment.mjs --rounds 100 --out data/experiments/run-100-local
node experiment.mjs --rounds 100 --out data/experiments/run-100-local-repeat   # 使用新目录，保留已发布基线
```

每个实验目录包含：

| 文件 | 内容 |
| --- | --- |
| `meta.json` | 实验配置：轮数、seed 序列、规则、匹配配置、机器人、git commit 和 gitDirty 工作区标记 |
| `round-001.json`… | 每局完整过程：`seed / mapSeed / walls / mapMetrics`（墙数、总长、斜向占比、四象限墙长、出生/中央净空、可行面积 freeRatio、maxRoute、maxDepth）、`rules`、`events`（shot/bounce/wallHit/rangeEnd/hit/kill 含 bulletId 与 bouncesUsed）、每辆坦克的 `roundStats`（开火/反弹/命中/反弹后命中/受击/击杀/卡墙秒数/移动距离/瞄准时长等）与延迟 |
| `summary.json` | 汇总：胜负与原因分布、回合时长分布、全体与分机器人开火/命中/反弹/撞墙/卡墙/走位统计、地图指标统计、异常局清单（超时/平局/长局/高卡墙/0 命中） |

同 `--rounds` 与 `--seed-base`（默认 20261223）会生成相同 seed 序列，便于优化前后对比。数据默认不提交 git（见 `.gitignore`）。

## 复现实验和读数

保留原始 `run-100-before`，重跑时使用新目录。第 1 局为风车图 seed 0，第 2 局固定为 20261223，其余由 seed-base 决定。相同 seed 只保证同版本布局一致。复盘要保存实际墙段、参数、引擎与策略版本。`gitDirty=true` 表示记录的 HEAD 未包含所有工作区改动。

- `summary.maps` 包含风车图。只看随机图时筛选 `seed !== 0` 并另外检查回退。地图统计按 10px 网格测量坦克中心可行面积，斜向比按墙长加权后逐图平均。
- 保留旧版时间统计口径。先把单局秒数保留两位小数，排序后按从零开始的 `floor(n*q)` 取值（最多取末项）。100 局的 median 和 P95 对应第 51、96 项。实验跳过自动连开等待。
- `shots.bounces` 是反弹事件数，`bounceRate` 为每发平均反弹次数，`bouncedShots` 为至少反弹一次的弹数。`bouncedHitShare = hitsAfterBounce / hits`。保留 `unresolved = total - hits - wallHits = rangeEnds + inFlightAtEnd`。新记录可按 `bulletId` 串起开火、反弹和终点，击杀与致命命中只算一次。旧数据的 shot 缺 ID，bounce 缺累计次数，也没有 rangeEnd。
- 实验的 `stillSeconds` 与 bench、观战日志的 `stuckSeconds` 都要求绝对油门 >0.3 且单帧位移 <0.05px，可能包括车体互挤。观战日志另保留含主动停车的 `stillSeconds`。

## 历史同序列 100 局对比（本轮调整前）

| 指标 | run-100-before | run-100-after |
| --- | ---: | ---: |
| 时限 / 自动连开间隔（秒） | 90 / 3 | 45 / 1.5 |
| 平均 / 中位 / P95 / 最长（秒） | 2.48 / 1.75 / 6.35 / 8.32 | 2.93 / 2.65 / 5.75 / 10.72 |
| 不足 2 秒的回合 | 56 | 38 |
| 超时 / 平局 / 疑似卡墙秒数 | 0 / 1 / 0 | 0 / 0 / 0 |
| 开火 / 至少反弹一次 / 反弹事件 | 945 / 463 / 739 | 1008 / 576 / 1007 |
| 反弹后命中 / 命中 | 20 / 301（6.64%） | 31 / 300（10.33%） |
| 最终撞墙 / 未结算 | 175 / 469 | 274 / 434（耗尽 60，在途 374） |
| 合法 / 回退 | 100 / 0 | 100 / 0 |
| 99 张随机图平均墙数 / 可行比例 / 斜向比 | 14.44 / 91.73% / 71.20% | 18.68 / 88.42% / 66.68% |
| 最大绕路路径 / 最大窄支路深度（px） | 760 / 40 | 780 / 20 |

旧版在接头处可能把已封闭格覆盖成窄通道。用修正后的校验器复查原始 99 张随机图，平均可行比例为 91.00%，最大深度 20px。因此同口径下可行比例降低约 2.58 个百分点，最大深度持平。基线第 71 局在 tick 10247、10266 各阵亡一车，最后两车在 10355 同帧互杀。

新地图配旧时间参数（`--rules '{"timeLimit":90,"intermission":3}'`）对照 100 局，墙体与完整事件逐局相同。反弹仍为 2 次，射程仍为 1200px。这组样例的对战变化来自地图，不能据此推断其他策略的胜率或超时率。

## 节奏与反弹实验

- [本轮报告](../../docs/experiments/pacing.md)对比旧基线 run-100-after 和 run-100-pacing-after。100 局平均时长从 2.93 秒增至 14.46 秒，反弹命中占比从 10.33% 增至 21.07%。保留两个旧目录，复跑请指定新的 --out。
- pacing-maps-before.json、pacing-maps-after.json 对比各自尺寸与射程下的 1,000 图。pacing-maps-10000.json 为新图扩展检查。groupCounts 记录结构数分布。lanes 中 pairs 为分母，wallPaths 为一跳线路条数，其余为满足条件的点对数。wallOne 只计场内反射，wallTwo 要求两跳中至少一跳用到场内墙，anyOne 和 anyTwo 包括纯边界，either 表示一或两跳，multi 表示至少两条线路。
- 逐局 mapMetrics 增加 groups 和 lanes。summary 增加 arena、protocol.errors、maps.lanes 和 perBot 各车的 aliveSecondsPerRound。实验逐帧检查原始命令，异常时中止，旧记录缺少新增字段时按未知处理。
- pacing-ai-*.json 为四个策略入口的 quick 和 standard 原始报告。pacing-ai-ffa/ 为 config/pacing-ai.json 的 30 局四强同场数据。归档入口单独命名，防止同名胜场互相覆盖。以上原始数据沿用本机忽略规则。
