# AI 自迭代策略记录（DeepSeek / Codex）

当前冠军为 **[Codex · v40](iterations/codex-round4.md)** 和 **[DeepSeek · v56](iterations/deepseek-round4.md)**。下方前两轮使用历史规则，紧凑地图结果见[第三轮实测](iterations/codex-round3.md)与 [DeepSeek 第三轮](iterations/deepseek-round3.md)。

> **第二轮（游戏节奏/反弹地图升级后，2026-12-23 晚）**：Codex 先把游戏本身从 2.93s 回合拉到 14.46s（场地 1400×900、墙 33 段、坦克 95/炮塔 1.4/子弹 160/冷却 1s/反弹 3 次/射程 1600，见 [pacing.md](experiments/pacing.md)），再让两模型各自带历史数据 + 新开 10~20 局混合参数数据再迭代 **20 轮**（v15→v34）：
>
> | 模型 | 最终版本 | 本轮 20 轮评测 | 最终 Quick | 最终 Standard（54 局） |
> |---|---|---|---|---|
> | Codex | **Codex · v34** | 每轮 20 局（default/fast/heavy + 每轮额外自定义参数档 sprint/rail/short/maze，共 400 局），评分 83.1~95.8 | **96.7**（9-0-0） | **96.3**，**54 胜 0 平 0 负（100%）**，三规则档/四对手/单挑混战全 100% |
> | DeepSeek | **DeepSeek · v34** | 每轮 30 局（4 图 × 4 对手 × default/fast/heavy 混合；v15–19 为 15 局），共 570+ 局，记录负经验迭代 | **77.2**（7-2） | **85.1**（48 胜 0 平 6 负；对 hunter/sniper/flanker 100%，dodger 67%，FFA 67%） |
>
> 正面单挑（4 图 × 3 规则，12 局）：**Codex · v34 12 胜 0 负 DeepSeek · v34**（反向视角 DeepSeek 3 胜 9 负）→ **Codex · v34 在当轮领先**。
> 全部 v14–v34 版本源码已归档 `bots/versions/`（42 个），开局可用 `lineup.mjs` 自动（两模型最强冠军 + 随机 2 个旧版本）或手动选阵，见 [docs/versions-and-lineup.md](versions-and-lineup.md)。逐轮详情：[deepseek-round2.md](iterations/deepseek-round2.md)、[codex-round2.md](iterations/codex-round2.md)。
> 备注：Codex 完成 v34 全部 20 轮与归档后触发 ChatGPT 用量上限（未及自写 NOTES/最终报告，报告由逐轮 JSON 汇总并补跑；页面内选阵面板待其恢复后接上，当前用独立选阵工具）。Claude 仍因上游 429 未参赛。

## 第一轮记录（v14，旧游戏 1100×700）

在 Codex 完成"游戏本身"优化（地图生成、默认节奏、事件/日志、观战页）之后，分别让 AI 阅读 `docs/BOT_API.md`、`bots/lib/kit.mjs` 与当前规则，自己写策略并用 `validate.mjs + bench.mjs` 做 **≥10 轮自迭代**，坦克名用模型名 + 最终迭代版本命名：

| 模型 | 策略文件 | 坦克名 | 自迭代轮数 | Quick 首版→终版 | Standard 终版评分 | Standard 胜/平/负 | 命中率 | 存活率 |
|---|---|---|---:|---:|---:|---:|---:|---:|
| DeepSeek | `bots/deepseek.mjs` | DeepSeek v14 | 14 | — | 82.8 | 47/0/7 | 48.2% | 87.0% |
| Codex | `bots/codex.mjs` | Codex v14 | 14 | — | 91.9 | 52/0/2 | 34.7% | 96.3% |

