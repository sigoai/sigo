# 当前架构下 Sigo 终端渲染与 Ghostty 同机对比（SIGO-318）

测量日期：2026-12-03。目标：在 [ADR-0028](../adr/0028-local-terminal-presentation.md) 落地后的当前架构（解析 worker 跑 wasm `libghostty-vt` + 屏幕 SharedArrayBuffer + 主线程单画布 WebGPU 提交）上，同机量化回答「Sigo 终端渲染与 Ghostty 差多少」，并对不足项做分段瓶颈定位与后续优化候选分级。本轮不改生产实现。

- 复跑工具与测法：[`tooling/bench/terminal-compare/README.md`](../../tooling/bench/terminal-compare/README.md)
- 结构化汇总数据：[`docs/research/data/terminal-renderer-vs-ghostty.json`](./data/terminal-renderer-vs-ghostty.json)
- 原始帧序列与截图归档：`.scratch/ticket/SIGO-318/bench/`（含 6 组 `key-to-pixel` 原始帧 JSON、4 组吞吐原始帧 JSON、6 组 CPU 采样 JSON、两张 4+1 多窗格现场截图与 3 份分段探针 JSON）

## 一句话结论

| 对比项                                             | Ghostty 1.4.0                              | Sigo 桌面（`7b41546b`）                        | 差距                                                  | 判定                                                                                           |
| -------------------------------------------------- | ------------------------------------------ | ---------------------------------------------- | ----------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| **120Hz 按键到上屏**（p50 / p95 / p99）            | 31.3 / 47.1 / 51.2 ms                      | **30.8 / 39.6 / 40.8 ms**                      | p50 -0.5 ms，p95 -7.5 ms，p99 -10.4 ms                | **达到并反超**（彻底消除旧架构 120Hz 117–203 ms 长尾）                                         |
| **60Hz 按键到上屏**（p50 / p95 / p99）             | **40.9 / 48.0 / 57.0 ms**                  | 57.2 / 63.7 / 64.9 ms                          | p50 **+16.3 ms**（约慢 **1 帧**），p95 +15.7 ms       | **不足**（慢约 1 个 60Hz 合成帧）                                                              |
| **吞吐：`seq 1 2000000`**（屏幕可见中位）          | 17,893 ms（0.8 MiB/s）                     | **14,996 ms（0.9 MiB/s）**                     | Sigo 快 16%，但双方均卡在 `herdr-core` PTY 行缓冲     | **吞吐达到，CPU 不足**（Sigo 整树 383% vs Ghostty 本体 131%）                                  |
| **吞吐：50 MiB SGR+CJK**（屏幕可见中位）           | **1,067.4 ms（46.8 MiB/s）**               | 1,335.4 ms（37.4 MiB/s）                       | Sigo 慢 **25.1%**（+268 ms，吞吐为 Ghostty 的 80%）   | **不足**（吞吐慢 25%，峰值 CPU 479% vs 221%）                                                  |
| **4+1 多窗格 60Hz 第 5 格延迟**（p50 / p95 / p99） | 256.3 / 278.9 / 294.1 ms                   | **218.3 / 238.2 / 246.4 ms**                   | Sigo 反快 38 ms，但相对单窗格退化 **3.8×**（+161 ms） | **相对 Ghostty 达到，绝对体验不足**（约 109 ms 在 `herdr-core`，约 52 ms 在 Sigo 单通道/合批） |
| **CPU 占用（单键空载 / 4+1 刷屏均值）**            | 空载 0.4–1.2% / 4+1 本体 556%（整树 665%） | 空载整树 2.9–4.2% / 4+1 渲染 247%（整树 402%） | 单窗格刷屏 Sigo 明显更耗 CPU；4+1 下 Ghostty 更耗 CPU | **单窗格高吞吐 CPU 偏高**                                                                      |

## 环境与口径

- **机器与系统**：Mac14,6（Apple M2 Max，38 核 GPU），macOS 27.2.1（26B131）
- **版本**：Ghostty `1.4.0`（Metal + CoreText），Sigo 桌面生产构建 `git 7b41546b`（Electron `45.4.1`，托管 Companion 经 MessagePort 直达 channel-worker），`hc 0.1.23`
- **显示器**：
  - 120Hz：Built-in Retina Display（2x ProMotion，窗口置于 `(264, 158)`）
  - 60Hz：DELL U2414H（1x，60.00Hz，窗口置于 `(2088, 140)`）
