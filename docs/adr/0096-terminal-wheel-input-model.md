---
status: accepted
---

# Terminal Wheel Input Model

Date: 2026-12-22. Decided by the agent on delegation from the owner under the brief "best possible user experience, no legacy constraints, no technical debt, large changes welcome, Rust community best practice". Amends the pacing rules of [ADR-0087](./0087-native-desktop-workbench-on-nsh.md) section 4 and applies **Take control** in [GLOSSARY.md](../../GLOSSARY.md) to pointer input.

## Context

Scrolling a Desktop terminal felt neither smooth nor attached to the fingers, noticeably worse than the Electron build, herdr-app and nex. Reading the native path showed four defects:

- With a program that enabled mouse tracking (Codex, vim, htop), every `scrollWheel:` event became one wheel report whatever its size, so speed followed the trackpad's event rate instead of finger travel, and inertia flooded the program.
- An event with no vertical delta (gesture start and end, inertia end, sideways swipes) was reported as wheel down, so upward scrolls jittered backward. Sideways motion was never filtered.
- Wheel, hover and drag reports went through typed input, so scrolling or hovering an Observing pane took control from another device and replayed the queued reports after the take, against **Take control**.
- Each event captured the screen under the VT lock and forced a full render, and scrolled frames were paced from the last present rather than the display, so an unfocused pane scrolled at 30 Hz and focused frames drifted against the display refresh.

## Decision

- **One wheel model (P2, P3).** `scrollWheel:` is parsed once into a `WheelInput` (pixel or line delta, gesture phase, modifiers). A pure `WheelContext::route` picks the owner: local scrollback, mouse reports, cursor keys, or nothing. A per-pane `WheelAccumulator` turns deltas into whole steps proportional to travel: a gesture starts from nothing, a reversal drops the opposite remainder, a gesture reported to a program locks to its dominant axis once the first whole step completes (local scrollback and cursor keys only move vertically and never lock, so a sideways first move cannot swallow the gesture), a discrete notch is at least three lines, and one event moves at most one screen. Zero deltas never produce a step.
- **Routing.** Holding or taking control and a program with mouse tracking: wheel reports (buttons 4/5, and 6/7 sideways). Holding control on the alternate screen with DEC 1007 alternate scroll on: cursor keys. Otherwise the primary screen scrolls local history and the alternate screen ignores the wheel. Shift and not holding control always stay local. DEC 1007 is now tracked by `sigo-vt` (default on, as in Ghostty) so programs can turn alternate scroll off.
- **Pointer input never takes control (P4 contract, P1).** `TerminalEvent::PointerInput` carries wheel, hover, drag and release reports: sent while Controlled, kept behind the press that started an in-flight take, dropped otherwise. A press remains intentional input and takes control.
- **No VT lock on the wheel path (P1).** Routing reads a context the pane republishes whenever modes or control change; input modes are cached from the latest capture instead of capturing again. Local scrollback moves are summed lock-free and applied once per rendered frame. Scrollback keeps its position in fractional rows, independent of cell metrics; typing and explicit navigation discard motion not yet applied.
- **Display-linked scroll frames (P1).** While a scroll gesture or its inertia runs, a `CADisplayLink` on the pane's surface view (macOS 14, our minimum) ticks the render thread every refresh at the screen's highest rate, focused or not. A frame that becomes due waits for the next tick, not one already past. The link pauses itself after 24 refreshes without a new frame, and a render thread that waits two refresh periods without a tick stops waiting for it. Output-driven frames keep the existing pacing.

## Considered Options

- **Patch the per-event report with a fixed multiplier**: rejected; speed would still follow event rate and inertia would still flood programs.
- **`CAMetalDisplayLink` driving all frames**: rejected for now; it hands out its own drawables, which the wgpu surface does not accept, and output pacing is not what felt wrong.
- **Mirror DEC 1007 in the Web WASM build too**: out of scope; Desktop appends the mode to the macOS adapter only, keeping the shared bit prefix. Superseded by SIGO-1273: the Web workbench (ADR-0098) needs the same routing, so the wasm build tracks it at the same bit.

## Consequences

`pane.scroll` automation takes `deltaX`, `deltaY`, `phase` and `precise`, and reports the motion (`scroll`, `report`, `cursorKeys`, `none`) and a fractional `subRow`. Rust integration tests in `sigo-terminal-client` prove report counts, the absence of reversed reports, Observing scroll without a take, and DEC 1007 routing.
