# SIGO-1041 PoC round 2: gates 1, 2, 4 re-run

Date: 2026-12-18. Branch: `proto/sigo-1041-nsh-poc` (local only, not pushed). Prototype: `prototypes/nsh-poc/`.
Round 1: [REPORT.md](./REPORT.md) (copy of `.scratch/sigo-1041-poc-report.md`). Design under test: ADR-0086, "PoC gates" (thresholds unchanged).
Paths below are relative to `prototypes/nsh-poc/` unless they start with `.scratch/` or `docs/`.

## Verdict

**NO-GO for accepting ADR-0086 today; the path to GO is now narrow and concrete.** The Sigo-owned pane surface fixes latency outright. 12-pane CJK throughput and the no-loopback Web surface remain open.

| # | Gate | Round 2 verdict | Headline (load = 1-min load average, 12 cores) |
|---|---|---|---|
| 1 | Latency | **PASS** (NOISY) | p50 at 120 Hz: NSH 15.1 ms vs Ghostty 29.7 ms. p50 at 60 Hz: NSH 12.0 ms vs Ghostty 43.1 ms. Same session; load during runs 6.6-22.4, and the NSH runs had the higher load. The 60 Hz extra frame is gone. With vsync (`fifo`), NSH at 120 Hz is 20.1 ms, at load 244. |
| 2 | Throughput | **FAIL** (NOISY) | All 4-pane scenarios pass: worst frame p95 is 2.2 ms (htop), main thread <= 3%. Idle is 0 FPS. 12 panes fail at load 37-60: 12 x cjk frame p95 14.3-19.5 ms; 12 x seq 8.4 ms; 12 x mixed 6.3 ms. Main thread <= 2.7% everywhere. |
| 4 | Web surface | **UNVERIFIED** | The items that were measured pass: the pre-warmed `apps/web` becomes visible in p50 3 ms, p95 4 ms, max 24 ms over 21 switches (gate < 300 ms; load 16-22), focus is handed to the page, and the editor selection survives. Idle cost of the pre-warm is +117.1 MiB. Shared sign-in is still unverified. **Loading `apps/web` without a loopback server is impossible in nsh v0.10.0**; five upstream changes are needed (listed below). |
| 3 | IME (regression check only) | **PASS** (preedit) | Under the new surface, pinyin preedit is drawn at the cursor in the terminal font and the candidate window sits at the cursor. Commit was not re-run; the input view code is unchanged from round 1, where single commit passed. |

NOISY means the load during the run was > 4. A quiet machine (load <= 4) did not occur at any point during the day: other sessions' Playwright, Electron, Flutter and workerd runs kept the load between 7 and 670. The user then asked to run without waiting. Every number below carries its load.

- **Gate 1** is called PASS despite the noise. The margin (14.6 ms at 120 Hz, 31.1 ms at 60 Hz) is several frames, and the load during the NSH runs was higher than during the Ghostty runs, so the noise works against NSH.
- **Gate 2** is called FAIL, not UNVERIFIED. It was measured, the only 12-pane numbers exceed 8.3 ms, and round 1 failed the same scenario. A quiet re-run could change the size of the miss, but no evidence says it would pass.

## What changed since round 1

### Gates 1 and 2: Sigo-owned pane surface (`app/ext/sigo-native/src/surface.rs`)

Each pane is now a Sigo nshm `NativeComponent` (`sigo.pane`, mounted from TSX with `nativeComponent("sigo.pane")`) in place of an nsh `gpuView`:

- **Surface:** the component's `NSView` is layer-backed by its own `CAMetalLayer` (`makeBackingLayer`, opaque). A wgpu 30 Metal surface is created on that layer (`SurfaceTargetUnsafe::CoreAnimationLayer`). PresentMode `Immediate` (`displaySyncEnabled = NO`); `SIGO_POC_PRESENT=fifo` switches to vsync.
- **Thread:** one render thread per pane (`sigo-render-<pane>`), parked on a condvar. The PTY reader's waker signals it directly; the main thread and nsh's CADisplayLink are not on the path. The thread renders the pane's scene, submits, and presents the drawable at once.
- **Parallelism:** scene building (shaping, rasterising, upload) now runs per pane on that pane's own thread, so panes render in parallel. Round 1 rendered every pane serially on nsh's single render thread.
- **Pacing:** at most one present per display period (`NSScreen.maximumFramesPerSecond`). A pane that has been quiet for at least one period presents immediately (the echo path); wakes that arrive during the wait fold into the next frame.
- **Shared GPU objects:** one wgpu `Instance`/`Adapter`/`Device`/`Queue` for the process, shared by all render threads.
- **Input:** the round-1 `NSTextInputClient` child view (`input.rs`) is unchanged and is now a subview of the pane surface view, autoresized to fill it.
- The round-1 `gpuView` path is still available with `SIGO_POC_RENDER=gpuview`.

