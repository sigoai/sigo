---
id: 0138
title: "Pane focus relies on background contrast alone: dedicated pane tokens, darker light ground, no border or shadow, and no content dimming"
group: Pane card (decided 2026-12-14)
date: 2026-12-14
---

# 0138 Pane focus relies on background contrast alone: dedicated pane tokens, darker light ground, no border or shadow, and no content dimming

> Partly superseded by [0168](./0168-main-window-one-tree-one-sheet.md) (2026-12-22, desktop): cards have a 0.5px `line` around them and are 8px apart. Focus by background alone stays.

> 2026-12-14, decided by the owner after comparing six focus studies (`surface`, `bg`, `header`, `dim`, `ring`, `ringDim`) on [MainCards](../MainCards.dc.html), [DeskShell](../DeskShell.dc.html), and [PaneCard](../PaneCard.dc.html): widen the background step between focused and unfocused panes, drop every card border and `elevation-rest` ring, and keep unfocused titles and content at full contrast.

> Updated 2026-12-22 by [Decision 0171](./0171-dark-raised-surfaces-and-brand-black.md): dark `surface-ground` is `#0B0B0E`.

## Background

Under [0023](./0023-pane-focus-by-surface.md) and [0059](./0059-flat-selection-no-shadow.md), focused panes used `surface-card` and unfocused panes used `surface-card-dim`, both framed by a 0.5px `line-hair` border and `elevation-rest` (a 1px ring). On dark mode, `#1D1D23` and `#1A1A20` were only three sRGB steps apart and nearly indistinguishable across a multi-pane grid. Meanwhile [0134](./0134-light-palette-grouped-surfaces-and-airy-chat.md) moved light `surface-card` to `#F9F9FA` so white `surface-group` sections could stand out inside Settings and Bot panels, leaving light panes only five steps above `#F4F4F5`.

## Decisions

- **Dedicated pane surface tokens (`surface-pane`, `surface-pane-dim`, `surface-pane-solo`).** Workbench pane cards no longer share `surface-card` / `surface-card-dim` with settings dialogs, stale decision cards, or recessed inner wells. All values are pre-computed cold-gray sRGB literals:

  | Scheme | Focused pane (`surface-pane`)      | Unfocused pane (`surface-pane-dim`)                                                      | Solo visible pane (`surface-pane-solo`) | Window ground (`surface-ground`)                                   |
  | ------ | ---------------------------------- | ---------------------------------------------------------------------------------------- | --------------------------------------- | ------------------------------------------------------------------ |
  | Dark   | `#1D1D23` (matches `surface-card`) | `#15151A` (prior `surface-card-dim` `#1A1A20` mixed 25% toward `surface-ground` in sRGB) | `#15151A` (`surface-pane-dim`)          | `#050507` (unchanged)                                              |
  | Light  | `#FFFFFF`                          | `#F4F4F5` (matches `surface-card-dim`)                                                   | `#FFFFFF` (`surface-pane`)              | `#E9E9EA` (prior `#EFEFF0` mixed 3% toward `fg` `#18181B` in sRGB) |

- **Solo visible panes suppress dark-mode highlight glare.** When only one pane is visible on the tab stage (either a single-pane tab or a zoomed pane), there is no sibling to disambiguate against, so the card uses `surface-pane-solo`: `#15151A` on dark (avoiding a washed-out `#1D1D23` slab across 80% of the window) and `#FFFFFF` on light (preserving a clean paper surface that does not look inactive or sit darker than the white selected tab capsule). Semantic `focused=true` is unchanged, so keyboard routing and suppression of `status-attention-ring` continue to work.

