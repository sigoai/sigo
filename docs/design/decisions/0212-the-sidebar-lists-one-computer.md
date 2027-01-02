---
id: 0212
title: "The sidebar and Search start with one computer, and a Remote machine folds"
group: Main window (decided 2026-12-22)
date: 2026-12-26
---

# 0212 The sidebar and Search start with one computer, and a Remote machine folds

> Amended by [0278](./0278-what-a-person-pins-is-on-top-of-the-sidebar.md) (2027-01-02, not built yet): the filter does not hide what is pinned, and opening a pinned row does not move it.

> 2026-12-26, decided by a maintainer in an interview. Boards: [DeskShell](../DeskShell.dc.html) (`computers`, `machines`), [DeskSidebarMenus](../DeskSidebarMenus.dc.html) and [DeskPalette](../DeskPalette.dc.html) (`range`, `only-elsewhere`).

> Amended by [0272](./0272-the-browser-has-the-desktop-window.md) (2027-01-01): in the browser the filter starts at all computers, and no computer is `This computer`. On both clients an offline computer is open only while it is in use, or when a person opened it or it is the only one listed.

## Background

The filter by computer of [0163](./0163-calmer-sidebar-spaces.md) left with the rebuild of the main window ([0168](./0168-main-window-one-tree-one-sheet.md)), and no decision said why. A person who works on one computer nearly all day had every agent of every computer in `Agents`, and Search mixed them too, although [ADR-0065](../../adr/0065-command-registry-and-command-palette.md) says that it starts as the sidebar. A Remote machine could not be folded, so its Spaces were always there.

## Decision

- **A filter by computer, as the first button of `Spaces`.** It starts at `This computer`, is kept on this device, and holds for Bots, Spaces and Agents alike. It is there only when there is more than one computer. The menu of a computer has it too: `Show only Mac mini`, `Show all computers`.
- **It never hides that somebody waits.** The button has the red dot while an agent on a computer that is not listed needs you, and its menu says how many on each. Notifications and `Next that needs you` cover every computer.
- **What is in front is listed.** Going to a Space of another computer, from Search or a notification, moves the filter there. Changing the filter moves nothing in front.
- **A new Space goes to the computer that is listed**, with `⌘N` and with `+`.
- **A computer that left the account gives way to this one.** One that is offline stays listed, open, with what it had.
- **Search starts as the sidebar**: what is on the listed computer and what belongs to the account. The end of the field says which, and can widen this one search to all computers. The last result always does the same: `Search all computers`. Computers themselves are always found, and going to one lists it.
- **`⌘P` covers every computer.** It goes back to the last Space, wherever that is.
- **A Remote machine folds as a computer does.** The one in use is open, the others wait folded with their tail, and what a person opens or folds stays so. It belongs to the computer that reaches it and is no choice of the filter, as on the phone ([0202](./0202-the-phone-spaces-page.md)).

## Rationale

P1 decides: most of the work is on one computer, so its list must not be read past the others. The one thing a filter can break is an agent that waits unseen, which the red dot and the notifications prevent. That is also why the first tab of the phone still has no filter ([0177](./0177-the-phone-follows-the-same-line.md)): there the list of who waits is the whole page.

## Rejected alternatives

- **Only fold the other computers.** Places fold, but their agents stay in `Agents` and in Search.
- **A Remote machine as a choice of the filter.** It is reached through its computer and shares its access ([ADR-0024](../../adr/0024-machine-target-inherits-host-authorization.md)).
- **`This computer ▾` as the heading.** The row below it already says so.
- **`⌘P` within the filter.** The last Space could not be reached when it is on another computer.

## Not covered

Nothing. The browser was left open here and is settled by [0272](./0272-the-browser-has-the-desktop-window.md).

## Superseded old decisions

- [0179](./0179-tabs-on-top-places-and-agents.md): `Agents` lists every agent once. It does so for the computers that are listed.

## Corresponding check rules

- Rules [M3 and M4](../rules/main-window.md). `apps/desktop/src/sidebar/DeskSidebar.filter.test.tsx` checks the filter and its red dot, and `crates/sigo-shell-client/src/palette.rs` the range of a search.
