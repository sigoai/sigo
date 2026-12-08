# 工作台点击延迟诊断与终端呈现 P0 验证

测量日期：2026-12-02。机器：Apple M2 Pro，macOS 26.7。hc 0.1.22（隔离 core），herdr-app 0.1.18，Node 26.3。原型与脚本保存在 `prototype/terminal-presentation-p0` 分支的 `docs/prototypes/terminal-presentation-p0/`。

## 结论

- 点击 Inbox、Project、Tab 后确实有明显延迟。侧栏高亮要约 100 ms 才出现；主区换画面要 200–850 ms，首次点击还会闪 4–5 个中间帧。同机测 Herdr，侧栏和主区在同一帧变化，31–63 ms，没有中间帧。
- 浏览器本身不是瓶颈。同一块屏上，Chromium 点击后只改背景色的页面 9–22 ms 出画面，比 Herdr 快。
- 主区慢在架构上：只有 Host 持有 VT，切换要先接管、再 resize core，等 Host 重画（`REPAINT_WAIT` 200 ms），再走 ADR-0025 的整场景发布。Herdr 让所有终端一直挂着、VT 在本地，切换只是重画。
- 新架构需要的三项能力都已验证可行：
  - 外壳的行级选中写入约 1 ms。
  - libghostty-vt 编成 wasm 后，吞吐和内存都够用。
  - 解析 worker 加渲染 worker 经 SharedArrayBuffer 隔离后，一个终端以 25 MB/s 输出时，别的窗格回显和切换仍在 1 帧以内。
- 未决：Hermes（RN）不支持 WebAssembly，移动端不能直接用 wasm VT。中继流量预算、本地历史上限、ADR-0016 的接管代次也还没定。

## 测法

`clickbench`（Swift）：ScreenCaptureKit 只录目标窗口，120 fps，不含光标；CGEvent 发真实点击，按下 60 ms 后松开。按 8×8 像素块的平均灰度给侧栏、Tab 栏、窗格区做签名，超过 20 块变化即算变化，报告从松开鼠标到该区域第一帧变化的时间，以及窗格区出现的中间态数。三方使用同一把尺子，结果含系统合成与录屏管线的固定开销。

被测 Sigo：main（`1a290b3e`）加上「点击立即高亮」补丁，Vite 开发实例，有头 Chromium，开启 WebGPU。连接隔离 core：9 个 Project（含 git worktree），每个 Project 2 个 Tab × 2 个窗格，36 个 python 终端各 4000 行，带 OSC 7501 状态。Herdr 连同一个隔离 core。三方窗口在同一块外接屏上。

## 同机点击基准

| 场景                        | 侧栏变化              | 主区变化   | 中间帧         |
| --------------------------- | --------------------- | ---------- | -------------- |
| Herdr Project / Tab / Agent | 31–63 ms（中位约 42） | 与侧栏同帧 | 0              |
| Sigo Project                | 87–144 ms             | 198–845 ms | 首次 5，之后 0 |
| Sigo Tab                    | 约 100 ms             | 198–217 ms | 首次 4         |
| Sigo Inbox                  | 104–116 ms            | 206–483 ms | 首次 4         |
| 浏览器下限（只改背景色）    | 9–22 ms               | 与侧栏同帧 | 0              |

## 主区耗时拆分（无头 Chromium + GPU，隔离 core）

- **首次进入且需要 resize：** 约 450 ms。
  - 暂存目标场景约 37 ms。
  - resize 请求 116–185 ms。
  - 之后到发布还要 330–400 ms，其中 `REPAINT_WAIT` 占 200 ms。
- **回访且尺寸一致：** 约 120 ms。
- **A/B：** `REPAINT_WAIT` 改为 50 ms 后，需要 resize 的场景中位数从约 443 ms 降到约 296 ms。只调这个参数到不了 Herdr 的水平。
- **reorder-spaces 写入和 409 冲突：** 只拉高 p90（480 ms 到约 860 ms），不影响中位数。开发模式与生产构建没有可见差异。
- **无头 Chromium 默认没有 GPU：** 会退到每个窗格一个 WebGL2 上下文的路径，点击耗时 4 s 以上，还会卡住点击。测量必须带 `--enable-unsafe-webgpu --use-angle=metal --ignore-gpu-blocklist --enable-gpu`，并用安全来源（127.0.0.1）。

## 外壳选中开销

