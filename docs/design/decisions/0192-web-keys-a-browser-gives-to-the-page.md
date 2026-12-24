---
id: 0192
title: "On Web tabs and panes have keys that browsers give to the page, and a key without a target is still not the program's"
group: Commands and shortcuts (decided 2026-12-25)
date: 2026-12-25
---

# 0192 On Web tabs and panes have keys that browsers give to the page, and a key without a target is still not the program's

> 2026-12-25, decided by the agent on delegation from the owner for SIGO-1284.

## Background

Browsers keep `Command+T`, `Command+W` and `Command+1` to `9` (with `Ctrl` on Windows and Linux) for their own tabs. A page that names them as its keys names keys that do nothing, or that close the page. Decided against the published lists of Chrome, Edge and macOS.

## Decision

| Command                  | macOS             | Windows, Linux                  |
| ------------------------ | ----------------- | ------------------------------- |
| New tab                  | `⌥⌘T`             | `Ctrl+Shift+H`; none in Firefox |
| Close pane               | `⌥⌘X`             | `Ctrl+Shift+Backspace`          |
| Tab 1 to 8, last tab     | `⌥⌘1` to `⌥⌘9`    | `Ctrl+Shift+1` to `9`           |
| Focus the pane on a side | `⌃⌘` and an arrow | `Ctrl+Shift` and an arrow       |

- Close pane closes the only pane of a tab together with its tab. Close tab, previous tab and next tab have no key until the user gives them one.
- A key that a browser may keep is not a default. The user can still bind it. Keyboard settings says which of our keys take over one of the browser's, and why some differ from the desktop app.
- These keys work in a terminal and in the Chat message field. In other text fields and in dialogs only the palette key works. During a composition no key works.
- While a Space shows, its keys belong to it even when they have nowhere to go, as at the last pane on the left. The program in the terminal does not get them.
- Digits and arrows are read by their place on the keyboard, because `Option` and `Shift` turn digits into other characters.
- The palette lists the open computer and those that trust this browser, from what the browser already has. It connects to no computer.

## Rationale

P1 decides: a key that works is worth more than the same key as in the desktop app. P4 for the program in the terminal: a key that moved the focus a moment ago must not type into a program the next time.

## Rejected alternatives

- **`⌥⌘W` to close.** It closes every window of the browser on macOS.
- **`⌥⌘` and an arrow for panes.** It changes the browser's tab.
- **`Ctrl+Shift+D` to split on Windows and Linux.** It bookmarks all tabs.
- **Pass a key without a target to the program.** The same key would then do two things, by a state that the user does not watch.

## Corresponding check rules

`packages/keymap/src/web-workbench-chords.test.ts` checks the keys, `apps/web/src/features/keyboard/shortcut-matching.test.tsx` where they work, and `tooling/tests/web-shortcuts.spec.ts` that a program in a real terminal gets none of them.
