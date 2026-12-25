---
id: 0196
title: "This computer updates itself with the app, and quitting leaves it reachable"
group: Workbench details
date: 2026-12-25
---

# 0196 This computer updates itself with the app, and quitting leaves it reachable

> 2026-12-25. The rules are [ADR-0101](../../adr/0101-one-os-managed-daemon-that-follows-desktop.md), accepted by the owner. Boards: [DeskComputerOffline](../DeskComputerOffline.dc.html) (`updating`, `updateFailed`, `blocked`), [DeskComputerService](../DeskComputerService.dc.html) (`updating`, `updateFailed`, `blocked`) and [DeskComputerTray](../DeskComputerTray.dc.html) (`updating`, and the note on `Quit Sigo`).

## Background

After an update of the app, the window asked for a command in a terminal. The app had everything it needed to do that by itself.

## Decision

- **Nobody is asked to update this computer.** The app does it when it opens. There is no `Update` button and no command.
- **A short update is not announced.** The first second shows the loading shape of the page. After that the page says `Updating Sigo on this computer`, without a button, because there is nothing to do.
- **A Bot that works is not interrupted** when the update can wait. The workbench opens, and nothing says that an update waits.
- **A failed update says so only where it matters.** When the terminals still work, only Settings has it, first on the page, with `Try again`. When they do not, the main window has it too.
- **When macOS does not let Sigo run in the background**, the page says that and opens Login Items.
- **Quit asks nothing.** While your other devices can reach the computer, `Quit Sigo` in the menu bar carries the note `Stays online`. `Turn off on this computer` is the row above it.

## Rationale

The person updated Sigo, not two parts of it. Which part runs the terminals is our business until it stops them.

## Rejected alternatives

- **A question on quit.** Quitting no longer takes anything away, so there is nothing to confirm.
- **A notice that an update waits for a Bot.** It asks for attention and offers nothing to do.

## Superseded old decisions

[0152](./0152-this-computer-explains-itself.md) section 4: `This computer needs an update`, `Update this computer` and the advice to run `sigo update` are gone from Desktop. `Update Sigo`, for an app that is too old, stays. A remote computer that is too old keeps `Needs an update`.