New counters, all per pane and per frame: `present` (wall time from drawable acquire to `queue.present`: acquire, scene render, submit, present), `acquire` (drawable acquire only), `keyToPresent` (HID key arrival in the input view to the next present on that pane).

### Gate 4: pre-warmed Web surface, focus handoff, no-loopback attempts

- **Pre-warm:** the Web surface (`<WebView>`, real `apps/web/dist`) is mounted hidden at launch. `⌘2` only flips visibility.
- **Focus:**
  - `⌘2` calls a new nshm function `Sigo.focusWeb()`, which makes the key window's `WKWebView` first responder.
  - `⌘1` gives first responder back to the pane's input view.
  - An injected selection keeper (`keepSelectionScript`) restores the editor's DOM range on window focus. WebKit otherwise resets a `contenteditable` caret to the start when the view becomes first responder again.
- **No-loopback attempts:**
  - `file://`.
  - `html` + `baseUrl` with a custom scheme.
  - `src` with a custom scheme, served by `WKURLSchemeHandler` through nsh's Rust `WebView::url_scheme` (`app/ext/sigo-native/src/web.rs`).

## Environment

- **Machine:** MacBook Pro Mac14,10, Apple M2 Pro (12 cores), 32 GB, macOS 27.2.1.
- **Displays:** built-in Retina at 120 Hz ProMotion (origin 0,0); DELL U2421E at 60 Hz (origin 1920,-1080).
- **Software:** nsh v0.10.0 (138a434) built from source. wgpu 30.0.2. Same VT, renderer, and font stack as round 1.
- **Machine load:** see the load column in every table. The rule for this round was: wait for a 1-min load average <= 4 (12 cores) before a run, record load before and during, and mark the run NOISY when the load during the run was > 4. Other sessions on this machine (Playwright Chromium, Electron/Sigo test apps, workerd, Xcode) kept the load between about 8 and 400 for most of the day.

## Gate 1: latency: PASS (NOISY)

**Method:** `scripts/g1.sh`, using the unchanged ADR-0019 harness `tooling/bench/key-to-pixel` (as in round 1).

- **Harness settings:** HID `x` and backspace; ScreenCaptureKit at display rate; first frame with at least 20 changed pixels; 5 warmup plus 120 samples; window 1200x800 pt; `--select-input-source com.apple.keylayout.ABC`.
- **Ghostty 1.4.0:** same isolated setup as round 1 (Menlo 14, `--config-default-files=false`, clean `zsh -f`).
- **NSH:** the packaged single-pane PoC; Web surface not mounted.
- **Displays:** 120 Hz on the built-in display, 60 Hz on the Dell. The harness reads the display back and records it in each JSON.
- **Order:** all four runs in one session, 18:20-18:50: Ghostty 120, NSH 120, NSH 60, Ghostty 60. The first two Ghostty 60 attempts were aborted by the harness because another app took the foreground.

| Terminal | Hz | Present mode | Valid | p50 ms | p95 ms | p99 ms | min | max | Load before | Load during (mean / max) |
|---|---|---|---|---|---|---|---|---|---|---|
| Ghostty 1.4.0 | 120 | (own) | 120 | 29.7 | 42.1 | 50.4 | 15.2 | 55.7 | 7.8 | 6.6 / 7.0 |
| NSH PoC | 120 | Immediate | 120 | **15.1** | 27.2 | 47.8 | 5.7 | 125.6 | 6.9 | 9.0 / 12.9 |
| Ghostty 1.4.0 | 60 | (own) | 120 | 43.1 | 49.8 | 55.7 | 27.3 | 55.7 | 12.5 | 13.6 / 30.0 |
| NSH PoC | 60 | Immediate | 120 | **12.0** | 23.8 | 28.5 | 6.3 | 29.8 | 11.6 | 22.4 / 35.0 |
| NSH PoC | 120 | Fifo (vsync) | 120 | 20.1 | 29.2 | 48.6 | 12.9 | 50.2 | 25.1 | 243.8 / 266.6 |
| NSH PoC | 60 | Fifo (vsync) | - | aborted (foreground lost) | | | | | | 52.8 / 114.6 |

