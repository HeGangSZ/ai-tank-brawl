# 观战流量与弱网流畅度 · 2.7.0

2026-12-24，比较 2.6.1（单连接每帧完整快照，`a68dfcb` 前后）与 2.7.0 的观战链路。测试机器：mini（本机）与 air（另一台 Mac，经 Tailscale 访问 mini）。

## 协议改动

- `GET /api/stream` 每个连接的第一帧仍是完整快照（与 `/api/state` 相同）。后续帧只带动态字段（`tick / phase / round / roundTime / tanks / bullets / events / roundKills / ...`），`settings / bots / walls / arena / rules / timeLimit / timeoutMs / roundLimit` 仅在这些静态组变化时重发。
- 浏览器 `EventSource` 会带 `Accept-Encoding: gzip`，SSE 响应逐帧 flush 为 gzip 流，帧大小从约 6.6 KB 降到 300–430 字节（压缩后）。非 gzip 客户端仍可读明文增量流。
- 服务端所有 socket 开启 `TCP_NODELAY` 并设置 keepalive，避免 Nagle/延迟 ACK 把逐帧小包拖成延迟突发（Wi-Fi 下仍可能由链路层成批到达）。
- 客户端 `public/app.js` 对 SSE 状态做 **50 ms（3 帧）playout buffer**：按 60Hz 游戏 tick 释放队列，收到突发时仍逐帧推进；切到暂停/回放或重连会清空队列。队列上限 60 帧，超过丢弃旧帧；回放期间仍直接从 20Hz 录像帧渲染。
- 第三方接入：后续 SSE 帧请合并到最后一份完整状态上，或轮询 `/api/state`；服务端不会在每个增量帧重发完整配置。

## 带宽（一个连接，真实 4 车对局，60Hz）

| 场景 | 改造前 2.6.1（明文全量） | 2.7.0（增量 + gzip） | 降低 |
|---|---:|---:|---:|
| 本机 SSE（air local） | ~438 KB/s | ~16.5–26.2 KB/s | ~17–26× |
| air → mini（Tailscale） | ~468 KB/s | ~17.3–21.8 KB/s | ~21–27× |
| 每帧线上字节 | ~7,270 B（明文） | ~274–435 B（gzip） | ~17–26× |

一次 4 秒测量（gzip，本机）：241 条消息，raw 18.3 KB/s，单帧 ~304 B；对应明文约 175 KB/s。手机/低带宽链路同样只需约 20 KB/s。

## 弱网突发与 playout

只在 air 上通过 Tailscale 接收 mini 的 SSE 时，用 Node 原始 `http` 测消息到达间隔（6 秒）：

| 指标 | 改造前（全量明文） | 2.7.0（增量+gzip，未加客户端缓冲） |
|---|---:|---:|
| 消息数 / 6s | 352 | 367 |
| 线上带宽 | 468 KB/s | 21.8 KB/s |
| p50 间隔 | 0.5 ms | 0.1 ms |
| p95 / p99 间隔 | 99.5 / 190.5 ms | 111.2 / 202.6 ms |
| 最大间隔 | 306.1 ms | 228.0 ms |
| >33 ms 次数 | 64 | 63 |

带宽降了 20 倍，但 Tailscale/Wi-Fi 仍以约 100–200 ms 的批次交付小包（p50 很小、p95 很大）。因此 2.7.0 在客户端加入 playout buffer，而不是继续压带宽。

加入 playout 后，用真实浏览器从本机与跨 Tailscale 打开页面并观察计时器（0.1s 精度）更新节奏，4.5 秒内：

| 路径 | 更新次数 | 间隔 p50 / p95 / 最大 | 单次最大跳变 |
|---|---:|---|---:|
| mini 本机 `127.0.0.1:3000` | 44 | 100.0 / 117.2 / 117.4 ms | 0.1 s |
| mini 通过 Tailscale 看 air `air:3000` | 43 | 100.2 / 103.4 / 164.0 ms | 0.1 s |

（反方向 air 看 mini 走同一条 Tailscale 路径；本次由 mini 浏览器验证 air 服务端到页面显示链路，两端代码相同。）

## 备注

- 服务端 `/api/state` 仍是完整 JSON，供首帧、重连、回放退出后同步和诊断使用。
- 画面输入延迟增加约 3 帧（50 ms）；空格/按钮暂停、恢复在下一批状态到达后生效。对观战无感，但比本地直连多 ~50 ms。
- 如果网络存在更长的整段断流（>200 ms），playout 只能缓解不能凭空补帧；此时会等待新帧，页面保持最后画面。
