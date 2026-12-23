# data/matches —— 对局数据与过程明细（固定目录）

观战服务（`node server.mjs`）每开一场新对局，会自动在这里新建一个目录：

```text
data/matches/
  match-20261223-203512-123/
    meta.json                 本场配置：机器人、超时、默认参数/可调范围、对局上限
    round-0001.json           第 1 回合完整过程数据（每回合一个文件）
    round-0002.json
    ...
    summary.json              本场总览：各机器人累计得分/击杀/伤害、回合列表、结束原因
```

## 每个 round-XXXX.json 里有什么

| 字段 | 说明 |
| --- | --- |
| `round` / `mapSeed` / `walls` / `rules` | 回合号、地图种子、墙体（胶囊线段 `{x1,y1,x2,y2,t}`）、当回合生效的完整规则（含可调参数如反弹次数/射程/时限） |
| `roundTime` / `roundEnd` | 回合实际时长与结算：`reason`（elimination / timeout / manual / draw）、胜者、累计得分 |
| `events[]` | 按时间顺序的完整过程事件：`{tick,time,type,x,y,...}`。`type` 包括 `shot`（开火）、`bounce`（子弹撞墙/边界反弹）、`wallHit`（反弹次数用完后再次撞墙）、`rangeEnd`（射程耗尽）、`hit`（命中：shooterId/targetId/damage/hp）、`kill`（击毁）、`roundStart`、`roundEnd` |
| `tanks[].roundStats` | 每辆坦克本回合统计：`shots` 开火数、`bounces` 反弹次数、`wallHits` 最终撞墙数、`hits` 命中数、`damageDealt` / `damageTaken`、`kills` / `deaths`、`killList` / `hitList` / `hitTakenList` 明细（含 tick/时间/坐标）、`distance` 行驶距离、`stillSeconds` 静止时长、`stuckSeconds` 疑似卡墙时长（绝对油门 >0.3 且单帧位移 <0.05px）、`rangeEnds` 射程耗尽数、`hitsAfterBounce` 反弹后命中数、`aliveSeconds`、`deathTime` |
| `tanks[].totalStats` | 截至本回合结束的累计得分/击杀/阵亡/伤害/命中 |
| `incomplete` | 若服务在回合中途关闭，会写 `round-XXXX-incomplete.json` 并标记 `true` |

## 怎么用

- 调引擎 / 看地图是否影响对战：用 `round-*.json` 里的 `walls` + `events` + `roundStats` 分析卡墙（`stuckSeconds`）、空枪（`shots - hits - wallHits`）、超时（`roundEnd.reason === "timeout"`）等。
- 快速看某回合谁赢、为什么：

```bash
ls -t data/matches | head -1                      # 最新一场
python3 - <<'PY'
import json, glob, os
d = sorted(glob.glob("data/matches/match-*"))[-1]
for f in sorted(glob.glob(os.path.join(d, "round-*.json"))):
    r = json.load(open(f))
    e = r.get("roundEnd") or {}
    print(f, "round", r["round"], "seed", r["mapSeed"], "winner", e.get("winnerName"), "reason", e.get("reason"), "time", r["roundTime"])
PY
```

- 用 AI 做策略迭代：评测环境 `bench.mjs` 的完整报告可用 `node bench.mjs bots/xxx.mjs --out data/bench/<name>.json` 存到这里旁边的 `data/bench/`；对战记录本身在 `data/matches/`。

> `data/matches/` 下的对局记录默认不提交 git（见 `.gitignore`），只保存在本机磁盘；本 README 会提交。