**Reading:**
- **Round 1 vs round 2:** NSH was 35.7 ms (120 Hz) and 62.8 ms (60 Hz) in round 1. The only change on this path is the pane surface: render on PTY wake and present straight to the pane's own `CAMetalLayer`, instead of a main-thread CADisplayLink tick plus an IOSurface hand-off.
- **Ghostty reproduces round 1:** its 60 Hz number (43.1 ms) is the same as round 1 (43.0 / 43.1 ms), so the baseline is stable across days and loads.
- **60 Hz below one frame:** the NSH p50 is under one 60 Hz frame (16.7 ms). `Immediate` sets `displaySyncEnabled = NO`, so the drawable is shown without waiting for the next vsync. That can tear on large redraws; no tearing was looked for or seen in these screenshots, and it is not measured here.
- **Vsync still passes:** with `Fifo` (vsync), NSH at 120 Hz still beats Ghostty by 9.6 ms, measured at load 244. Fifo at 60 Hz could not be measured.
- **Sanity check:** the changed-pixel count is constant per run (Ghostty 301, NSH 418 / 378), so every sample detected the typed glyph and not some other change.
- **Caveats:**
  - Fonts differ (JetBrains Mono vs Menlo), as in round 1.
  - Neither side goes through herdr-core.
  - The in-app `keyToPresent` counter does not measure echo (it reads tens of microseconds, the next present after the key, not the echo frame) and is not used.

**Evidence:**
- `evidence/round2/g1/`: `*.json` raw frame series, `*.meta` load log, `*.out`, `report.md`.
- `evidence/round2/g1-fifo/`.

## Gate 2: throughput: FAIL (NOISY)

**Method:** `scripts/gate2.sh`, the same workloads, windows, warmup (20 s) and sampling (30 s) as round 1, plus a load log per sample. Signals:

- **render p95:** per-pane scene render (capture, shaping, rasterising, encode) on that pane's thread, worst 5 s window over all panes. This is the counter round 1 called render-thread frame time, now per pane because panes render in parallel.
- **frame p95:** per-pane wall time from drawable acquire to `queue.present` (render plus submit plus present).
- **Main thread:** `ps -M` once a second.
- **nsh FPS:** nsh's own monitor. It is 0 in every scenario: the main thread no longer draws terminals.

Run 1 was the full matrix (`evidence/round2/gate2-run1/`). Run 2 re-ran the worst and invalid scenarios after the render threads were moved to the `USER_INTERACTIVE` QoS class (`evidence/round2/gate2-run2/`). The QoS A/B (`SIGO_POC_QOS=0`) is in `evidence/round2/gate2-run2-noqos/`.

