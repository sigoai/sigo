---
id: 0195
title: "Changed files and agents read at a glance, and scroll bars and menus have one look"
group: Main window (decided 2026-12-25)
date: 2026-12-25
---

# 0195 Changed files and agents read at a glance, and scroll bars and menus have one look

> Amended by [0278](./0278-what-a-person-pins-is-on-top-of-the-sidebar.md) (2027-01-02, not built yet): `Pinned` is no group of `Agents` any more.

> 2026-12-25, accepted. The owner asked for it after a day with the desktop app and confirmed it on the comparison page the same day.

> Partly superseded by [0231](./0231-agent-groups-fold-only-by-hand.md) (2026-12-28): `Done` stands above `Working` and shows only while an agent is in it. By [0254](./0254-the-sidebar-shows-only-what-is-there.md) (2026-12-30) that holds for every state.

## Background

- **The head of Changes had three rows** that said the number of files twice, had a second pair of icons in the middle, and started at three left edges.
- **Long names pushed the counts away.** What tells two files apart is often at the end of the name, and that was the part cut off.
- **`Agents` moved by itself.** A state had a group only while somebody was in it, so groups came and went, each with a word in another color.
- **The button at the end of `Agents` changed the order at once** and had the same icon in both.
- **Every list had its own scroll bar**, and some menus had icons while others had none.

## Decision

- **`Files` and `Changes` stand at the end of the tabs, above their card**, as in Herdr App: 28px, a 14px icon and the word. The one that is open is filled. A press on the other changes the view, a press on the open one closes the card, so there is no button for the card itself. While the card is open, `Changes` has the number of changed files. Where the strip is under 700px the words go and their tooltips say them.
- **The Files rail has one row, 44px, in both views**: the folder, its branch, in Changes the lines added and removed, then search and pin. What the lines are compared with is their tooltip. All of it, and the rows below, start at one edge.
- **Lines added and removed have one look everywhere** (`ChangeCounts`): 12px, figures of one width, a comma in thousands, a real minus, a zero side left out. In a row they stand at the right and never shrink.
- **In a list of changed files a long name is cut in the middle**, so its start, its end and its extension stay. A long folder loses its first parts. A row that is cut off has the whole path as its tooltip ([0197](./0197-dialogs-blur-the-window-and-hints-say-only-what-is-cut-off.md)).
- **`Needs you`, `Working`, `Done` and `Idle` are always there, in this order.** An empty one looks like the others, with `0` and nothing to fold. `Pinned`, `Snoozed` and `Without a tab` show while they hold something. Without any agent, `Agents` is its name and one line, `Whoever works in your Spaces.`, as an empty group is ([0186](./0186-an-empty-sidebar-has-one-way-on.md)).
- **Two styles of heads.** `Bots`, `Spaces` and `Agents` are 12/16 semibold in `fg-muted`; the groups in `Agents` are 12/16 regular in `fg-subtle`, so a state is not read as one more section. All groups are alike, `Pinned`, `Snoozed`, `Without a tab`, a Space and a Bot too: the word starts at the left edge, without a mark or an icon, and its count is `fg-subtle`. Only the rows have the mark of the state.
- **A row of `Agents` stays one line**, 30px: its Space and title, how long it has been so, and the mark of its state at the right. Grouped by Space, the title stands alone. A long title is cut at its end.
- **The button at the end of `Agents` opens a menu, `Group by`**, with `State` and `Space` and a tick on the chosen one. Its icon is the icon of the choice: `states`, a full dot and a ring with a line each, as the marks at the end of the rows, or `grip`, the dots before the name of a Space.
- **One scroll bar** (`Scrollbar`): a 6px capsule in `fill-scrollbar` over the content, 2px from the edge of the card or rail that scrolls. It takes no room. It shows while the list scrolls and while the pointer is at that edge; under the pointer it is 8px and `fill-scrollbar-hover`.
- **Every row of every menu has a 14px muted icon.** The order is open, edit, copy, then the rest; what cannot be undone comes last, after a line. One thing has one name and one icon: `Reveal in Finder` for a file, a folder and a Space, `New scratch terminal` and `Hide scratch terminal`, `New worktree…` with `plus`, `Open worktree…` with `git-branch`.
- **The boards draw only what a native menu can do** ([0156](./0156-desktop-native-nsmenu-and-anchored-popovers.md)): why a row is off stands in brackets after its name, a note is a last row that is off, the tick is before the icon, and no row is red.

## Rationale

A list is read by its left edge and by what stays in its place. So the groups keep their order and their place, the counts keep their column, and the state is told once, by the mark in the row, instead of again by a colored word above it. A scroll bar and a menu are parts of the frame: nobody should notice that there are several.

## Rejected alternatives

- **`Files` and `Changes` in the head of the card, and a button for the card above it.** Tried for a day: two rows for one thing, and two presses to see the changes.
- **The number on `Changes` while the card is closed.** Nobody watches the folder then, so the number would be old.
- **Two lines for each agent**, the title and under it its Space and time. A title such as `Check what is not pushed yet` fits, but the owner wants the list compact: 44px a row shows a third fewer agents.
- **A mark or an icon before the name of a group.** It repeats what the word says, and the rows below have the mark already.
- **An empty group in a lighter gray than the others.** One more look for a head, and `0` says it.
- **The groups in the weight and color of the sections**, 12/16 medium in `fg-muted`. Tried for a day: `Agents` and `Needs you` under it read as the same thing.
- **A card, an indent or a line around the groups, or `State | Space` beside `Agents`.** The list is good as it is; only its heads were too loud.
- **Names of files over two lines.** Nothing is cut, but rows get different heights, and thirty files need twice the room.
- **A tooltip on the sort button and nothing else.** It still changes the list before one knows what it does.
- **Empty states stay hidden.** Shorter, but the list jumps whenever an agent starts or ends.

## Not covered

- Phone and tablet.
- The size of the scroll bar of a terminal, which belongs to its history ([0040](./0040-terminal-card-viewport.md)).

## Superseded old decisions

- [0133](./0133-unified-flat-right-rail-and-bot-home.md): the scroll bar of a sidebar was flush with its edge (0px); it is 2px from it now.
- [0179](./0179-tabs-on-top-places-and-agents.md): groups of `Agents` only while they hold something, their colored words, and the order `Needs you`, `Done`, `Working`.
- [0166](./0166-sidebar-context-menus-and-one-menu-row.md): a menu row could be without an icon, and had its note at the right.

## Corresponding check rules

- Rules [M2, M3, M11, M13 and M20](../rules/main-window.md), checked by eye on [DeskFiles](../DeskFiles.dc.html) (`long`), [DeskChanges](../DeskChanges.dc.html) (`many`), [DeskShell](../DeskShell.dc.html) (`agentSort`), [DeskStateEmptyWork](../DeskStateEmptyWork.dc.html) (`emptySpace`, `noSpace`) and [DeskSidebarMenus](../DeskSidebarMenus.dc.html).
