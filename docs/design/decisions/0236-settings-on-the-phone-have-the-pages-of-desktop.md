---
id: 0236
title: "Settings on the phone have the pages of Desktop, and on a wide screen its window"
group: Mobile (decided 2026-12-29)
date: 2026-12-29
---

# 0236 Settings on the phone have the pages of Desktop, and on a wide screen its window

> 2026-12-29. The owner asked for another pass over the settings of [0234](./0234-the-phone-starts-with-terminals.md), iPad and iPhone Duo included. The layout was drawn by the agent and confirmed by the owner the same day. Built on 2026-12-29, without the list of devices. [0243](./0243-the-phones-side-menu-and-several-accounts.md) gave the phone another first page, and the sheet its gray ground, on 2026-12-30; the text here says how it is since then. Boards: [`IOSSettings`](../IOSSettings.dc.html), [`IOSModels`](../IOSModels.dc.html), and the state `settings` of [`IPadSplit`](../IPadSplit.dc.html), [`IPadPortrait`](../IPadPortrait.dc.html), [`DuoOpen`](../DuoOpen.dc.html) and [`DuoClosed`](../DuoClosed.dc.html).

## Background

- **The first page mixed two things**: rows that open a page, and choices such as the terminal size. What stood behind the choices was not drawn.
- **`Models` and `Plan` looked like another app**: gray ground, glass circles and a title in the middle.
- **The key bar and dictation were missing**, although the app has both.
- **iPad and iPhone Duo had one sentence** and no board.

## Decision

- **The pages are `Account`, `Notifications`, `Appearance`, `Keyboard` and `Models`.** The words and the icons are those of Desktop Settings. On the phone they stand on a first page, under the person and the plan and above `Switch account…` and `Sign out`. Nothing is chosen on it.
- **`Devices` is a page inside `Account`**, as on Desktop. `Plan` opens from its card on the first page, and in the window from `Account`. It shows the price, the day it renews and what is used of it. It replaces the state `You are on Pro` of the purchase page, which now opens from `Compare plans`.
- **`Appearance` shows what it changes**: three small phones for the theme, and a terminal above its colors and its size.
- **`Keyboard` shows the keys themselves** under the name of each page of the key bar. Dictation is one row below. The last page that is on cannot be turned off, so there is no button to reset them.
- **It is one sheet up to the bar of the page behind it**, as tall on every page, so nothing jumps. `Models` is in it too. On Android every page is a page of its own.
- **From 740pt of width it is the window of Desktop**: 720 by 640 in the middle, the pages at the left, the open one beside them. It has no first page: `Plan`, `Switch account…` and `Sign out` are on its Account page. A page inside a page has Back at the top of the right side.
- **On iPhone Duo, open and wide, both halves are equal**, so the line between them is the fold. Closed and upright it is the sheet of the phone.

## Rationale

Whoever knows Settings on the desk finds everything on the phone, and there is one list of pages to keep. A choice that is seen, a theme, a size, a key, needs no sentence.

## Rejected alternatives

- **`Connectors` in this list.** On the phone they belong to one Bot and are in its settings.
- **`Computers` in this list.** They are in the side menu.

## Not covered

- **The list of devices** cannot be read by the phone yet.
- **The purchase page** (`IOSPaywall`) and adding a provider (`IOSAddProvider`) keep their look.