- **统一条件**：
  - 同一隔离 `herdr-core`（临时 HOME / XDG / 显式 `HC_SOCKET`），干净 `zsh -f`；
  - 窗口尺寸统一 `1200×800 pt`，关闭光标闪烁，测试期间系统输入法统一切换为 `com.apple.keylayout.ABC`；
  - **字体说明**：票面原写 Menlo 14，但当前 Sigo 外观设置仅支持 `JetBrains Mono`、`SF Mono`、`Berkeley Mono`（[`apps/web/src/features/settings/terminal-appearance.ts`](../../apps/web/src/features/settings/terminal-appearance.ts)），无 Menlo 选项且默认使用随包 JetBrains Mono 14；Ghostty 1.4.0 内置默认字体同为 JetBrains Mono。经确认后双方统一采用 **JetBrains Mono 14**（同时保持与 [ADR-0019](../adr/0019-macos-native-canvas-prototype.md) 历史口径一致）。
- **关于 `key-to-pixel` 采集器修复与口径透明度**：
  - 实测发现 [`tooling/bench/key-to-pixel/capture.swift`](../../tooling/bench/key-to-pixel/capture.swift) 在完全静止的 60Hz 外接屏上存在退格竞态——发出退格后立即 `waitQuiet` 会把上一轮按键后的静止时间当成本轮已静止而 0ms 返回，导致下一轮 `x` 与本次退格落在同一 60Hz 显示帧相互抵消（`changedPixels == 0`）。本轮采集先加了 120ms 退格等待（全部 6 组实现 **120/120 有效命中、0 未命中、0 不稳定**）；事后核对原始帧发现 `ghostty-multipane-60hz` 因延迟约 260ms 超过 120ms，有 59/120 样本命中了上一轮迟到的退格帧（42.9–81 ms），其余 61 个真实按键样本分布为 p50 **264.5 ms** / p95 **282.1 ms** / p99 **297.6 ms**（Sigo 多窗格 120/120 均在 192.9–271.2 ms，无串扰），不影响方向结论且差距略扩大。已进一步将 `capture.swift` 改为「等退格至少出一帧（上限 450ms）后再 `waitQuiet`」，供后续复跑彻底消除该串扰。
  - 吞吐脚本在每轮内调用 3 次 `python3` 记录 `ptyDoneMs`（同机实测 3 次调用总耗时 **57.7 ms**，其中约 38 ms 落在 `t1` 到结束色块之间）；Ghostty 与 Sigo 运行同一份脚本，两者差值（+268 ms）不受影响，但单轮 CJK 绝对耗时包含约 58 ms 计时探针开销。
  - 吞吐与多窗格的 CPU 均值采样覆盖完整命令窗口（含 1 轮预热与轮间清屏），因此均值偏低而峰值反映满载瞬态。

## 实测数据明细

### 1. 按键到上屏（ScreenCaptureKit，每组 120 有效样本）

| 终端                          | 刷新率     | 有效 / 未命中 / 不稳定 | p50 ms   | p95 ms   | p99 ms   | 最小 / 最大 ms  | 期间 CPU 均值 / 峰值                 |
| ----------------------------- | ---------- | ---------------------- | -------- | -------- | -------- | --------------- | ------------------------------------ |
| Ghostty 1.4.0                 | 120 Hz     | 120 / 0 / 0            | 31.3     | 47.1     | 51.2     | 18.5 / 51.4     | 本体 0.4% / 8.3%                     |
| **Sigo 桌面（新架构）**       | **120 Hz** | **120 / 0 / 0**        | **30.8** | **39.6** | **40.8** | **23.2 / 43.7** | 渲染 2.5% / 16.8%，整树 4.2% / 24.6% |
| _Sigo 旧架构参考（ADR-0019）_ | _120 Hz_   | _120_                  | _38.8_   | _117.2_  | _202.8_  | —               | —                                    |
| Ghostty 1.4.0                 | 60 Hz      | 120 / 0 / 0            | 40.9     | 48.0     | 57.0     | 27.9 / 72.7     | 本体 1.2% / 3.0%                     |
| **Sigo 桌面（新架构）**       | **60 Hz**  | **120 / 0 / 0**        | **57.2** | **63.7** | **64.9** | **41.5 / 76.6** | 渲染 1.9% / 16.0%，整树 2.9% / 18.7% |
| _Sigo 旧架构参考（ADR-0019）_ | _60 Hz_    | _88_                   | _35.5_   | _49.4_   | _57.1_   | —               | —                                    |

