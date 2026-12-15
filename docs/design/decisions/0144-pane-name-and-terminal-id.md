---
id: 0144
title: "Pane name and terminal ID: rename a pane in its title, copy the ID from one menu item that also shows it"
group: Pane identity (decided 2026-12-15)
date: 2026-12-15
---

# 0144 Pane name and terminal ID: rename a pane in its title, copy the ID from one menu item that also shows it

## Background

With several agents side by side, their titles change as they work, so it is hard to tell which pane is which, and there is no quick way to tell an agent which terminal to look at. Herdr App can name a pane; Sigo could not. Only Terminal Peek offered `Copy address`. Boards [DeskPaneName](../DeskPaneName.dc.html), [PaneCard](../PaneCard.dc.html), [TerminalPeek](../TerminalPeek.dc.html) (`peek=menu`), [DeskPalette](../DeskPalette.dc.html) (`view=pane-name`, `view=pane-commands`), [IOSPaneMap](../IOSPaneMap.dc.html) (`names=named`) and [IOSTerminal](../IOSTerminal.dc.html) (`overlay=more`).

## Decision

- **The name is for people, the ID is for agents.** The two items sit together in the pane menu, after the layout items and before Insert and Close: `Rename pane`, then `Copy terminal ID`.
- **The ID is readable without copying.** It sits to the left of the shortcut in mono `fg-muted`. On a Remote machine it reads `<machine>/<id>`; a long machine name truncates, the ID never does. The title bar does not show it.
- **One label everywhere.** Terminal Peek uses the same item, ID and shortcut; `Copy address` is gone. With a Peek open the shortcut copies the peeked terminal, not the pane below it.
- **A Pane name replaces the automatic title.** The title never shows both. The agent mark, the subtitle (agent, worktree, branch) and the status stay. An unnamed pane keeps its live title.
- **Rename happens in the title.** The title becomes a 24px well (`fill-regular`, 1px `line-well-focus`, `radius-inner`) that reaches 5px past the text on each side, so the text keeps its position, size and baseline. It opens with the whole title selected, is 160px to 420px wide, and the subtitle gives way first. Status, the view switch and the menu button stay where they are.
- **The palette says why a row matched.** When a Pane name matches, it leads the subtitle with the hit in `accent`; the row keeps the terminal's own title.
- **iOS shows names but does not edit them.** The pane map prefers the Pane name. `More` gets a last group with `Copy terminal ID` (ID on the right) and `Copy terminal link`.

## Rationale

Showing the ID in every title bar was considered and dropped: it is needed rarely and adds noise to every pane. A rename dialog was dropped because tabs and Spaces already rename in place. Showing the program title beside the name was dropped to match Herdr App, which shares the same name.

## Superseded old decisions

- [0083](./0083-terminal-peek.md), only the `Copy address` item in More actions.

## Corresponding check rules

Pending check: no automated check yet; relies on design review.
