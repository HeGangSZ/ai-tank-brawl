# 版本备份与开局选阵（自动 / 手动）

## 备份
所有迭代版本完整保存在 `bots/versions/`（deepseek-v14..v34 / codex-v14..v34，共 42 个文件；详见 [bots/versions/README.md](../bots/versions/README.md)）。`bots/deepseek.mjs` 与 `bots/codex.mjs` 始终是最新版本（v34）。

## 开局选阵工具 `lineup.mjs`

> 注：本机 Codex 账号在完成策略 v34 后触发 ChatGPT 用量上限（到 00:10），原计划由 Codex 实现的“页面内选阵面板”未能完成；当前先用同规则的独立选阵工具（不改动游戏引擎/服务器）满足开局前手动或自动选阵。恢复后可由 Codex 把同样的逻辑接到观战页。

```bash
node lineup.mjs --list                      # 查看全部归档版本与评分
node lineup.mjs --auto                      # 自动：默认规则 → 各模型最强冠军 + 随机 2 个旧版本
node lineup.mjs --auto --seed 404           # 可复现随机
node lineup.mjs --auto --old 3              # 随机旧版本数量（1~6）
node lineup.mjs --manual deepseek-v34,codex-v34,codex-v28,deepseek-v29
node lineup.mjs --auto --start --port 3000  # 生成 config/lineup.active.json 并直接启动服务
```

- **自动（默认）规则**：每个模型取 `ratings.json` 中登记的 champion（= 最新且实测最强，DeepSeek · v34 / Codex · v34），再从其余所有归档版本中随机抽 2 个旧版本（不重复、不与冠军重复）→ 4 车同场；每次 `--auto`/开始新对局前重新随机（可用 `--seed` 固定）。
- **手动**：`--manual` 逗号传 2~8 个版本文件名/简名，校验存在且不重复后写入 `config/lineup.active.json`。
- 生成文件即普通 `config/*.json`，可直接 `node server.mjs --match config/lineup.active.json --port 3000`；当前 `config/lineup.active.json` 是自动选阵（v34 两冠军 + 随机旧版本）。
- 观战页、规则、引擎零改动；后续若 Codex 恢复，可在页面加选阵面板复用同一份 `ratings.json` 与逻辑。
