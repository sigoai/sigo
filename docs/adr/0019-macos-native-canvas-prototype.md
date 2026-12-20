---
status: superseded by ADR-0087
---

# Reject macOS Native Canvas; Keep Desktop Terminals on WebGPU Renderer

> Superseded by [ADR-0087](./0087-native-desktop-workbench-on-nsh.md): Sigo Desktop moves off Electron onto a native macOS NSH shell where each terminal pane owns a native `CAMetalLayer` and Web content is hosted as an embedded guest, inverting the topology that blocked ADR-0019 and eliminating Chromium's 60 Hz compositor frame.

Phase 5 of SIGO-175 evaluated whether embedding a native Metal canvas inside the Electron window—reusing the same Rust renderer crate ([ADR-0018](./0018-rust-wgpu-terminal-renderer.md)) natively for painting and keyboard input—could materially beat the Worker WebGPU renderer as an "extreme" desktop mode. The parent criteria required beating WebGPU key-to-pixel latency by at least one full display frame AND having a viable overlay layering solution, with an exit target of matching Ghostty. After building the prototype (SIGO-190) and measuring on the same hardware at 60 Hz and 120 Hz using the SIGO-177 key-to-pixel harness, the native canvas was slower or tied at both refresh rates while WebGPU already matched or beat Ghostty. We rejected the native canvas and kept Desktop on WebGPU.

## Prototype

The prototype package was deleted during SIGO-175 review cleanup (S5). Its commits on integration branch `feat/sigo-175` span `9c799e33` (initial prototype) through `8f27c97d` (shared GPU device API, opt-in build), both ancestors of the current branch. To re-measure, restore from git history:

```sh
git checkout 8f27c97d -- packages/terminal-native-canvas
```

Architecture at the time of measurement:

- `packages/terminal-native-canvas`: Rust napi-rs addon with an opt-in `native` Cargo feature (`SIGO_NATIVE_CANVAS_BUILD=1 pnpm build` on macOS). Hosted an `NSView` subclass backed by `CAMetalLayer` + wgpu Metal `Surface`, reusing `grid`, `scene`, `atlas`, `font`, and `gpu` from the renderer crate with a CoreText rasterizer (delegating CJK/emoji to CoreText system fallback), `NSView.displayLink` (`CADisplayLink` on macOS 14+), and `NSTextInputClient` for keys and IME preedit.
- Standalone Electron harness (`node packages/terminal-native-canvas/scripts/prototype.ts`) driving a clean shell in an isolated core with web toolbars, menus, overlays, draggable elements, and toggles for layering (`--layer above` vs. `--layer below`) and pacing (`display-link` vs. `immediate`).

## Measurements

Same Mac (`Mac14,10`, macOS 26.7.3), same isolated core `zsh -f` terminal, JetBrains Mono 14, 1200×800 pt window. 120 Hz on built-in ProMotion (2x); 60 Hz on external 1x display. Latency from synthetic key injection to `ScreenCaptureKit` frame arrival, in ms as `p50 / p95 / p99 (valid samples)`:

| Terminal                               | 60 Hz                     | 120 Hz                     |
| -------------------------------------- | ------------------------- | -------------------------- |
| Ghostty 1.4.0                          | 46.7 / 65.9 / 79.4 (104)  | 52.6 / 81.1 / 106.6 (120)  |
| Sigo WebGPU (Worker + OffscreenCanvas) | 35.5 / 49.4 / 57.1 (88)   | 38.8 / 117.2 / 202.8 (120) |
| Native canvas, `CADisplayLink` pacing  | 48.5 / 89.7 / 134.6 (106) | 61.6 / 99.0 / 156.9 (120)  |
| Native canvas, immediate paint         | 40.9 / 59.1 / 81.3 (118)  | 55.6 / 121.3 / 207.8 (119) |

Native pipeline stage breakdown (60 Hz, 40 keys each, p50, monotonic system clock):

| Stage                                       | `CADisplayLink` | Immediate |
| ------------------------------------------- | --------------- | --------- |
| Key timestamp → `NSView` handling           | 6.0 ms          | 6.2 ms    |
| `NSView` → Electron main JS (napi callback) | 2.6 ms          | 2.5 ms    |
| JS write to core → echo diff back in JS     | 0.6 ms          | 0.6 ms    |
| Echo frame → `present`                      | 6.4 ms          | 0.5 ms    |
| Total tool latency (same run)               | 45.7 ms         | 40.0 ms   |

