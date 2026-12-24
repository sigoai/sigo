---
id: 0187
title: "The light of the front tab falls on its card, in the colors of the mark"
group: Main window (decided 2026-12-24)
date: 2026-12-24
---

# 0187 The light of the front tab falls on its card, in the colors of the mark

> 2026-12-24. The owner found the tabs better than before but not right yet, above all beside the front tab, and asked for versions that show the brand. Four were drawn next to the one in use; the owner chose this one to try.

## Background

- **The dots ran into the tab beside it.** The light of [0179](./0179-tabs-on-top-places-and-agents.md) went around the whole tab. At the right it ended next to the icon of the next one, and its upper and lower rows went on above and below the name.
- **All four sides had the same weight**, so it read as a dotted selection frame and said nothing about the card the tab belongs to.
- **It was gray**, while the empty pages have the colors of the mark since [0185](./0185-empty-pages-have-the-colors-of-the-mark.md).

## Decision

- **The light is only between the front tab and its card**: two rows of dots in the 9px there. The lower row is the larger, and both grow towards the middle and end in nothing.
- **It is no wider than the tab**, 7px less at each side.
- **It has the colors of the mark**, from left to right `#5B63F0 → #8B5CF6 → #EC4899 → #22D3EE`, 22% towards white in dark and 8% towards `#111113` in light.
- **It stands still** and moves to another tab in 240ms, at once with reduced motion, as before. Size, spacing and surface of the tabs stay.

## Rationale

Light that falls from the tab on the card says that the two are one thing. Where it is now there is nothing to read, so it can have color without disturbing a name or a state.

## Rejected alternatives

- **The tab joined to its card, with dots in the corners.** Clear, but nearer to a browser.
- **The dots inside the right end of the tab.** Too close to the tail in the sidebar, which is a state, and it hides the close button.
- **Plain tabs and a nebula in the empty part of the strip.** The most of the brand, but the loudest, and gone once there are many tabs.

## Superseded old decisions

- [0179](./0179-tabs-on-top-places-and-agents.md): the dots around the front tab.
- [0176](./0176-accent-has-no-hue.md): "status is the only color in the chrome". The light of the front tab is the one exception.
- [0185](./0185-empty-pages-have-the-colors-of-the-mark.md): the light of the front tab keeps its gray.

## Corresponding check rules

- Rule [M17](../rules/main-window.md), checked by eye on [TabLight](../TabLight.dc.html) and [DeskShell](../DeskShell.dc.html).
