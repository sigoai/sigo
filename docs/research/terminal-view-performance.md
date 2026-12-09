# `@sigo/terminal-view` performance baseline and renderer evaluation

Measured on 2026-11-28 (SIGO-154, parent ticket SIGO-148). Version under test: `ghostty-web` 0.4.0, `@sigo/terminal-view` as of commit `6fd6ccc0`. This report gives the performance baseline, how the CI gate judges results, how much results fluctuate, and whether the renderer is the bottleneck and whether it is worth building a custom Ghostty wasm or writing a custom renderer as Ovis did. The status of ADR-0013 is not changed by this report.

## Summary of conclusions

- **A regular 80x24 pane is far from the frame budget.** Keystroke echo costs 0.2-0.6 ms of rendering per frame, streaming output about 2.5 ms per frame, a 110 KB flood frame (write plus render) 5-6 ms, and composition updates are all painted in the next frame. Parse throughput is about 43 MB/s in Chromium and about 24 MB/s in WebKit, one to two orders of magnitude above real PTY output.
- **The renderer is the bottleneck for continuous scrolling in large panes.** At 240x70 (the size of a single pane in a large-screen workbench) writing 3 rows per frame, Chromium and WebKit both take 23-24 ms of rendering per frame, over the 16.7 ms budget, and the median frame interval drops to 28-32 ms (about 30 fps).
- **The bottleneck mostly comes from how ghostty-web fetches cells; drawing itself is only a smaller part.** The Chromium CPU profile shows that fetching the viewport from wasm (`ghostty_render_state_get_viewport`) and `parseCellsIntoPool` together take about 44%, while drawing (`fillText`, `fillRect`, etc.) takes about 26%. The cause is that `CanvasRenderer.render` calls `GhosttyTerminal.getLine(y)` once for every row drawn, and each `getLine` copies the entire viewport out of wasm and parses all cells, so the work per frame grows with the square of the row count.
- **A large part can be fixed first without forking or patching.** In an experiment, `view.ts` passed the renderer an adapter object that fetches the whole viewport once per frame and then slices it by row; per-frame rendering at 240x70 dropped to 10.8 ms in Chromium and 12.4 ms in WebKit, and the frame interval returned to 17 ms; all cases covering painting, scrolling, and preedit passed. The experimental code was removed and not merged in this ticket.
- **Recommendation**: open a ticket first to fix the quadratic cost in `@sigo/terminal-view` with a "fetch the viewport once per frame" adapter object, then re-measure with this gate. After the fix, the remaining cost in large panes is mainly per-cell `fillText`, on the same order as the native per-cell canvas drawing ruler. If supporting a 4K fullscreen single pane or several large panes scrolling at once is needed then, open a separate parent ticket to evaluate a custom WebGL glyph-atlas renderer. Building a custom Ghostty wasm currently has no data to support it: parse throughput is not the bottleneck, and the viewport-fetch cost can be removed just by changing how it is called.

## How it was measured

The benchmark hangs off seam A: it measures only through the public interface (`mountTerminalView`, `write`, `scrollTo`, `focus`) and the browser frame callback, running in real Chromium and WebKit under Vitest browser mode. The code is in `packages/terminal-view/src/perf-baseline.test.ts` and `src/perf.test.ts`, and the measurement helpers are in `src/testing/perf.ts`.

- **Frame sandwich**: rAF callbacks run in registration order within the same frame. Register callback A first, then trigger the action (during which the view registers its own render callback), and finally register callback C. C's start time minus A's start time is the view's render cost for this frame, with no need to add measurement hooks in `view.ts`. This value is the time spent in renderer calls on the main thread, excluding compositing and GPU rasterization. A Chromium canvas switches to software drawing after being read by `getImageData`; the keystroke echo case reads pixels to judge glyphs, so its numbers include software rasterization.
- **Latency**: from an event (keydown, or a compositionupdate arriving at the input) to the end of that frame's rendering. It includes the wait for vertical sync, so it theoretically falls in 0-16.7 ms and mainly reflects "whether it was painted in the next frame", not how fast rendering is.
- **Local ruler**: on a canvas of the same size, fill a whole screen cell by cell with the same font (background block plus glyph) and take the median time of one full-screen draw, measured once before and once after and averaged. The gate compares "view cost / ruler" to cancel out the speed difference between CI machines and development machines.

