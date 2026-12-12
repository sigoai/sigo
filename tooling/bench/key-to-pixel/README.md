# 按键到像素同机对比

SIGO-177。同一台 Mac、同一套方法，测 Ghostty、VS Code 终端、herdr-app、Sigo 从按键到字符上屏的延迟，60Hz 与 120Hz 分列。

## 方法

- `capture.swift`（采集端）：把目标窗口调到统一尺寸，用 ScreenCaptureKit 按显示器刷新率采集窗口内测量区域；经 HID 事件流注入合成按键 `x`，记录注入时刻（mach 绝对时间），在 500ms 窗口内收集每一帧相对按键前基线的变化像素数，再注入退格清掉字符。每次注入前确认目标仍在最前，否则立即停止，不会把按键打进别的应用。
- `detect.ts`：按键后第一帧变化像素数达到阈值（默认 20）即字符出现，延迟 = 该帧 `displayTime` − 注入时刻。按键前画面已偏离基线的样本记为「不稳定」作废，超时无变化记为「未命中」。
- `stats.ts`：最近秩百分位 p50/p95/p99，不插值。
- `report.ts`：终端 × 刷新率分列的表、环境、复跑命令，以及慢动作校准对比。
- 原始帧序列全部落盘（`.scratch/key-to-pixel/runs/*.json`），调阈值只需重跑 `report`，不必重测。

自动工具量到的是「注入事件 → 合成器交出该帧」，不含键盘扫描、面板扫描与像素响应。手机慢动作量的是「物理按键压到底 → 屏幕亮起」，两者差值用于校准系统误差。

## 前置

1. macOS，已装 Xcode 命令行工具（`swiftc`）与仓库 `.nvmrc` 指定的 Node.js。
2. 给运行命令的终端（或宿主进程）授予「屏幕与系统音频录制」和「辅助功能」权限：系统设置 → 隐私与安全性。授权后重启该终端。先检查（缺权限时会沿父进程链报出实际负责的 `.app` 路径与 Bundle ID；加 `--prompt` 可主动触发授权弹窗）：

   ```sh
   node tooling/bench/key-to-pixel/cli.ts preflight
   node tooling/bench/key-to-pixel/cli.ts preflight --prompt
   ```

   同时 `preflight` 会汇报当前 macOS 输入法（`inputSourceId` / `isAsciiLayout`）。`run` 默认要求英文/ASCII 键盘布局，避免中文输入法候选窗污染采样；如确需在非 ASCII 输入法下运行，显式加 `--allow-ime`。

3. 四个终端统一设置，并都停在一个干净 shell 的提示符（建议在终端里先跑 `env -i HOME=$HOME TERM=xterm-256color zsh -f`，提示符最短、不跑插件）：

   | 终端    | 字体与字号                                              | 关光标闪烁                                  | 说明                                                                    |
   | ------- | ------------------------------------------------------- | ------------------------------------------- | ----------------------------------------------------------------------- |
   | Ghostty | `font-family = Menlo`、`font-size = 14`                 | `cursor-style-blink = false`                | 单窗口单标签                                                            |
   | VS Code | `terminal.integrated.fontFamily: Menlo`、`fontSize: 14` | `terminal.integrated.cursorBlinking: false` | 终端面板最大化（`View: Toggle Maximized Panel`），用 `--roi` 只框终端区 |
   | herdr   | Menlo 14                                                | 关闭闪烁                                    | 单窗格                                                                  |
   | Sigo    | 默认字体                                                | Sigo 光标不闪                               | 用 `sigo-target.ts` 起，见下文「Sigo 目标」                             |

   窗口尺寸由工具统一调成 1200×800 pt（`--window` 可改）。测量区域默认是整窗去掉顶部 52pt（标题栏、标签栏），其他会变化的区域（时钟、状态栏动画）要用 `--roi x,y,w,h`（相对窗口左上角，pt）排除。

4. 输入源切到 ABC 或 U.S.（菜单栏输入法图标）。拼音等输入法会把注入的 `x` 收进组字，画面只出预编辑或候选窗、shell 收不到，测出来是「未命中」或假变化；采集端每次注入前检查，不是键盘布局就停止。

5. 刷新率：内建 XDR 屏在 系统设置 → 显示器 → 刷新率 里切「ProMotion」（120Hz）或「60 赫兹」；也可以把窗口放到 60Hz 外接屏上测 60Hz。报告里的刷新率取自窗口所在显示器的 `maximumFramesPerSecond`。

## 运行

每个终端、每种刷新率各跑一轮（默认 5 次预热 + 120 个样本，保证扣掉作废样本后仍 ≥ 100）。跑的时候不要碰键盘鼠标。

