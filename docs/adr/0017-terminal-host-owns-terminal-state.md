---
status: superseded by ADR-0028
---

# Terminal Host Owns Terminal State; Clients Subscribe to Screen Diffs

> Superseded in full by [ADR-0028](./0028-local-terminal-presentation.md), which removes Terminal Host and runs wasm `libghostty-vt` locally in client parser workers.

Previously, `herdr-core` maintained terminal state in native `libghostty-vt`, yet Sigo base64-encoded its raw byte output inside two layers of JSON, proxied it through the Electron main process, and re-parsed it with wasm on the renderer main thread alongside painting, React, and IME (SIGO-175). This ADR introduced a **Terminal Host**—a Rust napi-rs module linking the same pinned Ghostty `libghostty-vt` commit as `herdr-core`—to hold VT state per terminal and emit dirty-row screen diffs while clients kept only a screen mirror and renderer. It superseded "Web uses WASM" in [ADR-0004](./0004-terminal-experience.md) while keeping [ADR-0004](./0004-terminal-experience.md), [ADR-0015](./0015-bounded-terminal-views-across-tabs.md), and [ADR-0016](./0016-size-follows-attention.md) semantics intact.

## Decision

- **Build**: `packages/terminal-host` as a Cargo workspace. `crates/ghostty-vt` compiled `libghostty-vt` with Zig 0.16 from `ghostty.json` (`-Demit-lib-vt -Doptimize=ReleaseFast -Dcpu=baseline`, matching `herdr-core`) plus one read-only search extension (SIGO-239) performing case-sensitivity checks before Ghostty constructs cell selections, verified by SHA-256 and versioned symbols; `crates/host` built the `.node` addon via napi-rs.
- **Desktop process**: ran in its own Electron utility process (`Sigo Terminal Host`), separate from the hosted Companion so native crashes would not take down Companion and dev mode still had Host.
- **Port handoff**: each page load requested a `MessagePortMain` pair from the main process (one end to Host, one end via `webContents.postMessage` + preload `window.postMessage`), keeping terminal data out of the main process thereafter. The first message was a versioned handshake reporting Ghostty/Host info or unavailability.
- **Wire format**: structured-clone control messages validated by `@sigo/terminal-host/contract` plus binary `ArrayBuffer` frames (no JSON/base64). Port protocol evolved from v0 (handshake) → v1 (SIGO-179 diffs) → v2 (SIGO-229 `takeId` correlation, returning `426` on mismatch).
- **Prebuilds out of git**: platform binaries (macOS arm64/x64, Linux x64, Windows x64) built by `terminal-host-prebuilds` and published to GitHub Releases, verified against `prebuilds.json` SHA-256 into gitignored `prebuilds/`.

## Port protocol v1 and diff frame format (SIGO-179)

- **Messages**: renderer sent `subscribe` / `unsubscribe`; Host returned `frame` (`ArrayBuffer`) and terminal `end` (`unavailable` / `closed` / `lost` / `cancelled`). Closing the port cancelled all subscriptions.
- **Core side**: one core connection per subscription (`observe + resize_notifications`), feeding `RESIZE` and `DATA` into native VT, returning credit immediately, dropping VT query replies, and coalescing frames around 120 Hz (≥8 ms interval).
- **Diff frame v1** (little-endian, `crates/host/src/frame.rs` / `src/frame.ts`):
  - **Header (8 B)**: `u8 version = 1`, `u8 kind` (1 snapshot, 2 delta, 3 resize), `u16 cols`, `u16 rows`, `u16 resumeGen`.
  - **Resize frame**: header only, immediately followed by a full snapshot.
  - **Snapshot / delta**: `u8 flags` (bit0 title), `u16 cursorCol`, `u16 cursorRow`, `u8 cursor` (visible + shape), `u32 modes` (DEC private modes 1, 66, 2004, 9, 1000, 1002, 1003, 1005, 1006, 1015, 1004, 25, 1016; bit 13 alt-screen; bits 14–21 kitty keyboard flags; bit 22 kitty-known), optional UTF-8 title, `u16 rowCount`, then per-row styled runs and grapheme clusters summing to `cols`.
  - **Colors**: `u8 tag` (0 default, 1 palette + index, 2 truecolor RGB), resolved against the renderer's own theme so switching themes never rebuilt Host state.
  - **Resume generation**: Host v2 `resume` accepted strictly increasing `resumeId` (`1..65535`) echoed in screen frame headers so resumed clients confirmed active-screen modes only from a matching full snapshot.