关键观察：

- **120Hz 彻底逆转**：旧架构 Worker + OffscreenCanvas 在 120Hz 下尾部高达 117.2 / 202.8 ms；当前主线程单画布架构不仅把 p50 压到 30.8 ms，还把 p95 / p99 收敛到 **39.6 / 40.8 ms**，全面优于 Ghostty 1.4.0（47.1 / 51.2 ms），最大值仅 43.7 ms。
- **60Hz 出现约整整 1 帧退化**：Sigo 60Hz p50 为 57.2 ms，比 Ghostty（40.9 ms）慢 **16.3 ms**（0.98 个 60Hz 帧），比旧架构 Worker 版（35.5 ms）慢 **21.7 ms**。

### 2. 吞吐（同隔离 core，120Hz 屏，5 轮取中位数）

| 载荷                                        | 终端          | 屏幕可见中位（最小–最大）            | 有效吞吐       | PTY 写完中位    | 期间 CPU（均值 / 峰值）                                               |
| ------------------------------------------- | ------------- | ------------------------------------ | -------------- | --------------- | --------------------------------------------------------------------- |
| `seq 1 2000000`<br>（14.2 MiB，200 万行）   | Ghostty 1.4.0 | 17,893.4 ms（17,849.7–18,310.0）     | 0.8 MiB/s      | 17,781.0 ms     | 本体 130.6% / 185.8%（整树含 `hc attach` 186.7% / 263.6%）            |
| `seq 1 2000000`<br>（14.2 MiB，200 万行）   | Sigo 桌面     | **14,996.2 ms**（14,814.2–15,306.2） | **0.9 MiB/s**  | **14,875.0 ms** | 渲染 **246.8% / 299.4%**，GPU 20.7% / 25.1%，整树 **382.8% / 452.8%** |
| `50 MiB SGR+CJK`<br>（50.0 MiB，42.3 万行） | Ghostty 1.4.0 | **1,067.4 ms**（1,062.8–1,078.8）    | **46.8 MiB/s** | **947.4 ms**    | 本体 29.2% / 221.0%（整树 38.5% / 294.8%）                            |
| `50 MiB SGR+CJK`<br>（50.0 MiB，42.3 万行） | Sigo 桌面     | 1,335.4 ms（1,311.7–1,352.5）        | 37.4 MiB/s     | 1,220.7 ms      | 渲染 **120.7% / 308.1%**，GPU 11.4% / 24.8%，整树 **192.6% / 478.8%** |

裸基线剥离对照（同机实测）：

- `/usr/bin/seq 1 2000000 > /dev/null`：**369.7 ms**；`cat sgr-cjk-50mb.txt > /dev/null`：**12.2 ms**。
- **纯隔离 `herdr-core` 无任何观察者**：`seq 1 2000000` 耗时 **15,010.4 ms**，`cat sgr-cjk-50mb.txt` 耗时 **812.0 ms**（61.6 MiB/s）。
- 结论：
  1. `seq 1 2000000` 的 15 秒几乎 100% 是 `herdr-core`（及 macOS PTY 对 `seq` 200 万次行缓冲小写入的处理）造成的反压，并非 Sigo 渲染瓶颈——Sigo 甚至因少了一层 `hc attach` 转发进程而比 Ghostty 快约 2.9 秒。
  2. `50 MiB SGR+CJK` 下，纯 `herdr-core` 占 **812 ms**；Ghostty 在此之上多出 **+255 ms**（`hc attach` + 原生 VT/Metal + 上屏），而 Sigo 多出 **+523 ms**（比 Ghostty 慢 **+268 ms / 25.1%**），且伴随显著更高的渲染/整树 CPU（整树均值 193% / 峰值 479%）。
  3. 双方「屏幕可见 − PTY 写完」差值几乎一致（约 115–121 ms，含 runner 脚本里 `t1` 后 `python3` 打印 `ptyDoneMs` 的约 38 ms 与 `cat end-marker.txt` 输出开销；实际渲染追尾约 40–70 ms），说明 Sigo 没有因渲染追不上而出现长尾积压。

