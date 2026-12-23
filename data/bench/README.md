# data/bench —— AI 自测/迭代报告（约定目录）

`bench.mjs` 不会自动往这里写文件；它把评测数据直接输出到终端（`--json`）或按你的要求保存：

```bash
node bench.mjs bots/my-bot.mjs --suite standard --out data/bench/my-bot-v1.json
node bench.mjs --all --suite quick --out data/bench/leaderboard.json
node bench.mjs bots/my-bot.mjs --suite quick --history   # 追加摘要到 bench-history.jsonl
```

报告里每个回合的 `analysis` 字段包含：开火数、命中数、反弹次数、最终撞墙数、命中率、受击/死亡时间线（`hitsLanded` / `hitsTaken` / `killList` / `death`）、行驶距离、静止/卡墙秒数等，可直接作为 AI 下一轮迭代策略的依据。完整说明见项目根目录 `docs/BOT_API.md` 的「自测与迭代环境」一节。
