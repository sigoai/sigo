---
id: 0235
title: "Wide screens put the phone's list beside what is open: iPad and iPhone Duo"
group: Mobile (decided 2026-12-29)
date: 2026-12-29
---

# 0235 Wide screens put the phone's list beside what is open: iPad and iPhone Duo

> 2026-12-29. The owner asked for iPad, iPhone Duo and Android in the design of [0234](./0234-the-phone-starts-with-terminals.md). The layout was chosen by the agent; the owner has not confirmed it yet. Built for iPad on 2026-12-29; `As built` says what is open. Boards: [`IPadSplit`](../IPadSplit.dc.html), [`IPadPortrait`](../IPadPortrait.dc.html), [`DuoClosed`](../DuoClosed.dc.html), [`DuoOpen`](../DuoOpen.dc.html), [`DuoUpright`](../DuoUpright.dc.html), [`DuoColumn`](../DuoColumn.dc.html).

## Background

- **The iPad had a design of its own**: a tree of Spaces in a sidebar and a page called Home. After 0234 nothing else in Sigo looked or worked like it.
- **iPhone Duo is a phone and a small tablet in one.** The same page is read closed, opened and half open within a minute, so what is where must not change.
- **Apple says**: content and hierarchy stay the same on both displays, and a layout follows the size it gets, not the name of the device.

What Apple publishes about iPhone Duo, read on 2026-12-29 ([specifications](https://www.apple.com/iphone-duo/specs/) and the tech talks on its layout):

|               | Size in pt | Bars                                                                                                 |
| ------------- | ---------- | ---------------------------------------------------------------------------------------------------- |
| Closed        | 466 × 678  | Camera, time, the buttons of the bar and the tabs in one column of 84 at the right                   |
| Open and wide | 951 × 669  | The same column. The fold is upright in the middle; 40 around it are kept free of controls and words |
| Open, upright | 669 × 951  | At the top and the bottom, as on any phone. The fold lies across the middle                          |

## Decision

### Every wide screen

- **From 740pt of width there are two columns: at the left the list, at the right what is open.** Both are the pages of the phone. Nothing is drawn for a wide screen only, and nothing exists only there. Under 740, in a narrow window or on the upright Duo, there is one page at a time. So there is on a window lower than 480, an iPhone on its side, where a terminal needs all of the width.
- **The tabs, Search and `+` stay with the list**, at the bottom and the top of its column. The row that is open lies on `fill-selected`.
- **The page has no Back. In its place a button hides the list**, for a terminal that needs the width. While the list is hidden, the button has the red dot when something waits in it.
- **The first agent that needs you is open when the app starts**, so its question can be answered at once. When nothing waits, nothing opens by itself: the dots of Sigo, `Nothing needs you`. After an answer nothing jumps; `Next, 2 left` changes the right column and the selected row.
- **Text and cards are at most 680 wide**, in the middle of the page. A terminal uses all of it. From 760 the key bar shows all keys in one row.
- **What the phone pushes opens in the right column with Back** (`Changes`). Search takes the place of the list, and what is open stays.
- **The list of the Spaces hangs from the title**, on `Terminals`, `Bots` and `Tasks`, without a scrim. It is the side menu of the phone as a panel, with the person as its foot ([0243](./0243-the-phones-side-menu-and-several-accounts.md)). The sheet of a new agent stands in the middle, at most 560 wide, above the keyboard. Settings is the window of Desktop in the middle ([0236](./0236-settings-on-the-phone-have-the-pages-of-desktop.md)).
- **With a keyboard attached the options show their numbers** (rule T11).

### iPad

- The list is 360 wide, upright too, so that three tabs and Search fit under it.

### iPhone Duo

- **Closed it is the phone**, wider and shorter. Back, `…` and `+` stand in the column of the system, with the tabs at its foot, so the list loses no height.
- **The tabs in that column are icons without words**, closed and open. The owner found the words too crowded there. VoiceOver still says the names, and the numbers stay.
- **Open, the line between the two columns is the fold.** So a Duo half open like a book needs no other layout, and nothing that is read or pressed crosses the fold.
- **`…` and the button that hides the list stand in the column of the system**; `+` stays above the list. Without the list a terminal has 867 of width.
- **Upright it is the phone.** Two columns of 330 would both be too narrow.
- **Upright and half open, like a laptop: what is read is above the fold, what is pressed is below it.** That is the conversation and its card, or the terminal and its keys with the keyboard.
- **The agent, the draft and the place in the text stay the same** when the phone is opened, closed or turned.

### Android

- **The phone has every state that the iPhone has**, on the same boards (`platform=android`). Its bars, sheets and keyboard are those of Material 3.

## As built

- **The columns follow the window**, so an open Duo gets two halves with the line on its fold. Nobody has seen that: neither the device nor its simulator was at hand.
- **A half-open Duo is not built**, neither like a book nor like a laptop. The SDK that the app is built with does not say how far the phone is open, and it has no control over the column at the right, whose tabs keep the look the system gives them.
- **The sheet of a new agent stands on the keyboard on iPad**, not in the middle. It is the system's sheet, and the message never lies under the keys.

## Rationale

Whoever knows the phone knows the iPad and the Duo. A wide screen adds one thing that a phone cannot do: to see what else waits while reading. Everything else stays where it was, and there is one design to keep, not three.

## Rejected alternatives

- **The sidebar of the desktop on the iPad**, with its tree of Spaces. It asks where; the question away from the desk is who.
- **A third column** for changes or files. Each column would be as narrow as a phone, and the chat narrower.
- **A list of 360 on the Duo as on the iPad.** The page beside it would lie across the fold.
- **The list as a drawer over the page on the upright iPad.** At 820 both fit, and a drawer hides what waits.
- **Tabs in the middle of the top bar**, as the system places them on iPad. They would stand over the page, which they do not change.

## Not covered

- **How the bars of iPhone Duo look in the app** has not been seen: its simulator needs Xcode 27.1. The column on the boards is drawn from Apple's talks. Where the keyboard stands on the open screen is not published; the boards show it across the whole width.
- **Android tablets and foldables** are not drawn. The rule of 740 would hold there too.
- **A mouse, a menu bar and shortcuts on iPad**, and several windows of Sigo.

## Superseded old decisions

- [0177](./0177-the-phone-follows-the-same-line.md): what was left of it, `Home` on the iPad with its board `PhoneHome`. Marks stay.
- [0201](./0201-the-phone-computers-page.md) and [0202](./0202-the-phone-spaces-page.md): the tree of Spaces in the iPad's sidebar.
- [0118](./0118-mobile-root-tabs-push-navigation-stack.md): two columns only from 960, and the empty state `Select a terminal` at every start of the iPad.
- [0208](./0208-one-review-card-and-the-failed-question.md): the Review on the iPad's Home. It is in the Bot chat, as on the phone.

## Corresponding check rules

- [Rules: phone and tablet](../rules/phone.md), T12 and T22. `design:check` covers the boards, their tokens and the sample data.
