# Sigo 94-Pane Before/After Acceptance (SIGO-524 -> SIGO-531, ADR-0047)

Same machine (Mac14,10, Apple M2 Pro, macOS 27.2.1, `hc 0.1.23`, Electron `45.4.1`, 1440x900 pt @ 2x, 120 Hz built-in + 60 Hz DELL U2421E), runs serialized.

- **Baseline**: `2f80b87` (pre-change; `feat/sigo-524` fork point, ADR-0047 docs only), built with `pnpm build:test`.
- **After**: `feat/sigo-531` (SIGO-525..530 integrated plus the SIGO-531 test hook `sigoViewRefreshes`). App code is identical across `84692af`/`f9ef013`/`bd2171c`, which differ only in bench tooling.
- The same benchmark code (`tooling/bench/workbench-94` at this commit) ran against both builds. Companion reaches the host core through the counting proxy (`attach-proxy.ts`) in both runs.
- Two full runs per side (formal + repeat). There were also 2 marginal-memory runs per side (`--workloads idle --skip-k2p --marginal-panes 40`, garbage collected and settled before each sample). `local-switch.spec.ts` CDP frame sampling ran in the perf lane for both backends.

Raw data: `sigo-531-workbench-94-{baseline,after}{,-repeat}.json`, `sigo-531-workbench-94-marginal.json`, `sigo-531-local-switch-frames.json`.

## Hard Targets (SIGO-524)

| Target                                                                        | Baseline                                         | After                                                                                                             | Verdict                                                                                     |
| ----------------------------------------------------------------------------- | ------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| Total physical footprint drop >= 45% and <= 650 MiB (`idle`)                  | 1320 / 1210 MiB (GC-settled: 1151 / 1131)        | 899 / 912 MiB (GC-settled: 752 / 813)                                                                             | **Missed**: -24.6% to -35%, about 750-910 MiB                                               |
| Marginal memory per background pane <= 2.5 MiB                                | 2.6 / 3.2 MiB                                    | 1.5 / 0.7 MiB                                                                                                     | **Met**                                                                                     |
| `idle` mean total CPU < 2.0%                                                  | 1.7% / 2.3%                                      | 1.6% / 1.7%                                                                                                       | **Met**                                                                                     |
| `agent-title-churn` mean total CPU < 2.0%                                     | 6.0% / 7.5%                                      | 3.9% / 3.9%                                                                                                       | **Missed** (-35% to -47%, still about 2x the target)                                        |
| GPU submits 0.0/s in `idle` and `agent-title-churn`                           | 0.0 and 0.2/s                                    | 0.0 and 0.0/s                                                                                                     | **Met**                                                                                     |
| Attach channels 1:1 with mounted terminals (no double Presize stream)         | 173 channels / 88 mounted (85 terminals doubled) | 88 / 88, 0 doubled                                                                                                | **Met**                                                                                     |
| No `key-to-pixel` regression (p50 / p95, 120 Hz and 60 Hz)                    | see section 4                                    | `neighbor-cjk-flood` @ 60 Hz p50 34.3 -> 57.3 ms and 33.4 -> 63.0 ms; p95 62.0 -> 71.2 ms and 47.8 -> 75.5 ms     | **Missed** (reproduced in both runs). Other workloads and tiers are within run-to-run noise |
| Project / Tab / Inbox switching: 0 intermediate frames, no latency regression | 0 intermediate frames in 40 readings             | 0 intermediate frames in 40 readings; median main-area latency 26.9 -> 25.6 ms (WebGPU), 34.3 -> 31.0 ms (WebGL2) | **Met for frames and latency**. See the Kitty regression below                              |

### Why the misses happen (likely causes, not yet fixed)

- **Memory**: per-pane cost is now 0.7-1.5 MiB, so the 88 mounted terminals account for only about 60-130 MiB. Most of what remains is fixed per window. At idle after the change, the renderer is about 550 MiB (V8 heap, renderer wasm high-water mark, parser worker, fonts and atlases), GPU is about 135 MiB, Companion is about 75-125 MiB and main is about 93 MiB. The 650 MiB target needs that fixed cost cut, mostly in the renderer process, which pooling and per-pane savings do not reach.
- **Title-churn CPU**: 5 hidden agents send 50 OSC titles/s. The VT parser still parses every byte in the worker, and Companion keeps forwarding the streams and Inbox/title projection. Renderer is about 2.0-2.2%, Companion about 1.0%, GPU about 0.6%. Panel commits and GPU submits are 0.
- **60 Hz key-to-pixel under `neighbor-cjk-flood`**: the dual-gear output clock (SIGO-528) puts the flooding neighbor on a 32 ms `setTimeout` tick (submits fall from about 105/s to 30/s). The echo pane's immediate draw then uses `nextFrame` because `lastDraw` was recent, and it shares that draw batch with the neighbor's pending dirty rows. At 60 Hz this costs about one extra vsync (+23 to +30 ms p50). At 120 Hz there is no regression (p95 54.3 -> 29.5 ms and 33.4 -> 31.5 ms).
- **Kitty pixels on the Machine target (`m1`)**: `local-switch.spec.ts` "machine alpha->remote" passes on baseline `2f80b87` and fails on the integration branch. `KITTY_COLOR` is never drawn and `MACHINE_COLOR` is present. This is a regression introduced within SIGO-525..530; it was already seen on `82d13a5`, so it came in by 525-527. The frame readings above come from a diagnostic run that dropped only the Kitty colour requirement for `m1` (not committed).