### 3. 4+1 多窗格（60Hz，4 格循环刷 50 MiB SGR+CJK，测第 5 格按键到上屏）

> 载荷选择说明：第 2 项的 `seq 1 2000000` 已在上方证明 100% 受限于 `herdr-core` 对 200 万次行缓冲写入的 PTY 反压（仅 0.9 MiB/s），多窗格压测选用更重渲染与字节吞吐的 **50 MiB SGR+CJK** 循环载荷。

| 终端（60Hz）  | 单窗格 p50 / p95 / p99 | 4+1 多窗格 p50 / p95 / p99                                                                       | 相对单窗格增幅        | 多窗格期间 CPU 均值 / 峰值                                        |
| ------------- | ---------------------- | ------------------------------------------------------------------------------------------------ | --------------------- | ----------------------------------------------------------------- |
| Ghostty 1.4.0 | 40.9 / 48.0 / 57.0 ms  | 256.3 / 278.9 / 294.1 ms（120/0/0；剔除迟到退格串扰后的 61 样本为 **264.5 / 282.1 / 297.6 ms**） | **+215.4 ms（6.3×）** | 本体 **556.3% / 571.5%**（整树 665.0% / 688.3%）                  |
| Sigo 桌面     | 57.2 / 63.7 / 64.9 ms  | **218.3 / 238.2 / 246.4 ms**（120/0/0）                                                          | **+161.1 ms（3.8×）** | 渲染 247.3% / 274.2%，GPU 12.9% / 15.5%，整树 **402.1% / 425.2%** |

纯 `herdr-core` 隔离对照（Python 伪终端直连 `hc attach`，零图形渲染器）：

- 空载：`hc attach` 回显 RTT p50 **0.93 ms** / p95 **1.63 ms**。
- 4 路终端循环刷 `sgr-cjk-50mb.txt`（甚至不 attach 这 4 路）：第 5 终端回显 RTT 暴涨到 p50 **111.01 ms** / p95 **112.01 ms** / p99 **363.8 ms**。
- 同时 attach 这 4 路刷屏终端：第 5 终端回显 RTT p50 **109.39 ms** / p95 **123.26 ms** / p99 **312.13 ms**。

结论：在共享同一个 `herdr-core` 的 4+1 刷屏场景下，**约 109 ms（占 Sigo 增幅的 68%）来自 `herdr-core` 自身的共享调度/反压**；在此之上，Sigo 客户端链路额外叠加约 **52 ms**（而 Ghostty 在 4 分屏满载竞争下叠加约 **106 ms** 且 CPU 高出 65%）。

## 瓶颈分段定位（解析 worker / 主线程提交 / GPU / 合成）

针对三项不足（**60Hz 单窗格慢 1 帧**、**50 MiB SGR+CJK 吞吐慢 25% 且 CPU 偏高**、**4+1 多窗格下 Sigo 侧叠加 ~52 ms 与高 CPU**），逐段实测拆解如下：

### 分段总表（单键回显，p50 ms）

| 阶段                                                                          | 120Hz 单窗格（总 30.8 ms）             | 60Hz 单窗格（总 57.2 ms）                                                 | 实测来源与说明                                                                                 |
| ----------------------------------------------------------------------------- | -------------------------------------- | ------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| 1. 输入编码 → core → 回显进 SAB + **解析 worker**                             | ~7.4 ms（其中解析+读屏 **< 0.05 ms**） | ~8.7 ms（其中解析+读屏 **< 0.05 ms**）                                    | `electron-stage-probe` / `electron-stage-60hz`：`keydown → GPUQueue.submit` 减去主线程绘制 CPU |
| 2. **主线程提交**（`pullScreen` + `prepare` + `drawPane` + `submit`）         | ~0.1–0.8 ms（`submit` 调用 0.015 ms）  | ~0.1–0.8 ms                                                               | `packages/terminal-renderer/src/frames.ts:123-186`；单格回显 `gpuEcho` 总计 2.38 ms            |
| 3. **GPU 完成**（`onSubmittedWorkDone`）                                      | **2.47 ms**（p95 3.89 ms）             | **1.79 ms**（p95 2.20 ms）                                                | 实测 120Hz `keydown → GPU done` = **10.32 ms**；60Hz = **10.74 ms**                            |
| 4. **合成与上屏**（GPU 完成 → WindowServer / ScreenCaptureKit `displayTime`） | **~20.5 ms**（约 2.5 个 120Hz 帧）     | **~46.5 ms**（约 2.8 个 60Hz 帧；`keydown → next rAF` 已达 **24.68 ms**） | ScreenCaptureKit 总延迟减去 `keydown → GPU done`                                               |