| Scenario | Run | Load before | Load during (median / max) | render p95 ms | frame p95 ms | frame p99 ms | Pane updates/s (median) | Main thread %CPU max |
|---|---|---|---|---|---|---|---|---|
| 4 x cjk | 1 | 90.1 | 123.9 / 129.7 | 1.45 | 4.98 | 14.1 | 90.9 | 2.7 |
| 4 x cjk | 2 | 51.4 | 55.1 / 76.1 | **0.30** | 1.10 | 10.3 | 96.2 | 1.4 |
| 4 x seq | 1 | 90.6 | 112.2 / 120.1 | 0.79 | 5.18 | 18.2 | 91.0 | 2.0 |
| 4 x htop | 1 | 21.3 | 20.7 / 21.6 | 2.20 | 15.5 | 50.3 | 43.7 (source runs at about 60 Hz) | 2.7 |
| 4 x mixed | 1 | 10.0 | 24.8 / 60.9 | 0.26 | 0.76 | 9.7 | 96.1 | 1.4 |
| 4 x idle | 1 | 10.0 | 8.5 / 11.2 | no frames | - | - | 0 | 3.0 |
| 12 x cjk | 1 | 9.6 | 30.1 / 34.1 | **20.2** | 59.0 | 80.9 | 39.2 | 1.6 |
| 12 x cjk | 2 (QoS) | 35.5 | 37.6 / 38.9 | **19.6** | 50.8 | 87.0 | 59.9 | 1.4 |
| 12 x cjk | 2 (no QoS) | 45.6 | 48.5 / 49.8 | **14.3** | 45.2 | 69.8 | 39.5 | 1.9 |
| 12 x seq | 1 | 105.4 | 185.5 / 235.8 | 14.7 | 61.1 | 99.7 | 53.4 | 2.7 |
| 12 x seq | 2 (QoS) | 68.6 | 53.8 / 56.1 | **8.39** | 29.7 | 58.8 | 66.1 | 1.6 |
| 12 x htop | 1 | 58.1 | 58.3 / 60.0 | 3.33 | 30.3 | 145.5 | 43.8 | 2.5 |
| 12 x mixed | 1 | 57.8 | 119.9 / 163.6 | invalid: the dev client disconnected, no pane stats | | | | |
| 12 x mixed | 2 (QoS) | 40.4 | 59.4 / 65.3 | 6.25 | 22.5 | 50.8 | 75.6 | 1.5 |
| 12 x idle | 1 | 541.0 | 675.2 / 685.1 | no frames | - | - | 0 | 2.0 |

**What passes:**
- Idle is 0 FPS. Neither nsh nor any pane renders, and the main thread stays at or below 3%.
- The main thread stays under 3% in every scenario (gate < 30%). Terminal frames never touch it.
- Every 4-pane scenario passes on render p95. 4 x cjk improved from 1.26 ms in round 1 to 0.30 ms.

**What fails:** 12 x cjk on every run (14.3-20.2 ms), and 12 x seq at the edge (8.39 ms at load 54).

- **Render time is bimodal:** for 12 x cjk, render p50 is about 0.1 ms but p95 is 14-20 ms. Most frames are cheap; the expensive ones are full-screen CJK redraws that rasterise new glyphs.
- **Not lock contention:** capture (VT snapshot under the pane lock) p95 is 34-38 µs.
- **Render threads use little CPU:** about 1.2% each in the `ps -M` samples. The wall time is mostly waiting, either descheduled on an overloaded machine or blocked in the shared wgpu `Queue`/`Device` (12 threads submit and present through one queue).
- **QoS A/B is inconclusive:** the QoS class (`USER_INTERACTIVE`, the macOS class for frame-producing threads) raised 12 x cjk updates/s from 39.5 to 59.9, but render p95 did not improve (19.6 vs 14.3 ms, at load 38 vs 49). A quiet machine is needed to separate scheduling from rasterisation cost.
- **Frame wall time is far above render time** at 12 panes (45-59 ms vs 14-20 ms). That points at the shared queue or present path, or plain CPU starvation at load 30-50 on 12 cores with about 3.6 cores used by the app itself.

**Next steps for gate 2**, in order of expected effect:
1. **Glyph pre-rasterisation and an async glyph cache.** Rasterise CJK glyphs off the render thread and draw a placeholder for one frame. This removes the spiky full-redraw frames.
2. **One `wgpu::Queue` submit thread per window.** Pane threads record command buffers, and a single submitter submits and presents them, so 12 threads do not contend on the queue.
3. **Re-run 12 x cjk on a quiet machine** (load <= 4), with and without QoS.

**Evidence:**
- `evidence/round2/gate2-run1/`, `gate2-run2/`, `gate2-run2-noqos/`: per-scenario `.log` with stats JSON lines, `.threads` with a load line per sample, `.footprint.txt`, `.png`, and `summary.json`.
- `scripts/gate2-summary.py` adds the frame, acquire, load and NOISY columns.

## Gate 4: Web surface: UNVERIFIED

Scope of the re-run: pre-warm and switch time, idle memory, focus restore, and no-loopback loading. The round-1 items that passed and were not touched are not re-run: `⌘K`/`⌘W`/`⌘1-9` interception over TipTap, NSH popovers above the WebView, and editor state across tab switches.

