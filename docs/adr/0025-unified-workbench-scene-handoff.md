---
status: accepted ("Click and presentation" and the scene-commit gate superseded by ADR-0028)
---

# Unified Workbench Scene Handoff for Desktop and Web

> The "Click and presentation" section and scene-commit gate below were superseded and removed by [ADR-0028](./0028-local-terminal-presentation.md).

While intra-core Tab and Project switches already kept the old frame until the next view was ready, cross-computer Inbox and Projects navigation tore down the old screen early and Inbox waited on in-flight layout refreshes. This ADR unified workbench scene handoff across Desktop and Web for local cores, machine targets, and relayed environments—covering Inbox, Tabs, Projects, Command Palette, navigation shortcuts, and browser Back/Forward (mobile native handled separately).

## Click and presentation

- **Immediate selection feedback**: reflect the clicked target on the next committable display frame; commit immediately if ready, or show an "Opening…" indicator on the trigger/status slot while keeping the full previous scene intact in the main area.
- **Use already-synced layout**: Inbox resolves targets from the current trusted layout projection (preferring current tab → current Project → layout order) even while a background poll is in flight, falling back to async resolution only on initial load and re-validating if a layout update lands before commit. If no pane exists, open the standalone terminal route through the same handoff.
- **Atomic full commit**: commit selection, title, layout, and all live panes on one display frame once every renderable pane reports ready with images, matching grid, and current geometry (explicitly errored panes commit with their terminal error state). Route state expresses target intent without unmounting the currently displayed scene.
- **Last intent wins**: a newer selection or history navigation cancels in-flight preparation; stale layouts, frames, or takeover acks never commit. On failure, keep the previous scene, report the reason with retry, and restore the URL without pushing extra history. Access revocation clears affected screens and caches immediately.

## Screen, focus, and input

The workbench window owns visual and focus handoff while layouts, terminal state, and Access remain at their respective sources. Background warming uses `observe` only (never resizing PTYs or marking read). Starting a handoff pauses input on the old scene and clears unsent keys and IME composition; if the target grid mismatches, it resizes per [ADR-0016](./0016-size-follows-attention.md) while holding the old scene until the target renders cleanly, then hands off focus and input ownership (restoring the old scene on cancel/failure).

## Warming and resources

Reuse live watch state and complete frames, prioritizing adjacent tabs in the current Project, recently visited scenes, and focused/hovered targets without blocking foreground echo or painting. A per-window LRU budget caps real bytes, background subscriptions, and relay bandwidth. Inspired by [Herdr terminal view management](https://github.com/herdrdev/herdr-app/blob/256acfa1f618e4833be95bef020afd964c1b428d/src/window.rs#L1720-L1787) and [Herdr hidden-view repaint gating](https://github.com/herdrdev/herdr-app/blob/256acfa1f618e4833be95bef020afd964c1b428d/src/terminal.rs#L643-L662), adapted for multi-device PTY ownership and cold remote latency.

## Acceptance criteria

- Benchmarked on the same machine against Herdr in production builds: measure input-to-feedback, input-to-complete-scene, and first-key-to-PTY across entries and transports, targeting ≤2 refresh cycles p95 at 60 Hz for feedback and warm scenes.
- Verified with real isolated cores and compositor frame capture across first/return switches, multi-pane layouts, window resizes, remote latency, disconnects, revocations, and rapid clicks: zero blank flashes, zero mixed old/new frames, zero cross-pane key leaks, and zero background PTY resizes.

Supersedes the intra-core-only scope and warming bounds of [ADR-0015](./0015-bounded-terminal-views-across-tabs.md). The scene-handoff implementation itself was later superseded and removed by [ADR-0028](./0028-local-terminal-presentation.md).
