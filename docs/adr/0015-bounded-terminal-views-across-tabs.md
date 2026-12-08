---
status: superseded by ADR-0028
---

# Reusing Bounded Terminal Views Across Workbench Tab Switches

[ADR-0025](./0025-unified-workbench-scene-handoff.md) extended scene handoff to all workbench navigation entries on Desktop and Web and unified cold-switch presentation rules. Both this ADR and that scene-handoff gate were later superseded by [ADR-0028](./0028-local-terminal-presentation.md).

Previously, switching tabs in Sigo unmounted all panes and destroyed both the observe stream and Ghostty view. To eliminate that teardown cost, Web and Desktop separated pane visibility from terminal-view lifecycle, reusing recently used views across tabs and projects within the same computer and core. Views connected lazily on first open, entered and exited a bounded retention pool as whole tabs when hidden, and reappeared together when switched back.

## Switching and recovery

- Visible panes render normally. Recently hidden panes retain their Ghostty state and stream within budget, continuing to process output and resize events in order while immediately pausing canvas paints, cursor blink, resize observers, and input listeners. On return, current appearance and effective dimensions are applied before painting a fresh frame and restoring scroll position and selection. Under rapid switching, the last selection wins.
- Pane view keys combine environment, core, tab, pane, and terminal reference; the same terminal shown in multiple panes keeps independent scroll and selection. Presence tracks visible observe streams deduplicated by device identity.
- When hidden retention times out or exceeds budget, the whole tab's background streams and Ghostty state are reclaimed, keeping an in-memory last-frame preview if budget permits. On return, the preview and restoring state appear immediately while a fresh view receives replay from core and swaps atomically once ready (blocking input without queuing keys during recovery, or falling back to a loading placeholder if no preview exists). Scroll position is restored best-effort; selection continuity is guaranteed only when reusing a live instance.
- Atomic cold-recovery replacement required a verifiable end-of-replay boundary—later satisfied automatically once Terminal Host snapshots became the boundary (Desktop from SIGO-183, browsers and relayed workbenches from SIGO-189).
- Closing a pane or tab, replacing a terminal, leaving a computer/core, or losing access clears all associated resources and previews. Backgrounding the page pauses background work and clears hidden retention. Previews live only in process memory.

## Workbench over Terminal Host (revised in SIGO-183 and SIGO-189)

When VT state moved into Terminal Host pushing screen diffs ([ADR-0017](./0017-terminal-host-owns-terminal-state.md))—via `MessagePort` on Desktop (SIGO-183) and remote Host channels through Companion for browsers and relayed workbenches (SIGO-189)—retention shifted from stream buffering to subscription pause/resume with unchanged semantics:

- **Warm switch**: hidden panes pause their subscription (Host stops pushing frames; renderer receives zero bytes on the main thread) while retaining mirror, canvas, and active channel. Resuming pushes a history reset plus full-screen snapshot on the next display frame without opening a new core connection or resizing the PTY.
- **Cold recovery**: evicted tabs open a new subscription whose initial batch is a full-screen snapshot and history, acting as a verifiable boundary without needing last-frame previews.
- **Budgets**: initial defaults were 12 background panes / 30 s locally and 8 background panes / 10 s over relay (zero relay traffic while paused). Only mobile still received raw core byte streams outside this ADR.

## First-frame preparation for local tabs and Projects

After the foreground terminal received its first render ack, the local workbench saved the current screen when idle and incrementally prepared unvisited tabs in the current Project plus entry tabs of other Projects on the same core (capped at 4 s per target, pausing admission during foreground input). Once a tab passed Host snapshot, render ack, and pixel checks, its Host subscriptions paused and canvases were released, keeping a frozen frame only when the grid matched the target pane without taking control or resizing PTYs.

A frozen-frame hit committed selection and panes on one frame, re-aligning layout pixels and DPR before resuming live subscriptions and releasing input. On grid mismatch, incomplete prep, geometry change, or eviction, the old scene stayed visible until the target took control and matched.

Default local hidden retention grew to 24 panes / 256 MiB, with temporary preparation canvases bounded by a 48-pane / 512 MiB window total, cleared on window backgrounding or core disconnect.

## Presence and input

Presence, auto-read, and notification suppression follow visible viewing only. Hiding a tab revokes write permission on its stream and clears uncommitted input and IME composition while temporarily keeping an established active core attach open (because `hc` 0.1.22 reset PTY size when the active attach closed), releasing it when another viewer took control or on eviction. Server-side visibility sequence numbers and input generations prevented stale writes from interfering after switching back. Switching back initially waited for deliberate input before taking control, later revised by [ADR-0016](./0016-size-follows-attention.md) so returning to a tab counts as gaining attention.

Local workbenches multiplexed multiple terminal streams over a single HTTP response to stay within Chromium's per-origin HTTP/1.1 connection limit.

## Resource budgets and verification

- Per-window shared LRU budget prioritizing visible tabs: initially 12 panes / 30 s / 128 MiB locally and 8 panes / 10 s / 96 MiB over relay, accounting by whole tab and evicting noisy background panes exceeding output limits.
- Measured in production builds on 60 Hz hardware: 1–2 frames for 4-pane warm tab switches (click-to-ready p95 ≤ 50 ms), zero new core attaches, zero hidden paints, and zero PTY resizes.
- Verified across Chromium, WebKit, and Electron covering intra-project, cross-project, multi-pane, 30-tab churn, noisy background output, high relay latency, disconnects, multi-device preemption, notifications, probe bytes/sizes, and CJK IME cancellation on switch.

## References

- [Herdr keeping per-tab terminal connections while painting only visible panes](https://github.com/herdrdev/herdr-app/blob/4c14b47be28c917022991184ea4cfdb70646aaa7/src/window.rs#L1579-L1598)
- [Orca hidden terminal view retention limits](https://github.com/stablyai/orca/blob/aa7691f73aa8a758b11a862f4bfc41e8213ff783/src/renderer/src/components/terminal-pane/parking/retention/terminal-hidden-view-parking.ts#L9-L15)
- [Sigo terminal view performance baseline](../research/terminal-view-performance.md)
- [Chromium per-origin socket pool configuration](https://chromium.googlesource.com/chromium/chromium/+/master/net/socket/client_socket_pool_manager.cc)
