---
id: 0197
title: "A dialog puts the whole window out of focus, a close can stop asking, and a tooltip only says what is cut off"
group: Main window (decided 2026-12-25)
date: 2026-12-25
---

# 0197 A dialog puts the whole window out of focus, a close can stop asking, and a tooltip only says what is cut off

> 2026-12-25, accepted. The owner asked for it after trying [0195](./0195-files-and-agents-read-at-a-glance.md) in a window and confirmed it on the comparison page the same day.

## Background

- **Closing a pane asked every time** while an agent worked in it, although the notice that follows has `Undo` for 5 seconds.
- **`New Bot` dimmed only the page.** The sidebar and the tabs beside it stayed sharp, and what was open before was gone from behind it. Settings and Changes put the whole window out of focus.
- **Every row and every tab had a tooltip** that repeated its name, its Space and its time, in the look of a menu.

## Decision

- **Every dialog over the main window puts all of it out of focus**: 8px blur and `fill-scrim` at 40%, as behind Settings ([0167](./0167-settings-window-on-s2.md)) and Changes ([0187](./0187-changes-open-as-one-sheet.md)). With Reduce transparency it only dims. What was open before stays visible behind it, also behind `New Bot`, and is there again after `Cancel`. The palette and the menus do not blur. In a browser a dialog only dims.
- **`New Bot` is there at once.** It is a Web page in the desktop app, so while that page starts, or cannot be reached, a card with a close button holds its place over the same background.
- **The question before closing has a checkbox at the left of its buttons, `Don't ask again`.** It counts only when the person closes, not with `Cancel`. `Ask before closing an agent at work` in General of Settings turns the question on and off. Without the question, `Undo` is there for 5 seconds as before.
- **Only this question can be turned off**, because `Undo` answers for it. What cannot be undone, such as `Delete…`, always asks.
- **A row, a tab or a file has a tooltip only while its name is cut off, and then the tooltip is the whole name** (for a file, the whole path). A button that is only an icon always has one: its name and its shortcut.
- **A tooltip is a small dark bubble**: `surface-tooltip`, `fg-on-tooltip`, 11/16, 3px and 7px inside, `radius-inner`, no border.

## Rationale

A dialog asks for the whole attention, so nothing beside it may look as if it could be used. A question that comes every time is answered without being read, and here `Undo` protects better than the question. A tooltip that repeats what is written makes people wait for nothing, and hides the row below.

## Rejected alternatives

- **No question at all, only `Undo`.** Five seconds are short for somebody who closes the wrong pane for the first time.
- **The checkbox under the text.** One more line in the dialog; at the left of the buttons it costs no height.
- **Tooltips with the time and the state.** The row already shows both.

## Not covered

- The dialogs inside Settings, which has its own background.
- Phone and tablet.

## Superseded old decisions

- [0178](./0178-one-dialog-and-plain-words.md): a dialog of the main window stood over a plain `fill-scrim`.
- [0184](./0184-closing-ends-and-agents-are-deleted.md): the question before closing an agent at work always came.
- [0195](./0195-files-and-agents-read-at-a-glance.md): the whole path of a changed file was always in its tooltip.

## Corresponding check rules

- Rules [D1 and D10](../rules/dialogs.md) and [M21](../rules/main-window.md), checked by eye on [DeskBotNew](../DeskBotNew.dc.html), [DeskNewTerminal](../DeskNewTerminal.dc.html), [DeskWorktrees](../DeskWorktrees.dc.html), [DeskSettingsGeneral](../DeskSettingsGeneral.dc.html) and [DeskSidebarMenus](../DeskSidebarMenus.dc.html) (`Closing an agent at work`).