- **Codex · v14**：strongest。Quick 9/9、Standard 52/54（default 18/18、fast 16/18、heavy 18/18、混战 5/6），综合评分 **91.9**；所有协议 0 超时/0 报错。核心：0.55s 反弹弹道推演走位、碰墙滑动与炮口偏移的预判截击、贴墙脱困、动态交战距离。14 轮报告在 `data/iterations/codex/`（`iter-01..14.json`、`final-standard.json`、`validate.json`）。
- **DeepSeek · v14**：Standard 47/54，综合评分 **82.8**（复跑 80.8；default 88.9%、fast 77.8%、heavy 94.4%、对游走 83.3%、对狙击 100%），命中率 48.3%。核心：无差拍炮塔（补偿帧内车体转动+炮塔步进角度，冷却帧精准开火）、含反弹/边界/射程的 0.95s 弹道预测多方向闪避、慢弹规则近身限制远射、多血规则优先残血集火。14 轮报告在 `data/iterations/deepseek/`（`iter-01..14.json`、`standard-v14.json`、`validate.json`）。

## 正面单挑（同 4 张标准图 × 3 规则档，12 局/次）

| 候选 | 对手 | 胜 | 负 | 评分 | 说明 |
|---|---|---:|---:|---:|---|
| Codex · v14 | DeepSeek · v14 | 10 | 2 | 81.8 | Codex 侧报告；default 3-1、fast 4-0、heavy 3-1 |
| DeepSeek · v14 | Codex · v14 | 1 | 11 | 10.7 | 反向视角同批对局（开局/出生位不同，按双方合计 Codex 21 胜、DeepSeek 3 胜） |

结论：**Codex · v14 在第一轮领先**；DeepSeek · v14 明显优于 4 个示例参考策略，但正面对 Codex 胜率 ~12%。两个策略核心差异：Codex 把更多预算放在推演敌弹（含反弹）与碰墙滑动走位/短弧预判；DeepSeek 强在直射命中率（48% vs Codex 35%）和规则档自适应，但对高度机动的 Codex 难以命中。

## 关于 Claude

本机 `~/.local/bin/claude`（Claude Code 2.1.119）多次尝试 headless 调用均因上游 `429 rate_limit_error` 失败（日志在 `/tmp/claude-debug*.log`），未生成 Claude 坦克。可稍后重试让 Claude 也写一版，届时在 `bots/claude.mjs` 以 `Claude · vN` 加入 `config/ai-league.json`。

## 复现与对战

```bash
node validate.mjs bots/deepseek.mjs
node validate.mjs bots/codex.mjs
node bench.mjs bots/codex.mjs --suite standard --out report.json
node server.mjs --match config/ai-league.json --port 3000   # 6 车混战：DeepSeek/Codex + 4 个示例
```

逐轮完整报告保留在本机 `data/iterations/`（已 gitignore）；本目录 `docs/iterations/` 保存两份 NOTES（逐轮指标与改动说明），`data/experiments/README.md` 与 `docs/experiments/100-rounds.md` 保存游戏优化的 100 局对照。

## Codex 第三轮（900×900，v35–v38）

原阵容 10 图两次排位中，Codex v34 仅胜 4/20，v28 胜 10/20。v34 的 15 次受击中有 10 次在墙边。v35 开始推演前进、倒车和转弯的净空，结果过于保守。v36 缩短交战距离并收缩提前量，v37 加入连续反弹预测和交叉火力判断，v38 再从公开子弹估计对手换弹时间，利用空档压上。每版 73 局混合评分依次为 59.1、77.5、73.9、82.3。旧版 Standard 面向示例机器人，分数不可跨轮排名。

独立 24 图双向单挑，v38 对 Codex v34、v28 和 DeepSeek v34 分别胜 41、32、42 局（各 48 局）。四车同场轮换 96 局，v38 胜 51 局，伤害占 42.7%，贴墙帧占 9.8%。冠军按实测选为 **Codex · v38**。高速档仍易超时，详见[逐版数据与局限](iterations/codex-round3.md)。

## DeepSeek 第三轮（900×900，v35–v54，20 个新版本）

从 `DeepSeek · v34`（固定门禁得分 11.1，252 局）出发，在 900×900 紧凑地图与 Codex v38/v34/v28 黑盒对手上**用满 20 个新版本上限**；固定门禁为 12 图×3 规则×3 强敌双向单挑 216 局 + 同图 4 车混战 36 局，评分按 bench 口径、平局半胜，v48 起严格比较用未取整原始分。逐版数据、负经验与复现见 [deepseek-round3.md](iterations/deepseek-round3.md)。

