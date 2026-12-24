---
id: 0194
title: "On Web, Scratch and a terminal without a pane lie over the panes of a Space"
group: Workbench (decided 2026-12-25)
date: 2026-12-25
---

# 0194 On Web, Scratch and a terminal without a pane lie over the panes of a Space

> 2026-12-25, accepted for SIGO-1286. It applies [0083](./0083-terminal-peek.md) and [0113](./0113-scratch-terminal.md) to the Web workbench.

## Background

On Desktop every page has the workbench behind it. In the browser the address names a page, and only the page of a Space has panes. A terminal that no pane shows had a full page of its own, so opening one from the Inbox took the Space away, and with it the connections and the control of its panes.

## Decision

- **Address**: the address of a terminal (`/computers/…/terminals/…`) leads to the pane that shows it. Without one, it leads to the last Space of its core on this page, or its first Space, with the terminal in a peek over the panes. The peek is in the history entry: a reload and the back button show it again. A core without Spaces keeps the full page.
- **Leaving a peek**: opening a Space, a tab or a terminal with a pane closes it, also when that place is already in front, and the keyboard goes to the terminal there. A change of the layout on another device does not close it. `Esc` closes it while it is Observing; after the first key it belongs to the program.
- **Chat** is not in a peek, as on Desktop: `Open as pane` first, and the pane has it.
- **What it covers**: a peek and an enlarged Scratch cover the panes and not the row of tabs, which also holds the buttons of the shell.
- **Scratch** opens over the page of a Space only. On other pages the command is not available.
- **Remote machines**: Scratch does not open in a Space of a remote machine, and says so. The computer finds the Files root on its own disk, so a folder of another machine would be missing or, worse, another folder of the same name.
- **`Open as pane`** has `Cmd+Enter` on macOS while Scratch has the keyboard. Elsewhere it is a button and a command.

## Rationale

P1 decides: a look at one terminal must not take away the work under it. P4 keeps Scratch off remote machines until the computer can read the folder there. P3: one sheet over the panes for files and terminals, and one place that knows what lies over them.

## Rejected alternatives

- **A full page for a terminal without a pane.** It is what this replaces.
- **Scratch over every page, as on Desktop.** Other pages have no focused pane, so there is no folder to open it in without a question first. It can follow.

## Superseded old decisions

- [0113](./0113-scratch-terminal.md), on Web only: `Desktop Workspace pages`, and the enlarged sheet over the whole grid with its tabs.

## Corresponding check rules

`tooling/tests/web-scratch.spec.ts` and `tooling/tests/web-terminal-peek.spec.ts` run on a real isolated core and check the sizes that the programs see, the keyboard, the lists and the layout.