## v1 extensions: scrollback history, synchronized output, pacing, and pause (SIGO-181)

Added backward-compatibly to v1: `subscribe` added `paced` and `history`, plus `ready`, `pause`, `resume`, and `history(first, count ≤ 256)` requests.

- **Pacing**: paced subscriptions emitted at most one batch per `ready`. Paused subscriptions kept updating VT without emitting frames, resuming with a history reset + full snapshot.
- **Resize settling**: after `RESIZE`, Host waited for 16 ms of output quiet (capped at 200 ms) so core's CAN-prefixed replay and the app's redraw merged; if a non-empty screen cleared completely within 200 ms of resize, Host held the previous frame briefly to avoid clear-then-redraw flicker.
- **DEC 2026 synchronized output**: held frames during sync output (capturing the pre-hold render state in `RENDER_HOLD`) and forced release after 1 s.
- **History frames (kind 4)**: monotonic per-line sequence numbers `[oldest, end)` supporting append (≤256 lines), on-demand page responses, and resets (on subscribe, resume, snapshot, or resize). Host retained ~10,000 lines using a tracked grid ref and secondary `render_state`; renderers LRU-cached 5,000 lines and paged in 256-line chunks.

## Input and takeover over the port (SIGO-180 & SIGO-229)

- **Requests (v2)**: `take(cols, rows, takeId)`, `input(seq, data)`, `resize`, `focus`, `release`; **events**: `control(takeId, state, automaticInput?)`, `written(seq, at)`, `unsent(seq)`.
- **Single core connection**: `take` sent an active `terminal.attach` on channel 0 of the same core connection, queuing early input/resize/focus until the active channel opened while the renderer simultaneously sent delegated takeover (`/api/terminal/control` with `delegated: true`) to Companion. On `409` rejection, local Host released its active channel and reported honestly that the first key was already written, whereas remote Host held writes until lease confirmation so rejected keys reported unsent.
- **Delivery guarantees (SIGO-229)**: switching away cleared pending renderer queues and preedit; Host serialized `release` and attach replies under one lock so inputs written before socket close flushed in order while unknown-outcome inputs were never auto-replayed.

## Desktop Host-only path (SIGO-183)

- Desktop local workbenches subscribed solely via Host with no fallback to main-process byte forwarding (`apps/desktop/src/workbench-protocol.ts` returned `404` for `/api/terminal/input`, `/api/terminal/screen*`, and `/api/observe` without `output: false`).
- On utility-process crashes, the main process restarted Host with exponential backoff (250 ms → 8 s, stopping after 5 sub-30 s crashes) and issued fresh ports to open windows.

## Key, mouse, and guarded-paste encoding in Host (SIGO-186 & SIGO-233)

- Added semantic `key` and `mouse` port requests encoded against Host's live VT state (`ghostty_key_encoder_setopt_from_terminal` / `ghostty_mouse_encoder_setopt_from_terminal`, `MACOS_OPTION_AS_ALT = true`), plus `legacyEdit` (when `legacy-edit-ready` was advertised and kitty flags were zero) and `guarded-paste` (verifying `takeId` and parsed DEC 2004 at write time, reporting `unsent` on mismatch). IME commits, emoji, and dictation continued via `input`.

## Remote Host channel (SIGO-189 & SIGO-191)