Roughly 30 ms (~2 frames at 60 Hz) occurs after `present` inside WindowServer compositing, display scanout, and capture—unavoidable for Ghostty, WebGPU, and native canvas alike. Because WebGPU's Worker diff-to-GPU median was already ~1.2 ms ([ADR-0018](./0018-rust-wgpu-terminal-renderer.md)), even eliminating the ~2.5 ms napi hop could never approach a 1-frame gain (16.7 ms at 60 Hz / 8.3 ms at 120 Hz).

## Layering

- **Canvas above webview**: occluded all web menus, dialogs, and toasts; unviable.
- **Canvas below webview with transparent cutout**: overlays rendered naturally (`backgroundColor: #00000000` without `transparent: true`, which would break title bars and traffic lights), and native menus worked in both modes, but required heavy trade-offs: native first-responder stole web shortcuts (`⌘K`, etc.), dual coordinate spaces with the DOM screen-reader mirror (SIGO-188), 1+ frame IPC lag during split-pane drags, mandatory transparency on every ancestor layer, and unverified drag-and-drop.

## Decision

- Do not adopt a macOS native canvas; continue rendering desktop terminals with wasm + WebGPU ([ADR-0018](./0018-rust-wgpu-terminal-renderer.md)).
- Criteria summary: native canvas was 5–23 ms slower at p50 (not ≥1 frame faster); cutout layering complexity was unwarranted without a latency win; and WebGPU p50 already beat Ghostty (35.5 vs. 46.7 ms at 60 Hz; 38.8 vs. 52.6 ms at 120 Hz).
- Prototype code stays removed from the repo and CI, recoverable from git history if ever re-evaluated.

## Considered options

- **Move native canvas rendering and Host writes onto a dedicated native thread**: saves at most ~2.5 ms (nowhere near 1 frame) while introducing cross-thread state synchronization.
- **Full native window with web sidebar only**: replaces most of the Electron shell, out of scope.
- **Wrap every web overlay in its own `WebContentsView`**: heavier than cutout transparency.

## Consequences

- Focus latency work on input delivery and frame pacing rather than native views.
- Re-evaluation trigger: WebGPU falling ≥1 frame behind Ghostty at the same refresh rate in P0 key-to-pixel benchmarks, or a Chromium/Electron compositor regression adding a full frame.
- Measurement caveats: runs occurred under concurrent background worktree builds (load 9–33), ProMotion p95/p99 was noisy, Ghostty's 120 Hz window was constrained to 1200×252, and WebGPU 60 Hz had 88/100 samples; conclusions relied on p50 direction and stage breakdown rather than sub-frame margins.

## 2026-12-03 update (SIGO-318)

After [ADR-0028](./0028-local-terminal-presentation.md) moved terminals to parser-worker wasm `libghostty-vt` + `SharedArrayBuffer` + single-canvas main-thread WebGPU submission, SIGO-318 re-benchmarked Ghostty 1.4.0 vs. current Sigo Desktop in a quiet environment (`Mac14,6`, JetBrains Mono 14, 1200×800 pt, 120/120 valid samples; full data in [terminal-renderer-vs-ghostty.md](../research/terminal-renderer-vs-ghostty.md)):

- **120 Hz improved and eliminated tail latency**: Sigo Desktop achieved **30.8 / 39.6 / 40.8 ms** (p50 / p95 / p99), beating Ghostty 1.4.0 (**31.3 / 47.1 / 51.2 ms**) across every percentile and eliminating the old Worker's 117.2 / 202.8 ms p95/p99 tail.
- **60 Hz regressed by ~1 frame (touching the re-evaluation line)**: Sigo Desktop measured **57.2 / 63.7 / 64.9 ms** vs. Ghostty 1.4.0 (**40.9 / 48.0 / 57.0 ms**, p50 +16.3 ms) and the old Worker (35.5 / 49.4 / 57.1 ms). Stage timings proved parse + submit + GPU completion totaled only **10.74 ms** (matching 10.32 ms at 120 Hz), with the extra frame occurring in Chromium's main-thread `BeginMainFrame` → Commit → Viz → WindowServer pipeline.
- **Decision upheld**: still **do not revive the macOS native canvas**—120 Hz leads across the board, 4+1 multi-pane at 60 Hz beats Ghostty (218.3 vs. 256.3 ms), and native layering/focus/a11y costs remain prohibitive. Targeted optimizations for the 60 Hz compositor frame, 50 MiB SGR+CJK throughput (37.4 vs. 46.8 MiB/s), and flood CPU cost are tracked from the SIGO-318 report.
