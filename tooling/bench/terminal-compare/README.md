# 当前架构终端渲染与 Ghostty 同机对比（按键延迟、吞吐、多窗格）

SIGO-318。在同一台 Mac、同一个隔离 `herdr-core`、统一字体字号（JetBrains Mono 14，双方内置默认一致）与窗口尺寸（1200×800 pt）下，对 Ghostty 1.4.0 与 Sigo 桌面执行可复跑的同机对比。

研究结论与分段瓶颈定位见 [`docs/research/terminal-renderer-vs-ghostty.md`](../../../docs/research/terminal-renderer-vs-ghostty.md)，结构化汇总数据见 [`docs/research/data/terminal-renderer-vs-ghostty.json`](../../../docs/research/data/terminal-renderer-vs-ghostty.json)。

## 测量维度与方法

### 1. 按键到上屏（60Hz / 120Hz）

复用 [`tooling/bench/key-to-pixel`](../key-to-pixel/README.md)：

- **120Hz**：窗口定位到内建 Liquid Retina XDR ProMotion 屏（2x），单窗格连隔离 core 的干净 `zsh -f`，默认 5 次预热 + 120 样本（要求有效样本 ≥ 100）。
- **60Hz**：窗口移到外接 60Hz 屏（1x），同配置再跑 120 样本。
- **输入法与 ROI 隔离**：编排脚本启动前自动将系统输入法切至 `com.apple.keylayout.ABC`（结束后恢复原输入法），避免中文 IME 候选框干扰；Ghostty 使用 `--roi 16,30,1168,750` 覆盖第 0 行提示符并避开 28pt 标题栏与窗口圆角，Sigo 取 `.terminal-viewport` 内缩 4pt。
- 原始帧序列落盘在 `<out>/key-to-pixel/runs/*.json`，汇总表在 `<out>/key-to-pixel/report.md`。

### 2. 吞吐（屏幕可见墙钟时间）

不以 PTY 写完当作完成，而是量「命令回车注入 → 最后一屏在屏幕上真实可见」的端到端墙钟时间：

- **载荷 A（`seq`）**：`seq 1 2000000`（14,888,897 字节，200 万行纯 ASCII 行缓冲输出）。
- **载荷 B（`cjk`）**：由 [`payload.ts`](./payload.ts) 确定性生成的 50 MiB（52,428,885 字节，423,413 行）文本文件，包含 24-bit Truecolor / 256 色 / 粗体 / 下划线 ANSI SGR 与中、日、韩、ASCII 混合行；文件提前落盘并热身一轮，消除磁盘 I/O 抖动。
- **结束判定**：脚本在载荷后紧接输出 6 行 80 列高对比度亮绿色块（`\x1b[48;2;0;255;128m`），[`capture-throughput.swift`](./capture-throughput.swift) 经 ScreenCaptureKit 逐帧统计色标像素数（阈值同时兼容 sRGB 与 macOS Display P3 转换色值 `g > 200 && g - r > 100 && g - b > 70`），[`detect-throughput.ts`](./detect-throughput.ts) 取首帧达到 `minMarkerPixels >= 1500` 的 `displayTime` 减去回车注入时刻 `startedAtNs`。
- **PTY 写完对照**：同一 runner 脚本在 `seq` / `cat` 前后用 `python3` `time.time_ns()` 记录命令退出耗时 `ptyDoneMs`，与屏幕可见时间同轮对照。
- 每组 1 轮预热 + **5 轮正式**，取真实中位数与对应有效吞吐（MiB/s），原始逐帧序列落盘到 `<out>/throughput/*.json`。

### 3. 4+1 多窗格（60Hz）

验证四路持续刷屏下第五个交互窗格的跟手度：

- 隔离 core 内建立 5 个 `zsh -f` 终端：`bench-main` 与 `bench-flood-1..4`。
- **布局**：窗口固定 1200×800 pt，置于 60Hz 外接屏；上排 4 格分别连 `bench-flood-1..4` 循环执行 `cat sgr-cjk-50mb.txt`（`loop-cjk.sh`），下半第 5 格连 `bench-main`。
- **采集**：`key-to-pixel` 通过 `--roi` 仅框选下方第 5 窗格内部，测 120 样本 60Hz 按键到上屏，并抓拍多窗格现场截图到 `<out>/screenshots/*.png`。

### 4. CPU 采样与分段计时

