---
status: accepted (Bot home part superseded on 2026-12-25, see the revision)
---

# Unified Contextual Right Rail in DeskShell

Date: 2026-12-14. Decided by the agent on delegation from the owner under the brief "best user experience, no legacy constraints, zero technical debt, large changes are fine, best practice". Visual decisions are in [Design Decision 0133](../design/decisions/0133-unified-flat-right-rail-and-bot-home.md). Extends [ADR-0010](./0010-motion-system.md) (DeskShell dual-rail spring engine) and [ADR-0065](./0065-command-registry-and-command-palette.md) (command registry).

> **Revised on 2026-12-25** ([Design Decision 0203](../design/decisions/0203-bot-page-owns-its-two-cards.md)). Bot home no longer uses the right-rail slot. `BotPage` owns its layout, open state, width, motion and focus, and works in any shell, so the portal host, both bridge contexts, the `bot-home` profile and the blocked report are gone (P2, P3). The slot is for `Files` only. On Desktop the page tells native its panel state (`ReportRightPanel`), and native sends the command (`ToggleRightPanel`) over `sigo.desktop_bridge.v1`, for the shortcut and the View menu. The storage keys `sigo:bot-home-rail-open` and `sigo:bot-home-rail-width` keep their names, values and ranges (P4); the stored width includes the 8px gap.

Previously, `DeskShell` and `ShellMotionController` hardcoded the right track exclusively for `FilesRail` (CSS variables, DOM data attributes, width persistence, and shortcut wiring all carried `files`-specific names), while `BotChatView` conditionally mounted `BotHomePanel` as an un-animated sibling card inside the main area. That caused instant layout snaps with no animation, a shifting toggle button that fled 340px when clicked, dual overlapping right panels when switching from a Space with `Files` open to a Bot, a stuck `Files` rail on `Workspaces` with no close button, and horizontal crushing on narrow viewports. We unify all right-hand contextual surfaces under one generalized `DeskShell` **Right rail**.

## Decision

- **One contextual Right rail slot in `DeskShell`.** Every top-level view declares its right-rail profile: `files` on Space/workbench views, `bot-home` on **Bot conversation** views, and `none` on views without a right rail (`Workspaces`, disconnected `noCore`, transient legacy terminal redirect, or Bot load failure). Only one surface occupies the right rail at a time; entering a `none` surface hides the rail and anchor without overwriting remembered preferences for other profiles.
- **Per-profile state and width persistence.** `ShellMotionController` parameterizes the right rail by active `RightRailProfile` (`id`, `minWidth`, `maxWidth`, `defaultWidth`, storage key) instead of hardcoding `Files` constants:
  - `files`: `sigo:files-rail-open` (default `false`), `sigo:files-rail-width` (220-480px, default 288px).
  - `bot-home`: `sigo:bot-home-rail-open` (default `false`), `sigo:bot-home-rail-width` (280-480px, default 340px), shared across all Bots so switching Bots keeps the frame steady.
- **Snap on route change, spring on in-view interaction.** Switching between Space, Bot, and Workspaces snaps the right rail immediately to the destination profile's saved open state and width (never sliding an unrelated surface across the incoming screen). Explicit toggles, capsule clicks, shortcuts, pointer drag-resizes, and fling-to-close gestures within the active view drive `MOTION_SPRING.railEnter` / `railExit` with `railChoreography` and velocity handoff.
- **Clean seam for Bot-owned content.** `DeskShell` exposes a right-rail portal host inside `.workbench-right-rail-inner` (matching `useDeskShellElement()`). `FilesRail` remains mounted in place (hibernated via `hidden`/`inert` when inactive for zero cold start), while `BotChatView` portals `BotHomePanel` (or a lightweight skeleton during Bot load when `bot-home` is open) into the right-rail host so `BotChatView` keeps ownership of conversation queries, timeline scroll refs, and modal viewers without prop-drilling through `WorkbenchPage`. Both panels use lazy first mount + post-open hibernation (`visibility: hidden`, `content-visibility: hidden`, `inert`) when collapsed.
- **Clean generalized naming with zero legacy shims.** Rename `DeskShell` right-rail attributes, CSS variables, classes, hooks, and props from `files`-specific identifiers (`data-files*`, `--shell-files-*`, `.workbench-files-*`, `useFilesPhase`, `data-files-toggle`) to generic `right-rail` identifiers (`data-right-rail*`, `--shell-right-*`, `.workbench-right-rail-*`, `useRightRailPhase`, `data-right-rail-toggle`).
- **Full-height overlay drawer on all narrow viewports.** Remove the `<=720px` bottom `40dvh` stacked right-rail layout. Whenever `shellWidth - leftReserved - fullWidth < MIN_STAGE_WIDTH_FOR_PUSH` or `<=720px`, the right rail opens as a full-height right-anchored overlay drawer (`min(fullWidth, max(240px, 100vw - 48px))`) with a dismiss scrim and `Esc` / outside-click close; drag-resize remains active above `720px` and hidden at `<=720px`.
- **Spatial vs semantic command split.** Add `toggle-right-panel` (`Meta+Alt+b` on macOS and Web Apple, `Ctrl+Alt+b` on Windows/Linux and Web non-Apple) in `workbench` scope as the unified contextual right-rail command (dynamic title `Show/Hide files` or `Show/Hide Bot home`, disabled on `none` surfaces) wired to the persistent top-right anchor. Keep `toggle-files` (`Meta+Shift+e` on macOS/Web) available only on Space views so VS Code muscle memory works on Spaces without misfiring on Bots or Workspaces.

## Considered Options

- **Add a local horizontal collapse animation inside `BotChatView`.** Rejected: keeps `BotHomePanel` outside `DeskShell`, leaves target drift on the toggle button, fails to solve Space/Bot/Workspaces rail conflicts, and duplicates spring/overlay/focus-rescue mechanics.
- **Bind `Cmd+Shift+E` to `toggle-right-panel` everywhere.** Rejected: `E` stands for Explorer/Files; triggering Bot home with `Cmd+Shift+E` breaks semantic expectations. `Cmd+Option+B` mirrors `Cmd+B` (`toggle-sidebar`), matches VS Code/Cursor's secondary sidebar convention, and avoids browser `Cmd+Shift+B` bookmarks-bar hijacking.
- **Keep bottom `40dvh` stacked right rail at `<=720px`.** Rejected: leaves ~270px vertical height on a compact window, which cramps Bot settings, `SOUL.md` editing, and deep file trees.

## Consequences

- `DeskShell` becomes a true symmetric 3-column workbench shell where future contextual right panels plug in by declaring a `RightRailProfile` without duplicating motion, resize, overlay, or focus-rescue code.
- `FilePeekOverlay`, `TerminalPeek`, and `ScratchSheet` continue reading `ShellMotionController.subscribeFrame` (`rightVisualWidth`, `leftWidth`, `shellWidth`) seamlessly.
- `docs/agents/storage-dictionary.md`, `DeskBotChat.dc.html`, desktop `View` menu snapshots, and E2E tests referencing `data-files*` or `data-files-toggle` update to the unified `right-rail` contract.
