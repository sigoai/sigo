---
id: 0230
title: "A row of Agents has no Delete under the pointer"
group: Main window (decided 2026-12-29)
date: 2026-12-29
---

# 0230 A row of Agents has no Delete under the pointer

> 2026-12-29, asked for by the owner after using the desktop app.

## Background

While the pointer was on an agent, a trash button stood at the end of its row, where the time and the state are. The pointer crosses these rows all the time, on the way to open one.

## Decision

- **A row of `Agents` looks the same under the pointer, but for its background.** Its time and its state stay.
- **An agent is deleted from its menu**, with `Delete…`. Several are deleted from the bar of the selection, with `⌘⌫`, or from the menu of `Done`, `Idle` or `Without a tab`. All of them still ask once.
- The `+` of a Space and the button that tries a computer again stay: they destroy nothing.

## Rationale

P1 decides: one points at a row to read or open it, and the button hid what one reads. It also put what cannot be undone beside the most frequent click, for something done rarely.

## Rejected alternatives

- **The button only on `Done` and `Idle`.** The same row would behave differently by group, and the time would still be hidden.
- **A `…` button that opens the menu.** It hides the time as well, and a right click opens the same menu.

## Superseded old decisions

- [0184](./0184-closing-ends-and-agents-are-deleted.md): the button at the end of a row while the pointer is on it.

## Corresponding check rules

- Rule [M11](../rules/main-window.md). `apps/desktop/src/sidebar/SidebarSelection.test.tsx` checks that the time stays under the pointer and that the menu deletes.
- The browser has the same list ([0227](./0227-a-navigation-with-three-places.md)), so its rows keep their time too. Its `…` shows only for the keyboard, which has no right click there: `apps/web/src/features/shell/sidebar/agents.test.tsx`.
