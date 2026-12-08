# macOS 单窗口 Space 切换基准

这项可选验收为本次启动的隔离 Electron 窗口采样。在涉及 60 Hz、Herdr 对照或原生中文输入的票开始前，从工作树根目录先做预检。

```sh
SIGO_BENCH_DIR="$PWD/.scratch/space-switch"
mkdir -p "$SIGO_BENCH_DIR"
xcrun swiftc -O -parse-as-library tooling/bench/space-switch/capture.swift -o "$SIGO_BENCH_DIR/capture"
"$SIGO_BENCH_DIR/capture" --preflight | tee "$SIGO_BENCH_DIR/preflight.json"
```

预检报告显示器的当前模式刷新率与最大帧率、屏幕录制权限、辅助功能权限、系统事件投递权限，以及启用的中文输入源。当前刷新率为 `null` 时需另核对实际显示模式。Sigo 的 CDP 操作只需窗口采集权限。Herdr 同机对照需要另外两项权限，原生中文候选窗还需用已经启用的输入源实际操作。预检只查询现有权限。

测量前按[验收约定](../../../docs/agents/acceptance.md)取得设备锁。默认诊断模式使用测试构建，采集两轮，每轮 20 次。生产模式使用正式构建，选择符合尺寸的 60 Hz 显示器，采集两轮，每轮 10 次。在多块 60 Hz 屏幕间要固定同一块时，把预检中的 ID 传给 `SIGO_TEST_WINDOW_DISPLAY_ID`。

```sh
pnpm build
SIGO_TEST_HC="$(command -v hc)" SIGO_TEST_DESKTOP=1 SIGO_TEST_WINDOW_MODE=production \
  SIGO_TEST_WINDOW_CAPTURE="$SIGO_BENCH_DIR/capture" SIGO_EVIDENCE_DIR="$SIGO_BENCH_DIR" \
  pnpm test:e2e --project desktop --workers=1 tooling/tests/space-switch-window.spec.ts
```

跑诊断模式时改用 `pnpm build:test`，省略 `SIGO_TEST_WINDOW_MODE`。测试将 Electron PID 与 BrowserWindow 的原生窗口号交给 ScreenCaptureKit。整窗按每逻辑点一个像素输出，包含侧栏、标签、标题和四块终端。基准全程使用同一个隔离 core、窗口与显示配置。首两次切换单独记录是否已准备，后续才计入热切分位。

| 证据                       | 读法                                                                                                              |
| -------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| environment.json           | Electron 进程与窗口号、显示器、刷新率、窗口和内容几何、浏览器版本、DPR、CPU 与起始负载                            |
| actions.json               | 精确 page target 的 CDP Enter、发送前和 keydown 确认后的主进程时间、受信 click 与协调器阶段                       |
| window.ndjson、frame-*.png | WindowServer 的 displayTime 和回调时刻、所有收到的状态、程序因编码队列满而主动丢弃的帧、单窗 PNG                  |
| regions.json               | 每个判定区域的位置和尺寸，可用原始 PNG 离线复核                                                                   |
| clock.json                 | 测前、测后各七个往返的原始时间。取各自最短往返的偏移区间，包住两端以估算时钟误差                                  |
| frames.json、samples.json  | 由同一采集器生成的两份模板逐区判定，记录完整旧帧、完整目标帧、混合、回退、无目标帧与采样异常                      |
| summary.json               | 两轮有效样本从 CDP 发送到首个完整目标窗口帧的保守上界，p50、p95、最大值。冷切单列最后观测到的旧帧及首个完整目标帧 |

interactiveFromSend 和 liveFromSend 通过页面时钟的往返区间换算，和窗口首帧共用 CDP Enter 发送起点。interactive 和 live 另存受信 click 起算值，便于复核前序实测。静态 PTY 内容不能独立证明实时追新的像素变化，另用 space-switch-hot.spec.ts 的真实新字节场景回放。窗口流只在内容改变时产出完整帧，因此最大采样间隔同时包含静止时间，系统内部丢帧数未知。SCK 的窗口合成时间、CDP 合成输入、物理面板 scanout 和系统 HID 各有不同起点。该基准提供前两项观测。Herdr 的同类输入对照需要另行核对系统权限与应用隔离。

生产模式按点击后侧栏选中像素和首个完整目标帧报告 p95 与一帧命中数，要求热切样本在操作前已准备、两项 p95 均不超过 33.33 ms。冷切单列，此脚本的侧栏选中时间只用于已准备场景的反馈验收。诊断模式保留完整帧 p95 的 50 ms 门槛。漏采、混合、回退和无效样本都会留下原始记录并使断言失败。

离线复核时传入采集目录和两张全窗模板。每行输出原始帧、逐区判定和采样异常标记。静止帧可以没有 PNG，完整帧缺图或编码器主动作废必须保留。探针色标每通道容差为 1，两模板的容差范围须不重叠。固定回归图裁自 SIGO-247 的原始采集帧，另有一张拼接图验证两代色标共存会被拒绝。

```sh
node tooling/bench/space-switch/replay.ts <采样目录> frame-<旧>.png frame-<目标>.png
```
