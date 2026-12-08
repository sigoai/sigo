# Sigo 94-Pane Production-Scale Desktop Benchmark (SIGO-458, formal)

- **Measured at**: `2026-12-08T07:31:12.682Z`
- **Commit**: `1d4f394c3` | **hc**: `hc 0.1.23` | **Electron**: `45.4.1`
- **Host**: Mac14,10 (Apple M2 Pro), macOS 27.2.1 (26B131)
- **Window**: 1440x900 pt (2x Retina) -- Built-in Retina Display @ 120Hz (DPR=2)
- **key-to-pixel Driver**: `window` (ScreenCaptureKit independent window + focus-emulated CDP key dispatch)
- **Mounted Topology**: 44 mounted Tabs / 94 mounted Panes (DOM verified: 44 Tabs / 94 surface canvases)
  - Local `default` core: 9 Projects, 40 Tabs, 90 panes (90 live + 0 finished; directory 90 live + 60 finished = 150 terminals)
  - Loopback `Machine target`: 1 Project, 4 Tabs, 4 live panes

## 1. Process CPU, Physical Footprint & Unix Sockets

| Workload             | Effective Rate      | Renderer CPU (mean / peak) | GPU CPU (mean / peak) | Companion CPU (mean / peak) | Main CPU (mean / peak) | Total Client CPU (mean / peak) | Footprint MiB (Renderer / GPU / Companion / Total) | Companion -> Core Sockets |
| -------------------- | ------------------- | -------------------------- | --------------------- | --------------------------- | ---------------------- | ------------------------------ | -------------------------------------------------- | ------------------------- |
| `idle`               | quiet               | 6.6% / 18.5%               | 0.6% / 1.7%           | 0.2% / 0.8%                 | 1.1% / 3.9%            | 8.6% / 20.3%                   | 935 / 351 / 126 / 1502                             | 186                       |
| `neighbor-10hz`      | 10.0 Hz (1.0 KiB/s) | 9.0% / 14.7%               | 3.0% / 5.0%           | 0.5% / 0.9%                 | 0.2% / 1.0%            | 12.7% / 20.5%                  | 851 / 241 / 117 / 1281                             | 186                       |
| `agent-title-churn`  | 49.9 OSC/s          | 133.5% / 151.9%            | 5.7% / 7.8%           | 9.3% / 15.8%                | 2.1% / 3.1%            | 150.6% / 175.2%                | 1031 / 241 / 121 / 1467                            | 186                       |
| `neighbor-cjk-flood` | 16.4 MiB/s          | 54.1% / 82.1%              | 19.3% / 21.5%         | 51.4% / 69.9%               | 1.4% / 2.0%            | 126.3% / 161.7%                | 1076 / 240 / 157 / 1549                            | 186                       |

## 2. Main-Thread Panel Commits, Long Tasks & Stage Timings

| Workload             | Panel Commits/s (Panels) | Long Tasks >= 50ms (max / p95) | rAF > 16.7ms / > 33.3ms | GPU Submits/s | Key -> GPU Submit (p50 / p95) | Key -> GPU Done (p50 / p95) | Key -> Next rAF (p50 / p95) |
| -------------------- | ------------------------ | ------------------------------ | ----------------------- | ------------- | ----------------------------- | --------------------------- | --------------------------- |
| `idle`               | 0.0/s (0)                | 0 (0.0 ms / 0.0 ms)            | 2 / 0                   | 0.0/s         | 7.5 ms / 13.8 ms              | 10.7 ms / 20.2 ms           | 17.2 ms / 31.5 ms           |
| `neighbor-10hz`      | 0.0/s (0)                | 0 (0.0 ms / 0.0 ms)            | 0 / 0                   | 10.0/s        | 8.6 ms / 10.3 ms              | 10.9 ms / 13.1 ms           | 17.3 ms / 24.4 ms           |
| `agent-title-churn`  | 2015.8/s (40)            | 7 (99.0 ms / 99.0 ms)          | 150 / 74                | 50.5/s        | 8.6 ms / 60.1 ms              | 45.1 ms / 100.4 ms          | 92.2 ms / 136.0 ms          |
| `neighbor-cjk-flood` | 0.0/s (0)                | 0 (0.0 ms / 0.0 ms)            | 1 / 1                   | 102.1/s       | 6.0 ms / 12.4 ms              | 8.0 ms / 14.5 ms            | 20.4 ms / 28.9 ms           |

## 3. ScreenCaptureKit `key-to-pixel` Latency

