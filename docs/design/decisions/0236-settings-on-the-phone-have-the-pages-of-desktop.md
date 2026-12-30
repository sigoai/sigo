---
id: 0236
title: "Settings on the phone have the pages of Desktop, and on a wide screen its window"
group: Mobile (decided 2026-12-29)
date: 2026-12-29
---

# 0236 Settings on the phone have the pages of Desktop, and on a wide screen its window

> 2026-12-29. The owner asked for another pass over the settings of [0234](./0234-the-phone-starts-with-terminals.md), iPad and iPhone Duo included. The layout was drawn by the agent and confirmed by the owner the same day. Built on 2026-12-29, without the list of devices. Boards: [`IOSSettings`](../IOSSettings.dc.html), [`IOSModels`](../IOSModels.dc.html), and the state `settings` of [`IPadSplit`](../IPadSplit.dc.html), [`IPadPortrait`](../IPadPortrait.dc.html), [`DuoOpen`](../DuoOpen.dc.html) and [`DuoClosed`](../DuoClosed.dc.html).

## Background

- **The first page mixed two things**: rows that open a page, and choices such as the terminal size. What stood behind the choices was not drawn.
- **`Models` and `Plan` looked like another app**: gray ground, glass circles and a title in the middle.
- **The key bar and dictation were missing**, although the app has both.
- **iPad and iPhone Duo had one sentence** and no board.

## Decision

- **The first page is the person and four pages**: `Notifications`, `Appearance`, `Keyboard`, `Models`. The words and the icons are those of Desktop Settings. Nothing is chosen on it.
- **`Plan` and `Devices` are pages inside `Account`**, as on Desktop. `Plan` shows the price, the day it renews and what is used of it. It replaces the state `You are on Pro` of the purchase page, which now opens from `Compare plans`.
- **`Appearance` shows what it changes**: three small phones for the theme, and a terminal above its colors and its size.
- **`Keyboard` shows the keys themselves** under the name of each page of the key bar. Dictation is one row below. The last page that is on cannot be turned off, so there is no button to reset them.
- **It is one sheet, as tall as what it holds**, and never lower than its first page, so going into a page does not make it jump down. `Models` is in it too. On Android every page is a page of its own.
- **From 740pt of width it is the window of Desktop**: 720 by 640 in the middle, the pages at the left, the open one beside them. A page inside a page has Back at the top of the right side.
- **On iPhone Duo, open and wide, both halves are equal**, so the line between them is the fold. Closed and upright it is the sheet of the phone.

## Rationale

Whoever knows Settings on the desk finds everything on the phone, and there is one list of pages to keep. A choice that is seen, a theme, a size, a key, needs no sentence.

## Rejected alternatives

- **White cards on a gray ground**, as in the settings of iOS. The sheets of a Bot are white with light gray groups, and Settings is a sheet beside them.
- **`Connectors` in this list.** On the phone they belong to one Bot and are in its settings.
- **`Computers` in this list.** They are in the sheet of the Spaces.

## Not covered

- **The list of devices** cannot be read by the phone yet.
- **Whether the Mac is in use** has to be told by the computer ([0234](./0234-the-phone-starts-with-terminals.md)).
- **The purchase page** (`IOSPaywall`) and adding a provider (`IOSAddProvider`) keep their look.