## Formal Run (Baseline -> After)

## 1. Per-Workload Process CPU Comparison (Mean / Peak)

| Workload             | Rate (Before / After)                     | Renderer CPU Mean (Before -> After / Delta) | Renderer CPU Peak (Before -> After) | GPU CPU Mean (Before -> After) | Companion CPU Mean (Before -> After) | Main CPU Mean (Before -> After) | Total Client CPU Mean (Before -> After / Delta) |
| -------------------- | ----------------------------------------- | ------------------------------------------- | ----------------------------------- | ------------------------------ | ------------------------------------ | ------------------------------- | ----------------------------------------------- |
| `idle`               | quiet / quiet                             | 1.2% -> 1.1% (-0.1 pp (-10.8%))             | 2.2% -> 2.1%                        | 0.3% -> 0.3%                   | 0.0% -> 0.1%                         | 0.1% -> 0.2%                    | 1.7% -> 1.6% (-0.1 pp (-5.0%))                  |
| `neighbor-10hz`      | 10.0 Hz (1.0 KiB/s) / 10.0 Hz (1.0 KiB/s) | 7.5% -> 7.8% (+0.4 pp (+4.7%))              | 37.8% -> 23.3%                      | 2.3% -> 2.3%                   | 0.6% -> 0.3%                         | 0.3% -> 0.3%                    | 10.7% -> 10.7% (-0.0 pp (-0.4%))                |
| `agent-title-churn`  | 49.9 OSC/s / 49.9 OSC/s                   | 3.6% -> 2.2% (-1.4 pp (-39.6%))             | 10.7% -> 4.6%                       | 0.7% -> 0.6%                   | 0.9% -> 1.0%                         | 0.8% -> 0.2%                    | 6.0% -> 3.9% (-2.1 pp (-34.7%))                 |
| `neighbor-cjk-flood` | 36.9 MiB/s / 40.1 MiB/s                   | 47.0% -> 63.7% (+16.7 pp (+35.5%))          | 84.8% -> 101.7%                     | 19.2% -> 18.2%                 | 35.3% -> 28.1%                       | 0.3% -> 0.8%                    | 101.9% -> 110.8% (+8.9 pp (+8.7%))              |

## 2. Physical Footprint (MiB) & Persistent Unix Sockets

| Workload             | Renderer Footprint (Before -> After / Delta) | GPU Footprint (Before -> After / Delta) | Companion Footprint (Before -> After / Delta) | Total Client Footprint (Before -> After / Delta) | Peak Total Footprint (Before -> After / Delta) | Companion -> Local Core Sockets (Before -> After / Delta) |
| -------------------- | -------------------------------------------- | --------------------------------------- | --------------------------------------------- | ------------------------------------------------ | ---------------------------------------------- | --------------------------------------------------------- |
| `idle`               | 909 MiB -> 547 MiB (-361 MiB (-39.8%))       | 193 MiB -> 134 MiB (-60 MiB (-30.9%))   | 125 MiB -> 123 MiB (-2 MiB (-2.0%))           | 1320 MiB -> 899 MiB (-421 MiB (-31.9%))          | 1587 MiB -> 1070 MiB (-516 MiB (-32.5%))       | 2 -> 2 (0 (0.0%))                                         |
| `neighbor-10hz`      | 827 MiB -> 461 MiB (-366 MiB (-44.3%))       | 202 MiB -> 178 MiB (-24 MiB (-11.9%))   | 115 MiB -> 103 MiB (-12 MiB (-10.0%))         | 1220 MiB -> 821 MiB (-399 MiB (-32.7%))          | 1595 MiB -> 1071 MiB (-524 MiB (-32.8%))       | 2 -> 2 (0 (0.0%))                                         |
| `agent-title-churn`  | 809 MiB -> 487 MiB (-322 MiB (-39.8%))       | 152 MiB -> 115 MiB (-38 MiB (-24.7%))   | 118 MiB -> 104 MiB (-13 MiB (-11.2%))         | 1154 MiB -> 785 MiB (-370 MiB (-32.0%))          | 1595 MiB -> 1071 MiB (-524 MiB (-32.8%))       | 2 -> 2 (0 (0.0%))                                         |
| `neighbor-cjk-flood` | 999 MiB -> 611 MiB (-388 MiB (-38.9%))       | 217 MiB -> 191 MiB (-25 MiB (-11.6%))   | 170 MiB -> 151 MiB (-19 MiB (-11.0%))         | 1462 MiB -> 1033 MiB (-430 MiB (-29.4%))         | 1728 MiB -> 1195 MiB (-533 MiB (-30.9%))       | 2 -> 2 (0 (0.0%))                                         |

