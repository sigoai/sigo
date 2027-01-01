---
id: 0239
title: "The foot of the sidebar has two icons: Tasks and Settings"
group: Main window (decided 2026-12-29)
date: 2026-12-29
---

# 0239 The foot of the sidebar has two icons: Tasks and Settings

> 2026-12-29, decided by the owner after a second look at a navigation with three places, which was taken off main. The rest of the sidebar stays as it is.

> Amended by [0268](./0268-a-device-that-waits-stands-in-the-middle.md) (2027-01-01): the name stands at the left again and opens a menu, and Tasks is beside Settings.

> Amended by [0272](./0272-the-browser-has-the-desktop-window.md) (2027-01-01): the browser has Tasks and Settings at the foot too.

## Background

- **The name of the person took the whole row.** It says what the person already knows, and stood in front of a menu whose parts are all in Settings.
- **The icon of Workspaces was a stack of layers.** Nobody could tell that Tasks and Documents are behind it, and the word is easy to confuse with Spaces, right above it.
- **A column of icons at the left edge** was built and dropped: it took 72px from every page for three icons, and split one piece of work over three places.

## Decision

- **Left: Tasks, a board with three columns.** It opens the Workspace used last. Projects and Documents are one click away on that page. It is selected while a page of a Workspace is in front, and has the red dot while somebody in a Workspace waits for you.
- **Right: Settings, a gear.** It has the red dot while this computer needs attention or a device waits for approval, and then opens that page.
- **No avatar, no name and no menu.** Who is signed in, `Sign out` and `Add phone` are in Settings.
- **Signed out, `Sign in` stands in the place of Tasks.** Settings does not move.
- **Explainers has no icon.** One is found by its name in the palette or in its Workspace, and the page of an Explainer leads to the list.
- **The word Workspaces is not in the sidebar.** The thing keeps its name where one is made, shared or set up.

## Rationale

The foot is the only part of the sidebar that never scrolls. Two icons that are understood without a word are worth more there than a name and a menu.

## Rejected alternatives

- **A row `Tasks` with a word at the top.** It takes a line from the work in progress.
- **An icon for Projects or Documents too.** Both belong to the same Workspace, so they would open nearly the same page.
- **Keeping the layers icon.** It says how things are kept, not what is there.

## Not covered

- Nothing. The browser was left open here and is settled by [0272](./0272-the-browser-has-the-desktop-window.md).

## Superseded old decisions

- [0168](./0168-main-window-one-tree-one-sheet.md): the account row, its menu, and the icons of Explainers and Workspaces beside it.
- [0179](./0179-tabs-on-top-places-and-agents.md): the red dots on the icons of Workspaces and Explainers and on the account row. They are now on Tasks and Settings.

## Corresponding check rules

- Rule [M4](../rules/main-window.md), checked by eye.