### 关键定位结论

1. **解析 worker 不是瓶颈**：
   - `stage-profile.ts` 实测 `@sigo/terminal-vt`（wasm `libghostty-vt` + 64 KiB 切片 + `ScreenWriter.publish`）：
     - `seq 1 2000000` 全量解析 + 发布仅 **115.2 ms**（**123.3 MiB/s**，每 64 KiB 解析 p50 0.46 ms，发布 SAB 仅 0.029 ms）；
     - `50 MiB SGR+CJK` 全量解析 + 发布仅 **336.2 ms**（**148.7 MiB/s**，每 64 KiB 解析 p50 0.38 ms，发布 SAB 仅 0.038 ms）；
     - 4 路刷屏 + 1 路回显全部挤进同一个 parse worker，一轮 4×64 KiB 轮转 + 回显也只要 p50 **1.64 ms** / p95 **1.71 ms**。
2. **60Hz 单窗格比 Ghostty 慢整整 1 帧（+16.3 ms），根因在「合成」段**：
   - 60Hz 与 120Hz 在 **GPU 完成前几乎完全一致**（`keydown → GPU done` 分别为 **10.74 ms** vs **10.32 ms**，仅差 0.42 ms）。
   - 差距全部落在提交之后：主线程 `schedule()` 通过 `setTimeout(drawAll, 0)` 在两个 60Hz vsync 之间提交 WebGPU 画布后，需等待 Chromium 下一个主线程 `BeginMainFrame`（实测 `keydown → next rAF` p50 **24.68 ms**）再走 Blink Commit → Viz → WindowServer，整条合成链路比 Ghostty 原生 `CAMetalLayer`（以及 ADR-0019 的 Worker + OffscreenCanvas 独立 `CompositorFrameSink`）**恰好固定多吃 1 个 60Hz 显示帧（16.7 ms）**。
   - 同一机制在 120Hz 下单帧仅 8.33 ms，反而因消除跨线程 OffscreenCanvas 投递抖动而把 p99 从 202.8 ms 压到 40.8 ms。
3. **50 MiB SGR+CJK 吞吐慢 25%（+268 ms）与高 CPU（渲染 121–247% / 整树 193–402%），根因在「数据通道序列化/多跳转发 + 单画布高频全量重绘」**：
   - 链路上每批字节需经 `herdr-core` → `Companion`（`apps/companion/src/terminal-data-channel.ts:240-245` 逐包 `encodeTerminalRecord` 发送）→ Electron `MessagePort` → `channel-worker`（`apps/web/src/features/workbench/local-vt/channel-worker.ts` 解包）→ `parse-worker`（`packages/terminal-vt/src/worker.ts:113-128` 每 64 KiB 写一次 SAB）→ 主线程渲染。纯 `herdr-core` 耗时 812 ms、纯 wasm 解析仅 336 ms，多出的传输拷贝与双 worker 跳数拖慢了背压节奏并拉高多核 CPU。
   - 刷屏期间，`packages/terminal-renderer/src/frames.ts:123-186` 的 `drawSurface()` 每次都对画布清屏并重绘所有可见窗格，且 120Hz 下持续 120fps 提交（4+1 实测 120.4 submits/s，60Hz 实测 60.25 submits/s，每帧 GPU 仅 1.35–2.14 ms、rAF 0 掉帧，但 `terminal-renderer` Chromium 微基准下 4×96×31 四大窗格同时刷屏的主线程 CPU 提交 p50 达 **9.48 ms**、p95 **12.48 ms**、p99 **34.69 ms**，较旧基线 `chromium-darwin.json` 的 3.5 / 5.0 / 6.6 ms 显著上升，也是大屏多窗格下的主要主线程风险）。
