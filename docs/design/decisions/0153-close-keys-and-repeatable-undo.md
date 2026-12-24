---
id: 0153
title: Close keys follow the Mac, and undo reopens any recent close
group: Workbench (decided 2026-12-17)
date: 2026-12-17
---

# 0153 Close keys follow the Mac, and undo reopens any recent close

> Wording changed by [0168](./0168-main-window-one-tree-one-sheet.md) (2026-12-22, desktop): messages say `terminals` and `on its own` instead of `tab`. The keys and the undo rules stay.

> Changed by [0184](./0184-closing-ends-and-agents-are-deleted.md) (2026-12-24, desktop): closing ends the programs when the notice goes, so a close can be undone for 5 seconds. Closed files and closes whose programs still run stay in the history.

> 2026-12-17, notice timing revised 2026-12-22. Supersedes [0044](./0044-undo-close-pane.md). Web and Desktop; mobile is out of scope.

## Background

`⌘W` closes a pane and keeps its terminal running. Decision 0044 planned one level of undo for panes only, and it was never built. Closing a tab had no default key, and `⌘⇧W` had no meaning. Terminal apps on the Mac (Rex, Ghostty) agree on a set of close keys and treat undo as repeatable.

## Decision

### Keys

| Action                  | macOS        | Windows and Linux               |
| ----------------------- | ------------ | ------------------------------- |
| New tab                 | `⌘T`         | `Ctrl+Shift+T`                  |
| New pane right / down   | `⌘D` / `⌘⇧D` | `Ctrl+Shift+O` / `Ctrl+Shift+E` |
| Close pane              | `⌘W`         | `Ctrl+Shift+W`                  |
| Close tab               | `⌥⌘W`        | No default                      |
| Close window            | `⌘⇧W`        | The system's own way            |
| Reopen the latest close | `⌘⇧T`        | `Ctrl+Shift+Z`                  |

- `Split left` and `Split up` are Commands without a default key. People can bind them.
- A browser keeps some of these keys for itself, such as `⌘⇧T`. There, the notice's `Undo` and the Command palette do the same.

### Desktop focus

- Creating a pane or tab from a shortcut, menu, or the tab bar `+` selects the new pane and gives it keyboard focus as soon as it can receive input.
- Closing the focused pane moves focus to the nearest surviving branch within its split, preferring the neighbor on the left or above, then the neighbor on the right or below. If the split has no surviving pane, look one level up.
- Closing the active tab, including by closing its last pane, returns to the most recently used surviving tab in the same Space and its remembered pane. With no tab history, choose the closest available tab to the right, then to the left. Closing a background pane or tab preserves the current selection.
- The Rust scene applies the same focus choice to a pane close preview and its confirmed layout. AppKit transfers keyboard focus to the selected view when it is ready and still current.

### Undo

- One history covers panes (File panes too), tabs, and the Space that went away with its last tab. Each press reopens the close before the last one.
- It holds the last 20 closes made in this window. It does not expire, and it survives a reload and, on Desktop, a restart. Closes made on other devices do not count.
- Undo restores the same running terminal to its Space, tab, split, size, and name, and focuses it. It never starts a new process and never shows a terminal twice.
- On Desktop, undoing a tab close restores focus to the pane that was active in that tab. If that pane could not be restored, focus goes to the first pane that was restored.
- What cannot be restored exactly is said plainly:
  - The original place is gone: the pane opens in a new tab of its Space.
  - The terminal is already open elsewhere: go there.
  - Some programs have ended: reopen the rest and say how many were left out.
  - Every program has ended: say so and drop the entry, so the next press reopens the close before it.

### Notice

- Every close that keeps programs running shows one notice, at the bottom, centered on the workbench beside the sidebar, for 5 seconds: `Closed "zsh", still running`, then `Undo` with its key. It does not take focus. The notice is a hint, not the only way back: the key keeps working after it goes, so it does not need to stay long.
- Closes in a row update the same notice: `Closed 3 panes, still running`, and its time starts again. It counts only the closes made while it shows, not the whole history. Its `Undo` reopens the latest one, and the notice then counts what is left; when nothing is left it goes away.
- A restore that puts everything back says nothing. The pane returning is the feedback.
- A restore result that says what could not be put back (a new tab, programs that ended, a failure) shows for 8 seconds.
- While the pointer is on a notice its time stops; when the pointer leaves, the time starts again. `×` hides it at once.

### End terminal

- A shell waiting at its prompt ends at once. Everything else asks first: a running program, a background job, a terminal on a remote machine, or a state the computer cannot confirm.
- The computer checks this when the user asks, not from a cached status.
- Ending cannot be undone.

## Rationale

Closing is safe because programs keep running, so it needs no confirmation, only an easy way back. A single level of undo fails exactly when it matters, after closing several panes by accident. Unlike Rex, Sigo does not end closed programs after a time limit, because an agent may still be working.

## Superseded old decisions

[0044](./0044-undo-close-pane.md): single-level undo for panes only.

## Corresponding check rules

`tooling/tests/reopen-closed.spec.ts` covers the keys, the notice, and undo on a real core. `tooling/tests/desktop-native-pane-focus.spec.ts` checks the AppKit responder and terminal input after creating, closing, and reopening panes and tabs. Board: MainUndoClose.
