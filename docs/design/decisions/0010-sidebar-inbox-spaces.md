---
id: 0010
title: "Sidebar: Spaces on top, Inbox below"
group: Information structure
date: 2026-11
---

# 0010 Sidebar: Spaces on top, Inbox below

> Partly superseded by [0168](./0168-main-window-one-tree-one-sheet.md) and [0169](./0169-one-main-line-and-home.md) (2026-12-22, desktop): the sidebar is one tree of computers, their Spaces and agents, and what waits is the stack on Home. Mobile and iPad keep this decision.

## Context

Desktop, iPad and phone have different screen space; the information structure should be consistent yet adapted to each.

## Decision

Desktop, browser workbench and iPad sidebar: Spaces on top, Inbox below. Both sections are visible at the same time, each can be collapsed and scrolled, and section headers are fixed. Spaces is sized to its content, up to 45%, and scrolls within its section when it overflows; Inbox takes the remaining height. When Spaces is collapsed, Inbox moves up (SIGO-302). "Done" defaults to a one-line count. Spaces lists only real Spaces from the shared layout, grouped by the checkout each Space lives in: a Space tied to a worktree is indented under the first main-checkout Space of its repository, and other main-checkout Spaces stay at the top level ([ADR-0022](../../adr/0022-worktree-space-grouping.md), SIGO-198). Worktrees with no Space on disk do not appear; they are opened or created from the worktree entry. On phones there is no room, so bottom tabs Inbox / Spaces are used, with the same names as desktop; once Bots is added, it becomes Inbox / Bots / Spaces ([0053](./0053-mobile-bots.md)). The Bots section of the sidebar sits above Spaces ([0051](./0051-bot-home-and-sidebar.md)). Above Bots come the Workspace switcher and the `Tasks` and `Reviews` rows ([0064](./0064-workspace-boundary-and-sidebar.md)); Inbox also holds Task rows for the current Workspace ([0067](./0067-delivery-and-review.md)).

### Locating a pane from Inbox in the workbench

When an Inbox item is opened in the current window of the desktop or browser workbench, enter the Space and tab where the target terminal lives, show all panes of that tab, and hand keyboard focus to the target pane. The four groups (Needs you, In progress, Done, Idle) all use the same rule. If the current tab is in single-pane maximized state, the click shows the full split, even when the target is the pane being maximized.

When several panes show the same terminal, prefer the pane in the current tab, then the pane in the current Space, and finally the first matching pane in shared layout order. If the target is already focused, focus is kept. After clicking, locate using the synced layout first; on first load, follow [ADR-0025](../../adr/0025-unified-workbench-scene-handoff.md): select on the next frame for feedback and keep the current workbench picture. If no matching pane is confirmed, open the standalone terminal page.

Navigation uses the address of the target Space. This window's opening locates the specific tab and pane; refreshing or sharing that address opens by the existing rules for Space addresses. Quick reply, `⌘J`, `⌘K`, existing standalone terminal links, and the phone all open with their existing behavior.

### Sidebar highlight follows the current pane

The desktop and browser workbench use a selected background to highlight both the current Space row and the Inbox row for the focused pane, following the sidebar interaction of the Herdr App. When Inbox is clicked, a pane is focused directly, focus is moved with a shortcut, or a tab is switched, the highlight follows the pane actually focused. If the focused pane has no matching Inbox row, only the current Space is highlighted. When the matching row moves to another status group, the highlight follows that row. When a child Agent row matches, that child row is highlighted. Collapsing, filtering and scrolling follow the sidebar's existing behavior; when an item reappears, the highlight is computed from the current focus. The standalone terminal page highlights the corresponding Inbox row.

When the target picture is ready, the picture, focus and highlight switch in the same frame. When the target is not ready yet, the bottom-right shows "Opening…" as feedback, keeping the old picture and the original highlight. If preparing the target picture fails, the original picture and highlight are kept.

### Jump entry points

The sidebar no longer has a full-row "Jump to terminal or Space" input. `⌘K` is the main entry point. The desktop and browser workbench place a magnifier icon button in the sidebar header, to the left of the collapse-sidebar button, with a hover hint showing `⌘K`. On iPad, a 44pt magnifier button sits on the right of the Spaces section header, and `⌘K` also goes there directly when a keyboard is attached. The "⌘K Commands" on the right of the bottom bar is kept. Phones keep the existing entry in the bottom tabs.

## Rationale

Spaces is the most-clicked part of the sidebar: switching repositories and switching worktrees both start here. Inbox is mostly for looking at; "Needs you" has its own `⌘J` shortcut and does not depend on position. The most-clicked item goes in the top-left corner, where it is easiest to hit.

The Spaces list is short and its content barely changes; Inbox items keep being added, removed and changing status. Stable content goes on top, with each row in a fixed position, which builds muscle memory. Previously Spaces sat at the bottom, so every time Inbox grew it squeezed Spaces' area and the Space rows moved. The Herdr App likewise puts Spaces on top, so users switching between the two find the same content in the same place.

With Inbox moved down, the "an Agent needs you" signal is kept by the count badge on the Inbox section header and by `⌘J`.

The jump input box is almost never clicked; people actually open it with `⌘K`, so the full-row box only served as a shortcut hint while taking up a row above Spaces. With an icon, the shortcut hint is carried by the hover tip and the bottom bar; touch screens have no shortcuts, so the icon stays as a fallback entry point.

After finding the terminal to pick up from Inbox, users can type right away while still seeing the other terminals and context in the original split. For terminals that have been removed from the layout but are still running, the standalone terminal page provides a way to pick them up.

## Superseded decisions

- Sidebar with Inbox on top and Spaces docked at the bottom (up to 45%) (2026-11; the original decision gave no separate rationale): changed to Spaces on top; see the rationale above (SIGO-302).

## Corresponding check rules

Sidebar sectioning relies on design review. Inbox navigation is checked by [native Desktop workbench layout acceptance](../../../tooling/tests/desktop-native-workbench-layout.spec.ts).

## Revision

- 2026-12-06: SIGO-391 Workspace collaboration adds the Workspace switcher and `Tasks` / `Reviews` rows at the top of the sidebar ([0064](./0064-workspace-boundary-and-sidebar.md)) and Task rows in Inbox ([0067](./0067-delivery-and-review.md)). Spaces above Inbox is unchanged.
- 2026-12-06: [0069](./0069-workspaces-entry-in-sidebar-footer.md) replaces the Workspace rows of 0064. The sidebar body is Bots, Spaces, and Inbox again; Workspaces open from a footer icon and there is no `Reviews` row.