| Metric             | Scenario                                                                                                                                                                          |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Keystroke echo     | 80x24, cursor hidden; keydown -> view emits encoded bytes -> written back verbatim (simulating PTY echo) -> read pixels on the next frame to confirm the glyph is drawn, 60 times |
| Composition update | Pinyin lengthened letter by letter (1-6 letters) x 5 rounds; Chromium uses real CDP composition, WebKit dispatches synthetic events in Safari order                               |
| Streaming output   | 80x24 and 240x70, 3 lines of SGR-colored mixed Chinese/English output written per frame, 120 frames                                                                               |
| Flood              | Parse throughput: about 2 MB written without frame sync (about 27 KB per chunk); flood frame: write 110 KB then render per frame, 40 frames                                       |
| Scrollback scroll  | With the viewport away from the bottom, the renderer repaints the whole screen every frame, 60 frames                                                                             |

## Baseline

Baseline files: `packages/terminal-view/perf/<browser>-<platform>.json`. darwin comes from a local headless run on Apple M2 Pro; linux comes from the `mcr.microsoft.com/playwright:v1.65.1-noble` image (x86_64, run under emulation on the M2, slower than native x86 on CI). Times are in ms, with distributions written as p50 / p95 / p99 / max. WebKit's `performance.now` has only 1 ms precision.

| Metric                                      | Chromium darwin                       | WebKit darwin                 | Chromium linux                       | WebKit linux                  |
| ------------------------------------------- | ------------------------------------- | ----------------------------- | ------------------------------------ | ----------------------------- |
| Local ruler (80x24 full-screen native draw) | 1.87                                  | 4.50                          | 3.59                                 | 15.08                         |
| Keystroke echo render (mean)                | 0.24                                  | 0.58                          | 1.58                                 | 2.27                          |
| Keystroke-to-paint latency                  | 16.5 / 18.2 / 18.6 / 18.6             | 16 / 18 / 20 / 20             | 15.3 / 24.9 / 134 / 134              | 9 / 23 / 115 / 115            |
| Composition-update-to-paint latency         | 15.6 / 16.0 / 16.7 / 16.7             | 16 / 17 / 17 / 17             | 13.2 / 34.2 / 64.2 / 64.2            | 27 / 50 / 58 / 58             |
| Streaming 80x24 render per frame            | 2.4 / 3.4 / 11.6 / 20.9 (mean 2.76)   | 2 / 3 / 4 / 23 (mean 2.61)    | 3.3 / 7.5 / 22.2 / 45.6 (mean 4.25)  | 5 / 13 / 19 / 19 (mean 6.51)  |
| Streaming 80x24 frame interval              | 16.7 / 18.4 / 22.6 / 37.7             | 17 / 18 / 19 / 39             | 16.4 / 23.5 / 38.7 / 71.8            | 42 / 55 / 76 / 77             |
| Streaming 240x70 render per frame           | 25.6 / 33.6 / 33.9 / 35.2 (mean 24.0) | 27 / 30 / 31 / 31 (mean 23.0) | 38.4 / 61 / 95.6 / 134.6 (mean 37.9) | 64 / 79 / 89 / 94 (mean 56)   |
| Streaming 240x70 frame interval             | 31.7 / 35.4 / 38.6 / 53.9             | 28 / 32 / 33 / 45             | 48.6 / 67.6 / 105.1 / 137.8          | 226 / 256 / 313 / 364         |
| Parse throughput                            | 42.9 MB/s                             | 23.5 MB/s                     | 22.2 MB/s                            | 15.9 MB/s                     |
| Flood frame (110 KB write + render)         | 4.8 / 5.5 / 5.7 / 5.7 (mean 4.95)     | 6 / 7 / 8 / 8 (mean 6.38)     | 7.2 / 7.7 / 8.9 / 8.9 (mean 7.25)    | 10 / 15 / 16 / 16 (mean 11.0) |
| Scrollback scroll render per frame          | 1.4 / 1.8 / 2.4 / 2.4 (mean 1.47)     | 2 / 3 / 4 / 4 (mean 2.07)     | 2.5 / 4.4 / 14 / 14 (mean 2.99)      | 5 / 8 / 29 / 29 (mean 5.18)   |

