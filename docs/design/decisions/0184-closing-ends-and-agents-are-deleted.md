---
id: 0184
title: "Closing ends, agents are deleted, and several can be selected"
group: Main window (decided 2026-12-22)
date: 2026-12-24
---

# 0184 Closing ends, agents are deleted, and several can be selected

> 2026-12-24, decided by the owner on the boards [DeskSidebarMenus](../DeskSidebarMenus.dc.html) and [MainUndoClose](../MainUndoClose.dc.html), with herdr-app as the example. Desktop only. It changes what closing does in [0181](./0181-every-row-can-be-renamed-closed-and-ended.md) and how long a close can be undone in [0153](./0153-close-keys-and-repeatable-undo.md).

> Partly superseded by [0230](./0230-a-row-of-agents-has-no-delete-under-the-pointer.md) (2026-12-29): a row has no `Delete` button under the pointer.

## Background

- The list said `Agents 41`, and 35 of them were idle. No tab showed any of them: every one was left behind by a closed tab, or was started without one.
- herdr-app showed none of them on the same computer. There, closing a tab ends its programs, and an agent without a tab is not listed.
- Getting rid of them went one by one, or for a whole group at once.
- `End` and `Delete` were taken for two actions. They are one: the program stops, and its terminal leaves the list.

## Decision

### Closing ends

- **Closing a tab, a pane or a Space ends the programs in it.** They end when the notice goes, after 5 seconds. Until then `Undo` and `⇧⌘T` bring back the same running program.
- **It asks first only while an agent in it works or waits for you.** The question names the agent: `Close this tab?`, `Fix login is still working. Closing ends it.` Nothing else asks.
- The notice says `Closed zsh`, `Closed 3 terminals` or `Closed sigo and its 3 agents`, with `Undo`. It has no `End them…`.
- A program that is shown again before the notice goes, in a tab or a Peek, is not ended.
- When Sigo quits before the notice goes, the programs run on.
- When a program does not end, a notice says `Could not end 1 program`.
- Menus say `Close`. `Close and keep running`, `End…` on a tab and `End terminal` are gone.
- `⇧⌘T` opens closes whose programs still run, and closed files. A close whose programs ended is not kept.

### Delete

- An agent in the list has `Delete…`, which replaces `End…`. It asks once, and says that the files it changed stay.
- The button is also at the end of a row while the pointer is on it, where the time is.

### Several agents

- `⌘`-click adds an agent or lets go of it, `⇧`-click takes everything from the last one to it, and `Esc` lets go of all. A plain click opens an agent and lets go of the others. `⌃`-click is a right click on a Mac, so it does not select.
- A bar at the end of the list says `3 selected`, with `Delete…` (`⌘⌫`) and `×`, as in the Task list.
- A right click on one of them opens one menu for all: `Pin`, `Mark as read`, `Remind in 1 hour`, `Delete 3…`. On any other row it lets go of them first.
- Only what can be seen is selected. An agent that leaves the list, or whose group is folded, is let go of.

### Agents without a tab

- Idle agents that no tab shows, and those done for more than a day, are one folded group at the end, `Without a tab`. It is not in the number beside `Agents`. Its menu is that of `Done` and `Idle`.
- A click shows one over the page, in a Peek, and `⌘⏎` puts it beside the panes.
- What needs you, works, or was done today stays in its own group, with or without a tab. A pinned agent stays in `Pinned`.
- An agent of another computer is in it only once the tabs there are listed, so `Delete all` never takes one whose tab is not known yet.

## Rationale

People close what they are done with. When that leaves a program behind, the list fills with things nobody asked for, and hiding them, as herdr-app does, still leaves them running. Five seconds with `Undo` protect from a slip without a question every time.

## Rejected alternatives

- **Ending at once, as herdr-app does.** A slip of `⌘W` would lose a session for good.
- **Asking on every close.** Closing is frequent, and most of what is closed is idle.
- **Asking while any program runs.** A shell with a server in it would ask every time, and starting that again is cheap.
- **Hiding agents without a tab.** They use memory, and one of them can need you.
- **Deleting idle agents after some time.** Work that a person means to come back to would be gone.
