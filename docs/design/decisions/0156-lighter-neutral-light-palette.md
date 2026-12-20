---
id: 0156
title: "Light palette: a lighter neutral ground and pane, quieter secondary text, and fainter lines, so light mode stops looking gray and heavy"
group: Visual (decided 2026-12-20)
date: 2026-12-20
---

# 0156 Light palette: a lighter neutral ground and pane, quieter secondary text, and fainter lines, so light mode stops looking gray and heavy

> 2026-12-20, decided by the owner after comparing the current light palette with two candidates (A lighter neutral, B warm white) on six desktop boards (MainCards, MainChat, DeskTaskList, DeskTaskDetail, DeskSettingsGeneral, DeskBotChat). The owner picked A. Revises the light values of [Decision 0134](./0134-light-palette-grouped-surfaces-and-airy-chat.md) and [Decision 0138](./0138-pane-focus-by-background-only.md). Dark mode is unchanged.

## Background

The owner found light mode dirty and stressful, and dark mode more comfortable. Two causes:

- **Three cool grays stacked.** The window ground `#E9E9EA` covers the sidebar, the tab bar and every gap between panes. Unfocused panes (`#F4F4F5`) and cards (`#F9F9FA`) add two more grays on top. 0138 had darkened the ground from `#EFEFF0` so panes could separate by background alone.
- **No quiet text.** `fg-muted` `#3C4149` was almost as dark as `fg` `#18181B` (8.5:1 on the ground, where 4.5:1 is enough), so a whole screen read at one weight.

## Decision

- **Lighter neutral surfaces, same cool hue.** `surface-ground` `#E9E9EA` → `#EEEEF0`; `surface-pane-dim` and `surface-card-dim` `#F4F4F5` → `#F6F6F7`; `surface-card` `#F9F9FA` → `#FAFAFB`; `surface-modal` `#F1F1F3` → `#F4F4F6`. `surface-pane` stays white and `surface-sidebar` stays `#F7F7F8`.
- **Quieter secondary text.** `fg-muted` `#3C4149` → `#55565E` (6.3:1 on the ground, 7.3:1 on white); `fg-subtle` `#5F5F69` → `#696A73` (4.6:1 on the ground, 5.4:1 on white). `fg` is unchanged.
- **Fainter lines and fills.** `line-hair` 7% → 6%, `line` 10% → 8.5%, `fill-selected` 6% → 5%, `fill-hover` 3.5% → 3% black.
- **Pane focus still by background alone (0138).** Ground → unfocused pane → focused pane steps are `#EEEEF0` → `#F6F6F7` → `#FFFFFF`; no border, ring or dimming comes back.
- **Where it applies.** Text, line, card and modal values are the Web tier (Desktop and Web). Ground, unfocused pane and card-dim come from the shared pane-card scheme, so the iPad split view and the few mobile screens drawn on `surface-card-dim` follow. The rest of iOS and Android light is unchanged and gets its own pass.

## Rejected alternative

- **B warm white** (`#EEECE7` ground, warm grays and warm-tinted lines). Separated layers well, but the owner preferred staying neutral.

## Superseded old decisions

- [0134](./0134-light-palette-grouped-surfaces-and-airy-chat.md): light `surface-card` `#F9F9FA`, `surface-card-dim` `#F4F4F5`, `fg-muted` `#3C4149`.
- [0138](./0138-pane-focus-by-background-only.md): light `surface-ground` `#E9E9EA` and `surface-pane-dim` `#F4F4F5`. Its borderless focus rule stays.

## Corresponding check rules

- `packages/design-tokens/src/tokens.test.ts` pins the new light values; `pnpm tokens:check` keeps `fg-subtle` and `fg-muted` at or above 4.5:1 and `fg` at or above 7:1 on ground, pane and card surfaces.
- Gallery baselines in light mode move with these values; they are updated when the code follows the boards.
