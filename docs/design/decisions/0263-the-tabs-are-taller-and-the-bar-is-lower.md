---
id: 0263
title: The tabs are 30px high in a bar of 44px
group: Main window (decided 2026-12-31)
date: 2026-12-31
---

# 0263 The tabs are 30px high in a bar of 44px

> 2026-12-31, asked for by the owner: too much space above the tabs, and the tabs too flat.

## Background

The cards of a Space started 52px from the top of the window: a gap of 8px and a strip of 44px. A tab of 26px in the middle of the strip had 17px above it and 9px below. It looked as if it had slipped down, and it was lower than the 28px buttons beside it.

## Decision

- **The strip starts at the top of the window and is 44px high.** The cards start there, 8px higher than before.
- **A tab is 30px high**, with 7px above and below. Its name stays 12px.
- **The light of the front tab** has the 7px between the tab and its card, with smaller dots.
- **One line**, 22px from the top: the window controls, `Search`, the sidebar button, the tabs, `+`, `Files` and `Changes`.
- **Without tabs and without the sidebar beside it**, a page has its title row at the top. There the window controls and the sidebar button stand in that row, 30px from the top, as before.

## Rationale

- Equal space above and below makes the row read as one bar.
- A tab that is taller than the buttons beside it is the first thing in the row, which it should be.
- Only the state without tabs and without the sidebar moves the window controls, and there the whole page changes with them.

## Superseded old decisions

- [0179](./0179-tabs-on-top-places-and-agents.md) and rule M16: the height of a tab. [0189](./0189-the-light-of-the-front-tab-falls-on-its-card.md): the 9px of the light.

## Corresponding check rules

- `apps/desktop/src/shell/DeskShell.test.tsx`: the tabs, the sidebar button and `Search` have one middle, and a page without tabs and sidebar has the button in its title row.
- `apps/desktop/src/workbench/tabs/TabStrip.test.tsx`: the height of a tab, and that the light ends where the card starts.
