---
id: 0027
title: New pane card tokens (pane surfaces and light ground superseded by 0138)
group: Pane card (decided 2026-11-27)
date: 2026-11
---

# 0027 New pane-card tokens

> Superseded in part by [0138](./0138-pane-focus-by-background-only.md) (2026-12-14): workbench pane cards now use dedicated `surface-pane` (`#1D1D23` / `#FFFFFF`) and `surface-pane-dim` (`#15151A` / `#F4F4F5`) tokens with no `elevation-lift` or `elevation-rest` outline, and light `surface-ground` steps to `#E9E9EA`, while `surface-card` and `surface-card-dim` stay for non-pane panels and recessed rails/wells. `fill-segment`, `fill-segment-on`, `status-attention-ring`, and `fg-subtle` contrast rules remain in effect.

## Context

Sigo positions itself as an AI workbench, where each pane is an agent session object (decided 2026-11-27; renamed from "ADE" by [ADR-0055](../../adr/0055-ai-workbench-positioning.md)). So Desktop / Web panes changed from a 1px hairline grid to cards. The boards are [MainCards](../MainCards.dc.html) (dark, focus on the Needs you card) and [MainCardsLight](../MainCardsLight.dc.html) (light, focus on the zsh card). The original hairline-grid board Main has been deleted.

## Decision

**New tokens**: `ground`, `card`, `card-dim`, `lift`, `rest`, `seg-bg`, `seg-on`, `needs-ring`. The dark and light value sets are in the `renderVals()` of the MainCards board, and are landed through `packages/design-tokens` during implementation. In light mode, `fg3` on `ground` is changed to `#5F5F69` to ensure 4.5:1 contrast.

## Rationale

The light-mode `fg3` adjustment ensures 4.5:1 contrast on `ground`.

## Superseded decisions

None.

## Corresponding check rules

Landed in `packages/design-tokens` per SIGO-130: colors `ground`, `card`, `card-dim`, `seg-bg`, `seg-on`, `needs-ring`, `text-3`, and shadows `lift`, `rest` (CSS variables `--elevation-lift`, `--elevation-rest`). `pnpm tokens:check` compares the generated output (including the board stylesheet), and `tokens.test.ts` asserts these values and the 4.5:1 contrast of the Web tertiary text on `ground`, `card-dim` and `card`.

> After SIGO-132 unified semantic names by purpose, the tokens in this document are renamed in code and boards as: `ground` → `surface-ground`, `card` → `surface-card`, `card-dim` → `surface-card-dim`, `seg-bg` → `fill-segment`, `seg-on` → `fill-segment-on`, `needs-ring` → `status-attention-ring`, `text-3` → `fg-subtle`. The decision itself is unchanged.
