---
id: 0171
title: "Dark palette: what floats is lighter than the page, and the window ground is the brand's near-black instead of pure black"
group: Visual (decided 2026-12-22)
date: 2026-12-22
---

# 0171 Dark palette: what floats is lighter than the page, and the window ground is the brand's near-black instead of pure black

> 2026-12-22, decided by the owner after comparing the current dark palette with three new ones (A neutral graphite, B deep night, C warm charcoal) and with this small repair of the current one, on five desktop boards (DeskHome, MainCards, DeskTaskList, DeskAppearance, DeskPalette). The owner kept the current palette with this repair.

## Background

- `surface-popover`, which also fills cards, message fields and menus through `surface-float`, was `#17171C`, darker than the page `#1D1D23` under it. Raised things looked sunken.
- The window ground `#050507` was almost pure black, a hard edge around the violet-gray pages.

The hue itself fits: the brand mark is black and white first ([0042](./0042-brand-mark-halftone-s.md)), its color runs from indigo to violet, and the accent is indigo ([0017](./0017-brand-accent-indigo.md)).

## Decision

- `surface-popover` `#17171C` → `#26262D` (Desktop and Web). In dark, what is nearer is lighter: ground, unfocused pane, page, then what floats.
- `surface-ground` `#050507` → `#0B0B0E`, the background of the brand boards. This value is shared, so the dark iPad split view follows.
- `fg-subtle` `#8B8B95` → `#92929C` (Desktop and Web), so it keeps 4.5:1 on the lighter floating surface.
- Everything else in dark stays, including `surface-pane`, `surface-pane-dim`, `accent` and the status colors. Light does not change.

## Rejected alternatives

- **A neutral graphite**, **B deep night** (the page darker than the frame) and **C warm charcoal**. Next to them the violet-black was the one that looked like Sigo.

## Superseded old decisions

- [0138](./0138-pane-focus-by-background-only.md): dark `surface-ground` `#050507`. Its focus rule and pane values stay.

## Corresponding check rules

- `packages/design-tokens/src/tokens.test.ts` pins `surface-ground` and `fg-subtle`; `pnpm tokens:check` keeps the contrast of text on the new surfaces.
- Gallery baselines in dark move with these values; they are updated when the code follows the boards.
