# Local workbench tab prewarm prototype (SIGO-174)

Measured on 2026-11-29. Machine: Apple M2 Pro, macOS 26. hc 0.1.22, isolated core. The baseline is the hot-switch policy from `da63852e` onward (reuse only recently viewed tabs; up to 12 background panes locally, kept for 30 seconds, ADR-0015).

## Conclusions

- Switching after prewarm adds no viewing streams, leaves PTY rows and columns unchanged, and does not take control. In a layout of 32 terminals, 3 Projects, and mostly four-pane splits, randomly switching into 11 never-visited tabs added 0 viewing streams, the probe rows/columns were identical before and after the keystroke, and each switch took 1-2 frames to paint.
- For tabs that had already been painted in the background and kept their canvas, the first switch-in took 20-55 ms in Chromium, 42-56 ms in WebKit, and 24-53 ms in Electron.
- **The p95 <= 50 ms target was not met.** The bottleneck is canvas memory: under hc 0.1.22, every terminal without an active controller is 200x120. Each canvas is about 13 MB at dpr 1 and about 52 MB at dpr 2. Keeping all 32 canvases takes 0.4-1.7 GB, so four-pane tabs that exceed the 256 MiB budget keep only emulator state. Switching into such a tab must reallocate the canvas and repaint the whole screen, taking 130-230 ms in Chromium, 150-210 ms in WebKit, and 97-137 ms in Electron.
- Prewarm does not affect foreground echo. With 12 background flooding terminals running (32 KB/s each, 5000 lines of history), foreground echo p50 was about 45 ms, the same for prewarm and hot switch; p95 was 47-50 ms and 46-47 ms respectively, with no repeatable regression across three rounds; no frame exceeded 34 ms; hidden panes drew nothing during echo. The cost is RSS: 576-935 MB with prewarm versus 526-578 MB with hot switch.
- Decision: prewarm is merged as a switchable prototype, and hot switch stays the default (enable prewarm by setting `sigo:debug:tab-retention` in `localStorage` to `prewarm`). The two improvements below apply to both strategies and are merged directly.

## General improvements merged

1. **Fetch the viewport once per frame** (`packages/terminal-view/src/frame-cells.ts`). In ghostty-web 0.4.0, `getLine(y)` copies the whole viewport out and parses it for every row, so the work per frame grows with the square of the row count (see [Terminal view performance baseline](./terminal-view-performance.md)). After the fix, the first switch-in for a 200x120 terminal in Chromium dropped from about 60 ms to 23-30 ms for a single pane, and from 230-370 ms to about 90 ms for a four-pane split; the remaining cost is mostly per-cell `fillText`.
2. **One-time pre-paint while hidden** (`view.ts`). After a hidden terminal has produced no output for 300 ms, a frame is queued on a global idle queue and painted, one view per idle callback; no further painting happens for the rest of that hidden period. On switching back, only rows changed since then need repainting. Terminals with continuous output never get a quiet period, so they are never painted.
3. **The background budget accounts for measured canvas bytes.** Prewarmed tabs count toward the budget. The budget is allocated in two passes: first emulator state for all tabs, then the remaining bytes to canvases in order. Tabs whose canvas does not fit release their canvas pixels (`setRetainCanvas(false)`), while the viewing stream is kept as usual.
4. Replay within 2 seconds after a stream is created does not count toward the hidden-pane background output threshold, so terminals with long history are not reclaimed as soon as the stream is built during prewarm.

## Load and limits

| Item                    | Value                                                                                                                                                    |
| ----------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Prewarm pane limit      | 48 panes (emulator state + viewing stream)                                                                                                               |
| Prewarm byte budget     | 256 MiB: 4 MiB of state reserved per pane, the rest goes to canvases                                                                                     |
| Startup prewarm time    | 32 terminals: Chromium 2.0-2.6 s, WebKit 4.4 s, Electron 2.5 s (from navigation until all background panes have a canvas attached)                       |
| Background output limit | 256 KB/s per hidden pane (local); beyond that the tab is reclaimed and no longer prewarmed; replay in the 2 seconds after stream creation does not count |
| Flooding load           | 12 terminals x 32 KB/s, 5000 lines of history, 3 four-pane tabs                                                                                          |

## Rerun

```sh
pnpm build
SIGO_TEST_PERF=1 SIGO_TEST_HC="$(command -v hc)" pnpm exec playwright test \
  --config tooling/tests/playwright.config.ts terminal-prewarm --project web
SIGO_TEST_BROWSER_NAME=webkit SIGO_TEST_PERF=1 SIGO_TEST_HC="$(command -v hc)" pnpm exec playwright test \
  --config tooling/tests/playwright.config.ts terminal-prewarm --project web -g "32 个终端"
SIGO_TEST_DESKTOP=1 SIGO_TEST_PERF=1 SIGO_TEST_HC="$(command -v hc)" pnpm exec playwright test \
  --config tooling/tests/playwright.config.ts terminal-prewarm --project desktop
```

`SIGO_TEST_DPR=2` measures canvas memory at Retina density, and `SIGO_EVIDENCE_DIR` sets the directory for the JSON report. Test cases fail softly when a metric is out of bounds, and the report is still written.

## Next candidates

- **Canvas covering only the visible viewport**: a 200x120 grid shows only about 1/12 of itself in a 700x400 pane, yet the canvas is allocated for the whole grid and repainted in full. Switching to a virtualized canvas (allocate and draw only the viewport area) would bring canvas memory and first-display cost down to the scale of the pane size, which is the precondition for keeping a canvas for every tab and reaching 50 ms. The change lands in the renderer and needs a separate ticket.
- Merge background state when the same terminal appears in multiple panes. This prototype still keeps one emulator state per pane; this case is rare in current layouts.
