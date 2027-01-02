---
id: 0168
title: "Main window: no top bar, a sidebar of computers, their Spaces and agents, and cards that carry their own title"
group: Main window (decided 2026-12-22)
date: 2026-12-22
---

# 0168 Main window: no top bar, a sidebar of computers, their Spaces and agents, and cards that carry their own title

> Amended by [0239](./0239-the-footer-has-tasks-and-settings.md) (2026-12-29): the foot of the sidebar has Tasks and Settings, without the account row.

> Amended by [0276](./0276-tighter-panes.md) (2027-01-02): cards are 4px apart and from the window edges, and the title row of a pane is 36px.

> Partly superseded by [0179](./0179-tabs-on-top-places-and-agents.md) (2026-12-23): tabs are back on top, and the sidebar is places above and agents below, not one tree. The raised cards on one ground stay.

> 2026-12-22, decided by the owner after nine prototypes. The seventh joined a folder tree with raised cards and was drawn first; the owner still found the window tiring to look at. The ninth has no top bar, brings the computers back and follows one main line ([0169](./0169-one-main-line-and-home.md)). The owner confirmed the boards the same day; code follows them.

## Background

The top bar held thirteen things: window controls, a sidebar button, four tabs, `+`, a phone, a branch, two views, a menu and Files. The tabs were the same tasks as the sidebar, so every task was read twice. The sidebar showed about twenty rows with an icon each and up to five red marks, and it had lost the computer a Space runs on.

## Decision

### Surfaces

- The window and the sidebar share `surface-ground`. The work is **raised cards** on it: `radius-card`, a 0.5px `line` around each, 8px from the top, right and bottom window edges, and flush with the sidebar.
- **Every pane is one card, 8px from the next**, so the ground shows between them. The focused pane is `surface-pane`, the others `surface-pane-dim`. No focus ring. The gap is also where people drag to resize.
- Every other page of the main window (Home, Workspaces, Bot chat, Explainers) is one card at the same place. A panel beside it, such as Bot home or Files, is a second card, 8px away.

### Title row

- **There is no top bar.** Each card starts with its own title row, 44px, level with the window controls. A page of Workspaces or Explainers puts its own controls there.
- Left: the agent's icon, its name (`fg` 500 when focused) and its Space in `fg-subtle`, with the computer after it when it is not this one. The name is a button. Its menu lists the agents and terminals of this Space first, so it does what the tabs did, then what can be done with this pane (see Menus).
- Right, on the focused pane only: a phone icon while a phone observes, one button that turns Terminal into Chat and back, and Files. In a split, `Only this one` comes before them.
- **Only this one** is zoom (`⇧⌘↵`). The other panes of the tab keep running and become their names in the title row. A click on a name brings the split back with that pane focused.
- A pane is moved by its icon and name ([0082](./0082-pane-drag-rearrange.md)); the window is moved by the empty part of a title row and by the top of the sidebar.
- A pane in a split that needs you and is not focused has a red dot after its name.
- With the sidebar hidden, the first card's title row starts after the window controls and the sidebar button. A red dot on that button says something needs you.

### Sidebar

264px wide, one list, top to bottom:

1. The window controls, **Search** (⌘K) and the sidebar button, in one 60px strip.
2. **Home**, with the count of what needs you and a red dot. Nothing is shown when nothing waits.
3. **Pinned**, only when something is pinned.
4. **Bots**, one row each.
5. **Computers**: each computer, its Spaces under it, and the agents and running terminals of a Space under that.
6. The account row, with Explainers (once there is one) and Workspaces as icons at its right.

Rules:

- **A computer holds Spaces, and a Space holds agents.** A computer is always named, also when there is only one. Its row is 13px 600 `fg` with an icon of its kind (laptop, desktop, server). A Space is 13px 400 `fg` with a folder, indented 12px. An agent is 13px 400 `fg-muted` with its own icon, indented 34px. All rows are 30px. There are no guide lines; indentation, weight and color carry the levels.
- **Only the branch in use is open.** Going to an agent opens its computer and Space. What a person opens or folds stays that way.
- **Section labels** (`Bots`, `Computers`) are 12px 500 `fg-subtle`, with a `+` that is always visible: New Bot, Add computer.
- **One thing at the right end of a row.** An open computer or Space shows `+` (New Space, New in this Space). A folded one shows the mark of what is inside: a red dot when something needs you, otherwise a spinner while something runs. Hover shows `+` on a folded row too.
- **Marks.** Red dot: needs you. Gray spinner: in progress. Nothing: idle or done. **Red is the only color** outside agent and Bot icons, so it can be found at a glance. A finished agent you have not opened is `fg` and 500, as unread already is ([0009](./0009-unread-bold-no-dot.md)). A snoozed agent shows a quiet clock and leaves the count until it is due.
- A Bot row rolls up its tasks into one mark; the tasks are on the Bot's page. A paused Bot is not listed; Search finds it. A Bot that ran out of cloud time says `Paused`.
- **Everything is listed once, in its own place**, and rows never move on their own. A pinned agent moves to Pinned and shows its Space at the right.
- An offline computer keeps its place, turns `fg-subtle` and says `Offline`; its Spaces fold.
- One selected row: the page or agent in front, or its Space when a plain terminal is in front or the Space is folded.
- Helpers ([0083](./0083-terminal-peek.md)) show under their parent only while that parent, or one of them, is open.
- Worktrees are not rows. The branch in the title menu switches, opens and creates them.
- **Account row**: avatar and name. Its menu holds Settings, Add phone, Explainers and Sign out. A red dot on the row, and on Settings in the menu, means this computer needs attention ([0152](./0152-this-computer-explains-itself.md)). Signed out, the row reads `Sign in`, with Settings beside it, and Bots holds one quiet row that leads to the same place.

