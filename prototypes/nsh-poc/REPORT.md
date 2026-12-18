# SIGO-1041 PoC report: Sigo desktop workbench on longbridge/nsh

Date: 2026-12-18. Branch: `proto/sigo-1041-nsh-poc` (local only, not pushed). Prototype: `prototypes/nsh-poc/`.
Design under test: [ADR-0086](../../docs/adr/0086-native-desktop-workbench-on-nsh.md), section "PoC gates".

## Verdict

**NO-GO as ADR-0086 is written.** Three gates fail and one has a single unverified item:

| # | Gate | Verdict | Headline number |
|---|---|---|---|
| 1 | Latency | **FAIL** | At 60 Hz, p50 is 62.8 ms for NSH vs 43.0 ms for Ghostty (+19.8 ms, so the extra frame is still there). At 120 Hz, 35.7 vs 32.6 ms. |
| 2 | Throughput | **FAIL** | With 12 panes of CJK flood, render-thread frame p95 is 17.9 ms even with a frame budget. Main thread stays at or below 8.3%. Idle is 0 FPS. |
| 3 | IME + Kitty | **PASS** | WeType pinyin preedit is drawn at the cursor and the candidate window opens at the cursor, with a single commit in vim (file bytes `你好\n`) and in Claude Code. Kitty: 0 / 1,729,056 vector mismatches. |
| 4 | Web surface | **FAIL** (sign-in item UNVERIFIED) | First open of a cold `apps/web` takes 597 to 705 ms (gate: < 300). Shortcut interception, popovers, and state retention pass. |
| 5 | Memory | **PASS** | 12 terminals + Web surface: 213.1 MiB for NSH vs 475.3 MiB for Electron (-55%). |
| 6 | Maintainability | **PASS** | v0.9.0 to v0.10.0 took 10 min 25 s wall time: one TSX line and a path bump. Rust needed no changes. |

The memory and maintainability results are strong. NSH's AppKit integration also held up well (IME, popovers, keymap over WebView). The failures share one root cause: **how nsh-gpu schedules frames and threads**. The PoC can work around this only in part. Overall recommendation:

- Keep NSH only if upstream (or a Sigo-owned native component) provides a present-on-wake GPU surface per pane. That is a CAMetalLayer driven from the render thread, not the main-thread display link with IOSurface hand-off.
- Re-run gates 1 and 2 on that before accepting ADR-0086.

## Environment

- **Machine:** MacBook Pro Mac14,10, Apple M2 Pro, 32 GB, macOS 27.2.1 (26B131).
- **Displays:**
  - Built-in Retina at 120 Hz ProMotion: origin 0,0, 1728x1117 pt, scale 2.
  - DELL U2421E (2) at 60 Hz: origin 1920,-1080, scale 1.
- **Machine load (caveat):** the machine was heavily loaded the whole time by other users' work. The load average ranged from 20 to 197 on 12 cores. Every timing number carries this noise.
- **nsh versions:**
  - v0.9.0 and v0.10.0 (138a434), built from source into the scratchpad.
  - The app runs on v0.10.0.
  - The dev host comes from `nsh run --release`. Benchmarks that need app activation use the packaged `.app` from `nsh package --target macos`; see surprise 6.
- **Terminal stack:**
  - VT: native libghostty-vt from ghostty `1e5cdb865807abc990181efb8ebfa9122955cce2`, the commit herdr-core v0.1.22 pins, with Sigo's three patches, built by zig 0.16.0. Sigo's `sigo_vt.zig` adapter is linked in through the `sigo-vt` / `sigo-vt-sys` crates.
  - Renderer: `packages/terminal-renderer` (wgpu 30.0.2), unchanged except that `GlyphPages` is now public.
  - Rasterizer and font: a CoreText rasterizer, JetBrains Mono 14 pt.
  - Layout: one `gpuView` per pane. Each pane has a child AppKit `NSView` that is the `NSTextInputClient` and owns the PTY.
