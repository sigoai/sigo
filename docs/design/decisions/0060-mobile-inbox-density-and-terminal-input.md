---
id: 0060
title: "Phone Inbox: hybrid rows, Needs you first; terminal view types straight into the terminal"
group: Mobile (decided 2026-12-04)
date: 2026-12-04
---

# 0060 Phone Inbox: hybrid rows, Needs you first; terminal view types straight into the terminal

> Amended by [0174](./0174-options-are-equal-and-answered-where-they-are-read.md) (2026-12-23): the first card of the phone's Inbox shows its options and takes the answer.

> 2026-12-04, decided by the owner after comparing with the Herdr mobile app and the Rex docs. The "Terminal page input" section is superseded by [0128](./0128-mobile-terminal-message-box-first.md).

## Background

- **Inbox density.** Since [0036](./0036-mobile-inbox-summary-cards.md) / [0057](./0057-mobile-inbox-cards-match-desktop.md), every phone Inbox row is a full summary card of about 180pt (title, meta line, two-line text). A phone screen fits about four items. Herdr lists every agent as a one-line row and fits about twelve.
- **Pinned on top.** [0043](./0043-inbox-pin-and-unread.md) put the Pinned section above Needs you. With two pinned cards the first Needs you item drops below the first screen. The phone is mostly used to clear what needs you.
- **Two layers at the bottom of the terminal page.** [0015](./0015-mobile-terminal-input-bar.md) keeps a reply box under the key bar, plus a separate ⏎ button. With the system keyboard up, the terminal keeps about a third of the screen.

## Decision

### Inbox rows (iOS and Android phones)

- **Needs you** keeps the full summary card of [0035](./0035-summary-card.md) / [0057](./0057-mobile-inbox-cards-match-desktop.md): `?` question text up to two lines, status-colored outline, no reply keys.
- **In progress, Done, Idle and Pinned** use compact two-line rows in one grouped list: avatar tile, title (bold when unread, [0009](./0009-unread-bold-no-dot.md)), elapsed time, and one line of "computer · last line". About 64pt on iOS, 72dp on Android (Material 3 two-line list item). Rows are separated by an inset hairline.
- Long press (menu and last terminal lines) and the left-swipe tray ([0014](./0014-swipe-harmless-actions-only.md)) work the same on both row types.
- The iPad sidebar is unchanged: it keeps the desktop summary card for every row.

### Order

`Needs you` → `Pinned` → `In progress` → `Done` → `Idle`. The status order after Pinned is the same as the desktop sidebar ([0010](./0010-sidebar-inbox-spaces.md)). A pinned item that needs you is listed only in Needs you, with a pin glyph beside the time; it does not appear again in Pinned.

### Terminal page input (phone and iPad)

- **Terminal view**: tapping the terminal or the keyboard button brings up the system keyboard, and keys go straight into the terminal. CJK IME preedit is drawn inline at the terminal cursor. The bottom is one row: the paged key bar, then a glass group with the keyboard toggle and Compose. The separate ⏎ button is gone; Return on the system keyboard sends Enter.
- **Compose** ([`IOSCompose`](../IOSCompose.dc.html)) is the place for long text, paste, screenshots, photos and dictation. It keeps its draft across disconnects and input from other devices ([0016](./0016-draft-kept-after-other-input.md)).
- **Chat view** keeps its input box ([0032](./0032-chat-input-box.md), [0034](./0034-chat-ios.md)).
- Observing: the first key, from the key bar or the keyboard, takes control implicitly ([0012](./0012-implicit-take-control.md)).

## Rationale

- The question text is what the user decides on, so it keeps the room; the other groups only need "which one, how long ago, what last happened".
- The phone is a triage device: what needs you must be on the first screen. Pinned still sits right below it, so followed agents stay one glance away.
- A terminal is typed into, not replied to. One row at the bottom gives the terminal back about 60pt while the keyboard is up, and matches how a terminal behaves on the desktop. Prompts to agents and long text still have a proper editor in Compose and in the Chat view.

## Superseded old decisions

- [0015](./0015-mobile-terminal-input-bar.md): "the bottom of the phone terminal page is always an input bar".
- [0043](./0043-inbox-pin-and-unread.md): "the top of the Inbox is a Pinned section" (now below Needs you on phones), and "pinned items do not appear again in the status groups" (a pinned item that needs you stays in Needs you).
- [0057](./0057-mobile-inbox-cards-match-desktop.md): on phones only Needs you rows match the desktop summary card; the iPad sidebar is unchanged.
- [0036](./0036-mobile-inbox-summary-cards.md): "each Inbox row becomes a summary card" now applies to Needs you rows on phones.

## Corresponding check rules

Pending check: no automated check yet; relies on design review. Boards: [`IOSInbox`](../IOSInbox.dc.html), [`AndroidInbox`](../AndroidInbox.dc.html), [`IOSTerminal`](../IOSTerminal.dc.html), [`IPadSplit`](../IPadSplit.dc.html).