4. **4+1 多窗格下 Sigo 侧叠加的 ~52 ms，根因在「共享单通道 FIFO 排队 + 全画布合批」**：
   - 尽管 `parse-worker` 池分摊了 2–4 个 worker，但 `Companion` → `MessagePort` → `channel-worker` 对本机电脑仍共用同一条 FIFO 数据通道（`apps/companion/src/terminal-data-channel.ts:240`、`apps/web/src/features/workbench/local-vt/channel-worker.ts:48-53`）。4 路全速刷屏（约 150–200 MiB/s 汇总流）不断往同一条 `MessagePort` 灌下行记录，导致第 5 路聚焦交互终端的小包回显在单通道内排队约 30–50 ms。

## 后续优化候选（按 `architecture-to-tickets` 约定，不在本票实现）

### 1. 核实表

| 说法                                                                                                                  | 证据指针                                                                                                                                                                                                                  | 结论                                                 |
| --------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------- |
| 60Hz 单窗格比 Ghostty 慢约 1 帧，根因在主线程提交后的 Chromium 合成周期而非解析/GPU                                   | `docs/research/data/terminal-renderer-vs-ghostty.json`（60Hz 总 57.2 ms vs `keydown→GPU done` 10.74 ms vs `next rAF` 24.68 ms）；`packages/terminal-renderer/src/frames.ts:15,261-266`                                    | 实证成立                                             |
| 4+1 多窗格下 Sigo 侧叠加 ~52 ms 与 Companion/channel-worker 单 FIFO 通道被刷屏流占满有关                              | `docs/research/data/terminal-renderer-vs-ghostty.json`（Sigo +161 ms − core +109 ms ≈ +52 ms）；`apps/companion/src/terminal-data-channel.ts:240-245`、`apps/web/src/features/workbench/local-vt/channel-worker.ts:48-53` | 实证成立                                             |
| 50 MiB SGR+CJK 吞吐慢 25% 且渲染/整树 CPU 高达 193–402%，与逐包转发、64 KiB 切片频繁发布 SAB 及单画布整屏全量重绘有关 | `docs/research/data/terminal-renderer-vs-ghostty.json`（Sigo 1,335 ms vs Ghostty 1,067 ms vs 纯 core 812 ms）；`packages/terminal-vt/src/worker.ts:113-128`、`packages/terminal-renderer/src/frames.ts:123-186`           | 实证成立                                             |
| 四大窗格刷屏下主线程提交 CPU p95 12.48 ms / p99 34.69 ms，在大屏 60Hz/120Hz 下可能挤压主线程帧预算                    | 本轮 `SIGO_PERF=1 vitest --project terminal-renderer` 实测 vs `packages/terminal-renderer/perf/chromium-darwin.json:69-85`；`packages/terminal-renderer/src/frames.ts:135-174`                                            | 实证成立（微基准已复现，1200×800 桌面实测尚无掉帧）  |
| 4+1 多窗格 +109 ms 与 `seq 1 2000000` 15s 的大头来自 `herdr-core` 本身                                                | `docs/research/data/terminal-renderer-vs-ghostty.json`（`herdrCoreIsolated`：`noViewerSeqMs=15010.4`、`attachEcho4FloodsNoViewerP50Ms=111.01`）                                                                           | 实证成立（属外部依赖 `herdr-core`，Sigo 仓库内不改） |

### 2. 分档表

