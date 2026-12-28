---
id: 0188
title: "A Bot is deleted from its row"
group: Main window (decided 2026-12-24)
date: 2026-12-24
---

# 0188 A Bot is deleted from its row

> 2026-12-24, decided by the owner on a comparison page of [DeskSidebarMenus](../DeskSidebarMenus.dc.html). The owner looked for a way to delete a Bot, tried a right click, and found none. Desktop only.

## Background

- [0181](./0181-every-row-can-be-renamed-closed-and-ended.md) and [0184](./0184-closing-ends-and-agents-are-deleted.md) gave every row of the sidebar a way to be put away, except a Bot.
- A Bot could be deleted only in its settings: its page, its name, the gear, `…`.

## Decision

- **The menu of a Bot ends with `Delete…`**, in `danger` after a separator, as the menu of an agent does.
- **It asks once.** `Delete Iris?`, `Its Tasks are assigned to you. Work in progress continues. Its conversation and memory are deleted.`, with the button `Delete Bot`.
- When the Bot is deleted, its page closes. When it could not be deleted, the question stays and says why.
- While its computer is offline the row is off and says so.

## Rationale

[ADR-0114](../../adr/0114-attempts-are-their-own-context.md) changes what happens to work when a Bot is deleted. The owner takes over its Tasks. A terminal that the Bot started still follows the usual cleanup rules when the work ends.

## Rejected alternatives

- **`Bot settings…` in the menu as well.** The page of the Bot is one click away and leads there.

## Not covered

- Web and phone use the same handover copy in their own confirmation controls.

## Superseded old decisions

- [0166](./0166-sidebar-context-menus-and-one-menu-row.md): "Bot rows still have no menu".

## Corresponding check rules

- Rules [M11](../rules/main-window.md) and [D10](../rules/dialogs.md), checked by `DeskSidebar.chrome.test.tsx`.
