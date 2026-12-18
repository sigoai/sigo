---
status: accepted (Desktop presentation pipeline and in-pass GPU chrome superseded by ADR-0087)
---

# Viewport-Pooled Zero-Frame Presentation and Autonomous Terminal Runtime

> The Desktop presentation pipeline, in-pass Rust/WebGPU pane chrome, `ActiveRendererPool` wasm pool, and `SharedArrayBuffer` execution model below are superseded by [ADR-0087](./0087-native-desktop-workbench-on-nsh.md): Desktop renders terminals onto native per-pane `CAMetalLayer` surfaces via `sigo-vt` and `sigo-terminal-renderer`, renders pane chrome in native TSX, and Web retires the workbench.

Date: 2026-12-09. Decided by the owner.

This ADR revises the client and Companion execution model of [ADR-0028](./0028-local-terminal-presentation.md) and the steady-state `In progress` animation rule in [Design Decision 0008](../design/decisions/0008-agent-status-colors.md) and [Design Decision 0062](../design/decisions/0062-inbox-agent-icon-and-trailing-status.md). ADR-0028's single binary record protocol, cross-origin isolation, Kitty graphics semantics, and strict zero-intermediate-frame switch invariant remain in force.

## Context

Under ADR-0028, switching across Spaces, Tabs, and Inbox achieved zero intermediate frames at 36 terminals, but production workloads with 80-94 live terminals exposed linear $O(N)$ resource amplification (~1.0-1.27 GB physical footprint and 22%-36% steady visible CPU compared to ~320 MB and 14%-17% in native `herdr-app`):

- Coupling local terminal mounts and single-canvas title bar snapshots to live React components forced every Space and Tab (~80-94 `<TerminalObserver>` trees, ~19,000 DOM nodes, and 800 lines of `getComputedStyle` DOM crawling) to stay mounted in the document.
- Every mounted pane instantiated a dedicated main-thread Rust `WebRenderer` and WebGPU vertex buffers at `herdr-core`'s unheld `200x120` grid before pre-sizing, permanently growing Wasm linear memory by ~200 MB (which never shrinks) and spiking GPU footprint to ~461 MB, while continuing to run `rustybuzz` shaping and WebGPU uploads on background output.
- Each terminal kept three full-grid buffers (one `256x152` `SharedArrayBuffer` that never shrank after pre-sizing plus two main-thread `ScreenReader` copies) and two active `Atomics.waitAsync` loops whose background wakeups and 5-second timeouts scheduled main-thread frames and style recalculations.
- Infinite 60-120 Hz CSS `sigo-status-ping` ripples prevented the browser compositor and GPU process from sleeping even when all terminals were silent, while Companion held duplicate `observe` and `active` `herdr-core` `terminal.attach` channels per pre-sized terminal (~164 channels for 82 terminals) and loaded all Bot/SQLite subsystems eagerly on desktop startup.

## Decision

### 1. Three-layer client separation (single pipeline across Web and Desktop)

