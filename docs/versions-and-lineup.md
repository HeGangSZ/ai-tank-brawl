# 版本备份与开局选阵（自动 / 手动）

## 备份
所有迭代版本完整保存在 `bots/versions/`（deepseek-v14..v54 / codex-v14..v38，共 66 个文件；详见 [bots/versions/README.md](../bots/versions/README.md)）。`bots/deepseek.mjs` 与 `bots/codex.mjs` 分别对应 DeepSeek v54、Codex v38。

## 开局选阵工具 `lineup.mjs`

> 注：现在观战页已经内置“出战坦克”面板（在对局控制卡片里、“开始”按钮上方，默认折叠）：可搜索全部 72 个模型条目（现役 6 + 历史 66），加减 2~8 辆并点击「应用阵容」实时切换；下面的 `lineup.mjs` 仍可用于启动前批量/脚本选阵与生成 `config/lineup.active.json`。

```bash
node lineup.mjs --list                      # 查看全部归档版本与评分
node lineup.mjs --auto                      # 自动：默认规则 → 各模型最强冠军 + 随机 2 个旧版本
node lineup.mjs --auto --seed 572           # 可复现随机
node lineup.mjs --auto --old 3              # 随机旧版本数量（1~6）
node lineup.mjs --manual deepseek-v54,codex-v38,codex-v34,codex-v28
node lineup.mjs --auto --start --port 3000  # 生成 config/lineup.active.json 并直接启动服务
```

- **自动（默认）规则**：每个模型取 `ratings.json` 中登记的 champion（DeepSeek · v54 / Codex · v38），再从其余所有归档版本中随机抽 2 个旧版本（不重复、不与冠军重复）→ 4 车同场；每次 `--auto`/开始新对局前重新随机（可用 `--seed` 固定）。
- **手动**：`--manual` 逗号传 2~8 个版本文件名/简名，校验存在且不重复后写入 `config/lineup.active.json`。
- 生成文件即普通 `config/*.json`，可直接 `node server.mjs --match config/lineup.active.json --port 3000`；当前 `config/lineup.active.json` 是手动选阵（两冠军 DeepSeek v54、Codex v38 + Codex v34、v28，4 车）。
- 页面内 “出战坦克” 面板与 `lineup.mjs` 使用同一批模型文件；切换阵容不会改动规则与地图，只重启策略进程并清空当前对局比分。

Codex v35–v38 使用紧凑地图和强对手重新评测，旧分保留供回顾。跨轮比较请看[同场实测](iterations/codex-round3.md)。DeepSeek v35–v54 使用固定 252 局门禁迭代，最终独立验证与差距见 [DeepSeek 第三轮](iterations/deepseek-round3.md)。