| 档位         | 候选                                                                                 | 一句话理由                                                                                                                                                                                   | 证据指针                                                                                                                  |
| ------------ | ------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| **先修**     | **C1：Companion 本机数据通道合包与聚焦终端优先调度**                                 | 同时直击 50 MiB 吞吐差距（-25%）、单窗格/多窗格高 CPU（383–402%）与 4+1 下 Sigo 侧 ~52 ms 排队延迟，不改架构边界且收益面最广                                                                 | `apps/companion/src/terminal-data-channel.ts:240-245`、`apps/web/src/features/workbench/local-vt/channel-worker.ts:48-53` |
| **值得投入** | **C2：单画布按脏窗格/帧节奏降开销（减少刷屏重绘与大窗格主线程提交毛刺）**            | 降低持续刷屏时的渲染进程 CPU（当前 121–247%）并压平 Chromium 四大窗格主线程提交 p99（当前 34.7 ms）                                                                                          | `packages/terminal-renderer/src/frames.ts:123-186,261-266`、`packages/terminal-renderer/perf/chromium-darwin.json:69-85`  |
| **值得投入** | **C3：探索 60Hz 低延迟合成路径（`desynchronized` / 提交时机对齐 `BeginMainFrame`）** | 60Hz 单窗格目前慢 Ghostty 约 1 帧（57.2 vs 40.9 ms），值得做低风险原型验证是否能在保住同帧切换前提下省回半帧到一帧                                                                           | `packages/terminal-renderer/src/surface.ts:119-145`、`packages/terminal-renderer/src/frames.ts:15,261-266`                |
| **暂不做**   | **C4：因 60Hz 慢 1 帧重启 macOS 原生画布（ADR-0019）**                               | 120Hz 已全面反超 Ghostty（30.8/39.6/40.8 vs 31.3/47.1/51.2 ms），4+1 多窗格也快于 Ghostty，不值得承担原生画布与网页浮层/焦点/快捷键/读屏的巨大维护成本                                       | `docs/adr/0019-macos-native-canvas-prototype.md:46-64`、`docs/research/data/terminal-renderer-vs-ghostty.json`            |
| **暂不做**   | **C5：在 Sigo 内绕过 `herdr-core` 处理 `seq 1 2000000` 或 4 路 PTY 反压**            | 15 秒 `seq` 与 4+1 多窗格 109 ms RTT 退化均来自 `herdr-core` 自身，应向上游 `herdr-core` 反馈流控/行缓冲批量读优化，而非在 Sigo 破坏 core 作为终端生命周期唯一真源（`docs/domain-model.md`） | `docs/research/data/terminal-renderer-vs-ghostty.json`（`herdrCoreIsolated`）                                             |

### 3. 候选细则（供后续 `/to-spec` 或 `architecture-to-tickets` 建票）

#### C1（先修）：Companion 本机数据通道输出微批合包与聚焦终端优先调度

- **背景**：50 MiB SGR+CJK 实测 Sigo 比 Ghostty 慢 268 ms（1,335 vs 1,067 ms）且整树 CPU 均值 193% / 峰值 479%；4+1 多窗格下除 `herdr-core` 的 +109 ms 外，Sigo 客户端自身仍多出 ~52 ms。核心原因是 `apps/companion/src/terminal-data-channel.ts:240-245` 对所有挂载逐 chunk 直接编码写入同一条 `MessagePort`，未按时间窗/字节上限微批合并，也未给聚焦交互终端高于持续刷屏终端的出队优先级。
- **方向**：选项：A. 每个终端独立一条 `MessagePort`；B. 保持单条数据通道，在 Companion 发送侧增加短窗口微批合包（如 ≤1 ms 或满 64 KiB 合并同挂载相邻 `output` 记录）+ 聚焦/小包优先出队队列。→ **选择 B** → **理由**：不改变 ADR-0028 单通道二进制记录协议与中继兼容模型，实现集中且同时减少 `MessagePort` 结构化克隆次数与刷屏队头阻塞。
- **接口与落点**：`apps/companion/src/terminal-data-channel.ts`（发送调度与微批合包，复用现有 `encodeTerminalRecord`）；`apps/web/src/features/workbench/local-vt/channel-worker.ts`（按需上报当前聚焦 `mountId` 或利用已有 `visibility` / `take` 提示优先权）；`packages/terminal-vt/src/worker.ts`（连续积压时跳过中间帧的冗余 `publish` 频率检查）。
- **验收**：
  - [ ] `node tooling/bench/terminal-compare/run-compare.ts --only sigo` 实测 `50 MiB SGR+CJK` 中位时间 ≤ 1,150 ms（相对本基线 1,335 ms 改善 ≥ 14%），且单窗格 `seq` / `cjk` 期间渲染进程平均 CPU 下降 ≥ 20%。
  - [ ] 4+1 多窗格 60Hz 下，Sigo 相对纯 `herdr-core` RTT 的额外延迟从 ~52 ms 降至 ≤ 25 ms，且单键 120Hz / 60Hz 延迟不回退。
  - [ ] `apps/companion` 新增单测覆盖：同挂载微批合并保字节顺序、刷屏下小包交互挂载优先出队、大包超阈值立即刷出不引入空载延迟。
- **阻塞于**：无，可立即开始。
- **不做**：不改 `herdr-core` 自身调度，不拆多条 WebSocket/中继隧道。