- **Elastic parser workers ($O(N)$ lightweight VT state)**: All active terminals placed in the layout on a local Environment stay mounted in 1-2 elastic parser workers running Wasm `libghostty-vt` (`10,000` lines / `10 MB` for visible and 8 most recently visited terminals; `2,000` lines / `2 MB` for background terminals). Relayed Environments share the exact same runtime and layer `RemoteMountPolicy` on top. Web and Desktop keep one unified presentation pipeline.
- **React-free `WorkbenchTerminalRuntime`**: Terminal mount lifecycles, `Presize` scheduling, input queuing, and screen `SharedArrayBuffer` handles move out of React components into an autonomous domain runtime driven directly by layout topology.
- **Thin $O(1)$ React shell**: React and the DOM mount only the active Workbench scene (the visible Tab's 1-6 Pane interaction frames plus an optional Peek). On Space or Tab switch, the WebGPU stage draws the complete new scene synchronously in the input handler while React commits the active Tab's thin focus and accessibility shell in the same frame (`flushSync`), bounding DOM size at ~1,500 nodes regardless of total terminal count.

### 2. In-pass Rust/WebGPU pane chrome and divider rendering

- Delete DOM style-crawling and Canvas 2D `copyExternalImageToTexture` title bar bitmap uploads.
- Inject semantic color and typography tokens from `@sigo/design-tokens` into `@sigo/terminal-renderer` on theme or font change, and render pane card headers, borders, agent/status glyphs, and divider accent lines natively inside the same Rust/WebGPU render pass as terminal cells using the shared rounded-rect shaders and `rustybuzz`/`swash` glyph atlas.

### 3. `ActiveRendererPool` for bounded Wasm and GPU memory

- Maintain a fixed LRU pool of **12** `WebRenderer` slots and associated WebGPU instance buffers (temporarily expanding to $K$ only while a single visible Tab simultaneously displays $K > 12$ panes, releasing excess GPU buffers upon leaving that Tab).
- Unplaced background panes hold zero `WebRenderer` instances, zero WebGPU buffers, and zero `watchScreen` listeners. Switching Tabs binds pooled slots to the target panes' ready `SharedArrayBuffer`s and runs synchronous dirty/initial shaping and surface submission in the same call stack (< 2 ms, preserving zero intermediate frames) while capping renderer Wasm linear memory below ~25 MB.

### 4. Zero-copy elastic screen `SharedArrayBuffer`

- Remove per-pane `ScreenReader` full-grid `Uint32Array` mirror buffers from both `ScreenModel` and `TerminalRenderer`. The renderer reads dirty rows under the seqlock into a single shared staging slice during preparation, and foreground selection, link hit-testing, search, and accessibility read rows directly from the active pane's SAB on demand.
- Initialize each terminal's SAB using the layout engine's predicted target `cols x rows` rather than `200x120`, and reallocate a compact SAB whenever `Presize` or layout resizing reduces active grid area below **50%** of current SAB capacity.

### 5. Pure main-thread input encoding and elastic parser worker count

- Replace the dedicated main-thread `ghostty-vt.wasm` key/mouse encoder instance with a stateless table-driven TypeScript encoder reading mode and Kitty keyboard flags directly from the SAB header.
- Start with **1** parser worker by default and scale to **2** workers only when mounted terminals exceed 32 or sustained high-throughput streams are active, reducing per-worker V8 isolate and non-shrinking Wasm heap fragmentation.

### 6. Demand-driven frame scheduling and dual-gear output clock

- **Zero background wakeups**: Non-visible panes disarm all main-thread `Atomics.waitAsync` watchers and never mutate hidden scroll DOM styles. When a visible watcher's fallback timeout fires without a frame counter advance, it silently re-arms without scheduling `requestAnimationFrame`.
- **Dual-gear visible output clock**: Output arriving within **200 ms** of user input on that pane (or the first packet after quiet) submits immediately with zero coalescing delay; sustained streaming output coalesces onto a shared **16 ms** (60 FPS) tick for a single active stream and steps down to **32 ms** (30 FPS) under multi-pane concurrent output or > 256 KB/s flood throughput.

### 7. Steady-state 0 FPS status animation and minute-aligned relative clock

- `In progress` shows as a braille spinner in pane headers and the open Inbox sidebar (revised 2026-12-11; previously a 3-pulse ripple in pane headers and a looping ripple in the Inbox). It keeps moving while the page is visible, including while the window is unfocused, so a glance always sees motion: one shared JS clock advances every spinner to the same frame 3 times per second with no CSS animation, and it stops while the page is hidden, no spinner is mounted, or Reduce Motion is on (which keeps the solid dot). The canvas title bar leaves the In progress glyph box empty and the DOM spinner sits above it, so a tick restyles a few SVG dots and never presents the terminal canvas. Measured on macOS Electron with 8 spinners: ~2.5% app CPU and WindowServer near static, versus ~12.6% app CPU and ~+27 points of WindowServer for a looping ripple; staggered per-spinner timing nearly doubles WindowServer cost. With terminals quiet and nothing `In progress`, the browser compositor and GPU process can rest at 0 FPS; with an agent `In progress`, the page wakes only for the 3 spinner ticks per second.
- Align the shared relative-time clock store to 60-second minute boundaries via dynamic `setTimeout`, activating 1-second ticks only while a sub-minute countdown control is mounted.

### 8. Single underlying `herdr-core` stream per terminal and lazy Companion subsystems

- Within `@sigo/hc-rpc` and `@sigo/terminals`, multiplex local observation and `presize`/`take` control onto a **single** underlying `herdr-core` `terminal.attach` channel per terminal: run `observe: true` when unleased, cut over cleanly to a single `observe: false` channel before closing the prior observer when acquiring a `presize` or `take` lease (preventing `200x120` fallback), and fan screen bytes out to all observers from that single channel--eliminating duplicate core byte streams and 32 ms discard-credit timers without requiring a `herdr-core` protocol change.
- Boot Desktop's hosted `NodeService` Companion with only `Environment`, `Terminals`, and `Access` initialized upfront; lazy-load `Bots`, `Pi-Brain`, `Skills` disk sync, CLI agent detection, and the Live Preview HTTP server on first use.

## Considered Options

- **Keep ADR-0028's $O(N)$ mounted React trees and per-pane `WebRenderer` instances**: Preserves zero intermediate frames at small terminal counts, but scales at ~8.4 MiB/pane with permanent 200x120 Wasm high-water marks and continuous background preparation CPU.
- **Evict background local VTs and replay history from `herdr-core` on Tab switch**: Cuts memory, but introduces asynchronous IPC + parse waits on local Tab switches, violating the zero-intermediate-frame invariant.
- **Rewrite Sigo Desktop as a standalone native GPUI app**: Matches `herdr-app` memory on macOS desktop, but forks the product into two UI codebases across Spaces, Inbox, Chat view, Files, Workspaces, Tasks, Documents, Designs, and Bots while leaving Web users unimproved.
- **Embed a macOS native Metal `NSView` inside Electron**: Previously prototyped and rejected in [ADR-0019](./0019-macos-native-canvas-prototype.md) after measuring slower 120 Hz key-to-pixel latency than single-canvas WebGPU and severe overlay/focus/accessibility trade-offs.

## Consequences

- Switching Spaces, Tabs, and Inbox retains strict zero intermediate frames (< 2 ms synchronous switch work on the main thread) while changing main-thread renderer Wasm memory, GPU vertex buffers, and DOM node count from $O(N)$ to $O(1)$ in the number of visible panes.
- Marginal memory per background local terminal drops from ~8.4 MiB to ~2.1 MiB (bounded by the 2 MB background VT scrollback tier and ~105 KB compact SAB), cutting an 80-94 pane desktop footprint roughly in half.
- With no agent `In progress`, quiet visible workbench CPU drops below ~1% (0 FPS compositor sleep); each visible `In progress` agent adds only the shared 3 FPS spinner ticks (~2.5% app CPU in total, not per spinner). Background-tab terminal output storms trigger zero main-thread `requestAnimationFrame` or terminal GPU submissions.
