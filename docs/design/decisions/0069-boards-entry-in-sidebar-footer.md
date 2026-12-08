---
id: 0069
title: "Spaces are a Labs feature: footer entry, Space switcher in the Task list, no Reviews page"
group: Spaces (decided 2026-12-06)
date: 2026-12-06
---

# 0069 Spaces are a Labs feature: footer entry, Space switcher in the Task list, no Reviews page

> 2026-12-06, decided by the owner: Sigo leads as a personal Bot product (consumer, Grok-like). Spaces stay ([ADR-0033](../../adr/0033-personal-accounts-and-boards.md)) but move out of the sidebar body.

> **Revised 2026-12-06 by [0076](./0076-space-top-bar-tasks-pages-designs.md).** The Space switcher moves from the Task list title to the Space top bar.

## Background

After ADR-0033 the sidebar opened with a personal `Reviews` row and a `Spaces` section above `Bots`. That made the first screen read as a team tracker. The product leads with personal Bots; Spaces are a secondary, experimental collaboration feature. Review requests already land in `Inbox` under `Needs you`, so the separate `Reviews` page repeated them.

## Decision

- **Sidebar body is personal only**: Search, `Bots`, `Projects`, `Inbox`. No Spaces section, no Space color tiles, no `Reviews` row.
- **Footer**: the signed-in footer has no avatar, name, or plan tag. Its left side is a **Labs** group of icon buttons, one per Labs feature (Spaces today; later ones such as design boards join it). Its right side keeps `Add phone` and Settings. The Spaces button highlights while a Space Task list or Task detail is open and has no badge (attention goes to `Inbox`). The Spaces icon is a layers glyph, not a Task board, because a Space holds Tasks, Pages and Designs ([0076](./0076-space-top-bar-tasks-pages-designs.md)). Footer icon buttons show a custom hover hint above the button after about 300 ms (`Spaces`, `Add phone`, `Settings ⌘,`), the same style as the `⌘K` hint, instead of the slow native `title`.
- **Account in Settings**: like a launcher's settings window, the account is a card at the top of the Settings nav (avatar, name, `Account`, plan tag). It opens `Account and devices`, which leaves the nav list. Settings also gains a `Labs` section with one toggle per Labs feature.
- **Labs toggle**: `Settings > Labs > Spaces` is on by default. Turning it off hides the footer entry only. Space Task rows in `Inbox`, delegation requests, and Task detail breadcrumbs still appear, because they come from Spaces the person already belongs to.
- **Opening Spaces** goes straight to the last opened Space's Task list. The page title is the **Space switcher**: a menu of every Space (color tile, lock on private Spaces, key, a check on the open one), `All Spaces`, then `New Space…` and `Space settings`. Members and `Invite` stay in the page header.
- **No `Reviews` page.** A review request is an `Inbox` row under `Needs you` and a timeline item on the Task. Reviewing my own Bot's delivery happens on the decision card in the Bot conversation ([0050](./0050-bot-chat-and-cards.md)). Past decisions stay in each Task's timeline.

## Consequences

- `DeskShell`: `boards` keeps `off` / `solo` / `shared`, where `off` means the Labs toggle is off; the default is `solo` because Labs ships on. `boardSelected` is replaced by `boardsActive`, and `plan` is removed. The footer entry needs a signed-in account (`bots` other than `off`).
- `DeskSettingsNav` gains the account card and the `Labs` item. The `Labs` page is not drawn yet.
- Revises [0054](./0054-cloud-environment-quota.md)'s bottom-left account row.
- `DeskTaskList` gains the `switcher` state. `DeskReviews` is removed.
- Revises [0058](./0058-sidebar-flat-rail.md) (sidebar contents) and ADR-0033's "Inbox and Reviews" section.
