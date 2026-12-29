---
id: 0126
title: "Mobile native pinned navigation bars"
group: Mobile (decided 2026-12-11)
date: 2026-12-11
---

# 0126 Mobile native pinned navigation bars

> Amended by [0234](./0234-the-phone-starts-with-terminals.md) (2026-12-29): no large titles on the phone, and the bar of a chat or a terminal says who and where at the left.

> 2026-12-11: replaces the hidden-header clause of [0118](./0118-mobile-root-tabs-push-navigation-stack.md) §2 (`headerConfig={{ hidden: true }}` with Sigo's own headers inside the screen) with system navigation bars that stay pinned while content scrolls (`SIGO-657`).

> Partly superseded by [0139](./0139-ios-view-switch-in-more-menu.md) (2026-12-15): the Terminal bar has no view menu or panes action; both moved to `More`.

## Background

Since 0118 every Mobile screen hid the native header and drew its own header row (Computer filter, Settings gear, title, back button) as the first rows of the scroll content. The header scrolled away with the list: after scrolling Inbox cards or the Bots list, the user had to scroll back to the top to switch Computer, open Settings or go back, and nothing showed which screen they were on. iOS 26 and later draw Liquid Glass bars with a scroll edge effect, large titles collapse into the bar, and Material 3 pins its top app bar; Sigo's headers matched none of it.

## Decision

### 1. One pinned native bar per screen

- Every Mobile stack screen shows the system navigation bar: `react-native-screens` `ScreenStackHeaderConfig` on iOS and the Material 3 top app bar on Android. Content scrolls under the bar; the bar never scrolls away. On iOS 27 the bar never minimizes on scroll either (`UIBarMinimizationBehaviorNever`); `react-native-screens` 4.30.1 opts translucent bars into `Automatic` minimization, so Sigo patches it (`patches/react-native-screens@4.30.1.patch`).
- The bar draws no background of its own. On iOS 26 and later it is transparent and the system layers Liquid Glass and the scroll edge effect over the content. The scroll edge effect keeps the system default (`automatic`): no explicit `soft` or `hard`, no custom blur, no shadow under the large title. Below iOS 26 the system's default opaque bar is used and content starts under it.
- Bar controls are system bar button items (glass on iOS 26 and later). Menus from bar items are native menus (iOS `UIMenu`, Android dropdown menu).
- Every main scroll container uses `contentInsetAdjustmentBehavior="automatic"`, so the system drives title collapse, the scroll edge effect, status-bar scroll-to-top and pull-to-refresh placement. Manual top padding from the safe area is removed on screens with a visible bar.
- Screens declare the bar from their first render, so measured layouts (the chat thread, the terminal viewport) do not jump.

### 2. Root tabs: large titles that collapse

- `Inbox`, `Bots` and `Spaces` use iOS large titles. At rest (state **Top**) the large title is the first row under the bar; once content scrolls (state **Scrolled**) it collapses into the standard inline title centered in the bar, and it returns when the list is back at the top.
- `Inbox`: the leading bar item is the Computer filter (`Filter by computer`, showing the current choice such as `All computers`). It opens a native menu with `All computers` and each Computer, offline Computers suffixed ` (Offline)`. It is hidden when there is at most one Computer. The trailing bar item is the `Settings` gear. The board no longer draws a `New terminal` item in the bar.
- `Bots`: the trailing bar item is `New Bot`.
- `Spaces`: search is the system navigation-bar search field. It sits under the large title at rest and collapses together with it when scrolled. The Spaces screen keeps no search field of its own.

### 3. Pushed detail screens: standard title and system back

- Bot chat, Bot decision, `One by one` (Mobile queue) and Terminal use a standard (not large) title bar with the system back button. The back button carries the source root's title (`Inbox`, `Bots`, `Spaces`) where space allows, and drops to the chevron alone otherwise.
- Bot chat keeps the Bot title view (avatar, name, readiness) as the bar's title item that opens the Bot home sheet; the composer stays pinned at the bottom while messages scroll under the bar.
- The Bot decision page draws no hairline under its bar; the card's top scrolls under it.
- `One by one` keeps its title and progress dots in the bar and `Skip` as the trailing item; the old `Exit one by one` close button becomes the leading back item `‹ Inbox` (screen-reader label `Back to Inbox`). The queue and the Bot decision page stay full-screen modals hosting a single-item stack, so their back is a leading bar item built like the system back button rather than the system back button itself.
- Terminal moves its title, location subtitle (`Terminal · <space> · <worktree>` with the view menu), pane indicator and actions (panes, `More`) into the bar. The terminal surface no longer paints a gradient behind the header; terminal rows scroll under the bar. The other-device typing note stays a content overlay below the bar.
- Left-edge swipe-back is unchanged from 0118: `gestureEnabled={true}` and `fullScreenSwipeEnabled={false}`, so horizontal terminal panning still works.

### 4. Settings is a form sheet

- Settings opens as a native `formSheet` over the presenting screen, with its own pinned bar: a large `Settings` title at rest that collapses inline when scrolled, and a native trailing `Done`. Swiping the sheet down also dismisses it. Android hardware back still closes Settings before anything underneath (0118 §2 priority): while the sheet's modal is open, Android delivers back to the modal's `onRequestClose`, not to the shell's back handler.

### 5. Android

- Android uses the same screen header descriptions mapped to the Material 3 small top app bar: pinned, flat at rest, elevated (surface container) once content scrolls under it.
- The `Inbox` Computer filter stays as Material filter chips, now the first row of the scroll content instead of part of the header. The trailing actions are icon buttons, with Settings as the gear ([0019](./0019-icons-inline-svg-no-emoji.md)).

### 6. iPad split

- In the iPad split layout the sidebar and the detail column each get their own pinned native bar, reusing the same header descriptions as phone.
- Each column is a single-item native stack: the sidebar bar has the large `Inbox` title, the Computer filter menu and the Settings gear, and its system search field is `Jump to terminal or Space`; the Bots section scrolls inside the Inbox list so the large title collapses with it, and the docked Spaces section header carries the `My computers` back. The detail bar repeats the phone Terminal or Bot chat bar without a back button; with nothing selected it stays empty above `Select a terminal`.

### Board states

Each affected board (`IOSInbox`, `IOSBotsList`, `IOSSpaces`, `IOSBotChat`, `IOSQueue`, `IOSSettings`, `IOSTerminal`, `AndroidInbox`) has a `scroll` attribute with `top` and `scrolled`. `IOSInbox` also has `computerFilter` with `closed`, `menu` (the native menu open) and `single` (one Computer, filter hidden). The scroll edge effect drawn in `scrolled` states only illustrates where the system fades content; it is not a bar background to implement.

## Rationale

- A pinned bar keeps the filter, Settings and back reachable at any scroll position and always names the current screen.
- System bars give native Liquid Glass, scroll edge behavior, accessibility, and menu dismissal for free; a custom bar background or a hand-made fade would fight the system effect on iOS 26 and later.
- Collapsing large titles match iOS conventions and the tab bar decision in [0018](./0018-platform-visual-style.md), which this complements: the tab bar is unchanged.

## Superseded old decisions

- [0118](./0118-mobile-root-tabs-push-navigation-stack.md) §2, the clause that stack items use `headerConfig={{ hidden: true }}` so Sigo's custom headers render inside the screen. Also the §2 clause that the iPad split keeps its columns in `SplitShell` without `ScreenStack`: each column now hosts a single-item stack for its bar, still with no push animation and no detail back button. The rest of 0118 (navigation stack, swipe-back, back priority, iPad split continuity, cold start, drafts) stands.
- Complements [0018](./0018-platform-visual-style.md) (tab bar unchanged) and [0019](./0019-icons-inline-svg-no-emoji.md) (Settings uses the standard gear).

## Corresponding check rules

- `pnpm design:check` must pass with the `scroll` (and `IOSInbox` `computerFilter`) states covered in `docs/design/manifest.json`.
- Shell tests (`sigo.test.tsx`, `mobile-back.test.tsx`, `bot-screens.test.tsx`) assert that each stack item receives a visible header description: title, large or standard title, the `Settings`, `Filter by computer` and back items with their accessibility labels, the filter menu options (with `(Offline)`, hidden for one Computer), and no in-page header inside the scroll content.
- Device verification (`verify-mobile`) on iOS 27, iOS below 26, Android and iPad simulators captures the `top` and `scrolled` states of each affected screen and compares them with the board PNGs through `design-review`.