The latency and frame-interval tails (p99, max) in the linux columns are dragged down by emulation and are for reference only; the gate does not look at these values.

## Gate

The Vitest stage of `pnpm check` runs two files, once each in Chromium and WebKit:

1. **Absolute requirement (`perf.test.ts`)**: type `nihao` letter by letter in 80x24; in the frame immediately following each composition update, the preedit string must already be laid out and visible (host `innerText` contains it). Deferring it to a later frame or a timer fails. Keystroke echo likewise must be painted in the next frame (`missed` in `perf-baseline.test.ts` must be 0).
2. **Relative to baseline (`perf-baseline.test.ts`)**: six mean metrics (keystroke echo, 80x24 streaming, 240x70 streaming, flood frame, scrollback scroll, parse time per MB) are first converted by the local ruler into the milliseconds the baseline should have on this machine; a metric exceeds the threshold only if it is over both "2.5x" and "1 ms more". The first overrun re-measures the whole suite once, and only metrics that exceed on both runs fail; the failure message lists the measured value, the converted expected value, and the multiple.

The gate uses only means, not percentiles or maxima. WebKit timing precision is only 1 ms, so a single sample is a rounded value and only the mean of dozens of samples is stable; the per-frame maximum is too heavily affected by system scheduling. The 1 ms margin absorbs quantization error for sub-millisecond metrics (keystroke echo).

To update the baseline, run this from the repo root on the target platform:

```sh
SIGO_PERF_UPDATE=1 pnpm exec vitest run --project terminal-view packages/terminal-view/src/perf-baseline.test.ts
```

It rewrites `packages/terminal-view/perf/<browser>-<platform>.json` and does no comparison. Every run prints a full `[perf] {...}` report line in the log, so numbers on CI can be taken straight from the log.

## Fluctuation

Ratio of the maximum to the minimum of the normalized value (view cost / local ruler) across runs:

| Metric            | darwin idle x4 (Cr / WK) | darwin with 12 `yes` saturating the CPU x3 (Cr / WK) | linux emulated x86 x3 (Cr / WK) |
| ----------------- | ------------------------ | ---------------------------------------------------- | ------------------------------- |
| Keystroke echo    | 1.09 / 1.49              | 1.81 / 1.63                                          | 1.38 / 1.19                     |
| Streaming 80x24   | 1.13 / 1.21              | 1.67 / 1.03                                          | 1.26 / 1.56                     |
| Streaming 240x70  | 1.24 / 1.14              | 1.36 / 1.06                                          | 1.31 / 1.14                     |
| Flood frame       | 1.30 / 1.19              | 1.52 / 1.06                                          | 1.12 / 1.18                     |
| Scrollback scroll | 1.44 / 1.12              | 1.50 / 1.08                                          | 1.30 / 2.12                     |
| Parse time per MB | 1.18 / 1.15              | 1.29 / 1.06                                          | 1.28 / 1.10                     |

- The largest fluctuation is 2.12x for WebKit scrollback scroll on emulated x86 Linux (4.7-9.7 ms per run). The threshold was therefore set at 2.5x, and a re-measure was added.
- The ruler works: absolute times on emulated x86 Linux are 1.5-3x those on the local M2, and after normalization they land in the same range as darwin (for example Chromium 80x24 streaming, darwin 1.07-1.21, linux 1.08-1.36).
- When the CPU is saturated, the ruler and the measurement slow down together, so the normalized value actually drops slightly. This direction can only miss regressions, never raise false alarms.
- The absolute value of keystroke echo is under 1 ms; the multiples look like large swings, but the 1 ms margin actually covers them.

## Proof that an artificial regression turns the gate red

Both regressions were made only temporarily in a local `view.ts` and reverted after the run; neither entered a commit.

**Composition update deferred by two frames** (in `#compositionUpdate`, replace `this.#placeCaret()` with `requestAnimationFrame(() => requestAnimationFrame(() => this.#placeCaret()))`):