现在的点击处理函数要 14–27 ms，点击到下一帧 24–64 ms。实验 `selection-spike` 把选中态放进 React 之外的同步 store，每行只订阅「自己是否选中」，写入 `data-selected` 耗时 p50 0.6 / p90 0.9 / max 4.2 ms，满足 ≤4 ms 的门槛。外壳可以继续用 React，主区不走 React。

## libghostty-vt wasm

- **构建：** 用 Host 锁定的 Ghostty 提交（`ghostty.json`），`zig build -Demit-lib-vt -Dtarget=wasm32-freestanding`，不用改源码。ReleaseSmall 产物 830 KB（brotli 后 222 KB），速度与 ReleaseFast（4.8 MB）相同。
- **吞吐：** 输入是 `differ-perf.test.ts` 的同一段 240×70 流（1 MB，322 批），在 Node（V8）里跑：
  - 解析约 90 MB/s，每批 p50 0.025 / p95 0.08 ms。
  - 整行批量读原始格子（`GHOSTTY_RENDER_STATE_ROW_DATA_CELLS_RAW`）每批 p50 0.043 ms。
  - 逐格调用读码位、样式约 1 ms/批。逐格跨 wasm 边界太贵，需要在 wasm 里加一个按行打包导出码位和颜色的接口。
- **内存：** 36 个 110×45 终端，与 Host 一样去掉字节上限、行数上限 10k：

| 每终端历史                   | wasm 内存增量 |
| ---------------------------- | ------------- |
| 4000 行纯文本                | 142 MiB       |
| 10000 行纯文本               | 331 MiB       |
| 10000 行，每个词都带不同颜色 | 732 MiB       |

libghostty-vt 默认的字节上限很小，110 列下只留得住约 500 行，必须像 `set_scrollback_lines` 那样去掉字节上限。wasm 内存只增不减，要按 worker 分摊，后台终端的上限也要另定。

## worker 隔离原型

原型结构：

- 3 个解析 worker，共 36 个 100×48 终端，所有终端一直挂着。
- 每个终端一块 SharedArrayBuffer：头部、行脏位，加上每格的码位、前景色、背景色。
- 1 个渲染 worker，在 OffscreenCanvas 上用 Canvas2D 画两个窗格。
- 终端 0 显示在窗格 0，持续刷屏。在有头 Chromium 里跑，屏幕 120 Hz。
- 计时从发出输入算到渲染 worker 画完；上屏还要再加约 1 帧。

| 场景         | 回显 p95（与刷屏同 worker） | 回显 p95（另一 worker） | 切换 p95 | 渲染帧 p95 | 主线程帧间隔 p95 |
| ------------ | --------------------------- | ----------------------- | -------- | ---------- | ---------------- |
| 无刷屏       | 8.7 ms（中位 2.0）          | 3.3 ms                  | 1.9 ms   | 0.05 ms    | 9.2 ms           |
| 刷屏 6 MB/s  | 3.5 ms                      | 3.4 ms                  | 1.5 ms   | 0.4 ms     | 9.3 ms           |
| 刷屏 25 MB/s | 3.7 ms                      | 3.7 ms                  | 1.0 ms   | 0.3 ms     | 9.2 ms           |

切换只是从 SharedArrayBuffer 读数据整窗重画，没有网络往返。同一个 worker 内单次写入太大，会让同 worker 的回显排队，所以写入要切成 ≤64 KB 一片。原型里有 3/240 次回显没测到，是观察逻辑的竞态，不是延迟。

## 对新架构的含义

1. 显示路径改为前端本地 VT：core 的原始字节进解析 worker，wasm 里的 libghostty-vt 解析。Host 的差分器、镜像和帧协议退出显示路径。移动端怎么办待定。
2. 本机所有 core 的终端一直挂着；预算只管图片和中继流量。
3. 尺寸变化先在本地 fit，再通知 core RESIZE；接管在开流时就授权，`/api/terminal/control` 退出点击路径。这需要修订 ADR-0016 的接管代次。
4. 外壳保留 React，选中态改为行级订阅；主区用单个 OffscreenCanvas 合成，不走 React。
5. 「同帧完整呈现」和「不出现新旧混合帧」不再靠 ADR-0025 的发布闸门保证：终端已在本地，切换当帧就是完整画面。需要新 ADR 取代 ADR-0025 的呈现部分。

## 复跑

见原型分支 `docs/prototypes/terminal-presentation-p0/README.md`。同机点击基准会操作真实鼠标，被测窗口必须在前台，`clickbench` 每次点击前会先激活目标 App，不在前台就中止。