**Pre-warm switch time:** `scripts/g4-switch.sh evidence/round2/g4switch appsweb 20`.

- **Setup:**
  - Packaged app, real `apps/web/dist` served over the loopback server, mounted hidden at launch.
  - Real HID `⌘2` / `⌘1` cycles.
  - An injected page probe measures from the TSX switch handler to the page's first `requestAnimationFrame` after it becomes visible. rAF is throttled to about 1 Hz while hidden, and `visibilitychange` fires.
- **Results:**

  | Measure | Value | Load |
  |---|---|---|
  | Switch to visible, 21 switches (p50 / p95 / max) | **3 / 4 / 24 ms**; the max is the first switch | 16.3-21.6 |
  | Pre-warm ready (`web load`), from app start | 512 ms | 21.5 |
  | Earlier trial runs, `evidence/round2/g4try/` | 1-3 ms per switch, 14-23 ms for the first | 17-27 |

- **Margin:** the gate is < 300 ms for the first Web surface, so the margin is about 12x. Round 1 cold-opened it in 597-705 ms.
- **Caveat:** the user could press `⌘2` within the first 0.5 s after launch, before the pre-warm has loaded. Production should show the surface with its own skeleton in that case.

**Idle memory cost:** `scripts/g4-memory.sh`. Packaged app, 12 idle panes, terminal tab visible, 30 s settle, then 3 `footprint` samples of the app plus WebKit XPC helpers.

| Scene | Footprint (3 samples) | Load during samples |
|---|---|---|
| no Web surface (lazy, never opened) | 109.7 / 109.7 / 109.7 MiB | 25.1 / 22.2 / 19.3 |
| pre-warmed hidden `apps/web` | 226.8 / 226.8 / 226.8 MiB | 11.1 / 10.5 / 9.4 |
| **cost of the pre-warm** | **+117.1 MiB** | |

12 terminals plus the pre-warmed Web surface (226.8 MiB) stay well under Electron's 475.3 MiB for the same scene (round 1, gate 5).

**Focus restore:** pass.

- **`ref.focus()` fails.** nsh's `ref.focus()` on a `<WebView>` does not make the `WKWebView` first responder: the page reports `document.hasFocus() === false`, and typed keys go to the hidden terminal.
- **Fix:**
  - The new nshm call `Sigo.focusWeb()` finds the key window's `WKWebView` and calls `makeFirstResponder`; the log shows `makeFirstResponder=true` on every switch.
  - The page then reports `hasFocus: true` (`evidence/round2/g4switch/focus.log`).
  - `⌘1` hands first responder back to the pane input view.
- **Typing check:** in the TipTap harness (real `createCollabExtensions()` schema), HID `zq` typed after `⌘1` -> `⌘2` lands in the editor at the caret: selection 33 -> 35, and still 35 after the next re-entry (`evidence/round2/g4try/focus3.log`). In the `apps/web` run, the terminal screenshot after typing shows no `zq` (`g4switch/focus-terminal-after-typing.png`).
- **Caveat:** WebKit puts a `contenteditable` caret back at the start when the view becomes first responder again. The selection keeper (saving the DOM range on `selectionchange`, restoring it on window `focus`) is needed. Without it the caret jumped to position 1.

**Shared sign-in:** UNVERIFIED, as in round 1. The PoC's session hand-off works against the loopback stub (`{"kind":"session","authed":200,"anon":401}`), but not against the real Sigo API.

**No loopback:** not possible; see the next section. ADR-0086 section 5 specifies exactly this ("a Rust `url_scheme` serves the bundled `apps/web` build at `sigo-app://web/`"), so this is a blocking ADR conflict, not just a gate item.

## Gate 3 regression check (brief)

`evidence/round2/ime/`.

- **Preedit:** with WeType pinyin in the new `sigo.pane` surface, the preedit `ni'hao` is drawn underlined at the cursor in the terminal font, and the candidate window opens directly under the cursor (`zsh-preedit-screen.png`).
- **Commit not re-verified:**
  - The commit check was interrupted twice: switching the input method right after commit made the raw `nihao` appear, and later another app took the foreground.
  - The `NSTextInputClient` view (`input.rs`) is the round-1 code, unchanged apart from being re-parented, so round 1's single-commit PASS should carry over. It is not re-proven here.

