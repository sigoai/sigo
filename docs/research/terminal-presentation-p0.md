# Workbench click latency diagnosis and terminal presentation P0 validation

Measured: 2026-12-02. Machine: Apple M2 Pro, macOS 26.7. hc 0.1.22 (isolated core), herdr-app 0.1.18, Node 26.3. The prototype and scripts are saved on the `prototype/terminal-presentation-p0` branch under `docs/prototypes/terminal-presentation-p0/`.

## Conclusions

- Clicking Inbox, Project, or Tab does show a noticeable delay. The sidebar highlight takes about 100 ms to appear; the main area takes 200-850 ms to switch views, and the first click also flashes 4-5 intermediate frames. Measured on the same machine, Herdr changes the sidebar and the main area in the same frame, in 31-63 ms, with no intermediate frames.
- The browser itself is not the bottleneck. On the same screen, a Chromium page that only changes a background color after a click shows a frame in 9-22 ms, faster than Herdr.
- The main area is slow because of the architecture: only the Host holds the VT, so a switch must first take control, then resize the core, wait for the Host to repaint (`REPAINT_WAIT`, 200 ms), and then go through ADR-0025's whole-scene publish. Herdr keeps all terminals attached with the VT local, so a switch is just a repaint.
- The three capabilities the new architecture needs have all been validated as feasible:
  - A row-level selection write in the shell takes about 1 ms.
  - With libghostty-vt compiled to wasm, throughput and memory are sufficient.
  - With parse workers and a render worker isolated through SharedArrayBuffer, when one terminal outputs at 25 MB/s, echo and switching in other panes stay within 1 frame.
- Open: Hermes (RN) does not support WebAssembly, so mobile cannot use the wasm VT directly. The relay traffic budget, the local history limit, and the ADR-0016 take-control generation are also not yet decided.

## Method

`clickbench` (Swift): ScreenCaptureKit records only the target window at 120 fps, without the cursor; CGEvent sends real clicks, released 60 ms after press. A signature is computed for the sidebar, tab bar, and pane area from the average grayscale of 8x8 pixel blocks, and a change in more than 20 blocks counts as a change. The report is the time from mouse release to the first changed frame of that area, plus the number of intermediate states shown in the pane area. All three subjects use the same ruler, so results include the fixed overhead of system compositing and the screen recording pipeline.

Sigo under test: main (`1a290b3e`) plus the "highlight immediately on click" patch, a Vite dev instance, headless-mode Chromium with a visible window, WebGPU enabled. It connects to an isolated core: 9 Projects (including git worktrees), each with 2 Tabs x 2 panes, 36 python terminals with 4000 lines each, carrying OSC 7501 state. Herdr connects to the same isolated core. All three windows are on the same external display.

## Same-machine click benchmark

| Scenario                              | Sidebar change             | Main area change      | Intermediate frames      |
| ------------------------------------- | -------------------------- | --------------------- | ------------------------ |
| Herdr Project / Tab / Agent           | 31-63 ms (median about 42) | Same frame as sidebar | 0                        |
| Sigo Project                          | 87-144 ms                  | 198-845 ms            | 5 the first time, then 0 |
| Sigo Tab                              | about 100 ms               | 198-217 ms            | 4 the first time         |
| Sigo Inbox                            | 104-116 ms                 | 206-483 ms            | 4 the first time         |
| Browser floor (background color only) | 9-22 ms                    | Same frame as sidebar | 0                        |

## Main area time breakdown (headed Chromium + GPU, isolated core)

- **First entry that needs a resize:** about 450 ms.
  - Staging the target scene takes about 37 ms.
  - The resize request takes 116-185 ms.
  - After that, publishing takes another 330-400 ms, of which `REPAINT_WAIT` is 200 ms.
- **Revisit with unchanged size:** about 120 ms.
- **A/B:** with `REPAINT_WAIT` changed to 50 ms, the median for scenarios that need a resize dropped from about 443 ms to about 296 ms. Tuning only this parameter cannot reach Herdr's level.
- **reorder-spaces writes and 409 conflicts:** only raise p90 (480 ms to about 860 ms), without affecting the median. There is no visible difference between dev mode and a production build.
- **Headless Chromium has no GPU by default:** it falls back to the path with one WebGL2 context per pane, where a click takes over 4 s and also blocks clicks. Measurement must use `--enable-unsafe-webgpu --use-angle=metal --ignore-gpu-blocklist --enable-gpu`, and a secure origin (127.0.0.1).

## Shell selection cost

