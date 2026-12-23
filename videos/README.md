# 对战视频（新一轮 20 轮自迭代后的混合版本阵容）

由 `node lineup.mjs --auto --seed N` 自动选阵：DeepSeek · v34 + Codex · v34（两模型冠军）+ 随机 2 个历史版本；实际录制 4 局（1600×? 不，1280×800 浏览器画面，MP4 H.264，含观战页全程）。文件本身不提交 git，仅本地/飞书交付。

| 文件 | 阵容（最新两强 + 随机旧版本） | 时长 | 结果 |
| --- | --- | ---: | --- |
| `battle-1-deepseek-v34-win.mp4` | DeepSeek v34 / Codex v34 / Codex v19 / DeepSeek v32 | 20.7s | DeepSeek · v34 胜（17.47s 淘汰） |
| `battle-2-codex-v34-bounce-kill.mp4` | DeepSeek v34 / Codex v34 / Codex v28 / DeepSeek v29 | 28.2s | Codex · v34 胜（24.97s 淘汰，1 次反弹命中且为反弹击杀） |
| `battle-3-codex-v34-bounce-kill.mp4` | DeepSeek v34 / Codex v34 / DeepSeek v33 / DeepSeek v16 | 40.0s | Codex · v34 胜（36.73s 淘汰，1 次反弹击杀） |
| `battle-4-codex-v34-win.mp4` | DeepSeek v34 / Codex v34 / DeepSeek v31 / DeepSeek v25 | 34.4s | Codex · v34 胜（31.03s 淘汰） |

对应截图 `round-1..4.png` 和候选视频 `candidates/` 为录制中间产物；完整回合日志在 `data/matches/<matchId>/`（上述局可由 mapSeed 对照：video2=518021099、video3=622421650、video4=570374186、video1=1984647130）。
