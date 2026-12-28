---
id: 0159
title: "Desktop narrow-window rules: Files rail degrades to overlay first, then sidebar auto-collapses; TerminalPeek keeps Decision 0083 geometry"
group: Workbench (decided 2026-12-20)
date: 2026-12-20
---

# 0159 Desktop narrow-window rules: Files rail degrades to overlay first, then sidebar auto-collapses; TerminalPeek keeps Decision 0083 geometry

> Amended by [0227](./0227-a-navigation-with-three-places.md) (2026-12-28): the navigation stays when the sidebar folds.

> Amended by [M15](../rules/main-window.md) (2026-12-23): below 1080px a split shows one pane, and what lies over the page has a veil under it instead of a scrim. The widths stay.

> 2026-12-20. Extends [Decision 0133](./0133-unified-flat-right-rail-and-bot-home.md), [Decision 0081](./0081-files-rail-peek-and-file-pane.md), [Decision 0082](./0082-pane-drag-rearrange.md), and confirms [Decision 0083](./0083-terminal-peek.md) (`SIGO-1101` / `SIGO-1114`).

## Background

The native Desktop window has a minimum size of `640x420`. Keeping both the `264px` left navigation sidebar and the `Files` right rail (`280-480px`, default `340px`) docked inline leaves too little width for a readable terminal grid on narrow windows or macOS half-screen splits. Separately, questions arose during the NSH rebuild about whether `TerminalPeek` needed alternative `fill`, `anchored`, or `bottom` geometries.

## Decision

### 1. Narrow-window degradation order and breakpoints

Desktop protects a minimum inline main-stage width of `480px` (`MIN_STAGE_WIDTH_FOR_PUSH = 480px`) using two ordered breakpoints:

| Window width        | Left sidebar (`264px`)                                                                     | Right rail (`Files`, `280-480px`)                                                                                                |
| ------------------- | ------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------- |
| **`>= 1080px`**     | Docked inline (user-collapsible)                                                           | Docked inline while `windowWidth - sidebarWidth - railWidth >= 480px`; otherwise degrades to right-anchored overlay              |
| **`820px..1079px`** | Docked inline (user-collapsible)                                                           | Always degrades to a full-height right-anchored overlay drawer (`min(railWidth, max(240px, 100vw - 48px))`) with scrim and `Esc` |
| **`640px..819px`**  | Auto-collapses so the main stage keeps full window width; manual toggle reveals as overlay | Full-height right-anchored overlay drawer with scrim and `Esc`                                                                   |

- **Order is strict**: `Files` right rail always degrades to an overlay before the left sidebar auto-collapses.
- **Auto-restore**: if the left sidebar was collapsed automatically by narrowing below `820px` (not by an explicit user toggle), widening the window back to `>= 820px` restores it automatically.
- **Minimum pane guarantee**: at the `640px` minimum window width with the sidebar auto-collapsed and Files overlaid, the main stage retains `628px` (after `6px` outer margins), well above the `96px` minimum pane dimension ([Decision 0082](./0082-pane-drag-rearrange.md)).

### 2. `TerminalPeek` geometry confirmation

- `TerminalPeek` strictly follows [Decision 0083](./0083-terminal-peek.md): it covers the pane grid below the tab bar with no scrim, opens in `Observing` mode, supports `Up`/`Down` Inbox browsing and `Cmd+Return` to pin as a pane, and shares one Peek slot with `FilePeek` and `ExplainerPeek`.
- `TerminalPeek` has **no** `fill`, `anchored`, or `bottom` geometries.

## Rationale

Degrading the secondary `Files` rail to an overlay before collapsing primary navigation preserves Space/Inbox visibility at medium split-screen widths (`820-1079px`) while guaranteeing that terminals stay usable down to the `640x420` minimum window size. Keeping a single `TerminalPeek` geometry avoids divergent sizing rules and matches `TerminalPeek.dc.html`.

## Superseded old decisions

None. Quantifies the Desktop breakpoints for [Decision 0133](./0133-unified-flat-right-rail-and-bot-home.md) and reaffirms [Decision 0083](./0083-terminal-peek.md).

## Corresponding check rules

- `DeskShell` layout tests (`SIGO-1104`, `SIGO-1108`) assert the `1080px` and `820px` breakpoint transitions and auto-restore behavior.
- `TerminalPeek.dc.html` and `docs/design/export/TerminalPeek.spec.md` remain the single source of truth for TerminalPeek states.
