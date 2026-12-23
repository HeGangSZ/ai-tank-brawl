# bots/versions —— 策略历史版本归档（全量备份）

每次自迭代产出的不同版本都保留一份完整可加载源码，便于回看、随机混合对战、或手动挑选阵容：

- `deepseek-v14.mjs` … `deepseek-v34.mjs`（21 个版本；DeepSeek 第一轮 v1–v13 仅有逐轮报告未存源码，v14 起全量备份）
- `codex-v14.mjs` … `codex-v38.mjs`（25 个版本；同上）
- 每个文件：`import ... from "../lib/kit.mjs"`、`meta.name = "<模型> · v<版本>"`、原颜色/作者；可直接作为 `--match` 的 `bots[].module` 加载，也可用 `node lineup.mjs --manual` 选择。
- `ratings.json`：版本评分/冠军清单（schema 1）：
  - `models.<模型>.champion` = 该模型当前最强/最新版本文件（DeepSeek: deepseek-v34.mjs；Codex: codex-v38.mjs）
  - `files.<file>` = `{ model, version, rating, file }`（用于 UI/CLI 显示与自动选阵参考）
- 归档文件不参与 `node validate.mjs --all`（`--all` 只扫 `bots/*.mjs`），但都能被 `validate.mjs <文件>` 单独校验。

Codex v35–v38 的 rating 来自 900×900 第三轮每版 73 局强敌混合评测，不能与旧地图的历史分直接排名。当前冠军 v38 的独立验证见[第三轮记录](../../docs/iterations/codex-round3.md)。
