---
id: 0202
title: "The phone's third tab is Spaces: one row per Space that leads to its page, and a filter by computer"
group: Mobile (decided 2026-12-25)
date: 2026-12-25
---

# 0202 The phone's third tab is Spaces: one row per Space that leads to its page, and a filter by computer

> Superseded by [0234](./0234-the-phone-starts-with-terminals.md) (2026-12-29): there is no Spaces tab and no page of a Space. A Space is chosen in a sheet and narrows the list of agents. The iPad has no tree of Spaces either ([0235](./0235-wide-screens-put-the-list-beside-what-is-open.md)).

> 2026-12-25. The owner asked whether the page needs to open every Space in place, and for the tab to be called Spaces with the computers as a filter. Boards [IOSSpaces](../IOSSpaces.dc.html), `IOSSpaceDetail` and [PhoneTabs](../PhoneTabs.dc.html).

## Background

The Computers page ([0201](./0201-the-phone-computers-page.md)) opened a Space in place and listed its agents. The first tab already lists every agent of every computer, by what needs you. The second list pushed the other Spaces off the screen, and a row had two targets that looked like one: the arrow opened it here, the name went to the Space.

## Decision

- **The tab is `Spaces`.** It is named after its rows. A computer says where a Space is.
- **A Space is one row with one action: it leads to the page of the Space.** Nothing opens in place. The same holds for a worktree, which stays indented under its Space, and for `Not in a Space`.
- **The row says what is inside**: `2 need you` with the red dot, otherwise `1 working` with the moving dots, otherwise nothing.
- **A filter in the bar chooses one computer**, only when there is more than one. It starts at `All computers` each time the app starts, and always shows what is chosen. A Remote machine belongs to the computer that reaches it. The chosen computer is the one in front, so the phone connects to it, or asks it for access.
- **Every computer keeps its heading**, also when it is the only one. The heading is where its connection is told, so nothing moves when it is lost.
- **`+` offers `New Space` and `Add computer`.** Adding a computer must be in reach when there is no filter.
- **The page of a Space is a list** in the order of the tabs, plain shells included. A line joins the marks of the panes that share a tab.
- **The iPad sidebar keeps the tree.** It stays beside the terminal and is used to go back and forth.

## Rationale

The first tab answers who needs me; this one answers where something is. A list of names that fits one screen answers that best.

## Rejected alternatives

- **Agents under every Space.** They are on the first tab, in a better order.
- **A row of chips for the computers.** Names of computers are long, and the chips take a line of the page.
- **No heading for a single computer.** The list would jump when the connection is lost.

## Superseded old decisions

- [0201](./0201-the-phone-computers-page.md): the name of the page, rows that open in place, and `+` that only adds a computer. Worktrees, Remote machines, the order of the rows and the gray line for a lost connection stay.
- [0177](./0177-the-phone-follows-the-same-line.md): the name `Computers` for the third tab of the phone.
- [0061](./0061-mobile-space-detail-look-no-demo.md): tab chips and live thumbnails on the page of a Space. The picture of one split stays in [IOSPaneMap](../IOSPaneMap.dc.html).

## Corresponding check rules

[Rules: phone and tablet](../rules/phone.md), T1, T12 and T14. Render `IOSSpaces` and `IOSSpaceDetail` in light and dark.