- **No card border, shadow, overlay, or header change.** Pane cards drop both the 0.5px `line-hair` border and `elevation-rest` (1px outline). There is no focus ring, no body darkening overlay, and no header title or brand-mark dimming on unfocused panes; the internal 1px `line-hair` divider below the 32px header stays.
- **Only remaining card stroke.** An unfocused pane in `Needs you` state keeps its 1.5px `status-attention-ring` ([0024](./0024-pane-needs-attention-ring.md), [0116](./0116-chat-quiet-by-default.md)). Focused panes never carry an outer stroke.
- **Shared pane frame, terminal surface, and native canvas chrome.** Every layout pane kind (terminal/agent `PaneCard`, pinned `FilePaneCard` on [FilePeek](../FilePeek.dc.html) `peek=pane`, and `UnknownPaneCard`) composes `PaneCardFrame` and `PaneCardHeader`, which bind `--pane-card-surface` to `var(--surface-pane)`, `var(--surface-pane-dim)`, or `var(--surface-pane-solo)` (preserving the mechanism from [0023](./0023-pane-focus-by-surface.md)); `paneChromeTokens` resolves the same tokens so native canvas title bars and terminal backgrounds switch together.
- **Unfocused content keeps full opacity.** Lowering opacity on unfocused panes remains forbidden (`sigo/no-dim-unfocused-pane`).

## Rationale

- **sRGB literals instead of `oklch` mixing.** Mixing near-neutral cold grays in `oklch` shifts their hue warm; pre-computed sRGB literals preserve the cold-gray ramp across dark and light themes.
- **Darker light `surface-ground` (`#E9E9EA`).** Once card borders and `elevation-rest` are removed, an unfocused `#F4F4F5` pane merges into the previous `#EFEFF0` ground. Stepping light `surface-ground` down by 3% `fg` gives both `#FFFFFF` (focused) and `#F4F4F5` (unfocused) clean edges against the window ground without affecting settings or standalone pages.
- **Separate `surface-pane` from `surface-card`.** `surface-card` (`#F9F9FA` in light mode) is shared by Settings dialogs and panels that nest white `surface-group` cards inside them; turning `surface-card` white would flatten those panels.
- **Borders and overlays rejected.** Focus rings and outlines were rejected by the owner as too abrupt across tiled terminals, and body overlays or dimmed headers hurt readability when supervising several agents at once.

## Superseded old decisions

- [0023](./0023-pane-focus-by-surface.md): visual treatment (`surface-card` + `elevation-lift` vs. `surface-card-dim` + `elevation-rest`) superseded by borderless `surface-pane` vs. `surface-pane-dim`. Its `--pane-card-surface` mechanism and full-opacity rule (`sigo/no-dim-unfocused-pane`) stay.
- [0027](./0027-pane-card-tokens.md): pane surface assignments (`surface-card`, `surface-card-dim`, `elevation-lift`, `elevation-rest` on pane cards) and light `surface-ground` value superseded by `surface-pane`, `surface-pane-dim`, and light `surface-ground` `#E9E9EA`. `fill-segment`, `fill-segment-on`, `status-attention-ring`, and `fg-subtle` contrast rules stay.
- [0059](./0059-flat-selection-no-shadow.md): the "Pane focus" bullet (`elevation-rest` hairline ring on every pane card, `surface-card` vs. `surface-card-dim`) superseded by borderless `surface-pane` vs. `surface-pane-dim`. Segment thumb and `elevation-lift` rules stay.

## Corresponding check rules

- `packages/design-tokens/src/tokens.test.ts` pins `surface-pane`, `surface-pane-dim`, and `surface-ground` dark/light values and asserts `>= 4.5:1` (`fg-subtle`, `fg-muted`) and `>= 7:1` (`fg`) contrast across ground, pane, and card surfaces; `pnpm tokens:check` enforces all six mode slots and contrast pairings.
- `sigo/no-dim-unfocused-pane` (`tooling/design-decision-rules.mjs`) remains enabled as an `oxlint` error rule so unfocused pane content never loses opacity.
- `PaneCard` unit tests, Gallery baselines, and workbench focus / desktop E2E tests verify `surface-pane` / `surface-pane-dim` and borderless pane cards.
