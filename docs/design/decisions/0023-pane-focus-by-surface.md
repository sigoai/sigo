---
id: 0023
title: Focus is shown by surface and shadow, not outline; unfocused content does not lower opacity (visual surfaces and shadows superseded by 0059 / 0138)
group: Pane card (decided 2026-11-27)
date: 2026-11-27
---

# 0023 Focus relies on surface and shadow, not outline; unfocused content keeps its opacity

> Superseded in part by [0059](./0059-flat-selection-no-shadow.md) (2026-12-04) and [0138](./0138-pane-focus-by-background-only.md) (2026-12-14): pane focus now uses dedicated `surface-pane` / `surface-pane-dim` backgrounds with a wider step and drops all card hairlines and `elevation-rest` / `elevation-lift` shadows. The `--pane-card-surface` mechanism and the rule that unfocused content keeps full opacity (`sigo/no-dim-unfocused-pane`) remain in effect.

## Context

Sigo positions itself as an AI workbench, where each pane is an agent session object (decided 2026-11-27; renamed from "ADE" by [ADR-0055](../../adr/0055-ai-workbench-positioning.md)). So Desktop / Web panes changed from a 1px hairline grid to cards. The boards are [MainCards](../MainCards.dc.html) (dark, focus on the Needs you card) and [MainCardsLight](../MainCardsLight.dc.html) (light, focus on the zsh card). The original hairline-grid board Main has been deleted.

## Decision

**Focus relies on surface and shadow, not outline**: the focused card uses a brighter `card` surface with a `lift` shadow, floating above the other cards; unfocused cards use a `card-dim` surface with `rest` (only a neutral hairline, no shadow). No indigo outline, and no background color on the title bar; indigo is reserved for interactive controls. **Unfocused card content does not reduce opacity**, so it stays readable when watching multiple agents at once.

In dark mode, shadows are hard to see, and the closer to black, the harder equal lightness steps are to tell apart, so dark mode's lightness steps are larger than light mode's: `ground #0A0A0C` → `card-dim #16161B` → `card #1D1D23` (the medium level of the board's `elevation` attribute; subtle and strong levels are kept for comparison), and `lift` adds an extra top inner highlight. In dark mode, `fg3` is raised to `#8B8B95` to keep at least 4.5:1 contrast on `card`. When the keyboard moves focus between panes, a brief `:focus-visible` focus ring is additionally shown once.

## Rationale

Unfocused content must stay readable when multiple agents are watched at once; indigo is reserved for interactive controls. Dark mode's steps must be larger because shadows are not visible in dark mode.

## Superseded decisions

Replaces the earlier "indigo inner outline + unfocused pane content dimmed to 60% opacity". Changed by the owner on 2026-11-27: the outline highlight was redundant.

## Corresponding check rules

oxlint rule `sigo/no-dim-unfocused-pane` (SIGO-147), implemented in `tooling/design-decision-rules.mjs`, set to `error` in `.oxlintrc.json`, and run with the lint step of `pnpm check`; unit tests for bad inputs and exemptions are in `tooling/tests/design-decision-rules.test.mjs`. Checks "unfocused card content does not reduce opacity": applying `opacity-*` classes or `opacity` styles based on focus conditions (`focused`, `isFocused`, etc.), and focus variants such as `data-[focused=…]:opacity-*`, raise an error; interaction states such as `disabled:`, hover and `focus-visible:` are out of scope. Scope is the web / mobile / desktop render-layer source (including the component library `ui/`), excluding tests and generated artifacts.
