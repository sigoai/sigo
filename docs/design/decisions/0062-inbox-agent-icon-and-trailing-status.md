---
id: 0062
title: "Inbox and pane headers lead with bare Agent brand icons and trail Sigo status glyphs"
group: Inbox (decided 2026-12-04)
date: 2026-12-04
---

# 0062 Inbox and pane headers lead with bare Agent brand icons and trail Sigo status glyphs

> Partly superseded by [0168](./0168-main-window-one-tree-one-sheet.md) (2026-12-22, desktop): time and Space name left the rows, and a finished task has no green dot. Bare agent icons and one trailing mark stay.

> 2026-12-04, decided by the owner after comparing the latest `DeskShell` board with `herdr-app`.

## Background

- **Placeholder monograms.** `DeskShell`, `PaneCard`, and `apps/web/src/ui/pane-card.tsx` led Inbox rows and pane headers with a 16px `fill-regular` tile containing a single mono letter (`C`, `X`, `A`, `>`). That placeholder was hard to scan at a glance compared to `herdr-app`, which renders real agent brand SVGs directly on the row.
- **Inconsistent sub-agent rows.** Nested sub-agent (`HelperRow`) rows still led with a 6px status dot and omitted the agent icon, breaking vertical scan alignment with top-level rows.
- **Bot task rows.** Per [GLOSSARY.md](../../../GLOSSARY.md), a `Bot task` enters `Inbox` as a single row that may span multiple underlying `Run` sessions. Showing a single agent monogram on the leading edge while repeating a miniature bot dot-avatar beside the bot name both duplicated visual chrome and implied a 1:1 agent binding.

## Decision

### Leading Agent mark (Desktop and Web)

- **Bare SVG icons, no tile background.** Replace the 16px monogram tile with bare SVG marks (`AgentMark`, 16px for top-level Inbox rows, Inbox fallback rows, and `PaneCard` headers; 14px for nested sub-agent rows), ported from `herdr-app`'s agent icon catalog (~24 coding agents plus generic Agent and Shell fallbacks, with third-party license notices in `packages/agent-icons/licenses/LICENSES.md`).
- **Color vs. monochrome split.** Colored brand marks (`claude`, `codex`, `antigravity`, `amp`, `kimi`, `kiro`, `crush`, `pig`) keep their brand colors; monochrome marks (`opencode`, `cursor`, `copilot`, `gemini`, `pi`, `grok`, `goose`, `dsh-tui`, `hermes`, `mastracode`, `qoder`, `muse`, `command-code`, `prime-agent`, `ollama`, `omp`, `agent`, `shell`) tint with `fg-muted` (`currentColor`).
- **Light-theme adaptations.** `kimi` replaces its white `K` fill with `currentColor` (`fg`) while keeping its blue dot; `codex` drops its upstream white rounded-square background so the blue-purple mark sits bare on both dark and light surfaces.
- **Fallback semantics.**
  - Known agents resolve by canonical ID or alias (case-insensitive, e.g. `claude-code` → `claude`, `agy` → `antigravity`, `cursor-agent` → `cursor`, `github-copilot` → `copilot`). Bare `"agent"` is reserved for the generic Agent mark rather than Cursor.
  - Reported agents with an unrecognized or missing `status.app` (Inbox rows and reported panes) show the generic Agent icon (`Bot`).
  - Plain non-agent terminals (`PaneCard` with no reported agent, Inbox fallback terminal list) show the Shell icon (`Terminal`).
- **Bot task rows in Inbox** (renamed by [0065](./0065-task-first-class.md) and [0067](./0067-delivery-and-review.md): these are Task rows; a Task with no delegated Bot leads with the Task glyph). Bot task rows lead with the Bot's 16px halftone dot-avatar and display only the Bot's name in the inline source slot (no duplicate mini avatar).

### Trailing status indicator (Desktop and Web)

- **Order.** Top-level Inbox rows follow `[Agent icon] [Title] [Space or Bot] ... [Pin?] [Elapsed time] [StatusDot]`. On hover or keyboard focus, the trailing `StatusDot` fades out in place to reveal the `⋯` action menu with zero layout shift.
- **Sub-agent rows.** Nested sub-agent rows follow the same left-to-right rhythm: `[14px Agent icon] [Title] [Elapsed time] [StatusDot]`, aligned to the same trailing column as top-level rows.
- **Status color and dot semantics.** Trailing status indicators follow [0008](./0008-agent-status-colors.md): uniform 6px solid circles--`Needs you` = red, `In progress` = amber-yellow, `Done` = green--and **no status indicator on `Idle`** rows or idle pane headers. `In progress` shows the 3 FPS braille spinner in the open Inbox sidebar and in pane headers per [ADR-0049](../../adr/0049-viewport-pooled-zero-frame-presentation.md). On hover or keyboard focus, `Idle` rows fade out elapsed time in place so the `...` action menu never collides with the timestamp.

### Scope boundary

- Applies to Desktop and Web (`DeskShell`, `PaneCard`, and `apps/web/src/ui/agent-mark.tsx`). Phone and iPad Inbox rows keep `InitialTile` per [0060](./0060-mobile-inbox-density-and-terminal-input.md), and the `⌘K` command palette keeps `InitialTile` per `DeskPalette`.

## Rationale

- Real brand silhouettes let developers distinguish Claude, Codex, Antigravity, OpenCode, and shell sessions in peripheral vision without reading subtitles.
- Aligning top-level and sub-agent rows to the same leading-icon / trailing-status grid lets the eye scan the left edge for "which tool" and the right edge for "what state".
- Using the Bot dot-avatar on Bot task rows matches the domain model in [GLOSSARY.md](../../../GLOSSARY.md) where a task is owned by a Bot rather than a single Run.

## Superseded old decisions

- Amends [0008](./0008-agent-status-colors.md) with a narrow clarification: third-party colored brand icons in the leading `AgentMark` slot may contain brand blue without violating the status-color rule.

## Corresponding check rules

- Covered by `AgentMark` / `PaneCard` / `InboxSidebar` unit tests, Web Gallery snapshots (`pane-card`, `split-sidebar`), and `pnpm design:check` on [DeskShell](../DeskShell.dc.html) and [PaneCard](../PaneCard.dc.html).

## Revision

- 2026-12-06: SIGO-391 replaces `Bot task` with the Workspace `Task`. Task rows with a delegated Bot keep the halftone avatar rule above; Task rows without one lead with the Task glyph ([0067](./0067-delivery-and-review.md)).
- 2026-12-09: Per [ADR-0049](../../adr/0049-viewport-pooled-zero-frame-presentation.md) and the 2026-12-09 revision of [0008](./0008-agent-status-colors.md), the `In progress` concentric ping wave pulses 3 times on transition into `In progress` and then settles into a static 6px amber-yellow dot so the compositor sleeps at 0 FPS when terminals are quiet.
- 2026-12-10: Restore looping ripples to the open Web and Desktop Inbox sidebar as drawn in [DeskShell](../DeskShell.dc.html). Pane headers keep the 3-pulse animation.
- 2026-12-11: Replace the looping Inbox ripple with a 3 FPS braille spinner driven by one shared clock, as drawn in [DeskShell](../DeskShell.dc.html). It keeps the Inbox moving at a glance, including in unfocused windows, at a fraction of the ripple's CPU and compositor cost. Pane headers use the same spinner instead of the 3-pulse ripple ([0008](./0008-agent-status-colors.md), [ADR-0049](../../adr/0049-viewport-pooled-zero-frame-presentation.md)).
