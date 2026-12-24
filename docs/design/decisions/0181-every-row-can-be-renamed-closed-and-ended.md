---
id: 0181
title: "Every row of the sidebar can be renamed, put away and ended from its own menu, and a Space has an icon you pick"
group: Main window (decided 2026-12-22)
date: 2026-12-23
---

# 0181 Every row of the sidebar can be renamed, put away and ended from its own menu, and a Space has an icon you pick

> 2026-12-23, decided by the owner on the board [DeskSidebarMenus](../DeskSidebarMenus.dc.html), after using the window of [0179](./0179-tabs-on-top-places-and-agents.md) with their own sessions. It adds to the menus of [0166](./0166-sidebar-context-menus-and-one-menu-row.md).
>
> Changed by [0182](./0182-closing-ends-and-agents-are-deleted.md) (2026-12-24): closing ends the programs after 5 seconds, `End…` is `Delete…`, and several agents can be selected.

## Background

- `Done` held nine sessions that nobody could get rid of. Closing a tab keeps its program running, and nothing in the list could end one.
- A remote machine that was off had no menu. A click on it only said that it had failed, so it could not be tried again or removed.
- A Space could not be closed, and an agent could not be renamed, where they are listed.
- Two Spaces often looked alike, and herdr-app lets a person pick a color.
- The own computer had its long host name.

## Decision

### Menus

| Right click on      | New rows                                                                                                     |
| ------------------- | ------------------------------------------------------------------------------------------------------------ |
| Space               | `Icon…`, `Close Space`                                                                                       |
| Worktree            | `Close Space`, `Remove worktree…`. The line under the menu names the checkout it belongs to                  |
| Agent, also its tab | `Rename`, `End…`                                                                                             |
| `Done` and `Idle`   | `Mark all as read`, `End all 9…`. The other groups have no menu: what works or needs you is ended one by one |
| Remote machine      | `Reconnect`, `New Space`, `Remove…`. The line under the menu says why it cannot be reached and since when    |

- **A click on a machine that is off opens its menu**, since there is nowhere to go.
- **The own computer is `This computer`**, and a remote machine row looks like a computer row.

### Close, End, Remove

- **Close asks nothing.** The programs run on, and one notice says so: `Closed sigo. 3 agents still run.` with `End them…` and `Undo`. When closing the last tab closes its Space too, the notice says that.
- **End and Remove ask once**, name what is lost and what stays, and are the last row of their menu (rule D10). A worktree is looked at before the question, so changes that are not committed are in the first question and there is no second one.
- What a Bot works on ends with its Bot, and what cannot be reached cannot be ended: those rows have no `End…`, and `End all` leaves them out of its number.

### The icon of a Space

- Four colors that are not a state, blue, violet, teal and gray, and eight ways the 3 by 3 dots can stand. Red, green and orange stay with the states.
- `Icon…` opens a small popover under the row, drawn by Sigo, because a native menu cannot show the marks side by side. A pick shows in the row at once and the popover stays open.
- Without a pick a Space has the icon of its place among all Spaces, as before.
- The pick is kept on this Mac. It does not travel to another computer or to Herdr.

## Rationale

A list is only trusted when its rows can be put away. Closing is harmless and frequent, so it must not ask; ending loses what a terminal shows, so it must. One question that already knows the worst case is easier than two.

## Rejected alternatives

- **`End all` on every group.** One slip would stop work that is going on.
- **Ending the sessions when their Space or tab closes.** Closing would then need a question every time.
- **A free color picker.** Red and green would be read as a state.
- **Twelve ready icons instead of two rows.** Color and dots are picked for different reasons.
