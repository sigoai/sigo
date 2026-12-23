---
id: 0008
title: Agent status color semantics
group: Information structure
date: 2026-11
---

# 0008 Agent status color semantics

> Partly superseded by [0168](./0168-main-window-one-tree-one-sheet.md) (2026-12-22, desktop sidebar and Home): the spinner is `fg-subtle` there, so red is the only color. Blue stays for in progress everywhere else.

> Partly superseded by [0179](./0179-tabs-on-top-places-and-agents.md) (2026-12-23): an agent at work is amber moving dots on every platform; on the desktop done is a green dot and idle a gray ring. Red stays for needs you.

## Context

Agent status is the most important information in the interface.

## Decision

Agent status is first-class and uses uniform 6px solid circular dots (revised 2026-12-04; ripple lifecycle revised 2026-12-09 and braille spinner added to the Inbox and pane headers 2026-12-11 per [ADR-0049](../../adr/0049-viewport-pooled-zero-frame-presentation.md)):

- **`Needs you`**: red (`--status-attention`), static 6px solid circle (plus `--status-attention-ring` outline on pane cards).
- **`In progress`**: amber-yellow (`--status-active`), 6px solid circle with a concentric ripple (`1.25s`, `scale 1 -> 2.6`). On Web and Desktop, pane headers and the open Inbox sidebar show a 5x8px amber-yellow braille spinner cycling the 10 frames `U+280B U+2819 U+2839 U+2838 U+283C U+2834 U+2826 U+2827 U+2807 U+280F` at 3 frames per second from one shared clock, so every spinner changes on the same frame; it keeps moving while the window is unfocused and stops while the page is hidden. Reduce Motion keeps the solid dot.
- **`Done`**: green (`--status-done`), static 6px solid circle.
- **`Idle`**: no status indicator rendered in Inbox rows or pane headers (text stays muted gray via `--status-idle`).

## Rationale

Traffic-light semantics (red = blocked on you, amber-yellow pulsing = actively working, green = finished turn) are immediately scannable across dark and light themes at 3:1 icon contrast. Using one uniform 6px solid dot size—animated only for `In progress`—and omitting indicators on `Idle` rows removes visual noise from long idle lists.

## Superseded decisions

- Original 2026-11 palette (`Needs you` = amber, `In progress` = blue, `Done` = green check, `Idle` = gray hollow circle): replaced by red / pulsing amber-yellow / green uniform 6px dots and indicator-free `Idle` on 2026-12-04.

## Corresponding check rules

oxlint rule `sigo/blue-in-progress-only` (SIGO-147), implemented in `tooling/design-decision-rules.mjs`, set to `error` in `.oxlintrc.json`, and run with the lint step of `pnpm check`; unit tests for bad inputs and exemptions are in `tooling/tests/design-decision-rules.test.mjs`. Checks "blue means only in progress": `status-active*` may be referenced only in the status mapping tables listed in `STATUS_MAP_FILES` (`apps/web/src/ui/status-badge.tsx`, `apps/mobile/src/ui/primitives/status-badge/StatusBadge.tsx`, `apps/desktop/src/ui/StatusIndicator.tsx`, `apps/desktop/src/ui/StatusBadge.tsx`), and the render layer must not use Tailwind blue palette classes (`blue-*`, `sky-*`, `cyan-*`). The indigo brand color is not covered. Scope is the web / mobile / desktop render-layer source (including the component library `ui/`), excluding tests and generated artifacts.