## 3. Main-Thread React Panel Commits, Long Tasks, rAF Jitter & Key-to-GPU Stage

| Workload             | Panel Commits/s (Before -> After) | Long Tasks >= 50ms (Before -> After) | rAF > 16.7ms / > 33.3ms (Before -> After) | GPU Submits/s (Before -> After) | Key -> GPU Submit p95 (Before -> After / Delta) |
| -------------------- | --------------------------------- | ------------------------------------ | ----------------------------------------- | ------------------------------- | ----------------------------------------------- |
| `idle`               | 0.0/s (0) -> 0.0/s (0)            | 0 (max 0.0 ms) -> 0 (max 0.0 ms)     | 1/0 -> 1/0                                | 0.0/s -> 0.0/s                  | 9.7 ms -> 7.8 ms (-1.9 ms (-19.2%))             |
| `neighbor-10hz`      | 0.5/s (4) -> 0.0/s (0)            | 0 (max 0.0 ms) -> 0 (max 0.0 ms)     | 0/0 -> 0/0                                | 10.1/s -> 10.0/s                | 10.5 ms -> 9.7 ms (-0.8 ms (-7.8%))             |
| `agent-title-churn`  | 0.0/s (0) -> 0.0/s (0)            | 0 (max 0.0 ms) -> 0 (max 0.0 ms)     | 0/0 -> 0/0                                | 0.2/s -> 0.0/s                  | 9.6 ms -> 11.7 ms (+2.1 ms (+22.4%))            |
| `neighbor-cjk-flood` | 1.0/s (4) -> 0.0/s (0)            | 0 (max 0.0 ms) -> 0 (max 0.0 ms)     | 1/0 -> 0/0                                | 105.2/s -> 116.3/s              | 10.2 ms -> 7.9 ms (-2.3 ms (-22.1%))            |

## 4. ScreenCaptureKit `key-to-pixel` Latency Comparison (`120Hz` & `60Hz`)

| Workload             | Driver             | Hz    | Display                         | Hits / Misses / Unstable (Before -> After) | p50 (Before -> After / Delta)          | p95 (Before -> After / Delta)          | Max (Before -> After) |
| -------------------- | ------------------ | ----- | ------------------------------- | ------------------------------------------ | -------------------------------------- | -------------------------------------- | --------------------- |
| `idle`               | `window` (CDP key) | 120Hz | Built-in Retina Display (120Hz) | 40 / 0 / 0 -> 40 / 0 / 0                   | 15.4 ms -> 17.0 ms (+1.6 ms (+10.5%))  | 24.0 ms -> 25.2 ms (+1.2 ms (+5.2%))   | 27.2 ms -> 30.2 ms    |
| `idle`               | `window` (CDP key) | 60Hz  | DELL U2421E (2) (60Hz)          | 40 / 0 / 0 -> 40 / 0 / 0                   | 22.4 ms -> 22.2 ms (-0.2 ms (-0.8%))   | 38.8 ms -> 43.6 ms (+4.9 ms (+12.6%))  | 42.5 ms -> 57.7 ms    |
| `neighbor-10hz`      | `window` (CDP key) | 120Hz | Built-in Retina Display (120Hz) | 40 / 0 / 0 -> 40 / 0 / 0                   | 15.3 ms -> 17.5 ms (+2.2 ms (+14.5%))  | 27.5 ms -> 34.6 ms (+7.1 ms (+26.0%))  | 31.0 ms -> 55.5 ms    |
| `neighbor-10hz`      | `window` (CDP key) | 60Hz  | DELL U2421E (2) (60Hz)          | 40 / 0 / 0 -> 40 / 0 / 0                   | 30.0 ms -> 30.1 ms (+0.1 ms (+0.2%))   | 41.5 ms -> 46.8 ms (+5.2 ms (+12.6%))  | 43.7 ms -> 49.6 ms    |
| `agent-title-churn`  | `window` (CDP key) | 120Hz | Built-in Retina Display (120Hz) | 40 / 0 / 0 -> 40 / 0 / 0                   | 14.9 ms -> 14.7 ms (-0.2 ms (-1.4%))   | 21.6 ms -> 22.5 ms (+0.9 ms (+4.0%))   | 23.9 ms -> 31.3 ms    |
| `agent-title-churn`  | `window` (CDP key) | 60Hz  | DELL U2421E (2) (60Hz)          | 40 / 0 / 0 -> 40 / 0 / 0                   | 24.4 ms -> 18.1 ms (-6.3 ms (-25.8%))  | 36.3 ms -> 30.7 ms (-5.6 ms (-15.4%))  | 46.6 ms -> 40.2 ms    |
| `neighbor-cjk-flood` | `window` (CDP key) | 120Hz | Built-in Retina Display (120Hz) | 40 / 0 / 0 -> 40 / 0 / 0                   | 17.5 ms -> 14.1 ms (-3.4 ms (-19.4%))  | 54.3 ms -> 29.5 ms (-24.8 ms (-45.7%)) | 75.9 ms -> 52.5 ms    |
| `neighbor-cjk-flood` | `window` (CDP key) | 60Hz  | DELL U2421E (2) (60Hz)          | 40 / 0 / 0 -> 40 / 0 / 0                   | 34.3 ms -> 57.3 ms (+22.9 ms (+66.7%)) | 62.0 ms -> 71.2 ms (+9.2 ms (+14.9%))  | 73.5 ms -> 76.8 ms    |