#### C2（值得投入）：单画布刷屏重绘裁剪与大窗格主线程提交优化

- **背景**：`packages/terminal-renderer/src/frames.ts:123-186` 的 `drawSurface()` 每次收到任一窗格脏标记，都会整张清屏并重绘全部可见窗格；`SIGO_PERF=1` 在 Chromium 下实测 `gpuStreamingFour`（4×96×31）主线程提交 CPU p50 9.48 ms / p95 12.48 ms / p99 34.69 ms，高于旧 Worker 基线（3.5 / 5.0 / 6.6 ms），且持续刷屏下渲染进程 CPU 维持在 247%。
- **方向**：选项：A. 退回独立渲染 worker；B. 保持主线程单画布（保住 ADR-0028 12/12 同帧切换与 120Hz 39.6/40.8 ms 尾部），分析并削减单画布 `prepare()` + `drawPane()` 跨 wasm/WebGPU 的每帧缓冲写入与未脏窗格重绘开销（如保留上一帧背景仅按脏窗格 scissor 更新，或合并同帧多窗格 uniform/buffer 上传）。→ **选择 B** → **理由**：不破坏同帧切换与 120Hz 低尾延迟，直接压低主线程占用与持续刷屏功耗。
- **接口与落点**：`packages/terminal-renderer/src/frames.ts`、`packages/terminal-renderer/src/surface.ts` 及 `packages/terminal-renderer/rust/` 渲染器 crate 的多窗格批次上传路径。
- **验收**：
  - [ ] `SIGO_PERF=1 pnpm exec vitest run --project terminal-renderer packages/terminal-renderer/src/perf.test.ts` 下 Chromium `gpuStreamingFour` 主线程 CPU p95 ≤ 6.5 ms、p99 ≤ 12 ms。
  - [ ] `tooling/bench/terminal-compare/electron-stage-probe.ts` 4+1 刷屏期间渲染进程平均 CPU 较 253% 有可观测下降，且 120Hz / 60Hz 单键与切换同帧测试不回退。
- **阻塞于**：无，可与 C1 并行（改动文件不重叠）。
- **不做**：不重新引入 `sigo:render-thread=worker` 双路径。

#### C3（值得投入）：60Hz 主线程 WebGPU 提交与 Chromium 合成帧对齐调研

- **背景**：60Hz 外接屏单窗格 `key-to-pixel` 实测 Sigo p50 57.2 ms vs Ghostty 40.9 ms（+16.3 ms ≈ 1 帧），而 Sigo 内部 `keydown → GPU done` 仅 10.74 ms，`keydown → next rAF` 为 24.68 ms，证明整整 1 帧消耗在 `setTimeout(drawAll, 0)` 提交后等待 Chromium `BeginMainFrame` → Commit → Viz → WindowServer 合成。
- **方向**：选项：A. 改回 OffscreenCanvas Worker 提交（已知破坏侧栏同帧且曾导致 120Hz 117–203 ms 尾部）；B. 在主线程单画布上做限时 A/B 原型，验证 `requestAnimationFrame` 对齐时机、`canvas` 合成提示（如低延迟 / GPU 表面配置）及 Chromium 命令行/Electron 合成器参数对 60Hz 端到端延迟与 Space 切换同帧的影响。→ **选择 B** → **理由**：先以原型确认能否在 Chromium/Electron 约束下稳定省回 1 帧，不盲改主线程架构。
- **接口与落点**：`packages/terminal-renderer/src/frames.ts:15,261-266`、`packages/terminal-renderer/src/surface.ts:119-150`、`apps/desktop/src/main.ts`（Electron 窗口与 Chromium 标志）。
- **验收**：
  - [ ] 使用 `node tooling/bench/terminal-compare/run-compare.ts --only k2p` 产出 60Hz 与 120Hz A/B 对比报告（每组 ≥ 100 有效样本），明确结论「能省回 ≥ 半帧（60Hz p50 ≤ 49 ms）且不破坏 120Hz p99 与 `space-switch-window.spec.ts` 同帧」或「Chromium 主线程 WebGPU 合成器硬约束不可绕过」。
- **阻塞于**：无，可独立开展限时 spike。
- **不做**：不因为 60Hz 一帧差距回退 ADR-0028 单画布或重启 macOS 原生画布。
