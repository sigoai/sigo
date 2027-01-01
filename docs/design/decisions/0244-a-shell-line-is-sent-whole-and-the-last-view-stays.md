---
id: 0244
title: "On the phone a shell line is sent whole, and a terminal opens on the view it had last"
group: Mobile (decided 2026-12-30)
date: 2026-12-30
---

# 0244 On the phone a shell line is sent whole, and a terminal opens on the view it had last

> 2026-12-30, decided by the owner after typing commands on an iPhone over the Relay. Adds to [0200](./0200-terminal-input-like-herdr.md) and [0139](./0139-ios-view-switch-in-more-menu.md). Boards: [`IOSTerminal`](../IOSTerminal.dc.html) (`line` to `fresh`), [`IOSCompose`](../IOSCompose.dc.html) (`newSpace` to `opening`).

## Background

- **Every letter made a trip to the computer and back.** Over the Relay a command of 17 keys was 17 messages, and each one could be late.
- **An input box at the foot of the terminal was drawn and rejected**: the place to type is the prompt.
- **A terminal could open on the Terminal and turn into the Chat a moment later.**

## Decision

### A shell line

- **At a shell prompt the words stand at the cursor at once and wait on the phone.** Return sends the line in one message. Tab, an arrow, Ctrl and every other key send what waits first, then themselves.
- **The first letter of a line is always sent.** Its echo shows that the shell shows what is typed, so a password never waits and is never drawn.
- **After Tab, an arrow or Ctrl-R, keys go one by one until the next Return**, because the shell may answer each of them.
- **Agents and full-screen programs get every key at once**, and so does a shell on a fast connection.
- **Hiding the keyboard, changing to Chat and going back send what waits.** Leaving the app keeps it: the line is still there on return.
- iOS only for now.

### Chat or Terminal

- **Only the switch in `More` changes the remembered view.** `Open chat` on a request shows Chat once.
- **The page opens on the right view before the computer answers.**

### Drawn, not built

- **Tab lists what can follow, and a tap picks it.** The computer has to answer what can follow.
- **New Space opens any folder of a computer**, on macOS, Linux and Windows, and can make one. A folder that has a Space already says so and opens that Space.