## Attach Channels per Mounted Terminal (Companion -> Local Core)

| Workload             | Open Channels, observe / active (Before -> After) | Terminals with > 1 Channel (Before -> After) | Mounted Terminals (Before -> After) | Channels per Mounted Terminal (Before -> After) |
| -------------------- | ------------------------------------------------- | -------------------------------------------- | ----------------------------------- | ----------------------------------------------- |
| `idle`               | 173 (88 / 85) -> 88 (3 / 85)                      | 85 -> 0                                      | 88 -> 88                            | 1.97 -> 1.00                                    |
| `neighbor-10hz`      | 173 (88 / 85) -> 88 (3 / 85)                      | 85 -> 0                                      | 88 -> 88                            | 1.97 -> 1.00                                    |
| `agent-title-churn`  | 173 (88 / 85) -> 88 (3 / 85)                      | 85 -> 0                                      | 88 -> 88                            | 1.97 -> 1.00                                    |
| `neighbor-cjk-flood` | 173 (88 / 85) -> 88 (3 / 85)                      | 85 -> 0                                      | 88 -> 88                            | 1.97 -> 1.00                                    |

## 5. Foreground CJK + ASCII Delivery & Screen Rendering

- `neighbor-cjk-flood`: Before **PASSED** -> After **PASSED** (PTY matched: `true`, Renderer screen matched: `true`, IME preedit verified: `true`, token: `SIGO458_CJK_中文_日本語_한국어_OK`)

## Repeat Run: key-to-pixel

| Workload             | Driver             | Hz    | Display                         | Hits / Misses / Unstable (Before -> After) | p50 (Before -> After / Delta)          | p95 (Before -> After / Delta)          | Max (Before -> After) |
| -------------------- | ------------------ | ----- | ------------------------------- | ------------------------------------------ | -------------------------------------- | -------------------------------------- | --------------------- |
| `idle`               | `window` (CDP key) | 120Hz | Built-in Retina Display (120Hz) | 40 / 0 / 0 -> 40 / 0 / 0                   | 17.1 ms -> 15.0 ms (-2.1 ms (-12.2%))  | 22.7 ms -> 25.0 ms (+2.3 ms (+10.0%))  | 27.3 ms -> 28.2 ms    |
| `idle`               | `window` (CDP key) | 60Hz  | DELL U2421E (2) (60Hz)          | 40 / 0 / 0 -> 40 / 0 / 0                   | 23.0 ms -> 20.5 ms (-2.4 ms (-10.6%))  | 43.5 ms -> 46.1 ms (+2.6 ms (+5.9%))   | 50.0 ms -> 47.3 ms    |
| `neighbor-10hz`      | `window` (CDP key) | 120Hz | Built-in Retina Display (120Hz) | 40 / 0 / 0 -> 40 / 0 / 0                   | 17.5 ms -> 16.8 ms (-0.7 ms (-3.9%))   | 26.6 ms -> 26.8 ms (+0.2 ms (+0.6%))   | 30.3 ms -> 27.8 ms    |
| `neighbor-10hz`      | `window` (CDP key) | 60Hz  | DELL U2421E (2) (60Hz)          | 40 / 0 / 0 -> 40 / 0 / 0                   | 32.4 ms -> 30.0 ms (-2.4 ms (-7.3%))   | 45.1 ms -> 42.0 ms (-3.2 ms (-7.0%))   | 49.5 ms -> 45.5 ms    |
| `agent-title-churn`  | `window` (CDP key) | 120Hz | Built-in Retina Display (120Hz) | 40 / 0 / 0 -> 40 / 0 / 0                   | 14.6 ms -> 14.6 ms (-0.0 ms (-0.0%))   | 23.4 ms -> 27.4 ms (+4.0 ms (+17.2%))  | 34.6 ms -> 80.0 ms    |
| `agent-title-churn`  | `window` (CDP key) | 60Hz  | DELL U2421E (2) (60Hz)          | 40 / 0 / 0 -> 40 / 0 / 0                   | 20.0 ms -> 19.5 ms (-0.5 ms (-2.4%))   | 36.4 ms -> 35.6 ms (-0.8 ms (-2.1%))   | 39.7 ms -> 43.9 ms    |
| `neighbor-cjk-flood` | `window` (CDP key) | 120Hz | Built-in Retina Display (120Hz) | 40 / 0 / 0 -> 40 / 0 / 0                   | 13.7 ms -> 19.5 ms (+5.8 ms (+42.5%))  | 33.4 ms -> 31.5 ms (-1.9 ms (-5.8%))   | 67.4 ms -> 60.3 ms    |
| `neighbor-cjk-flood` | `window` (CDP key) | 60Hz  | DELL U2421E (2) (60Hz)          | 40 / 0 / 0 -> 40 / 0 / 0                   | 33.4 ms -> 63.0 ms (+29.6 ms (+88.7%)) | 47.8 ms -> 75.5 ms (+27.7 ms (+57.8%)) | 80.6 ms -> 79.3 ms    |

