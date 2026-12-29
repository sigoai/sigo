---
id: 0177
title: "The phone follows the same line: Home, Bots and Computers, one card that is answered in place, and handing something off from every screen"
group: Main window (decided 2026-12-22)
date: 2026-12-23
---

# 0177 The phone follows the same line: Home, Bots and Computers, one card that is answered in place, and handing something off from every screen

> Superseded for the phone by [0234](./0234-the-phone-starts-with-terminals.md) (2026-12-29): the first tab is Terminals, nothing is answered on it, and there is no Home there. The iPad follows since [0235](./0235-wide-screens-put-the-list-beside-what-is-open.md), so only the marks are left of this decision.

> Amended by [0179](./0179-tabs-on-top-places-and-agents.md) (2026-12-23): an agent at work is `Working` with moving amber dots on the phone too; done keeps its time and its bold name there. The desktop has no Home any more; the phone keeps its own.

> 2026-12-23. The owner asked for the boards to be improved as one system, without regard for what is already built. This is the largest change of that pass. The boards are drawn; the owner has not confirmed them yet, except the Computers page, which is built ([0201](./0201-the-phone-computers-page.md)).

## Background

Desktop had moved to one line ([0169](./0169-one-main-line-and-home.md)) and one tree ([0168](./0168-main-window-one-tree-one-sheet.md)). The phone had not. Side by side they were two products:

- The phone had an Inbox and Spaces, Desktop has Home and Computers. The three phone boards that draw the tab bar drew three different ones.
- **Nothing could be handed off from the phone**: step 1 of the line was missing where people have their ideas away from the desk.
- Red outlines, letter tiles in four colors, green and orange dots, a filled `Open` and a computer filter all competed with the question on the first screen. The letter was that of a Space, so `H` stood for Claude Code, Codex and Antigravity alike.
- The same question could be answered in the Inbox, in `One by one`, in a page for old notifications and in Chat, each with its own look.

## Decision

### Three places

- **Home, Bots, Computers** on iOS and Android, the three levels of the Desktop sidebar. iOS has Search as the system's search tab, Android has it in the app bar. There is no Inbox and no Spaces tab: a Space is under its computer.
- **`Hand something off` sits above the tabs on every root screen**: the tab bar's bottom accessory on iOS, a tonal extended action button on Android. It opens a sheet with what Desktop Home has under the title: the text, where it runs, who does it.

### Home

- The title says how things are: `3 things need you`, `1 result to look at`, `Nothing needs you`. Once it has scrolled away the bar says `3 need you`.
- **What waits longest is one full card and is answered there.** After the answer the next one takes its place, so Home itself is the way to answer one by one. `Later` puts a card at the back, `Open` goes to the agent.
- Everything else is one row: `Next` (what waits after it), `Left open on <computer>` for a moment after leaving the desk, `To look at`, and `In progress` with the latest line of each.
- An offline computer is a gray row where its agents run. The phone without a network says how old the page is and takes no answers.
- There is no computer filter. It could hide what waits, and every card and row already says where it is.

### Marks

- **Whoever does the work has their own mark** (board `MarkIcon`): the agent's logo, the Bot's dots, a person's letter. No tiles.
- Red only for what needs you, a gray spinner for what runs, no mark for the rest, as on Desktop. No outline around a card: its place at the top and its words say that it waits.
- **Options have no key numbers on the phone.** There is no keyboard; numbers stay on the terminal's own chips.

### Boards that go

- `IOSQueue`: Home does it.
- `IOSStateStale`: an old notification opens the chat, where the card says who answered and what ([0092](./0092-request-card-answered-elsewhere.md)).
- `IOSStateOffline`: states `offline` and `noConnection` of Home.

`IOSInbox`, `AndroidInbox` and `IOSSpaces` keep their file names, so the code that names them can still be found.

## Rationale

Someone who knows Home on the desk knows it on the phone: the same title, the same card, the same words, the same three places. One card at a time fits a hand and a minute. And a person away from the desk is as likely to have a new idea as an answer.

## Superseded old decisions

- [0053](./0053-mobile-bots.md): the tabs `Inbox / Bots / Spaces`, "Handle one by one", and the amber count.
- [0057](./0057-mobile-inbox-cards-match-desktop.md) and [0060](./0060-mobile-inbox-density-and-terminal-input.md): the Inbox cards, their outline, groups and order. The terminal input of 0060 is not touched.
- [0011](./0011-handoff-continue-watching.md): the card at the top with a filled `Open`; it is a row now.
- [0126](./0126-mobile-native-pinned-navigation-bars.md): the computer filter in the bar and the chips on Android. Pinned system bars stay.
- [0174](./0174-options-are-equal-and-answered-where-they-are-read.md): the key in front of an option on the phone.

## Corresponding check rules

- [Rules: phone and tablet](../rules/phone.md) and [answering](../rules/answering.md).
- `answer-whole-option`, `answer-equal-options`, `answer-one-shortcut` and `answer-guardrail` read the phone boards too.
