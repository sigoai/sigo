---
id: 0139
title: "iOS: the Terminal / Chat choice sits side by side at the top of More, with Changes and Panes below it"
group: Chat view (decided 2026-12-15)
date: 2026-12-15
---

# 0139 iOS: the Terminal / Chat choice sits side by side at the top of More, with Changes and Panes below it

## Background

[0095](./0095-ios-view-switch-in-title-menu.md) made the title a menu of `Terminal`, `Chat` and `Changes`. The owner reviewed it and could not tell that it was a choice between two views. Closed, the only hint was a 9px chevron in gray subtitle text. Open, three rows with a file count on one of them read as a list of destinations. Terminal and Chat show the same conversation in two ways; Changes is other content. Boards [IOSChat](../IOSChat.dc.html) (`moreMenu`), [IOSTerminal](../IOSTerminal.dc.html) (`overlay=more`) and [IOSChanges](../IOSChanges.dc.html).

## Decision

- **The bar holds back, title and `More` only.** The title is about 250pt wide on a 390pt screen and centered. The bar is identical in Terminal and Chat, so it does not move when the view changes; the back button is the chevron alone on both.
- **The view choice is the first thing in `More`**: `Terminal` and `Chat` side by side in one segmented track, each with its icon and name, the current one on a `fill-segment-on` thumb. Choosing the other one switches the view and closes the menu. A separator sets it apart from the rows below.
- **The choice shows only when there is one.** A shell, an agent without a Chat source, and an interrupted terminal have a `More` menu without it.
- **Below it, the two destinations shown on the boards**: `Changes` with its file count and `Panes` with the pane count.
- **Changes stays available when its count is unknown.** Show `0 files` only for a confirmed clean worktree. Omit the count while loading, offline, or outside a Git repository, and show the corresponding state on the Changes page.
- **Panes is available when there is another pane or tab to switch to.** Its count covers the current tab, even when that tab holds one pane. The pane map also lists other tabs in the same Space.
- **The title is only a title.** The `Chat ·` / `Terminal ·` prefix and the chevron are gone. The title block with its pane dots, at least 44pt high, opens the pane map when the tab has more than one pane; `Panes` in `More` is the labelled way in.
- **Another pane that needs you** colors its dot under the title with `status-attention`, since the pane map button that carried this signal is gone.
- **Changes is a pushed page**, titled `Changes`, with the terminal's title in the subtitle. Back returns to the view it was opened from.
- `Handle in terminal` on a request card and `Open in terminal` on a notice still switch in one tap. Opening in Chat by default and remembering the view per terminal are unchanged. Desktop and Web keep the segmented control in the pane card header.

## Rationale

Switching views is infrequent, so it should not hold permanent space in the bar. A two-icon switch beside `More` was drawn first: it was clear and took one tap, but it cut the title to about 154pt. The moment that does need a fast switch, an agent waiting for an answer, already has `Handle in terminal` on the card. Side by side in one track, the two names read as one of two, which the three checked rows of 0095 did not.

The cost is that the closed bar does not show that another view exists. `More` is the place people look for it, and the request card names the terminal.

## Superseded old decisions

- [0095](./0095-ios-view-switch-in-title-menu.md): the title menu and the view name in the subtitle. Its removal of the segmented row below the bar stands.
- [0126](./0126-mobile-native-pinned-navigation-bars.md) §3, only the Terminal bar's view menu and panes action.

## Corresponding check rules

The iOS navigation bar uses a native UIKit menu. The inline single-selection group uses the medium element size, which renders one tile per view with the symbol above the title. UIKit draws the selection state. The pinned-bar tests check the group order, titles, icons, and selected state. Android and compact landscape use the segmented choice in the sheet.