## Gate 4 detail: loading apps/web without a loopback server: not possible in nsh v0.10.0

Every mechanism nsh v0.10.0 offers was tried against the real `apps/web/dist`. Evidence: `evidence/round2/web/*.log`, from `scripts/g4-noloopback.sh`.

| Attempt | `nsh.json` capabilities | Result |
|---|---|---|
| `src="file://.../index.html"` | present (as committed) | Refused before load: "the web page file:///... is not granted: it names no host a grant could add". `WebOrigin::parse` / `allows_webview` accept only http(s). |
| `html` + `baseUrl="sigo-app://app/"` + `url_scheme("sigo-app")` | present | Refused: "the base URL sigo-app://app/ is not granted: add `app` to capabilities.webview.hosts". |
| Same, with `app` added to `webview.hosts` | present + `app` | Still refused with the same message. The hint is wrong: a grant only matches http(s) origins. |
| `src="sigo-app://app/index.html"` + `url_scheme` | present | Refused the same way. |
| `file://` with capabilities removed (unrestricted) | none | Page loads (DOMContentLoaded 81 ms) but stays blank. Every `<script type="module">` fails with an opaque error because the origin is `null`, and there is no first contentful paint. Removing capabilities is not acceptable for the product anyway. |
| custom scheme with capabilities removed | none | Refused by the macOS navigation policy (`decidePolicyForNavigationAction` -> `navigation_allowed`): "web view navigation to sigo-app://app/... is not granted". Only http(s) and a `file://` folder the app itself loaded are allowed as main frames. |
| Local nsh patch: treat a web view's own URL schemes as allowed in `navigation_allowed` (`web/nsh-local-own-scheme-patch.diff`, reverted afterwards) | none | Still refused, because the platform view had `url_schemes = 0`. nsh warns "a web view's URL schemes are read when it is made; render a new element to change it": when a Rust `#[component]` that sets `.url_scheme(..)` is mounted from TSX, the `UrlSchemes` prop arrives after the native web view was created. |

Also: the TSX `<WebView>` has no `urlSchemes` prop, so the only way to attach a scheme handler is a Rust component, which hits the ordering bug above.

**Upstream nsh changes needed** for a no-loopback Web surface (all five are needed):

1. **TSX handler binding.** Expose a URL scheme handler binding on the TSX `<WebView>` (for example `urlSchemes={{ "sigo-app": handlerId }}` bound to a Rust-registered handler), or let an nshm module register a named scheme handler that `<WebView urlScheme="sigo-app">` refers to.
2. **Prop ordering.** Apply `UrlSchemes` before the platform `WKWebView` is created (set it in the create-time configuration) for every mount path, including Rust components mounted from TSX. The spare web view (`SpareWeb`) must not be reused when schemes are present; it already is not.
3. **Grant own schemes.** A web view's own registered schemes count as granted origins for:
   - `src`, `baseUrl`, and the `html` base URL in core `check_prop` / `allows_webview_with`;
   - top-level navigation in each platform's `navigation_allowed`, next to the existing `file://` folder rule.
4. **Error message.** Fix the misleading "add `app` to capabilities.webview.hosts" message for non-http(s) URLs.
5. **Origin semantics.** Document and test the semantics for a custom scheme:
   - `isSecureContext` / WebCrypto;
   - `fetch` from the page to its own scheme;
   - CORS against the Sigo API origin;
   - cookie and storage partitioning.

   Shared sign-in depends on these. They are UNVERIFIED here because no page could load over the scheme.

Until those land, the Web surface needs the loopback server (as in round 1) or an http(s) origin.

## ADR-0086 amendments

1. **Section 4, terminal rendering.** Replace "One `nsh-gpu` view per pane runs `sigo-terminal-renderer` on NSH's render thread" with the following:

   > Each pane is a Sigo-owned NSH native component (`sigo.pane`) whose `NSView` is backed by its own `CAMetalLayer`. A dedicated render thread per pane, at the `USER_INTERACTIVE` QoS class, renders on PTY wake and presents directly to that layer, paced to at most one present per display period. Neither the main thread nor NSH's display link is on the frame path.

   - Add the round-2 numbers as the reason: p50 15.1 ms vs Ghostty 29.7 ms at 120 Hz, and 12.0 vs 43.1 ms at 60 Hz.
   - The present mode (Immediate vs Fifo) is a product decision and needs a tearing check. Both beat Ghostty at 120 Hz.
