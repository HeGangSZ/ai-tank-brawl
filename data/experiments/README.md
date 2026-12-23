# data/experiments —— 自动实验数据集（固定目录）

`experiment.mjs` 自动跑 N 局，把每局过程数据、地图生成指标与汇总写到 `data/experiments/<实验名>/`：

```bash
node experiment.mjs --rounds 100 --out data/experiments/run-100-before
node experiment.mjs --rounds 100 --out data/experiments/run-100-after   # 改完引擎后同 seed 序列复跑对比
```

每个实验目录包含：

| 文件 | 内容 |
| --- | --- |
| `meta.json` | 实验配置：轮数、seed 序列、规则、匹配配置、机器人、git commit |
| `round-001.json`… | 每局完整过程：`seed / mapSeed / walls / mapMetrics`（墙数、总长、斜向占比、四象限墙长、出生/中央净空、可行面积 freeRatio、maxRoute、maxDepth）、`rules`、`events`（shot/bounce/wallHit/hit/kill 含 bulletId 与 bouncesUsed）、每辆坦克的 `roundStats`（开火/反弹/命中/反弹后命中/受击/击杀/卡墙秒数/移动距离/瞄准时长等）与延迟 |
| `summary.json` | 汇总：胜负与原因分布、回合时长分布、全体与分机器人开火/命中/反弹/撞墙/卡墙/走位统计、地图指标统计、异常局清单（超时/平局/长局/高卡墙/0 命中） |

同 `--rounds` 与 `--seed-base`（默认 20261223）会生成相同 seed 序列，便于优化前后对比。数据默认不提交 git（见 `.gitignore`）。
