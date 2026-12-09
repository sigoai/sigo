---
id: 0086
title: "Selected tab: raised surface-float capsule, not a darker fill"
group: Workbench shell (decided 2026-12-09)
date: 2026-12-09
---

# 0086 Selected tab: raised surface-float capsule, not a darker fill

## Background

[0084](./0084-title-bar-tabs-without-track.md) made the selected title-bar tab `fill-strong` on the window ground. In light mode that is a darker grey capsule on a grey bar, which reads as hover or pressed rather than "this is the open document". The pane cards below are white, so the selected tab did not read as the same surface as its content. Safari, Chrome and most terminal apps raise the selected tab to the content surface instead.

## Decision

- **Selected tab**: `surface-float` background with `elevation-rest` and a 0.5px `line-hair` ring, plus `fg` text. In light mode it reads white; in dark mode one step lighter than the ground. Brighter means in front, in both themes.
- **Status badge ring**: on the selected tab the badge ring takes `surface-float`, so the badge still reads cut out of the tab; unselected tabs keep `surface-ground`.
- Unselected tabs, hover (`fill-hover`), width, weight and close behaviour stay as in 0084.

## Supersedes

The `fill-strong` selected tab fill from [0084](./0084-title-bar-tabs-without-track.md). Segment thumbs (`Terminal | Chat`, settings segments) stay flat per [0059](./0059-flat-selection-no-shadow.md).