```sh
# 120Hz（ProMotion）
node tooling/bench/key-to-pixel/cli.ts run --terminal ghostty --font 'Menlo 14'
node tooling/bench/key-to-pixel/cli.ts run --terminal vscode  --font 'Menlo 14' --roi 0,420,1200,380
node tooling/bench/key-to-pixel/cli.ts run --terminal herdr   --font 'Menlo 14'
node tooling/bench/key-to-pixel/sigo-target.ts   # Sigo 见下文「Sigo 目标」
# 切到 60Hz 后同样几条，文件名按实测刷新率自动区分（ghostty-60hz.json 等）

node tooling/bench/key-to-pixel/cli.ts report --calibration .scratch/key-to-pixel/slowmo.json
# 报告写到 .scratch/key-to-pixel/report.md
```

`--bundle-id` 可以指定其他应用；Sigo 打包版不是 `com.github.Electron` 时用它覆盖。采样过程中会实时检查样本健康：预热后前 5 个样本中出现 ≥ 3 次未命中/不稳定，或连续 2 次样本间隔超过 2.5s（疑似 `waitQuiet` 超时）会立即早停，并打印前 2 个样本帧摘要与 `--roi` 排查提示。

## Sigo 目标（连隔离 core）

SIGO-346。合成按键送到 DOM 焦点所在的元素，Sigo 只从窗格的「Terminal input」输入框把按键转给 PTY。刚打开的工作台焦点在 `<body>`，点过侧栏（clickbench）后焦点在那一行，窗格光标看着仍是聚焦样式，注入的 `x` 却全部丢掉，SIGO-339 的 120 个样本全部未命中就是这个原因，与 CGEvent 事件源、tap 选择和 Chrome for Testing 无关。

`sigo-target.ts` 一条命令跑完整轮：

1. 临时目录起隔离 core（`HOME`、XDG 目录和 `HC_SOCKET` 都指向 `/tmp/sigo-k2p-*`，不读也不写日常 core），一个 Tab 左右两格：左边干净 `zsh -f`（回显目标），右边刷屏终端（只在刷屏轮开始写，`tooling/tests/flood.py`，默认 25 MiB/s ≈ 26 MB/s）。
2. Start the Host daemon from this worktree's production build with a temporary `SIGO_STATE_DIR`. Open the workbench in headed Chromium with the clickbench GPU flags. Use CDP to place its 1280 by 860 window at `200,120` on the primary display.
3. 经 CDP 点左格画布（不动系统鼠标），核对 DOM 焦点在左格的终端输入框，再经 CDP 按一次键确认回显到了 PTY；ROI 取左格屏幕区域内缩 4pt，刷屏格不进 ROI。
4. Run `cli.ts run --terminal sigo|sigo-flood --pid <Chromium>` for each round. Each round reports DOM focus, hit count, and p50/p95/p99. Flood rounds also report measured MB/s. Close the browser, stop the Host daemon and core, and delete the temporary directory when finished.

```sh
pnpm build && pnpm build:cli                                                        # Production build for the Host daemon and Web
node tooling/bench/key-to-pixel/sigo-target.ts --check             # 无头自检：隔离 core、焦点、CDP 回显、刷屏速率，不注入系统按键
node tooling/bench/key-to-pixel/sigo-target.ts --select-input-source com.apple.keylayout.ABC
# 输出 .scratch/key-to-pixel/runs/sigo-idle.json 与 sigo-flood.json
```

- 默认每轮 5 次预热 + 80 个样本（`--samples`），`--rounds idle` 或 `--rounds flood` 只跑一轮，`--flood-rate` 改刷屏字节率。
- 主显示器要是 120Hz 内建屏（窗口落在主显示器原点附近）；`--position x,y` 可改位置。
- 有头运行会弹出 Chromium 窗口并切到前台、注入按键，期间不要碰键盘鼠标。输入法按应用自动切换（如微信输入法）时加 `--select-input-source com.apple.keylayout.ABC`：采集端在目标进程处于前台时选中 ABC，每次注入前若被切回再选一次。
- 测桌面 Electron 时照旧手动起 `pnpm dev:desktop`、先点一下终端让输入框获得焦点，再 `cli.ts run --terminal sigo --pid <Electron 进程>`。

## 慢动作校准

1. 手机 240fps 慢动作对准键盘和终端窗口，同一画面里能看到按键和字符位置。
2. 物理按 20 次 `x`（每次间隔约 1 秒，中间退格），每个终端、每种刷新率至少抽一种。
3. 用逐帧播放（例如 macOS QuickTime 的方向键）记下每次「按键压到底」和「字符亮起」的帧号，写成：

   ```json
   [
     {
       "terminal": "ghostty",
       "refreshHz": 120,
       "fps": 240,
       "presses": [{ "keyFrame": 1203, "glyphFrame": 1209 }]
     }
   ]
   ```

4. `report --calibration <文件>` 会把慢动作 p50 和同终端同刷新率的工具 p50 对比，差值在一个显示帧以内判「一致」，否则判「超差」，要在报告后补写偏差来源（键盘扫描与 USB 轮询、面板扫描位置、像素响应、视频帧量化 ±1 帧）。

## 测试

```sh
pnpm vitest run tooling/bench/key-to-pixel
```
