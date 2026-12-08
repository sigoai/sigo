---
id: 0061
title: "Mobile: Project detail with a live pane map, Look settings with pinch, no demo mode"
group: Mobile (decided 2026-12-04)
date: 2026-12-04
---

# 0061 Mobile: Project detail with a live pane map, Look settings with pinch, no demo mode

> 2026-12-04, decided by the owner after comparing with the Herdr mobile app and the Rex docs.

## Background

- The phone Project detail page is implemented (SIGO-201) as a plain grouped list of tabs and panes, without a board. Herdr's Space page shows tab chips and live pane thumbnails, and can start a new terminal.
- The phone has no display settings: no appearance, terminal theme or font size. Reading a terminal on a phone depends on the font size.
- The welcome board had a "See demo" link that was never built (SIGO-208).

## Decision

### Project detail ([`IOSSpaceDetail`](../IOSSpaceDetail.dc.html))

- Header: back, the Project name with its branch and computer, and `⋯`.
- Tab chips: one per tab in the Project, with the status dot of its most urgent pane and its pane count.
- Body: the selected tab's panes drawn in the tab's real split geometry, with live thumbnails, the same component as [`IOSPaneMap`](../IOSPaneMap.dc.html). Needs you panes carry the amber outline ([0024](./0024-pane-needs-attention-ring.md)) and "Waiting for reply · 4m". Tapping a pane opens its terminal.
- Thumbnails refresh at a low rate and only while the page is visible, so a relay connection does not stream every pane.
- `+ Terminal` appends a pane to the selected tab. The new split shows on every device.

### Look settings ([`IOSSettings`](../IOSSettings.dc.html))

- A `Look` group between Computers and Notifications: `Appearance` (System / Light / Dark), `Terminal theme` (default "Follow appearance"), `Font` (family and size).
- All three are stored on this phone only.
- Pinching the terminal changes this phone's font size and writes it back to `Font`. A HUD shows the size while pinching. The PTY grid changes only when this phone holds input ([0040](./0040-terminal-card-viewport.md)).

### No demo mode

- No demo on the welcome or no-computer screens. The "See demo" link is removed from [`IOSStateEmpty`](../IOSStateEmpty.dc.html).
- App Store review needs a review account and a computer that stays online; this belongs to the `ship-mobile` release checklist.

## Rationale

- One pane-thumbnail component across the pane map sheet and the Project page keeps the phone consistent with the desktop split, which is what users recognise after switching devices.
- Starting a terminal from the phone is part of "dispatching work while away" ([0053](./0053-mobile-bots.md)).
- Font size is the first thing a phone user adjusts; pinch is where they expect it, and writing back to Settings keeps one source of truth.
- A demo mode is a second, fake data path to maintain; the welcome sample card ([`IOSStateEmpty`](../IOSStateEmpty.dc.html)) already shows what the Inbox looks like.

## Superseded old decisions

- The "See demo" entry on the welcome board.

## Corresponding check rules

Pending check: no automated check yet; relies on design review. Boards: [`IOSSpaceDetail`](../IOSSpaceDetail.dc.html), [`IOSSettings`](../IOSSettings.dc.html), [`IOSTerminal`](../IOSTerminal.dc.html) (`pinch`), [`IOSStateEmpty`](../IOSStateEmpty.dc.html).
