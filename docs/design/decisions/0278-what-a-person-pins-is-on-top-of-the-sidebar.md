---
id: 0278
title: "What a person pins is on top of the sidebar: Bots, Spaces, agents and Projects in one group"
group: Main window (decided 2027-01-02)
date: 2027-01-02
---

# 0278 What a person pins is on top of the sidebar: Bots, Spaces, agents and Projects in one group

> 2027-01-02. The owner asked for one `Pinned` group after seeing the one of Claude Desktop, and delegated the decisions to the agent. The boards are drawn and nothing is built. Who keeps a pin is in [ADR-0135](../../adr/0135-a-pin-is-kept-by-the-owner-of-what-is-pinned.md).

## Background

- **Work on one thing is spread over the sidebar.** Its Bot, its Space, its agent and its Project are in four places, and the lists around them grow and move.
- **Three features did a part of it.** A pinned agent rose inside `Agents`, far below the top. A pinned Project had its own group, in the browser only. A Favorite was in the empty palette and nowhere else.

## Decision

### The group

- **`Pinned` is the first group of the sidebar,** above `Bots`, in the same scroll area as the places. It is there only while it holds something, and it does not fold: what is not worth its line is unpinned.
- **It holds Bots, Spaces, agents and Projects, mixed.** Each keeps the icon, the state and the menu that it has elsewhere.
- **Pinning moves a row, it does not copy it.** Everything is listed once. The group `Pinned` in `Agents` and the group `Projects` go away.
- **A Space takes its worktrees along.** A worktree can be pinned alone and is then a row of its own. The agents of a pinned Space stay in `Agents`.
- **A section whose rows are all pinned keeps its name and its buttons** and nothing else. It has no empty line and no `New Bot` row, because it is not empty.
- **Numbers and dots speak of what is below them.** The number beside `Agents` and the red dot on the filter leave out what is pinned.
- **A helper cannot be pinned.** It stays below its agent, also in `Pinned`.
- **Nothing is pinned by Sigo,** and there is no limit.

### What a row says

- **A pinned agent that needs you stays where it is** and has the red dot. It is not repeated in `Needs you`. A place that never changes is what a pin is for.
- **The filter by computer does not hide a pin.** A row whose computer is not listed names it at its end. Opening it does not move the filter, because what is in front is listed already.
- **An agent whose computer is named leaves out its Space.** Both do not fit beside a title that can be read.
- **A worktree that is pinned alone starts with the name of its Space,** as an agent does.
- **A Project names its Workspace** only when the pinned ones come from several.
- **A computer that is offline keeps its pinned rows,** gray, as it does in `Spaces`. They cannot be unpinned until it is back, and the menu says so; `Move Up` and `Move Down` still work, because the order belongs to the device. `Offline` stands where the name of the computer would, and the tooltip of the row names the computer. This is an exception to rule [M21](../rules/main-window.md).
- **A long `Pinned` pushes the places down.** They scroll together, and `Agents` keeps its own area.
- **Without access there is no row.** This holds for a computer, a Workspace and an account.

### Pinning

- **`Pin` and `Unpin`, the same words everywhere:** in the menu of the row, in the actions of the palette, and as the button on the page of a Project, where `Pin to sidebar` was.
- **`⇧⌘F` in the palette,** the key of Favorites, goes away with them. `Pin` is in `Actions`.
- **The row moves at once** and goes back with a message if the computer or the Workspace refuses. There is no notice when it worked: the row is in sight.
- **A new pin comes last.** Dragging a row inside `Pinned` changes the order, and `Move Up` and `Move Down` in its menu do the same without a pointer. Dragging into or out of the group does nothing.
- **A pinned Bot is always shown,** so its menu has no entry to hide it, and pinning a hidden Bot shows it.

### Where

- **Desktop and the browser have the same group** ([0272](./0272-the-browser-has-the-desktop-window.md)).
- **The phone keeps its pinned agents** on Terminals as they are. Its lists are on separate tabs, and none could hold all four kinds.

## Rationale

P1 decides: what a person comes back to all day is one click away, in a place that does not move. P3 keeps it to four kinds that a person works in. A Task has its own list, and a Document is found by name.

## Rejected alternatives

- **A copy on top, and the row in its old place too.** Two rows would say the same and be selected together.
- **A pinned agent that needs you moves to `Needs you`.** The row would leave its place exactly when one looks for it.
- **The filter hides pins too.** Another computer is where a pin saves the most.
- **A group that folds.** A hidden pin is no pin.
- **Sorted by kind.** It brings back the four places inside one group.
- **Tasks, Documents and Commands.** The group would become a second sidebar.

## Supersedes, once built

- [0043](./0043-inbox-pin-and-unread.md) and [0195](./0195-files-and-agents-read-at-a-glance.md): `Pinned` as a group of `Agents` on Desktop and in the browser.
- [0212](./0212-the-sidebar-lists-one-computer.md): the filter moves to what is opened. It still does for everything that is not pinned.
- [0258](./0258-a-project-is-a-page-that-moves-forward.md): pinned Projects as a group between `Bots` and `Spaces`.
- [0130](./0130-command-palette-states.md) and [0262](./0262-the-palette-is-one-sheet-of-glass.md): `Favorites` in the empty palette.

## Boards that show it

`DeskShell` (`pinned`) · `DeskSidebarMenus` · `MainInboxPins` (`pinned`) · `DeskPalette` (`actions`) · `DeskProjectHome` and `DeskProjectList` (the button and the menu)

## Corresponding check rules

Rule [M3](../rules/main-window.md) and [R1](../rules/projects.md).
