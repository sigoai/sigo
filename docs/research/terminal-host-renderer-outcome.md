# Terminal Host and Rust renderer refactor: closing results

Measured: 2026-11-29 (SIGO-194, parent ticket SIGO-175). Version under test: integration branch feat/sigo-175 `99d83525` (SIGO-176 through SIGO-193 all merged). This report records the measured conclusion for each phase exit criterion of the parent ticket, the same-machine key-to-pixel comparison, and the remaining gaps. For the architecture decisions see [ADR-0017](../adr/0017-terminal-host-owns-terminal-state.md) (the Host owns terminal state), [ADR-0018](../adr/0018-rust-wgpu-terminal-renderer.md) (Rust + wgpu renderer), and [ADR-0019](../adr/0019-macos-native-canvas-prototype.md) (native canvas not adopted); for the baseline before the refactor see [terminal-view-performance.md](./terminal-view-performance.md).

## Summary of conclusions

- **All structural goals landed.** The Electron main process no longer handles terminal bytes, the renderer no longer parses VT, and ghostty-web has been removed from the dependencies; desktop, browser, and relayed computers all subscribe to the same kind of screen diff, while mobile still receives the core byte stream.
- **Key-to-pixel is no slower than Ghostty.** In two measurement rounds on the same machine with the same tool (`tooling/bench/key-to-pixel`), Sigo desktop p50 was faster than Ghostty both times: this round 48.7 vs 72.7ms at 60Hz and 39.2 vs 106.1ms at 120Hz; the previous round (SIGO-190) 35.5 vs 46.7ms at 60Hz and 38.8 vs 52.6ms at 120Hz. Ghostty was about twice as slow this round as in the previous one and the cause was not found, so only the direction is trusted, not the size of the difference.
- **Large-pane frame time is far below the frame budget.** For a single 240x70 pane, per-frame GPU-done p95 is 3-6.6ms; for a single 4K pane (192x63@2x) it is 4-8.3ms; with four large panes flooding at once it is 3-7.3ms. Before the refactor, 240x70 was 23-24ms. These numbers come from a browser benchmark, not from dropped frames counted on a real 120Hz display.
- **Remaining gaps**: during a flood, key echo p50 is 2 frames, not the next frame; 100MB/s was measured only on the offline differ, and a real PTY reaches only about 50MB/s; remote first character takes about 164ms per round, and echo is 236-352ms while the same screen is flooding; IME, screen reader, Safari, and kitty TUI have only automated verification and no manual checks yet; the side-by-side comparison against the Ghostty GUI on real hardware was done only for fonts.

## Key-to-pixel (p50 / p95 / p99, ms)

Environment: M2 Pro, macOS 26.7.3. 60Hz used an external 1x display and 120Hz used the built-in ProMotion 2x display. Window 1200x800pt, 120 samples per round. All runs connected to an isolated core and were measured in `zsh -f`. Latency is counted from injecting the synthetic key to ScreenCaptureKit reporting that frame on screen; it excludes keyboard scan and panel response, and no slow-motion calibration was done.

| Terminal                          | 60 Hz                | 120 Hz                |
| --------------------------------- | -------------------- | --------------------- |
| Sigo desktop (WebGPU, this round) | 48.7 / 64.2 / 64.9   | 39.2 / 50.7 / 55.5    |
| Ghostty 1.4.0 (this round)        | 72.7 / 108.2 / 126.9 | 106.1 / 133.4 / 159.2 |
| VS Code 1.148.0 (this round)      | not finished         | 47.1 / 60.6 / 67.3    |
| Sigo WebGPU (SIGO-190, flag path) | 35.5 / 49.4 / 57.1   | 38.8 / 117.2 / 202.8  |
| Ghostty 1.4.0 (SIGO-190)          | 46.7 / 65.9 / 79.4   | 52.6 / 81.1 / 106.6   |

herdr-app was not measured and VS Code at 60Hz was not finished; see the tool's README for the rerun steps. For the native canvas prototype data see ADR-0019.

## Phase exit criteria

| Phase                           | Result                     | Key points                                                                                                                                                                                                                           |
| ------------------------------- | -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| P0 Measurement system           | Partial                    | Per-hop tracing, the dev panel, and LoAF are all in place (SIGO-176); the four hops sum to the total latency with 0 error. The four-way comparison lacks herdr-app and VS Code 60Hz, and no slow-motion calibration was done         |
| P1 Host + diff                  | Achieved                   | Main process outputs 0 B (SIGO-183); the renderer does not parse VT. The 100MB/s upper bound is guaranteed by construction, with a single frame <= 150.8 KiB measured offline; echo p50 is 2 frames during a flood                   |
| P2 Renderer                     | Achieved (benchmark basis) | Frame time for 240x70, 4K, and four panes is all within the frame budget (SIGO-187); ghostty-web has been removed                                                                                                                    |
| P3 IME, screen reader, encoding | Partial                    | kitty and DECCKM encoding were checked byte by byte on a real core (SIGO-186). IME and screen reader automated acceptance passed; manual checks not done                                                                             |
| P4 Remote                       | Partial                    | Host, diff, adaptive pacing, and predictive echo are all implemented (SIGO-189, 191). With a 150ms round trip, predicted-character p50 is 17.1ms, but first-character echo and echo while the same screen is flooding are still slow |
| P5 Native canvas                | Achieved (not adopted)     | The native version was not a frame faster than the WebGPU version and did not catch up to Ghostty (SIGO-190)                                                                                                                         |
| P6 Match Ghostty                | Partial                    | Fonts, selection, search, OSC 52, focus reporting, and kitty images are all there, with known differences. Only fonts had a side-by-side check in the GUI on real hardware                                                           |

## Follow-ups

Suggested follow-up tickets:

- Publish a prebuilt Host package. Until then, on machines without Zig, the desktop, browser, and relay workbench cannot open a terminal.
- Change the Host daemon control stream to attach without output.
- During a flood, give echo priority when producing frames.
- Make the workbench-contract timestamp case use the same time base.
- OSC 52 write prompt and the scrollback find bar; both need a design board first.
- Fix ligatures being split into segments at the cursor.
- Move kitty images to wgpu drawing.
- Add underline styles and dynamic color changes to diff frames.
- Remove the unreachable HTTP input branch in the observer.

The full list, per-ticket evidence paths, and manual check steps are in the evidence on the SIGO-194 ticket.