- **CPU**：[`cpu-monitor.ts`](./cpu-monitor.ts) 在每项测试期间以 200ms 周期采集目标根 PID 的进程树 `pcpu`（[`cpu-stats.ts`](./cpu-stats.ts)），分别记录根进程（Ghostty 本体 / Electron 主进程）、渲染进程（`--type=renderer`）、GPU 进程（`--type=gpu-process`）与整树 CPU 的均值与峰值，落盘 `<out>/cpu/*.json` 及 `<out>/throughput/*.json`。
- **解析 worker 分段**：[`stage-profile.ts`](./stage-profile.ts) 在 `@sigo/terminal-vt` wasm 运行时上直接喂入同两份载荷及 4+1 轮转切片，分离 `vt.write` 与 `vt.capture + ScreenWriter.publish` 耗时。
- **Sigo 桌面内部渲染/GPU 分段**：[`electron-stage-probe.ts`](./electron-stage-probe.ts) 在不改动 Sigo 源码的前提下，通过 Playwright `addInitScript` 观察 `GPUQueue.prototype.submit`、`onSubmittedWorkDone()`、`requestAnimationFrame` 与 `longtask`，拆分 `keydown → GPU submit → GPU done → 合成上屏`。

## 前置条件

1. macOS + Xcode 命令行工具（`swiftc`）+ `.nvmrc` 指定 Node.js + `hc` + `/Applications/Ghostty.app`。
2. 仓库根目录已完成构建并下载 Electron 运行时：
   ```sh
   pnpm build
   pnpm --filter @sigo/desktop exec install-electron
   ```
3. 运行命令的终端（或宿主进程）具备「屏幕与系统音频录制」与「辅助功能」权限，预检全 `true`：
   ```sh
   node tooling/bench/key-to-pixel/cli.ts preflight
   ```
4. 同时连接 120Hz ProMotion 屏与 60Hz 外接屏（若只有单屏，可通过 `--only` 分项并手动切换刷新率）。测量期间保持机器安静、不操作键鼠。

## 复跑命令

### 一键跑完同机对比（推荐）

```sh
# 默认输出到 .scratch/terminal-compare/（120 样本按键 + 5 轮吞吐 + 4+1 多窗格 + CPU + 截图）
node tooling/bench/terminal-compare/run-compare.ts

# 快速冒烟（10 样本 + 1 轮）
node tooling/bench/terminal-compare/run-compare.ts --out .scratch/smoke --samples 10 --runs 1

# 分项复跑（ghostty | sigo | k2p | throughput | multipane）
node tooling/bench/terminal-compare/run-compare.ts --only throughput
```

脚本自动启停独立隔离 core（`/tmp/sigo-cmp-*`）、独立 Ghostty 实例与独立 Electron userData，不碰日常 core 与日常终端窗口。

### 单项工具与分段计时

```sh
# 1. 仅生成固定载荷与 runner 脚本
node tooling/bench/terminal-compare/throughput.ts prepare --dir .scratch/terminal-compare/payloads

# 2. 解析 worker（wasm libghostty-vt）纯解析与 4+1 竞争分段计时（无需录屏权限）
node tooling/bench/terminal-compare/stage-profile.ts

# 3. Sigo 桌面真实隔离 core 内部 GPU / rAF / 吞吐 / CPU 探针（无需录屏权限）
node tooling/bench/terminal-compare/electron-stage-probe.ts            # 120Hz 主屏全套（含单键/吞吐/4+1）
node tooling/bench/terminal-compare/electron-stage-probe.ts --hz 60    # 60Hz 外接屏单键（含 keydown->next rAF）与 4+1 分段

# 4. 渲染器与 VT 包内置微基准
pnpm --filter @sigo/terminal-vt bench
SIGO_PERF=1 pnpm exec vitest run --project terminal-renderer packages/terminal-renderer/src/perf.test.ts
```

## 单元测试

```sh
pnpm vitest run tooling/bench/terminal-compare
```

## 原始数据归档

- 仓库内结构化汇总：[`docs/research/data/terminal-renderer-vs-ghostty.json`](../../../docs/research/data/terminal-renderer-vs-ghostty.json)
- 完整逐帧原始序列、CPU 时序与现场截图（未提交，按票归档）：`.scratch/ticket/SIGO-318/bench/`（含 `key-to-pixel/runs/*.json`、`key-to-pixel/report.md`、`throughput/*.json`、`cpu/*.json`、`screenshots/*.png`、`stage-vt-profile.json`、`electron-stage-probe.json`、`electron-stage-60hz.json`）。
