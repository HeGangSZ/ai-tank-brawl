# bots/versions —— 策略历史版本归档（全量备份）

每次自迭代产出的不同版本都保留一份完整可加载源码，便于回看、随机混合对战、或手动挑选阵容：

- `deepseek-v14.mjs` … `deepseek-v58.mjs`（45 个版本；DeepSeek 第一轮 v1–v13 仅有逐轮报告未存源码，v14 起全量备份；v58 为当前纯 DeepSeek 冠军，在 v57 基础上新增低血量/缩圈绝境反打与净空进圈，由 DeepSeek 子agent独立迭代；关闭大逃杀时与 v57 逐帧一致）
- `codex-v14.mjs` … `codex-v42.mjs`（29 个版本；v42 为当前 Codex 冠军，在 v41 基础上新增终圈绝境反打并把大逃杀射击提前量调为 0.7，由 Codex 子agent迭代；关闭大逃杀时与 v41 逐局一致）
- `deepseek-codex-v1.mjs`（**DeepSeek Codex V1** 协作版，1 个特殊归档；基于 DeepSeek v56 接受 Codex 指导完成，原构建号 v57；单独列出、不计入 DeepSeek 版本线、不当 DeepSeek 冠军；合计 75 个历史版本文件，加 6 个现役共 81 个可选条目）
- 每个文件：`import ... from "../lib/kit.mjs"`、`meta.name = "<模型> · v<版本>"`、原颜色/作者；可直接作为 `--match` 的 `bots[].module` 加载，也可用 `node lineup.mjs --manual` 选择。
- `ratings.json`：版本评分/冠军清单（schema 1）：
  - `models.<模型>.champion` = 该模型当前最强/最新版本文件（DeepSeek: deepseek-v58.mjs；Codex: codex-v42.mjs；DeepSeek Codex V1 为独立协作条目）
  - `files.<file>` = `{ model, version, rating, file }`（用于 UI/CLI 显示与自动选阵参考）
- 归档文件不参与 `node validate.mjs --all`（`--all` 只扫 `bots/*.mjs`），但都能被 `validate.mjs <文件>` 单独校验。

[第四轮](../../docs/iterations/codex-round4.md)的 v39、v40 各对上一版双向单挑 160 局，rating 为平局计半分的百分制得分率。对手不同，分数不宜直接比较。

Codex v35–v38 的 rating 来自 900×900 第三轮每版 73 局强敌混合评测，不能与旧地图的历史分直接排名。当轮冠军 v38 的独立验证见[第三轮记录](../../docs/iterations/codex-round3.md)。

[DeepSeek 第四轮](../../docs/iterations/deepseek-round4.md)的 v55 对 v54 双向 50 图 200 局得分率 63.5%，固定 4 车 FFA 基准相对 v54 不回退（26.5% vs 17.5%）。v56 对 v55 200 局得分率 57.5%（未过旧 60% 门禁），但按用户要求与 v14–v55 共 43 版打 4 车 FFA 联赛（1075 局、每版 100 局），v56 以 37 胜 35 平 28 负、得分率 54.5% 排第 4（与前三只差 2 胜，高于 v55 第 8），已归档并成为 DeepSeek 冠军。rating 57.5 是对 v55 单挑得分率，不能与旧门禁分直接比较。

DeepSeek Codex V1 的 rating 28.1 是 v2.11.0 新规则公平图 4 车强场独立最终 500 局得分率（协作版+v56+Codex v40/v39；v56 同场 20.7%，配对差 +7.4pt、95%CI [2.2,12.4]）；它是基于 v56 接受 Codex 指导的首个独立协作条目（原构建号 v57），不是纯 DeepSeek 自迭代，评分与旧轮/DeepSeek 版本线不可直接比较；尚未战胜 Codex v40/v39。详见 [DeepSeek Codex V1](../../docs/iterations/deepseek-codex-v1.md)。

`deepseek-v58.mjs`、`codex-v42.mjs`（以及 v57/v41）的 `meta.battleRoyale` 为 `true`，表示它们是已适配可选大逃杀模式的模型；观战服务默认开启大逃杀时只允许带有该标记的模型（同模型可重复选择），默认阵容为这四版各一辆（版本足够时不重复同一版本），可用 `node validate.mjs <文件>` 验证。

DeepSeek v58 与 Codex v42 的 rating 分别沿用 v57/v56（57.5）与 v41/v40（62.1875）的正常模式评分；v58 在默认大逃杀（2×v58+2×v41，300 局）单车胜率 19.5% vs v57 17.5%，独立留出 200 局 21.0% vs 19.8%（合并 +1.7pt，未达统计显著），圈杀死亡 33→1；v42（2×v42+2×v57，300 局）34.8% vs v41 31.7%，留出 200 局 33.3% vs 29.5%（主要增益来自提前量 0.7，默认局绝境判定极少触发）。两版合并默认阵容 300 局平均 10.69s、命中率 3.63%、单车胜率 v42 34.7% / v58 15.2%，留出 200 局 35.0% / 14.2%。数据见 `data/iterations/round8royale/v222-*` 与 `v223-combined*`。旧版 v57/v41 的 rating 沿用 v56（57.5）与 v40（62.1875）的正常模式评分；两版只在开启可选大逃杀模式时改变移动/安全区决策。DeepSeek v57 在 300 局开发集 11.7%→17.7%、独立 400 局留出 7.8%→12.5%，正常模式逐局等价 v56；Codex v41 在 300 局开发集 43.7%→48.3%（合并 400 局 +3.8pt），正常模式逐局等价 v40。原始数据见 `data/iterations/round8royale/`（本地未提交）。

DeepSeek v35–v54 的 rating 来自 900×900 第三轮固定 252 局门禁（12 图×3 规则×3 强敌双向单挑 216 局 + 同图 4 车混战 36 局），得分按 bench 口径 `100×(0.6×胜率 + 0.2×存活率 + 0.2×伤害占比)`、平局按半胜计；v48 起登记门禁原始分（严格比较用原始分），与旧地图历史分不可直接排名。DeepSeek v54 在未参与调参的新 16 图独立验证：1v1 双向 96 局胜率 40.6%、评分 43.3（Codex v38 为 59.4% / 63.4%）；4 车混战评分 44.9 第 2（Codex v38 46.2），仍未击败 Codex v38，详见[第三轮记录](../../docs/iterations/deepseek-round3.md)。
