---
id: 0069
title: "Workspaces are a Labs feature: footer entry, Workspace switcher in the Task list, no Reviews page"
group: Workspaces (decided 2026-12-06)
date: 2026-12-06
---

# 0069 Workspaces are a Labs feature: footer entry, Workspace switcher in the Task list, no Reviews page

> Superseded by [0227](./0227-a-navigation-with-three-places.md) (2026-12-28) for the entry: Workspaces is a place in the navigation.

> Partly superseded by [0168](./0168-main-window-one-tree-one-sheet.md) (2026-12-22, desktop): Workspaces stays an icon in the account row; its waiting items are cards on Home, and Add phone is in the account menu. The account card in Settings is replaced by [0167](./0167-settings-window-on-s2.md).

> Revised 2026-12-15 by [0146](./0146-explainers.md). The sidebar body also holds `Explainers`.

> 2026-12-06, decided by the owner: Sigo leads as a personal Bot product (consumer, Grok-like). Workspaces stay ([ADR-0033](../../adr/0033-personal-accounts-and-boards.md)) but move out of the sidebar body.

> **Revised 2026-12-06 by [0076](./0076-workspace-top-bar-tasks-documents-designs.md).** The Workspace switcher moves from the Task list title to the Workspace top bar.

## Background

After ADR-0033 the sidebar opened with a personal `Reviews` row and a `Workspaces` section above `Bots`. That made the first screen read as a team tracker. The product leads with personal Bots; Workspaces are a secondary, experimental collaboration feature. Review requests already land in `Inbox` under `Needs you`, so the separate `Reviews` page repeated them.

## Decision

- **Sidebar body is personal only**: Search, `Bots`, `Spaces`, `Inbox`. No Workspaces section, no Workspace color tiles, no `Reviews` row.
- **Footer**: the signed-in footer has no avatar, name, or plan tag. Its left side is a **Labs** group of icon buttons, one per Labs feature (Workspaces today; later ones such as design boards join it). Its right side keeps `Add phone` and Settings. The Workspaces button highlights while a Workspace Task list or Task detail is open and has no badge (attention goes to `Inbox`). The Workspaces icon is a layers glyph, not a Task board, because a Workspace holds Tasks, Documents and Designs ([0076](./0076-workspace-top-bar-tasks-documents-designs.md)). Footer icon buttons show a custom hover hint above the button after about 300 ms (`Workspaces`, `Add phone`, `Settings ⌘,`), the same style as the `⌘K` hint, instead of the slow native `title`.
- **Account in Settings**: like a launcher's settings window, the account is a card at the top of the Settings nav (avatar, name, `Account`, plan tag). It opens `Account and devices`, which leaves the nav list. Settings also gains a `Labs` section with one toggle per Labs feature.
- **Labs toggle**: `Settings > Labs > Workspaces` is on by default. Turning it off hides the footer entry only. Workspace Task rows in `Inbox`, delegation requests, and Task detail breadcrumbs still appear, because they come from Workspaces the person already belongs to.
- **Opening Workspaces** goes straight to the last opened Workspace's Task list. The page title is the **Workspace switcher**: a menu of every Workspace (color tile, lock on private Workspaces, key, a check on the open one), `All Workspaces`, then `New Workspace…` and `Workspace settings`. Members and `Invite` stay in the page header.
- **No `Reviews` page.** A review request is an `Inbox` row under `Needs you` and a timeline item on the Task. Reviewing my own Bot's delivery happens on the decision card in the Bot conversation ([0050](./0050-bot-chat-and-cards.md)). Past decisions stay in each Task's timeline.

## Consequences

- `DeskShell`: `workspaces` keeps `off` / `solo` / `shared`, where `off` means the Labs toggle is off; the default is `solo` because Labs ships on. `boardSelected` is replaced by `workspacesActive`, and `plan` is removed. The footer entry needs a signed-in account (`bots` other than `off`).
- `DeskSettingsNav` gains the account card and the `Labs` item. The `Labs` page is not drawn yet.
- Revises [0054](./0054-cloud-environment-quota.md)'s bottom-left account row.
- `DeskTaskList` gains the `switcher` state. `DeskReviews` is removed.
- Revises [0058](./0058-sidebar-flat-rail.md) (sidebar contents) and ADR-0033's "Inbox and Reviews" section.
