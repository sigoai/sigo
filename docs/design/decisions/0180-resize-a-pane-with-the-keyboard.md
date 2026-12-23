---
id: 0180
title: "Resize a pane with the keyboard: the arrows sit on the dividers they move, the title row says how to leave, and More holds what is used less"
group: Main window (decided 2026-12-23)
date: 2026-12-23
---

# 0180 Resize a pane with the keyboard: the arrows sit on the dividers they move, the title row says how to leave, and More holds what is used less

> 2026-12-23, drawn for SIGO-1204. The owner confirmed the boards the same day, including that a click elsewhere saves; code follows them.

## Background

A split could only be resized with the mouse. The Electron app had a dialog that covered the panes being resized and showed one ratio without saying which divider it was. [0168](./0168-main-window-one-tree-one-sheet.md) names a `More` submenu without drawing it. Boards [DeskPaneResize](../DeskPaneResize.dc.html), [PaneCard](../PaneCard.dc.html) (`resize`, `more`), [DeskShell](../DeskShell.dc.html) (`dividers`) and [DeskPalette](../DeskPalette.dc.html) (`view=pane-commands`).

## Decision

### More

- `More` opens beside the title menu: **Chat view** (Normal, Detailed), then **Resize pane**, then **Font size** (its value, Increase, Decrease, Reset). Chat view and Font size are headings, not submenus. A pane without Chat has no Chat view.
- Font size is one setting for all terminals, as before.
- In a native `NSMenu` a heading is a disabled row, and the reason follows the label: `Resize pane (show split first)`.
- When there is nothing to resize, `Resize pane` stays in the menu, disabled, with the reason at its right: `No split`, or `Show split first` while only this pane is shown.

### Resize mode

- **No dialog and no cover.** The panes themselves change size with each key, and their terminals stay readable.
- **Each divider the keys can move shows its two arrows and both shares**, on the divider, at the middle of the edge of the pane being resized. Left and Right move one divider, Up and Down the other. A direction without a divider shows nothing.
- **The arrow is the direction the divider moves**, not "larger" or "smaller". For each direction it is the closest divider: the one after the pane (right, below), or the one before it when the pane is last.
- One press moves 5% of the two sides together. The divider that moved last has a thicker line in the accent, and its shares are bold inside an accent outline. The accent has no hue ([0176](./0176-accent-has-no-hue.md)), so weight carries the difference as well.
- At the smallest size the arrow runs into a bar and the key does nothing. The shares are read out with `smallest size`.
- **The title row says `Resizing`**, and its tools give their place to `Cancel esc` and `Save ↵`. Both can be clicked. A pane at its smallest shows the two keys only.
- With the sidebar hidden, the window controls take 106px of the first card's title row. When that leaves no room for the two keys, they sit under the title row at the right, over the terminal. Its size does not change.
- `↵` saves once. `esc` puts every divider back. Other keys do nothing and never reach the terminal.
- A click outside the title row saves what is on the screen, as letting go of a dragged divider does. Then the click does its own work. An app shortcut (`⌘K`, `⌘T`) does the same. A click on a divider only saves.
- When both dividers moved, each split is saved with its own edit, the second only after the first.
- Afterwards the focus is in the same pane.
- **When another device changes the layout, the mode ends** and nothing is saved. A notice says so and offers `Resize again`.

### Command palette

- A Command that cannot run now stays in the list, disabled, and says what it needs in place of its target: `Resize pane` says `Requires a resizable split`.

## Rationale

P1 decides. A person looks at the edge that moves, so the keys and the numbers are there. The way out is in the title row, where renaming also happens, so it does not move over the text of the terminal. Two submenus inside a submenu would be hard to hold with the mouse and slow with the keys.

## Rejected alternatives

- **The Electron dialog.** It hides what is being resized.
- **One bar at the bottom of the window with all keys.** It is far from the divider and does not say which one moves.
- **Arrows that make the pane larger or smaller.** The same key would move a divider left in one pane and right in the next.

## Superseded old decisions

None. This draws the `More` row of [0168](./0168-main-window-one-tree-one-sheet.md).

## Corresponding check rules

`tooling/tests/desktop-native-pane-resize.spec.ts` checks the keys, the save and the notice in the app. The look relies on design review.