| 版本 | 主要改动 | 门禁评分 |
|---|---|---:|
| v35 | 确定性 RNG；幽灵预判 + 真实车体动力学 rollout 闪避；放宽开火误差 | 43.3 |
| v36 | 慢弹（子弹<250）无威胁驻车炮塔；慢弹 rollout 窗口 1.35→2.0s | 44.6 |
| v37 | 混战存活敌人>1 且无威胁驻车；只剩 1 敌切回 1v1 | 45.7 |
| v38 | 规则自适应提前量：default 0.50 / fast 0.00 / heavy 0.85 | 50.6 |
| v39 | 混战瞄准罚分 140 + 目标较远且可见时主动接近 | 51.6 |
| v40 | default 提前量 0.50→0.65 | 53.2 |
| v41 | default 最大开火距离 620→520 | 54.0 |
| v42 | heavy 最大开火距离 460→620 | 55.4 |
| v43 | heavy 最大开火距离 620→800 | 55.8 |
| v44 | default 最大开火距离 520→500 | 56.1 |
| v45 | 混战瞄准罚分 140→80 | 56.9 |
| v46 | 幽灵预判距离 560→700 | 57.9 |
| v47 | 混战接近/驻车阈值 200→180 | 58.4 |
| v48 | heavy 开火距离 800→790；混战粘性 90→80 | 58.5926 |
| v49 | default 开火距离 500→502 | 58.5931 |
| v50 | 混战目标粘性 80→79 | 58.7103 |
| v51 | 混战目标粘性 79→76 | 58.8230 |
| v52 | 混战目标粘性 76→77 | 58.9167 |
| v53 | 混战多血血量权重 2.0→3.0 | 59.1788 |
| v54 | 混战接近/驻车阈值 180→181 | **59.5295** |

最终 `DeepSeek · v54` 在未参与最终调参的新 16 图独立验证（1v1 双向 96 局 + 4 车混战 48 局）：1v1 胜率 **40.6%**、评分 **43.3**（Codex · v38 为 59.4%、63.4）；混战评分 **44.9** 排第 2（Codex · v38 46.2 第 1），混战胜场 7 对 8、平均得分 51.5 对 65.2。结论：20 个版本全部严格过门禁（v37→v54 独立验证 1v1 胜率 +3.1 个百分点、混战评分 +4.3），但 **v54 仍未击败 Codex · v38**；已用满 20 个新版本上限，按边界停止，不再做 v55+。

## Codex 第四轮（v39–v40，默认 30+15 秒）

v37 直接对 v38 为 81 胜、1 平、38 负。v39 取消换弹强压、扩大横切间距，对 v38 得分率 **62.50%**。通过后才开发 v40，沿路线评估车身角度和避弹余量，对 v39 为 **62.19%**，对 v37 为 **71.88%**。三组各 80 图双向 160 局，平局半分。四版同场轮换 120 局，v40 以 26 胜、90 击杀、8000 分居首，升为 Codex 冠军。详见[诊断、失败尝试与逐组结果](iterations/codex-round4.md)。

## DeepSeek 第四轮（v55/v56）

v55 恢复真实炮口方向幽灵弹道、早触发与闪避动作惯性、加宽避墙视野。对 v54 的 50 图双向 200 局为 121 胜 / 12 平 / 67 负，得分率 **63.5%**（p≈2.9e-5）；固定 4 车 FFA 基准 400 局为 26.5%（v54 同池 17.5%），击杀 185 vs 122，不回退。对 Codex v38/v37 各 200 局分别为 38.8%（v54 31.5%）与 33.5%（v54 20.0%）。v56 对 v55 200 局为 110 胜 / 10 平 / 80 负、得分率 **57.5%**，未过旧 60% 单挑门禁；按用户要求改为和 v14–v55 共 43 个 DeepSeek 版本打 4 车 FFA 联赛（1075 局、每版 100 局）：v56 37 胜 35 平 28 负、得分率 **54.5%** 排第 **4**（与前三只差 2 胜，且高于 v55 第 8、v54 第 15、v53 第 14），因此归档 v56 并升为 DeepSeek 冠军。详见[DeepSeek 第四轮](iterations/deepseek-round4.md)。