### Menus

The menu row is the one of [0166](./0166-sidebar-context-menus-and-one-menu-row.md) (board `DeskSidebarMenus`):

| On                          | Rows                                                                                                                                                                                                                           | Footer                             |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------- |
| Computer                    | New Space ｜ Rename · Show in My computers · Computer settings…                                                                                                                                                                | Since when it is offline           |
| Space                       | Rename · Open in Finder · Copy path ｜ New worktree… · Open worktree…                                                                                                                                                          | Branch, then commits behind remote |
| Space on another computer   | Rename · Copy path ｜ New worktree… · Open worktree…                                                                                                                                                                           | —                                  |
| `+` of a Space (click)      | New agent · Terminal · New terminal… · New Scratch Terminal ｜ New worktree… · Open worktree…                                                                                                                                  | —                                  |
| Agent                       | Pin · Mark as unread · Remind in 1 hour ｜ Mute, note "Push only"                                                                                                                                                              | —                                  |
| Bots label                  | New Bot · Hide from sidebar                                                                                                                                                                                                    | —                                  |
| Name in a title row (click) | The agents and terminals of the Space ｜ Rename · Split right · Split down ｜ Branch · Changes, note `+N −M` · Insert file… ｜ Copy terminal ID · More (Chat view, Resize, Font size) ｜ Close and keep running · End terminal | —                                  |
| Branch in the title menu    | The Space's worktrees, the current one checked ｜ New worktree… · Open worktree…                                                                                                                                               | The folder                         |
| Account row (click)         | Settings · Add phone… · Explainers ｜ Sign out                                                                                                                                                                                 | —                                  |

### In a pane

- The question of an agent is in the terminal or in Chat ([0169](./0169-one-main-line-and-home.md)). There is no waiting bar.
- A message that belongs to a pane (interrupted, exited, offline) is a quiet block inside it: the words, then its buttons under them.
- The Files rail is a card of its own at the right, 264px wide. `Files` and `Changes` are two words.
- Peeks and Scratch cover the whole work area, gaps included.

## Rationale

A tab strip and a list of tasks answer the same question, so one of them can go. The list stays, because it also shows what the other computers do. A card that carries its own title needs nothing above it, and the work gets the full height of the window. People think of work as "on this machine, in this folder", so the sidebar says it in that order. When red is the only color, one look at the sidebar is enough.

What is lost: the tabs of a Space are no longer all in view. The name menu, `⌘1` to `⌘9` and the sidebar reach them.

## Not covered

Mobile and iPad keep Inbox as their first page. The agent status model ([ADR-0007](../../adr/0007-agent-status-inbox.md)) does not change; on the desktop its list is this sidebar and its count is on Home. Tabs stay in `herdr-core` and on other clients. The desktop stops drawing the strip and does not say `tab`: a terminal opens `On its own` or beside another, and messages count terminals.

## Superseded old decisions

- [0010](./0010-sidebar-inbox-spaces.md), [0149](./0149-calmer-even-workbench-sidebar.md), [0163](./0163-calmer-sidebar-spaces.md): the Inbox section and its status groups, worktree rows, the filled search field, and row sizes, on the desktop.
- [0008](./0008-agent-status-colors.md): the blue spinner, in the desktop sidebar and on Home; it is `fg-subtle` there.
- [0062](./0062-inbox-agent-icon-and-trailing-status.md) and [0134](./0134-light-palette-grouped-surfaces-and-airy-chat.md): time, Space name and green dot on every row.
- [0069](./0069-workspaces-entry-in-sidebar-footer.md): Add phone and Settings in the footer. Workspaces stays there.
- [0084](./0084-title-bar-tabs-without-track.md): the title bar, its tabs and its status badges.
- [0166](./0166-sidebar-context-menus-and-one-menu-row.md): the menu of the worktree rows, and the rows of the computer menu. [0055](./0055-desktop-macos-native-style.md): the letter tile of a Space.
- [0022](./0022-pane-card-geometry.md), [0115](./0115-pane-title-row-stays-on-the-card.md), [0138](./0138-pane-focus-by-background-only.md): the 6px gap, the 32px title row and the segmented view switch, and the ring from [0024](./0024-pane-needs-attention-ring.md). Cards, the title row on the card and focus by background alone stay.

## Corresponding check rules

- Render `DeskShell`, `MainCards`, `MainInboxPins` and `DeskSidebarMenus` in light and dark: one selected row, no agent twice, a title row on every card, the same card edge on every page, and 8px of ground around and between cards.
- `sigo/no-unread-dot` and `sigo/no-dim-unfocused-pane` stay as they are.