The current click handler takes 14-27 ms, and click to next frame takes 24-64 ms. The `selection-spike` experiment puts the selection state in a synchronous store outside React, where each row subscribes only to "am I selected", and writing `data-selected` takes p50 0.6 / p90 0.9 / max 4.2 ms, meeting the <=4 ms threshold. The shell can keep using React; the main area does not go through React.

## libghostty-vt wasm

- **Build:** using the Ghostty commit pinned by the Host (`ghostty.json`), `zig build -Demit-lib-vt -Dtarget=wasm32-freestanding`, with no source changes. The ReleaseSmall artifact is 830 KB (222 KB after brotli), with the same speed as ReleaseFast (4.8 MB).
- **Throughput:** the input is the same 240x70 stream as `differ-perf.test.ts` (1 MB, 322 batches), run in Node (V8):
  - Parsing is about 90 MB/s, with per-batch p50 0.025 / p95 0.08 ms.
  - Reading whole rows of raw cells in bulk (`GHOSTTY_RENDER_STATE_ROW_DATA_CELLS_RAW`) takes p50 0.043 ms per batch.
  - Per-cell calls to read the code point and style take about 1 ms/batch. Per-cell calls across the wasm boundary are too expensive; an interface is needed in wasm that exports code points and colors packed by row.
- **Memory:** 36 110x45 terminals, with the byte limit removed as in the Host and a row limit of 10k:

| History per terminal                      | wasm memory increase |
| ----------------------------------------- | -------------------- |
| 4000 lines of plain text                  | 142 MiB              |
| 10000 lines of plain text                 | 331 MiB              |
| 10000 lines, every word a different color | 732 MiB              |

The libghostty-vt default byte limit is very small and keeps only about 500 lines at 110 columns, so the byte limit must be removed, as `set_scrollback_lines` does. wasm memory only grows and never shrinks, so it must be apportioned per worker, and a limit for background terminals must be set separately.

## Worker isolation prototype

Prototype structure:

- 3 parse workers, 36 100x48 terminals in total, with all terminals always attached.
- One SharedArrayBuffer per terminal: header, row dirty bits, plus per-cell code point, foreground color, and background color.
- 1 render worker, drawing two panes with Canvas2D on an OffscreenCanvas.
- Terminal 0 is shown in pane 0 and keeps flooding output. Run in headed Chromium on a 120 Hz screen.
- Timing runs from sending the input until the render worker finishes drawing; reaching the screen adds about 1 more frame.

| Scenario         | Echo p95 (same worker as flood) | Echo p95 (other worker) | Switch p95 | Render frame p95 | Main thread frame interval p95 |
| ---------------- | ------------------------------- | ----------------------- | ---------- | ---------------- | ------------------------------ |
| No flood         | 8.7 ms (median 2.0)             | 3.3 ms                  | 1.9 ms     | 0.05 ms          | 9.2 ms                         |
| Flood at 6 MB/s  | 3.5 ms                          | 3.4 ms                  | 1.5 ms     | 0.4 ms           | 9.3 ms                         |
| Flood at 25 MB/s | 3.7 ms                          | 3.7 ms                  | 1.0 ms     | 0.3 ms           | 9.2 ms                         |

A switch just reads data from the SharedArrayBuffer and repaints the whole window, with no network round trip. A single write that is too large within one worker makes echoes in the same worker queue up, so writes must be cut into pieces of <=64 KB. In the prototype 3 of 240 echoes were not measured; that was a race in the observation logic, not latency.

## Implications for the new architecture

1. The display path becomes a frontend-local VT: the core's raw bytes go into a parse worker and are parsed by libghostty-vt in wasm. The Host's differ, mirror, and frame protocol leave the display path. What to do for mobile is undecided.
2. All cores on this machine keep their terminals attached; the budget governs only images and relay traffic.
3. A size change first fits locally, then notifies the core with RESIZE; take control is authorized when the stream is opened, and `/api/terminal/control` leaves the click path. This requires revising the ADR-0016 take-control generation.
4. The shell keeps React, with selection state changed to row-level subscriptions; the main area is composited with a single OffscreenCanvas and does not go through React.
5. "Complete presentation in the same frame" and "no mixed old and new frames" are no longer guaranteed by ADR-0025's publish gate: the terminal is already local, so the frame at switch time is the complete picture. A new ADR is needed to replace the presentation part of ADR-0025.

## Re-running

See `docs/prototypes/terminal-presentation-p0/README.md` on the prototype branch. The same-machine click benchmark operates the real mouse, so the window under test must be in the foreground; `clickbench` activates the target app before each click and aborts if it is not in the foreground.