## Review Fixes Re-run (`feat/sigo-524-review`)

Re-run of `neighbor-cjk-flood` only after the SIGO-524 review fixes: interactive output draws immediately, and immediate batches skip streaming panes without rephasing their tick (diagnosis item 3). Torn seqlock reads retry through the output clock with one attempt (item 4). Command: `node tooling/bench/workbench-94/run-bench.ts --workloads neighbor-cjk-flood` (second run with `--skip-k2p`). Thresholds are unchanged.

| Metric                               | Baseline `2f80b87` | After SIGO-531 | Review fixes (run 1 / run 2) |
| ------------------------------------ | ------------------ | -------------- | ---------------------------- |
| key-to-pixel 60 Hz p50 / p95         | 34.3 / 62.0 ms     | 57.3 / 71.2 ms | 47.1 / 63.3 ms (run 1)       |
| key-to-pixel 120 Hz p50 / p95        | 17.5 / 54.3 ms     | 14.1 / 29.5 ms | 22.0 / 33.0 ms (run 1)       |
| Renderer CPU mean                    | 47.0%              | 63.7%          | 46.4% / 42.5%                |
| GPU submits/s                        | 105.2              | 116.3          | 31.6 / 30.8                  |
| Effective flood rate                 | 36.9 MiB/s         | 40.1 MiB/s     | 22.5 / 27.0 MiB/s            |
| Attach channels (terminals with > 1) | 173 (85)           | 88 (0)         | 88 (0)                       |

Reading:

- **Submits:** GPU submits drop to the busy-tick rate (about 31/s), as the retry fix intended.
- **60 Hz key-to-pixel:** p50 improves by about 10 ms over the SIGO-531 result but is still about 13 ms above the baseline. The 60 Hz target is therefore still missed. Phase-locking the busy tick to rAF (diagnosis item 3c) was not done.
- **Renderer CPU:** back near the baseline. This is not a clean comparison, because the effective flood rate also fell to 22.5 to 27.0 MiB/s from 40.1 MiB/s. Lower throughput lowers CPU by itself.
- **Open regression:** the flood throughput drop. The suspects are the stream changes (fastest-observer pacing, the splice log) or the deferred streaming-pane pulls. It is not yet bisected.

## Round 2 (`feat/sigo-524-fix2`)

Same command, run from a separate bench worktree with the shared check lock held. The host load average stayed between 25 and 51 throughout (other agents), so the throughput numbers below carry wide noise.

**Flood throughput (open regression above).** Interleaved A/B with `--skip-k2p --marginal-panes 0`: review tip `4dc424e` 26.7 / 31.8 / 32.1 MiB/s, pre-review `3d41b40` 19.1 / 32.1 / 28.9 MiB/s. The two overlap, so the review fixes did not regress throughput; the 22.5 to 27.0 MiB/s reading came from host load. No code change.

**Streaming tick phase-locked to rAF (SIGO-528, `669016a`).** The busy tick timer now fires `TICK_FRAME_LEAD_MS` (8 ms) early and draws in the next animation frame, so streaming draws land on vsync instead of between frames.

