# 游戏本身优化记录：100 局实测 Before / After（Codex）

> 数据：`data/experiments/run-100-before/`（原始分析 `run-100-before/ANALYSIS.md`，已复制到 `docs/experiments/run-100-before-analysis.md`）、`data/experiments/run-100-after/`；同 4 个示例机器人、同 seed 序列（默认图 seed0 + 20261223 + 98 随机）。

## 发现问题 → 修复

| 数据发现 | 优化 |
|---|---|
| 地图偏空：freeRatio 0.898~0.930 贴近上限，墙 9~20 段（avg 14.4） | 独立结构 4~6 组 → **7~9 组**，随机图可行比例上限收紧到 **≤90%**（实测 avg 88.42%，墙 12~27 段，avg 18.68） |
| 校验器网格缓冲区在墙体接头处覆盖已有障碍格（导致 maxDepth 假性贴 40 上限） | 修复网格标记；复查旧图同口径 maxDepth=20、freeRatio 91.0%，新图 avg 88.4% |
| 增加墙体会造成出生点到中央多层遮挡 | 放置结构时前置检查遮挡；保持出生净空≥80、中央净空≥70、墙间距≥64、连通/无死胡同/绕路限制 |
| 平均回合 2.48s，但自动连开间隔 3s（比一局还长），默认时限 90s 远高于实测 max 8.32s | 默认间隔 **3s → 1.5s**，新增宿主可调参数 `intermission`（0.5~10s）；默认 `timeLimit` **90s → 45s**（10~300s 可调） |
| 反弹弹丸在观战页与事件里难以追踪 | 事件补 `bulletId` / `bouncesUsed`，新增射程耗尽 `rangeEnd`；观战页直射弹黑色、已反弹弹橙色 |
| 平局/总分相同展示有歧义；结算帧日志漏统计；重新开始覆盖旧日志；长实验占内存 | 全灭显示平局、同分显示并列第一；matchlog 修正结算帧移动/存活统计并区分静止/疑似卡墙；重开新目录；experiment 仅内存保留汇总所需数据 |

保留所有用户指定语义：策略固定 4 字段接口、默认一击必杀（伤害 100=血量 100）、子弹反弹（默认 2 次 / 射程 1200px）、所有坦克共用可调参数、参数/地图只能宿主改、手动开始/自动连开/固定地图/结束本回合/回合时限、validate / bench / HTTP 接口、data/matches 固定目录。默认地图 seed 0 仍是 12 段风车图（对称基准 + 直角反弹测试）；示例机器人策略未改。

## Before / After 关键指标（同 seed 序列）

| 指标 | Before | After |
|---|---|---|
| 完成局数 / 合法图 / 回退 | 100 / 100 / 0 | 100 / 100 / 0 |
| 超时 / 平局 / 疑似卡墙 | 0 / 1 / 0s | 0 / 0 / 0s |
| 回合时长 avg / median / p95 / max | 2.48 / 1.75 / 6.35 / 8.32s | 2.93 / 2.65 / 5.75 / 10.72s |
| 不足 2 秒回合 | 56 | 38 |
| 平均墙段 / 范围 | 14.44 / 9~20 | 18.68 / 12~27 |
| 平均可行比例 / 范围 | 91.73% / 89.82~93.00% | 88.42% / 85.47~90.00% |
| 平均斜向墙长占比 | 71.20% | 66.68% |
| 开火 / 命中 / 最终撞墙 / 未结算 | 945 / 301 / 175 / 469 | 1008 / 300 / 274 / 434（射程耗尽 60 + 局末在途 374） |
| 至少反弹一次子弹 / 反弹事件 | 463 / 739 | 576 / 1007 |
| 反弹后命中 / 占全部命中 | 20 / 6.64% | **31 / 10.33%** |
| 自动连开间隔 / 默认时限 | 3s / 90s | **1.5s / 45s** |

对照实验：新地图配旧时间参数（timeLimit=90, intermission=3）跑 100 局，墙体与完整事件时间线逐局相同 → 本批对战变化来自地图布局，缩短时限没有截断任何一局，连开间隔只影响观战等待。
示例机器人胜场（After）：游走 89、狙击 5、猎手 1、包抄 5、平局 0；游走仍占优，属于示例策略差异，未针对策略改规则。

## 验证结果

- `node --test test/*.test.mjs`：**42/42 通过**（新增 matchlog 测试等）
- `node validate.mjs --all`：**4/4 通过**（零超时零异常）
- `node map-stats.mjs 1000` / `10000`：**1000/1000、10000/10000 合法，零回退**，生成约 0.7s（1000 张）
- `node bench.mjs bots/hunter.mjs --suite quick`：9 局完成，协议零异常
- `node experiment.mjs --rounds 100 --out data/experiments/run-100-after`：100 局完成
- 复跑命令：`node experiment.mjs --rounds 100 --out data/experiments/run-100-before`（同 seed 序列可复现）

原始数据（本机、gitignore）：`data/experiments/run-100-before/` 与 `data/experiments/run-100-after/`，含 `meta.json`、`summary.json` 与 100 个 `round-XXX.json`；每局含 `walls`、`mapMetrics`、`rules`、完整 `events`（bulletId/bouncesUsed/rangeEnd）、每车 `roundStats` 与延迟。