- **Shell:** panes run `/bin/zsh -f` directly with `PS1="%# "`. There is no herdr-core in the byte path; ADR-0019 measured Sigo through core.
- **Web surface:** one nsh `WebView` hosting either `apps/web/dist` (a production build from this worktree) or `web-harness/`. The harness is TipTap built with the real `createCollabExtensions()` schema plus UndoRedo. Both are served from a loopback HTTP server; see surprise 7.

## Gate 1: latency: FAIL

**Method:** `tooling/bench/key-to-pixel` (ADR-0019's harness, unchanged).

- HID `x` injection, then ScreenCaptureKit frames at display rate, then the first frame with at least 20 changed pixels.
- 5 warmup samples plus 120 samples.
- Window 1200x800 pt.
- `--select-input-source com.apple.keylayout.ABC`.
- Ghostty 1.4.0 ran isolated: `--config-default-files=false`, Menlo 14, no blink, clean `zsh -f` through `env -i`.
- The NSH PoC ran as a packaged single-pane `.app`.
- 120 Hz runs were on the built-in display, 60 Hz runs on the Dell. The display is read back by the harness and recorded in each JSON file.

| Terminal | Hz | Valid | p50 ms | p95 ms | p99 ms | min | max |
|---|---|---|---|---|---|---|---|
| Ghostty 1.4.0 | 120 | 120 | 32.6 | 50.0 | 52.6 | 22.8 | 57.4 |
| NSH PoC | 120 | 120 | **35.7** | 43.7 | 47.7 | 21.5 | 53.5 |
| Ghostty 1.4.0 (run 1) | 60 | 120 | 43.1 | 56.2 | 60.3 | 26.8 | 63.1 |
| Ghostty 1.4.0 (run 2) | 60 | 120 | 43.0 | 53.9 | 63.5 | 26.7 | 64.0 |
| NSH PoC | 60 | 120 | **62.8** | 73.1 | 80.2 | 39.4 | 80.2 |

- **What the numbers show:**
  - At 60 Hz the NSH PoC is about 20 ms (about 1.2 frames) slower than Ghostty at p50. That is the same shape as ADR-0019's Electron result (57.2 vs 40.9 ms).
  - At 120 Hz the p50 gap is 3.1 ms, while NSH's p95 is better.
  - The gate asks for p50 no worse than Ghostty at both rates and for the 60 Hz extra frame to be gone. It fails at both rates.
- **Likely cause:** the nsh-gpu frame path.
  1. The PTY reader calls `GpuWaker::wake`.
  2. The view is marked for the next **main-thread CADisplayLink** tick.
  3. The render thread renders into the frame's target texture.
  4. The IOSurface is set as CALayer contents on the main thread and shown at the following vsync.

  Ghostty presents its own CAMetalLayer drawable as soon as it has rendered. Nothing in the PoC's own code is slow here: capture p95 is 0.05 to 0.11 ms and a 1-pane render is under 0.5 ms (Gate 2 logs).
- **Caveats:**
  - Fonts differ (JetBrains Mono vs Menlo).
  - Neither side goes through herdr-core.
  - A second 120 Hz NSH run aborted because another app took the foreground, and the harness stopped by design.
  - High machine load.
- **Evidence:** `prototypes/nsh-poc/evidence/k2p/` (`*.json` raw frame series, `report.md`).

## Gate 2: throughput: FAIL

**Method:** `scripts/gate2.sh <panes> <workload>`.

- **Launch:** the app opens in a 1200x800 window, pinned to the built-in 120 Hz display. It warms up for 20 s, then samples for 30 s.
- **Workloads**, each pane looping:
  - `cjk`: a 50 MB SGR+CJK payload from `tooling/bench/terminal-compare`.
  - `seq`: `seq 1 2000000`.
  - `htop`: an alt-screen htop-style partial redraw at about 60 Hz with CJK (`scripts/htop-like.py`).
  - `mixed`: rotates through the three.
  - `idle`: no workload.
- **Signals recorded:**
  - nsh's own performance monitor (`NSH_FPS=hidden`, target `nsh::fps`): main-thread frame time, shown-frame gap, FPS.
  - Per-pane renders and, per display frame, **render-thread work summed over all panes** (nsh renders every GPU view of a window serially on one render thread).
  - `ps -M` once a second for main-thread %CPU.
- The full matrix is in `scripts/gate2-matrix.sh`; summaries come from `scripts/gate2-summary.py`.

**Pass criteria:**
- Render-thread frame p95 at or below 8.3 ms. The gate's frame time is read as time to produce a frame. The main-thread frame time is also reported, and it would pass everywhere.
- Main thread under 30%.
- Idle at 0 FPS.

Run 1, baseline (`evidence/gate2-run1/summary.md`):

| Scenario | Render-thread frame p95 (ms, worst 5 s window) | nsh main-thread frame p95 | Main thread %CPU (mean / max) | Pane updates/s (median) |
|---|---|---|---|---|
| 4 × cjk | 1.26 | 0.48 | 2.8 / 3.7 | 119.8 |
| 4 × seq | **10.89** | 1.65 | 3.9 / 4.5 | 110.2 |
| 4 × htop | 1.57 | 0.95 | 3.5 / 4.4 | 51 (the source runs at about 60 Hz) |
| 4 × mixed | 1.60 | 0.81 | 2.8 / 4.4 | 118.6 |
| 4 × idle | no frames | n/a | 2.1 / 3.0 | 0 |
| 12 × cjk | **24.96** | 0.71 | 3.9 / 4.7 | 113.3 |
| 12 × seq | **10.12** | 1.68 | 6.1 / 8.3 | 115.0 |
| 12 × htop | 2.11 | 1.58 | 6.0 / 7.1 | 50 |
| 12 × mixed | **12.02** | 0.66 | 3.8 / 4.9 | 116.2 |
| 12 × idle | no frames | n/a | 2.3 / 3.8 | 0 |

Two follow-up runs:
- **Run 2 (`evidence/gate2-run2/`):** VT parsing now happens in 16 KiB slices with a fair unlock. In run 1 the reader thread held the pane lock while parsing a whole 256 KiB read. Capture p95 became 0.05 to 0.11 ms; the cost is in scene building (shaping and rasterization). 12 × cjk was still 20.4 ms.
- **Run 3 (`evidence/gate2-run3-budget5ms/`):** adds a 5 ms per-frame render-thread budget (`SIGO_POC_FRAME_BUDGET_US=5000`). A pane over budget redraws its previous scene and updates next frame. Every pane is forced to update after 2 skips. Results:

| Scenario | Render-thread frame p95 | Main thread max | Pane updates/s |
|---|---|---|---|
| 4 × seq | 0.91 | 4.2% | 119.8 |
| 4 × cjk | 1.34 | 3.3% | 118.5 |
| 12 × seq | 5.73 | 6.8% | 110.4 |
| 12 × mixed | 6.11 | 4.6% | 111.7 |
| 12 × cjk | **17.88** | 5.0% | 98.0 |

What passes and what fails:
- **Passes:**
  - Idle is 0 FPS: nsh reports `fps 0/120` and panes render nothing.
  - The main thread stays at or below 8.3% everywhere.
  - Every 4-pane case passes.
  - With the budget, 12-pane seq and mixed pass.
- **Fails:** 12 panes of full CJK flood. Each pane's scene update costs about 1.5 to 4 ms on a single render thread, so even the forced-update floor exceeds 8.3 ms.
- **Fix needed:** build each pane's scene off the render thread, so the render thread only uploads and encodes. Alternatively, have nsh give each pane its own render thread.
- **Evidence:** `evidence/gate2-run{1,2,3-budget5ms}/` (per-scenario `.log` with `nsh::fps` and stats JSON lines, `.threads`, `.footprint.txt`, `.png`). The `p12-mixed.png` screenshot shows correct CJK, ANSI, underline, and partial redraw.

## Gate 3: IME and Kitty: PASS

- **IME method:**
  - WeType pinyin (`com.tencent.inputmethod.wetype.pinyin`) is selected through TIS while the packaged app is frontmost.
  - HID keys `nihao` are typed, a screenshot is taken, then a space commits.
  - The scratchpad helpers `keys` and `winlist` locate the 微信输入法 candidate window's frame.
- **Results:**
  - zsh: `evidence/ime/zsh-preedit-candidate.png`, `zsh-commit.png`.
  - vim (`vim -u NONE`): the preedit `ni'hao` is underlined at the cursor in the terminal font, and the candidate window frame `279,281` sits just under the cursor row. The saved file bytes are exactly `e4bda0 e5a5bd 0a` (`你好\n`): a single commit. Evidence: `evidence/ime/vim-*`.
  - Claude Code 2.1.352: preedit at the prompt cursor, candidate window `297,869` just under it, and `nihao␣shijie␣` committed as `你好世界` once (`evidence/ime/claude-*.png`). Nothing was submitted, and the session exited with Ctrl+C.
- **Kitty method:** `crates/sigo-vt/tests/kitty_parity.rs` compares the native libghostty-vt key encoder with the production TS/wasm encoder output (`scripts/dump-key-vectors.ts`). It covers 2,175,264 vectors: 31 Kitty flag sets plus 8 legacy mode sets × 73 keys × 3 actions × 16 modifier sets × 14 texts.
  - **0 mismatches in 1,729,056 Kitty vectors.**
  - Legacy encoding (no Kitty flags) differs in 16,128 vectors, all with Alt or Super held (surprise 10).
  - Evidence: `evidence/kitty/result.txt`.
- **Caveat:** the installed herdr-core is 0.1.23, while the ghostty commit used is the one pinned for 0.1.22. The IME test is a single-IME sample (WeType). It did not cover Apple Pinyin or Japanese.

## Gate 4: Web surface: FAIL (shared sign-in UNVERIFIED)

Method: the packaged app with the TipTap harness. Real HID keys go through the app's NSEvent path, nsh `keymap` with `{ when: "always" }`. The page reports every modified key it receives, plus `prevented`, `changed`, and the bold and italic state. The shell probes editor state with `WebView.evaluate`. Log: `evidence/web/gate4-harness.log`.

- **Shortcut interception while TipTap has focus: PASS.**
  - ⌘K, ⌘K, ⌘W, ⌘1, and ⌘2 were all handled natively (`shortcut mod+…`), and none reached the page.
  - ⌘B, ⌘I, and ⌘Z reached TipTap and worked: bold and italic toggled with `prevented:true`, and undo `changed:true`.
- **NSH popovers above the WebView: PASS.**
  - A native overlay View: `evidence/web/palette-over-web.png`.
  - An nsh `Popover` (child NSPanel): `popover-over-web.png`.
- **Editor state survives tab switches: PASS, with a gap.** Typed text and the selection (`from 38 to 38`) are identical before and after ⌘1 then ⌘2. However, WKWebView **keyboard focus is not restored** after the hidden-to-visible switch (`focused:false`). The app has to refocus it explicitly.
- **Shared sign-in:**
  - The mechanism passes. The page receives a natively held session token over the bridge (`WebView.postMessage` after the page's `ready`). A bearer-protected loopback API answers 200 with the token and 401 without it, and this repeats on every launch.
  - **UNVERIFIED** against a real Account. No PKCE sign-in, Keychain storage, or Account JWT was exercised: that needs the Account service and the `sigo-account-client` crate.
- **First Web surface opens in < 300 ms: FAIL.**
  - Method: the WebView is created lazily on ⌘2. Time is measured from the request to `performance.timeOrigin`, then to first-contentful-paint. Each cold run is a fresh app launch, 3 runs per page.
  - The harness takes 269 to 280 ms. The real `apps/web` takes **597 to 705 ms** (create-to-navigation 215 to 372 ms, plus FCP 321 to 382 ms). It renders its "missing service parameter" boot page.
  - Pre-creating a hidden WebView at launch makes the switch instant, but costs about 110 MiB more at idle (Gate 5).
- **Evidence:** `evidence/web/`.

## Gate 5: memory: PASS

**Scene:** a 1200x800 window on the 120 Hz display with 12 idle `zsh -f` panes visible and a loaded Web surface. Sampled after a 30 s settle, 3 samples 10 s apart, using `/usr/bin/footprint` on the app and its WebKit XPC helpers (`scripts/footprint-tree.sh`). PTY shells are excluded on both sides.

| Scene | App process | WebContent | WebKit GPU | Networking | Total |
|---|---|---|---|---|---|
| NSH, 12 + `apps/web` | 103.0 | 88.4 | 13.5 | 8.2 | **213.1 MiB** |
| NSH, 12 + TipTap harness | 99.8 | 35.7 | 13.3 | 7.9 | 156.6 MiB |
| Electron, 12 + Settings (subagent, median of 3) | Browser 106.4 | Renderer 288.6 | GPU 73.3 | Network 7.0 | **475.3 MiB** |

- **Electron baseline:** Electron 45.4.1, the production build from this worktree run unpackaged, with an isolated herdr-core. Its Host daemon (5.8 MiB) and core (4.7 MiB) are excluded. Evidence: `evidence/electron-memory/`, script `scripts/electron-memory-scene.ts`.
- **Caveats:**
  - The NSH PoC has no Host daemon connection, account, or workbench scene, so it is lighter in scope than the full client.
  - The Web content is a light page on both sides.
  - The NSH host also holds the 12 VTs (64 MiB scrollback cap each, mostly untouched while idle).
- **Evidence:** `evidence/nsh-memory/`.

## Gate 6: maintainability: PASS

- **Method:**
  - The full skeleton was built on **nsh v0.9.0** first: nshm module, GPU renderer, AppKit native component with NSTextInputClient, TSX shell with WebView, keymap, Popover, and capabilities. It was committed as `6b119098`.
  - The renderer could not be wired on v0.9 because nsh 0.9 uses wgpu 29 and the Sigo renderer uses wgpu 30 (surprise 3).
  - Upgrading to **v0.10.0** (854 upstream commits; wgpu 30, GpuWaker, native-component focus, non-activating popups) was timed by wall clock.
- **Effort:** 11:24:18 to 11:34:43, so **10 min 25 s**, mostly compiling (`nsh check` 2 min 16 s, host release build 3 min 12 s). Building the v0.10 CLI from source (about 14 min of machine time) is counted separately.
- **Changes:** path bumps in `ext/sigo-native/Cargo.toml` and one TSX style: `shadowColor`, `shadowOpacity`, and `shadowRadius` were removed in favor of `boxShadow`. No Rust changes were needed. Commit `a9625c19`.
- **Caveat:** this is one minor release on a PoC-sized surface of roughly 600 lines that touch nsh. A wgpu major bump in nsh forces a matching bump in `sigo-terminal-renderer`. That did not happen between 0.9 and 0.10, because the renderer was already on wgpu 30. Evidence: `evidence/gate6-*.txt`, `evidence/gate6-check1.log`.

## Surprises that should amend ADR-0086

1. **The GPU view frame path adds about one frame at 60 Hz (Gate 1).** nsh-gpu wakes go through the main-thread CADisplayLink, then the render thread, then an IOSurface set as CALayer contents. ADR-0086's claim that NSH removes the ADR-0019 extra frame does not hold on stock nsh. It needs either an upstream present-on-wake path or a Sigo-owned `NativeComponent` with its own CAMetalLayer and render thread per pane, which bypasses `gpuView`.
2. **One render thread per window serializes every pane (Gate 2).** "One GPU view per pane" does not give per-pane parallelism. The ADR needs a frame-budget scheduler (prototyped here) and an off-render-thread scene build. Alternatively, it could use per-pane surfaces as in item 1.
3. **nsh and the renderer must move wgpu majors in lockstep.** nsh 0.9 used wgpu 29 and 0.10 uses wgpu 30. The renderer's wgpu version is dictated by nsh's release cadence.
4. **`GpuWaker` exists only from 0.10.** Before it, a PTY thread had no way to wake an idle GPU view. ADR-0086 should pin nsh 0.10 or later.
5. **`gpuView` cannot be first responder.** IME needs a child AppKit view per pane implementing `NSTextInputClient` (done here: `app/ext/sigo-native/src/input.rs`). Its `firstRectForCharacterRange` comes from the VT cursor. This works well, and the ADR should state it as the design.
6. **The `nsh run` dev host is an unbundled process** that macOS 27 refuses to activate from other processes. Benchmarks and UI automation need `nsh package`. nsh also restores the last window frame, which can land on a 60 Hz monitor, so benchmarks must pin the window.
7. **A top-level WebView cannot use a custom scheme** such as `sigo-app://` (nsh allows only http and https top-level sources). The PoC serves `apps/web` from a loopback HTTP server. Declaring `capabilities` in `nsh.json` revokes every default, so `windows`, `webview.hosts`, and `network.hosts` must all be listed.
8. **A cold WebView costs 200 to 370 ms before navigation starts** (WebKit process launch). `apps/web` reaches FCP in about 600 to 700 ms. The ADR's < 300 ms needs a pre-warmed hidden WebView (about +110 MiB idle) or a much lighter first route.
9. **WKWebView focus is not restored** after a hidden-to-visible tab switch. Editor state is kept, but the app must refocus explicitly.
10. **Native libghostty-vt legacy key encoding differs from wasm when Alt or Super is held** (macOS-native branches; for example, Alt+a with text "你" gives wasm `1b e4bda0` but native `1b 61`). Kitty mode is identical. Decide which behavior is canonical before replacing `packages/terminal-vt`.
11. **The installed herdr-core is 0.1.23, while the ghostty commit pin comes from 0.1.22.** The pin source should be authoritative.
12. **The renderer needs a native rasterizer.** It needs a CoreText rasterizer for CJK and emoji fallback, and `GlyphPages` must be public for a native host.
13. **The VT parse thread must yield the pane lock.** Parsing a 256 KiB read under the lock stalled frames by up to 86 ms. Parsing in 16 KiB slices with a fair unlock fixed it.
14. **The Host daemon grows to about 640 to 700 MiB footprint under a 12-pane flood.** This was seen in the Electron run and is independent of the client if NSH also attaches through the Host daemon.
15. **This is new behavior for Sigo.** Electron today does **not** intercept ⌘K, ⌘W, or ⌘1-9 while TipTap has focus. NSH's `keymap` with `{ when: "always" }` (an NSEvent local monitor) does, and leaves IME composition keys alone.
16. **API churn in nsh 0.10:** the `shadow*` style props were removed. Expect more of this; budget for minor-release absorption.

## How to reproduce

- Build VT: `prototypes/nsh-poc/scripts/build-ghostty-vt.sh`.
- Kitty parity: `cargo test --release -p sigo-vt --test kitty_parity`, run in `prototypes/nsh-poc`.
- Dev run: `scripts/run.sh`. Its environment variables are listed in the file header. Set `NSH` to an nsh 0.10 CLI.
- Gate 2: `scripts/gate2-matrix.sh [outdir]` and `scripts/gate2-rerun.sh <outdir>`. Add `SIGO_POC_FRAME_BUDGET_US=5000` for the budget run. Summarize with `scripts/gate2-summary.py <outdir>`.
- Gates 1, 3, 4, and 5:
  1. Package the app: `nsh package --target macos` in `app/`.
  2. Launch it: `open -n --env SIGO_POC_*=… "app/.nsh/out/Sigo NSH PoC.app"`.
  3. Gate 1: `node tooling/bench/key-to-pixel/cli.ts run --pid <pid> --roi 8,92,1180,680 ...`.
  4. Gate 5: `scripts/footprint-tree.sh <pid> <prefix> "Sigo NSH PoC"`.
- Electron memory: `node prototypes/nsh-poc/scripts/electron-memory-scene.ts`.

Not done: no pushes, no Multica changes, no hc agents. The user's `/Applications/Sigo.app` and daily herdr-core were not touched.