| Metric                        | Baseline `2f80b87` | Before (`4dc424e`, same session) | Phase-locked (`669016a`) | Final (`be53c44`)                   |
| ----------------------------- | ------------------ | -------------------------------- | ------------------------ | ----------------------------------- |
| key-to-pixel 60 Hz p50 / p95  | 34.3 / 62.0 ms     | 38.1 / 49.4 ms                   | 31.2 / 50.4 ms           | not run (no 60 Hz display attached) |
| key-to-pixel 120 Hz p50 / p95 | 17.5 / 54.3 ms     | 27.5 / 68.8 ms                   | 22.2 / 35.6 ms           | 23.4 / 46.8 ms                      |
| Renderer CPU mean             | 47.0%              | 52.8%                            | 44.7%                    | 40.9%                               |
| GPU submits/s                 | 105.2              | about 31                         | about 31                 | 32.6                                |
| Effective flood rate          | 36.9 MiB/s         | 8.8 MiB/s                        | 13.8 MiB/s               | 30.4 MiB/s                          |

**Title text in bundled Inter (SIGO-529, `9e92c9c`).** Renderer wasm grows by 146.6 KB (6,177,326 to 6,323,883 bytes): two Latin-subset Inter instances (about 124 KB) plus shaping code. At runtime the faces are copied once into the font stack (about 124 KB heap) and the chrome text atlas starts at 256 x 256 (R8 coverage and RGBA8 color pages, 320 KB GPU). `idle` renderer footprint, A/B in the same session: 552 MiB before, 534 MiB after (within run-to-run noise). The text sprite uploads it replaces are gone.

## Perf Follow-up (`feat/sigo-524-perf`)

Goal: close the two missed hard targets (idle footprint, `agent-title-churn` CPU) without regressing switching, key-to-pixel, or streaming. Thresholds are unchanged.

**Changes.**

- **Bench (B1, `1bbe062`):** Phase A no longer samples rAF intervals inside the CPU window; the 1 s rAF probe kept the renderer awake and inflated `idle` and `agent-title-churn` CPU on both sides. The baseline was rebuilt from `2f80b87` in a throwaway worktree with the same bench code.
- **Deferred hidden capture (M1, `15a2be8`, scoped in `d0a1ceb`):** a hidden pane that the stage will presize no longer captures its screen at the unheld 200x120 grid. The parser worker keeps parsing (events, titles, and the hinted screen still flow) and publishes the first screen after Presize, a take, a resize, becoming visible, a history or search read, or a 30 s fallback. A Presize that leaves the PTY as it is (already at the grid, held by another device) captures at once. Machine target panes and panes on a hidden workbench layer never defer. This removes about 2.5 MiB of wasm pages per pane that wasm memory never returns.
- **Hidden-mount coalescing in Companion (C1, `d2c7bd5`):** output for hidden mounts is held up to 500 ms and sent as one record (byte-exact; full chunks, interactive and visible output are not held). For 1 s after mount and after each size change nothing is held, so first screens and redraw waits are unaffected.
- **Layout poll slows to 30 s while push is live (C6, `b9cb7ca`, typing fix `f84d6d9`): reverted.** The poll is load-bearing while push is live: push carries no repository projections, so branch, behind count, and worktree list went stale for up to 30 s, and a frozen local core was only noticed at the 15 s idle heartbeat. Seven web Playwright specs failed with it (core-recovery, inbox-navigation x3, space-repository, split-resize, worktree-entry).
- **Companion young generation capped at 2 MiB per semi-space (M2):** passed through `utilityProcess.fork` `execArgv` (`NODE_OPTIONS` does not reach a utility process). A variant that also capped renderer and main isolates through `js-flags` saved about 10 MiB more renderer footprint but was not kept: renderer CPU in `agent-title-churn` was higher in every run with it (0.64-1.10% vs 0.36-0.48%).
- Not done: C2 (Zod on the title path parses external core input and stays), C3/C7 (no Companion or main-process hotspot left: Companion is about 1.3% busy across many small frames during churn), C4 (titles from hidden panes never reach the main thread), C5 (internal worker message Zod stays per coding standards), M3 (overlaps the Bot lazy split on `feat/sigo-524-fix2`).

**Runs.** 94-pane bench, `--steady-ms 30000`, interleaved base/after, built with `pnpm build:test`, shared check lock held. Only the 120 Hz built-in display was attached, so the 60 Hz key-to-pixel tier did not run (unverified). The host input method was a non-ASCII layout in every run (bench warning, same for both sides). Load averages from parallel agents: 17-166 (1 min) during the runs.