| Workload             | Requested Hz | Actual Display                  | Hits / Misses / Unstable | p50      | p95      | p99      | Mean     | Max      |
| -------------------- | ------------ | ------------------------------- | ------------------------ | -------- | -------- | -------- | -------- | -------- |
| `idle`               | 120Hz        | Built-in Retina Display (120Hz) | 60 / 0 / 0               | 20.5 ms  | 26.9 ms  | 32.1 ms  | 20.8 ms  | 32.1 ms  |
| `idle`               | 60Hz         | DELL U2421E (1) (60Hz)          | 60 / 0 / 0               | 34.1 ms  | 41.8 ms  | 46.8 ms  | 33.7 ms  | 46.8 ms  |
| `neighbor-10hz`      | 120Hz        | Built-in Retina Display (120Hz) | 60 / 0 / 0               | 27.0 ms  | 40.6 ms  | 42.8 ms  | 27.7 ms  | 42.8 ms  |
| `neighbor-10hz`      | 60Hz         | DELL U2421E (1) (60Hz)          | 60 / 0 / 0               | 34.3 ms  | 45.7 ms  | 48.8 ms  | 33.5 ms  | 48.8 ms  |
| `agent-title-churn`  | 120Hz        | Built-in Retina Display (120Hz) | 60 / 0 / 0               | 20.1 ms  | 63.7 ms  | 80.1 ms  | 24.7 ms  | 80.1 ms  |
| `agent-title-churn`  | 60Hz         | DELL U2421E (1) (60Hz)          | 54 / 6 / 0               | 34.5 ms  | 368.2 ms | 427.2 ms | 84.5 ms  | 427.2 ms |
| `neighbor-cjk-flood` | 120Hz        | Built-in Retina Display (120Hz) | 60 / 0 / 0               | 16.8 ms  | 29.5 ms  | 34.3 ms  | 17.3 ms  | 34.3 ms  |
| `neighbor-cjk-flood` | 60Hz         | DELL U2421E (1) (60Hz)          | 60 / 0 / 0               | 181.1 ms | 198.1 ms | 213.7 ms | 168.8 ms | 213.7 ms |

## 4. Foreground CJK + ASCII Delivery & Screen Rendering

- `neighbor-cjk-flood`: **PASSED** (PTY matched: `true`, Renderer screen matched: `true`, token: `SIGO458_CJK_中文_日本語_한국어_OK`)

## 5. Hotspot & Causal Attribution

- Unstripped background OSC 0 spinner storm (Companion -> Web cascade): Under `agent-title-churn`, 5 hidden `In progress` sessions emit 49.9 OSC 0 spinner updates/s. Companion forwards every frame without `shownTitle` normalization (and recomputes the 150-terminal Inbox directory at 9.3% mean / 15.8% peak CPU), causing Web `EnvironmentProjection` to allocate a fresh `core.terminals` array ~50 times/s.
- O(N) React reconciliation across all 40 local mounted Tabs: Passing `terminals={core.terminals}` into every mounted `WorkspaceTabPanel` defeats `React.memo`, driving 2,015.8 Tab panel commits/s across all 40 local Tabs (compared to 0.0 commits/s in `idle`, `neighbor-10hz`, and `neighbor-cjk-flood`) and pushing Renderer CPU from 6.6% mean (idle) to 133.5% mean / 151.9% peak (150.6% mean / 175.2% peak total client CPU).
- Main-thread microtask starvation -> typing echo stalls: Synchronous React 19 microtask reconciliation blocks the Renderer main thread shared with DOM keyboard dispatch and single-canvas WebGPU submission, producing 7 long tasks >= 50 ms (up to 99.0 ms) and 150 rAF intervals > 16.7 ms (74 > 33.3 ms) per 8 s window. This raises in-page `keydown -> GPUQueue.submit` p95 from 13.8 ms (idle) to 60.1 ms (`keydown -> GPU done` p95 from 20.2 ms to 100.4 ms), inflating ScreenCaptureKit `key-to-pixel` p95 from 26.9 ms to 63.7 ms (max 80.1 ms) at 120Hz and causing 368.2 ms p95 / 6 timeouts (> 500 ms) at 60Hz.
- Memory footprint & duplicated multi-layer GPU/VT allocations: At 94 mounted surface canvases (`1440x900` pt 2x Retina local layer + initialized loopback `Machine target` layer), client Physical footprint starts at 1,502 MiB idle (Renderer 935 MiB, GPU 351 MiB, Companion 126 MiB) and reaches 1,549 MiB (Renderer 1,076 MiB) after `neighbor-cjk-flood` (16.4 MiB/s rich 24-bit/256-color SGR + CJK stream) due to dual eager Wasm `libghostty-vt` `RenderState` allocations, line-only scrollback without byte caps, and unparked hidden-layer GPU swapchain/glyph-atlas resources.
- Unix domain socket & Companion I/O inflation: Companion holds 186 concurrent Unix domain sockets to the single local `herdr-core` (`default.sock`: 1 control/event session + 90 `observe` + 95 `active`/`presize` sockets) and consumes 51.4% mean / 69.9% peak CPU during `neighbor-cjk-flood`.
