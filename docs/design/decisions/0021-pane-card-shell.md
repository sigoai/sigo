---
id: 0021
title: "Pane card: the shell sits on the ground, the window is opaque"
group: Pane card (decided 2026-11-27)
date: 2026-11-27
---

# 0021 Pane cards: shell sits on ground, window is opaque

## Context

Sigo positions itself as an AI workbench, where each pane is an agent session object (decided 2026-11-27; renamed from "ADE" by [ADR-0055](../../adr/0055-ai-workbench-positioning.md)). So Desktop / Web panes changed from a 1px hairline grid to cards. The boards are [MainCards](../MainCards.dc.html) (dark, focus on the Needs you card) and [MainCardsLight](../MainCardsLight.dc.html) (light, focus on the zsh card). The original hairline-grid board Main has been deleted.

## Decision

**Shell**: the sidebar, tab bar and bottom bar sit directly on the `ground` background; no divider lines to the right of the sidebar or below the top bar. The window is opaque, with no wallpaper or translucent material.

## Rationale

Web cannot achieve the see-through window effect of desktop, and translucency would make terminal text contrast change with the background.

## Superseded decisions

Superseded: copying Rex's vibrancy translucency; shell divider lines.

## Corresponding check rules

The "deprecated references" check of `tokens:check` (SIGO-157), implemented as `checkDeprecatedReferences` in `packages/design-tokens/src/checks.ts`, with unit tests in `checks.test.ts` in the same directory, runs with `pnpm check`. Checks "the shell no longer uses a separate background color": references to the Web-deprecated `surface-canvas` and `surface-sidebar` (`DEPRECATED_WEB_TOKENS` in `catalog.ts`) in the web / desktop shell (ts, tsx, css, index.html) must not exceed the counts in `docs/design/deprecated-token-references.baseline.json`; the existing count may only shrink. No automated check yet for the shell not drawing divider lines; it relies on design review.