- `base-A`/`base-B`: `2f80b87`.
- `after-A`/`after-B`: `cebe9cf` (merge of `feat/sigo-524` at `8e737db`) with M2 in all isolates, before `d0a1ceb`.
- `after-D`: `d0a1ceb` with M2 in all isolates. `after-E`: `d0a1ceb` with M2 in Companion only (shipped). `noM2`: `d0a1ceb` without M2.

| Run     | `idle` footprint (R / G / C / M) | CPU `idle` | CPU `neighbor-10hz` | CPU `agent-title-churn` | CPU `neighbor-cjk-flood` (rate)   | k2p 120 Hz p50/p95 `idle` | k2p 120 Hz p50/p95 flood | Marginal MiB/pane |
| ------- | -------------------------------- | ---------- | ------------------- | ----------------------- | --------------------------------- | ------------------------- | ------------------------ | ----------------- |
| base-A  | 1185 MiB (825 / 184 / 103 / 73)  | 1.20%      | 8.8%                | 5.54%                   | 99.5% (24.5 MiB/s)                | 15.5 / 21.7 ms            | 18.0 / 29.5 ms           | 2.93              |
| base-B  | 1226 MiB (840 / 195 / 115 / 76)  | 2.16%      | 9.6%                | 5.48%                   | 103.5% (23.4 MiB/s)               | 16.2 / 22.2 ms            | 18.6 / 30.0 ms           | 2.46              |
| after-A | 554 MiB (276 / 130 / 75 / 73)    | 1.57%      | 13.3%               | 2.04%                   | 74.5% (27.2 MiB/s)                | 17.5 / 27.2 ms            | 24.3 / 43.7 ms           | 1.49              |
| after-B | 535 MiB (264 / 130 / 75 / 67)    | 1.90%      | 12.5%               | 2.46%                   | 75.1% (26.9 MiB/s)                | 17.6 / 20.6 ms            | 23.2 / 35.1 ms           | 1.56              |
| after-D | 531 MiB (269 / 134 / 62 / 66)    | 1.35%      | 17.8%               | 1.95%                   | 79.0% (34.7 MiB/s)                | 17.5 / 26.8 ms            | 23.1 / 28.1 ms           | 1.50              |
| after-E | 549 MiB (269 / 139 / 72 / 69)    | 1.13%      | 11.6%               | 1.62%                   | 118.7% (22.9 MiB/s, host outlier) | 14.5 / 26.4 ms            | 15.4 / 26.4 ms           | 1.08              |
| noM2    | 603 MiB (284 / 135 / 108 / 77)   | 1.29%      | 11.0%               | 1.54%                   | 75.6% (35.9 MiB/s)                | 16.9 / 23.0 ms            | 24.4 / 29.7 ms           | 1.56              |

**Verdict per target.**

| Target                                                | Verdict                                                                                                                                                                                                                                                                                                  |
| ----------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `idle` footprint <= 650 MiB and >= 45% below baseline | **Met**: 531-603 MiB in every after run vs 1185-1226 MiB baseline (-51% to -57%). Renderer 825-840 -> 264-284 MiB, Companion 103-115 -> 62-75 MiB with M2.                                                                                                                                               |
| `agent-title-churn` mean total CPU < 2.0%             | **Borderline**: 1.54-2.46% across 5 after runs (3 of 5 below 2.0%; final code 1.62-1.95%) vs 5.5% baseline (-55% to -72%). Not reliably met at this host load.                                                                                                                                           |
| Marginal memory per background pane <= 2.5 MiB        | **Met**: 1.08-1.56 MiB.                                                                                                                                                                                                                                                                                  |
| `idle` CPU < 2.0%                                     | **Met**: 1.13-1.90%.                                                                                                                                                                                                                                                                                     |
| Switching: 0 intermediate frames                      | **Met**: `local-switch.spec.ts` (both backends), `presize`, `take-in-channel`, `cross-computer` pass on `d0a1ceb` (23/23); `idle-zero-wake` (perf lane), `workbench-dom-budget`, `workbench-contract` pass.                                                                                              |
| No key-to-pixel regression                            | **120 Hz: open, not from this branch.** `neighbor-cjk-flood` p50 is 23-24 ms vs 18.0-18.6 ms baseline in most after runs, the same as the round-2 integration tip (23.4 ms) before these changes; M2 off does not change it. Other workloads are within noise. **60 Hz: unverified** (no 60 Hz display). |
| Streaming byte-exact                                  | **Met**: Companion scheduler tests cover coalesced hidden output as one byte-exact record; flood throughput 22.9-35.9 MiB/s vs 23.4-24.5 MiB/s baseline.                                                                                                                                                 |