- Companion embedded `@sigo/terminal-host/node` so local browsers and relayed Web used the same Host diff protocol over `POST /api/terminal/screen` (single deflate-raw stream with `Z_SYNC_FLUSH` and framed JSON/binary records) and `POST /api/terminal/screen/update` (chunked ≤2 KiB per segment, sent as encrypted follow-up requests over the existing relay tunnel using an HPKE-derived `Sigo relay v1 follow-up` key).
- `RemotePacer` bounded in-flight bytes using LEDBAT-style RTT adaptation (4 KiB–1 MiB budget, 16 ms min interval, `nudge` immediately after user input) inside a dedicated browser Worker (`screen-channel.worker.ts`).
- Relayed takeover moved inside the encrypted screen tunnel in [ADR-0026](./0026-relay-screen-takeover.md).

## Local predictive echo (SIGO-191)

Mosh-style speculative local echo on `HostInput` (`local-echo.ts`), enabled when smoothed `key → written` RTT exceeded 30 ms and disabled below 20 ms (off on ~1 ms local/loopback). Predicted single narrow characters without modifiers when the cursor was visible and not on the last column, rendering only after one tentative prediction per epoch was confirmed (preventing echo on password prompts or vim normal mode) and reverting on mismatch, timeout (`max(500 ms, 2×RTT)`), resize, or `unsent`.

## Selection gestures and scrollback search in Host (SIGO-192)

Added read-only `select` (wrapping libghostty-vt's multi-click, half-cell drag, rectangular, and `selection_format` logic) and `search` (libghostty-vt search across active screen + loaded history, ASCII case-insensitive by default or exact UTF-8 when `caseSensitive: true`, returning `total`, `matches`, and half-open `range` up to 1,000 newest matches, gated on `host.searchExtensionSha256` and `search-ready` v1) using history-sequence coordinates.

## Extras: OSC 8 links, kitty graphics, OSC 52 clipboard, and focus reporting (SIGO-193)

Opt-in via `extras: true`:

- **OSC 8**: hyperlink run sections appended to snapshot/delta/history frames (flags bit1/bit2), resolving `isOpenableUri` links before text-URL detection.
- **Kitty graphics**: placement frames (kind 5) and RGBA image frames (kind 6, downsampled if >3 MiB, 128 MiB/terminal store, direct transmission only), forwarding only `ESC _ G … ESC \` query replies via `AUTOMATIC_INPUT` and rendering via DOM canvases in `terminal-view/src/images.ts`. `cell{id, width, height}` reported device cell pixels to Host and core (`FACTS`) for `CSI 14/16 t`. _(2026-12-05, SIGO-353: Host and this chain were removed in SIGO-295; the reply and cell-pixel chain is rebuilt on the records channel, takeover-only, in [ADR-0028](./0028-local-terminal-presentation.md).)_
- **OSC 52**: clipboard write frames (kind 7, ≤1 MiB, dropped while paused, applied only when the pane's textarea is focused in the foreground); reads were strictly blocked.
- **Focus reporting**: forwarded `focus` to core (`CSI I` / `CSI O` under DEC 1004) only while holding control.

## Considered options

- **Run Host inside Companion's desktop utility process**: rejected to isolate native crashes and keep dev mode independent.
- **Commit prebuilt native binaries to git**: rejected to avoid multi-MB cross-platform binaries in git history and Git LFS overhead.
- **Depend directly on `herdr-core`'s `ghostty-vt` crate**: unpublished internal API; only build flags and Apache-2.0 FFI declarations were referenced.

## Consequences

- Required Zig 0.16 + Cargo for local native builds and Rust checks.
- Added an offline differ performance gate (`differ-perf.test.ts`, 2.5× baseline threshold) and simplified ADR-0015 cold recovery.
- Paired with the Rust + wgpu renderer ([ADR-0018](./0018-rust-wgpu-terminal-renderer.md)) while rejecting a macOS native canvas ([ADR-0019](./0019-macos-native-canvas-prototype.md)); final SIGO-175 outcomes are documented in [terminal-host-renderer-outcome.md](../research/terminal-host-renderer-outcome.md).
