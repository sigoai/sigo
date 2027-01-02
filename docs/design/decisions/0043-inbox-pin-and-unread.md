---
id: 0043
title: Inbox pinning and marking as unread
group: Inbox (decided 2026-12-03)
date: 2026-12-03
---

# 0043 Inbox pinning and marking as unread

> Amended by [0278](./0278-what-a-person-pins-is-on-top-of-the-sidebar.md) (2027-01-02, not built yet): on Desktop and in the browser a pinned agent is in the group on top of the sidebar, with Bots, Spaces and Projects.

## Background

SIGO-276 confirmed, after comparing with Herdr App, that Agent rows need pinning. SIGO-279 added "mark as unread" after comparing with Rex. After switching devices, users need to quickly find the few Agents they are following. Core has no concept of pinning. The existing Inbox markers (read, remind later, mute) live on the environment side, and all trusted devices read the same copy.

> Amended by [0060](./0060-mobile-inbox-density-and-terminal-input.md) (2026-12-04): on phones the Pinned section sits below Needs you, and a pinned item that needs you stays in Needs you with a pin glyph.

> Amended by [ADR-0072](../../adr/0072-rust-host-daemon-and-sigo-cli.md) (2026-12-14): pins are stored in the `herdr.pinned` core label, and Done versus Idle uses `herdr.seen`, following herdr-app `docs/labels.md`, so Sigo and Herdr App show the same pins. Read state for Needs you and Error requests, remind later, mute, and Task rows stay on the environment side. The interaction below is unchanged.

## Decision

- Pinning is a fourth Inbox marker, stored on the environment side, so all trusted devices see the same result. It is not written into core's terminal tags, so Herdr App does not see Sigo's pins.
- The top of the Inbox is a "Pinned" section. Pinned items still show the live status dot and the question summary, with a pin icon beside the time, and do not appear again in the status groups below.
- The row menu (desktop right-click or `⋯`, long-press on iOS and Android) has four items: pin / unpin, mark as unread, remind in 1 hour, and mute. The four are independent of one another. The iOS left-swipe tray still holds only harmless actions (decision 0014): mark read, 1 hour, plus "Pin".
- Marking as unread revokes the read state. The Agent returns to "Done" in bold. For items that have not been viewed yet, this item is grayed out and labeled "Not viewed yet".
- When the terminal ends, its pin record is cleared as well.

## Rationale

Reusing the environment-side marker storage keeps devices consistent without a new channel. A dedicated section plus the live status dot means that after switching devices, the user sees at a glance which Agents to follow up on, without losing status information.

## Superseded old decisions

None.

## Corresponding check rules

Pending check: no automated check yet; relies on design review. Boards: MainInboxPins, IOSInbox, AndroidInbox.