**Open observation.** `neighbor-10hz` renderer CPU is higher than baseline in every after run (7.2-14.4% vs 5.3-6.2%) at the same 10 submits/s, with no panel commits. Not bisected; this branch does not touch the draw path, so the round-2 streaming tick on rAF (`669016a`) is the first suspect.

## Regression follow-up (`feat/sigo-524-regress`)

Interleaved A/B on one host (Electron, 120 Hz, `pnpm build:test`, `--marginal-panes 0 --key-stage-samples 0`), baseline `2f80b87` with the `df849f2` bench. Host 1-minute load average was 14-21 during every run below (other agents running), so single runs are noisy; ranges are reported.

**`neighbor-cjk-flood` key-to-pixel p50 (120 Hz): fixed.** Instrumented runs on the pre-fix tip showed key -> output wake at 1.5 ms in both idle and flood, but output -> echo draw at 4.5 ms p50 under flood (0.0 ms idle). Since `9fc0a10` interactive output always draws on `setTimeout(0)`. While panes stream, Chromium runs the pending frame (their view work and tick draw) before that macrotask, so the echo misses the frame and presents a vsync later. The baseline drew it on rAF when a draw had just happened. Ruled out: rAF keepalive, drawing the flood every frame, MessageChannel instead of `setTimeout`. Fix (`8070ec3`, scoped in `f5751e9`): while a streaming tick is pending, interactive output also requests the next animation frame and draws in whichever of the two runs first. With no tick pending it still draws on the macrotask, and the `669016a` tick (rAF with a frame lead) is unchanged.

| Run (in order) | flood k2p p50 / p90   | idle  | `neighbor-10hz` (renderer) | `agent-title-churn` | idle footprint              |
| -------------- | --------------------- | ----- | -------------------------- | ------------------- | --------------------------- |
| pre-fix tip x3 | 23.3 / 24.5 / 25.0 ms | -     | -                          | -                   | -                           |
| ab2-fix-1      | 17.8 / 31.2 ms        | 0.45% | 9.39% (6.27)               | 2.29%               | 678 MiB total, renderer 332 |
| ab2-base-1     | 17.7 / 41.3 ms        | 0.70% | 8.81% (5.07)               | 5.61%               | 1309 MiB                    |
| ab2-fix-2      | 16.0 / 39.6 ms        | 0.49% | 11.41% (8.16)              | 3.46%               | 687 MiB                     |
| ab2-base-2     | 17.9 / 46.2 ms        | 0.81% | 7.94% (4.48)               | 7.21%               | 1287 MiB                    |
| ab2-fix-3      | 18.2 / 34.7 ms        | 0.59% | 13.69% (10.23)             | 4.64%               | 659 MiB                     |

The first-round runs of the unscoped race (`8070ec3`) gave 15.9 / 18.1 / 16.8 ms against 20.7 / 21.2 ms for the baseline. Idle footprint in this session reads 659-687 MiB for both the pre-fix tip (685 MiB, `seq-tip-2`) and the fix, against 531-603 MiB in the earlier rounds, so the shift is host-side (memory pressure from parallel agents), not this change; the renderer stays 313-337 MiB. The <= 650 MiB target should be re-read on a quiet host. **60 Hz: unverified** (no 60 Hz display). By construction the race is never later than either path alone.

**`neighbor-10hz` renderer CPU: smaller than reported, attributed, not fixed.** n10-only interleaved runs: base 4.9-5.7%, pre-fix tip 5.5-7.6% (mean +1.2 pp, not +3-8 pp). Per-thread `ps` deltas over 20 s (clean profile, no bench probes): main thread 6.6-6.9% and compositor 1.55% in both builds. The extra is on V8 `ThreadPoolForegroundWorker` threads: 2.7-3.8% tip vs 1.0-1.1% base. With `--js-flags=--single-threaded-gc` the gap disappears (renderer 9.72% tip vs 9.48% base), so it is concurrent GC work, not drawing, cadence or `669016a`. JS CPU profiles show no extra page JS. Page heap allocation sampling timed out on `HeapProfiler.stopSampling`, so the allocation source is open.

**`agent-title-churn` total CPU: not reliably under 2.0%.** Pre-fix interleaved runs: 1.81-3.10%. After: 2.29-4.64% in the sequence above, where churn runs right after `neighbor-10hz` (renderer 0.74-2.94% varies with the preceding workload's GC). Baseline: 5.6-7.2%. A clean 30 s profile puts Companion main plus its V8 worker as the largest churn cost against idle (Companion 3.3% churn vs 0.3% idle). The Companion JS profile is spread across RPC session data, zod parsing, the data channel and machine-target reconcile, with no single hotspot. The title path through the glyph atlas (`9e92c9c`) is not the cost: renderer main thread is 0.4% under churn. No fix landed.