```
× 每次组合更新后的第一帧里预编辑串已可见 110ms
× 每次组合更新后的第一帧里预编辑串已可见 222ms
FAIL  |terminal-view (chromium)| src/perf.test.ts > 组合更新在下一动画帧内画出 > 每次组合更新后的第一帧里预编辑串已可见
AssertionError: 「ni」没有在下一帧画出: expected false to be true // Object.is equality
FAIL  |terminal-view (webkit)| src/perf.test.ts > 组合更新在下一动画帧内画出 > 每次组合更新后的第一帧里预编辑串已可见
AssertionError: 「n」没有在下一帧画出: expected false to be true // Object.is equality
Tests  2 failed (2)
```

**Full-screen repaint every frame** (in `#render`, change `const force = this.#forceFull || scrollbar.repaint;` to `const force = true;`):

```
FAIL  |terminal-view (chromium)| src/perf-baseline.test.ts > 性能基线 > 回退不超过阈值，按键回显都在下一帧画出
+   "按键回显渲染（均值）：1.96ms，按基线折算应约 0.25ms（7.96 倍，阈值 2.5 倍）",
FAIL  |terminal-view (webkit)| src/perf-baseline.test.ts > 性能基线 > 回退不超过阈值，按键回显都在下一帧画出
+   "按键回显渲染（均值）：2.37ms，按基线折算应约 0.59ms（3.99 倍，阈值 2.5 倍）",
Tests  2 failed (2)
```

## Renderer profile

Chromium, 240x70, 120 streaming frames, CPU profile sorted by self time (sampling interval 100 us):

| Share | Function                                                                                        |
| ----- | ----------------------------------------------------------------------------------------------- |
| 23.8% | wasm function (`ghostty_render_state_get_viewport`, copies all cells of the screen to a buffer) |
| 20.5% | `parseCellsIntoPool` (parses the buffer into cell objects)                                      |
| 16.2% | `(program)` (browser internals, including canvas command handling)                              |
| 9.1%  | `renderCellText`                                                                                |
| 8.7%  | `fillText`                                                                                      |
| 3.5%  | `renderCellBackground`                                                                          |
| 2.5%  | `renderLine`                                                                                    |
| 2.4%  | `fillRect`                                                                                      |

In `ghostty-web` 0.4.0, `GhosttyTerminal.getLine(y)` first calls `update()`, then `getViewport()` copies out and parses the entire screen of `cols x rows` cells, and finally slices out row y and copies it cell by cell. `CanvasRenderer.render` calls `getLine` once for each row to be drawn. When scrolling, every row is dirty, so one frame copies and parses `rows x cols x rows` cells: about 1.18 million for 240x70, but only 46,000 for 80x24. This is why small panes do not notice it while large panes exceed the budget.

The "fetch the viewport once per frame" experiment (only `view.ts` changed, not merged):

| Metric                       | Current (Cr / WK) | Experiment (Cr / WK) |
| ---------------------------- | ----------------- | -------------------- |
| 240x70 render per frame mean | 24.0 / 23.0       | 10.8 / 12.4          |
| 240x70 frame interval p50    | 31.7 / 28         | 16.9 / 17            |
| 80x24 render per frame mean  | 2.76 / 2.61       | 1.65 / 2.15          |
| Flood frame mean             | 4.95 / 6.38       | 3.90 / 5.73          |

After the fix, a 240x70 frame takes about 11-12 ms, close to the native per-cell drawing cost extrapolated from the ruler (80x24 ruler 1.9 ms, scaled by 8.75x for cell count gives about 16 ms). The remaining bottleneck is canvas 2D per-cell `fillText` itself, and only a different rendering approach such as a WebGL glyph atlas can cut it by another order of magnitude.

## Unverified items and risks

- **Not yet run on a native x86 GitHub Actions runner.** The linux baseline comes from an x86 container emulated on an M2; normalized values match darwin, but a real runner's GPU, fonts, and scheduling differ. If the very first CI run exceeds the threshold, first look at the multiples in the two `[perf]` reports in the log, confirm it is an environment difference, and then replace `perf/*-linux.json` with the CI report.
- The measurements exclude compositing and GPU rasterization, and do not cover the GPU canvas inside the Electron desktop app.
- Device pixel ratio was fixed at the headless default of 1; a high-DPI screen has 4x the pixels, and this was not measured separately.
- Firefox is outside the measurement scope.