2. **Section 2 layers table ("the `nsh-gpu` adapter") and the section 3 unsafe quarantine.** `sigo-native` owns the `CAMetalLayer` pane view and the raw-layer wgpu surface (an `unsafe` `create_surface_unsafe` call). Add the pane surface module to the list of modules allowed to use `unsafe`.
3. **Section 4, new throughput requirement.** For 12 or more panes:
   - Glyph rasterisation must not run inline in the frame. Use pre-rasterisation and an async glyph cache.
   - Command submission goes through one submitter per window, not 12 threads on one `wgpu::Queue`.

   Gate 2 stays as written and must be re-run on a quiet machine after this lands.
4. **Section 5 (Web surfaces), pre-warm and focus.** Write these rules into the ADR:
   - One Web surface is mounted hidden at launch.
   - Switching to it only toggles visibility.
   - First-responder hand-off is explicit, in both directions: `makeFirstResponder` on the `WKWebView` through `sigo-native`, because `ref.focus()` is not enough.
   - The page runs a selection keeper so a `contenteditable` caret survives re-focus.

   Budget for the pre-warm: about 117 MiB idle.
5. **Section 5 (Web surfaces), "Source".** The `sigo-app://web/` url_scheme source does not work in nsh v0.10.0. Either:
   - **(a)** make the five upstream nsh changes listed under gate 4 a precondition of the cutover, with Sigo contributing them to `longbridge/nsh`; or
   - **(b)** keep a minimal loopback asset server, bound to 127.0.0.1 with a per-launch token, as the Web surface origin.

   (a) is the cleaner end state; (b) unblocks the cutover. Shared sign-in must be re-verified against the real API on whichever origin is chosen.
6. **Pin NSH:** require nsh >= 0.10.0. Round 2 relies on the v0.10 `NativeComponent` API, the Rust `WebView::url_scheme`, and `capabilities.webview`.
7. **PoC gates, measurement rule.** Record the 1-min load average with every number, and treat results under load > 4 as NOISY. A gate that cannot be measured on a quiet machine stays UNVERIFIED. Reserve a quiet window, with no other agent test runs, for gates 1 and 2 before accepting the ADR.

## Go / no-go

**NO-GO today; conditional GO once two items close.**

- **Gate 1:** solved by the round-2 architecture, with a large margin.
- **Gate 2:** fails only for 12-pane CJK floods. It needs the glyph cache and submitter changes in amendment 3, then a quiet re-run.
- **Gate 4:** speed and focus are fixed. It needs either upstream nsh custom-scheme support or an ADR decision to keep a loopback asset server (amendment 5), plus a shared sign-in check against the real API.

ADR-0086 should stay `proposed` until both items close.

## How to reproduce

- **Build:** `cd prototypes/nsh-poc/app && nsh package --target macos`, using the nsh v0.10.0 CLI. The app lands in `app/.nsh/out/Sigo NSH PoC.app`.
- **Gate 1:** `scripts/g1.sh evidence/round2/g1 <ghostty|nsh> <120|60>`; `PRESENT=fifo` selects vsync for nsh.
- **Gate 2:**
  - Matrix: `scripts/gate2-matrix.sh evidence/round2/gate2-run1`.
  - Single scenario: `scripts/gate2.sh <4|12> <cjk|seq|htop|mixed|idle> <outdir>`.
  - Summary: `scripts/gate2-summary.py <outdir>`.
- **Gate 4:**
  - Switch time: `scripts/g4-switch.sh <outdir> <tag> [N]`; `TYPE_CHECK=1` adds the typing check.
  - Memory: `scripts/g4-memory.sh <outdir> <noweb|prewarm>`.
  - No-loopback attempts: `scripts/g4-noloopback.sh <outdir> <tag> <file|scheme-html|scheme-src> <webdir>`.
- **Remaining runs:** `scripts/round2-quiet-queue.sh` runs every remaining load-sensitive measurement in order, each gated on a quiet machine.
