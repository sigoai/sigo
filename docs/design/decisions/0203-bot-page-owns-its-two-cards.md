---
id: 0203
title: "The Bot page owns its two cards: the conversation, and Bot home beside or over it"
group: Bots (decided 2026-12-25)
date: 2026-12-25
---

# 0203 The Bot page owns its two cards: the conversation, and Bot home beside or over it

> Amended by [0238](./0238-a-bot-has-more-conversations-with-its-owner.md) (2026-12-29): Bot home has three pages, `Conversations`, `Tasks` and `Settings`. Its size, place and motion hold.

> Amended by [0225](./0225-a-calm-bot-chat-and-two-pages.md) (2026-12-28): Bot home has two pages, `Tasks` and `Settings`. Its size, place and motion hold.

> 2026-12-25, decided by the owner: Desktop and Web both follow the boards, and share one page. Boards: [`DeskBotChat`](../DeskBotChat.dc.html), [`DeskBotMaterials`](../DeskBotMaterials.dc.html). Technical side: [ADR-0071](../../adr/0071-unified-contextual-right-rail.md).

## Background

- **Bot home filled the whole Desktop window.** It was drawn into a rail that the shell around the page had to provide. The Desktop shell has none, so the panel took all the width and the conversation had none.
- **The boards were redrawn, the code was not.** Desktop and Web still had the centered capsule, the large avatar and the gear of [0133](./0133-unified-flat-right-rail-and-bot-home.md) and [0137](./0137-bot-home-card-and-settings-forms.md).

## Decision

- **The page draws both cards itself**, 8px apart, in every shell. Nothing around it has to provide a place.
- **The title row of the conversation** has the Bot's mark, name and place at the left. The button for Bot home is at its right end and does not move when the panel opens.
- **Bot home starts with its own title row**: `Tasks`, `Materials`, `Settings`, and a `...` menu at the end (amended by [0225](./0225-a-calm-bot-chat-and-two-pages.md) and [0238](./0238-a-bot-has-more-conversations-with-its-owner.md): the pages are `Conversations`, `Tasks` and `Settings`, opened from the title row of the conversation). No avatar, name or gear: the title row beside it says which Bot this is. Rules, Memory, a skill and Import open over the tab they came from, with a way back.
- **Width**: 332px. Its left edge can be dragged, or moved with the arrow keys, from 272px to 472px. The width is remembered on this device for all Bots.
- **Beside or over is decided by the width of the page, not of the window.** Bot home stands beside the conversation while the conversation keeps 480px. Otherwise it lies over it, below the title row, so the same button closes it. A press on the veil, or `Esc`, only closes it, and the focus goes back to the button.
- **Motion**: opening and closing take the `railEnter` and `railExit` springs and can be turned around at any moment. Going to another Bot, and Reduce motion, change at once.
- **What was typed stays.** Unsaved work on a Bot (Rules, Memory, a skill, a routine, an address that is shown once) survives a change of tab, a closed panel, a visit to another Bot and a closed Desktop tab, so closing never asks. It is kept in memory only, and nothing typed for one Bot reaches another.
- **`Show Bot home` and `Hide Bot home` (Option-Command-B)** work on Web and Desktop, and stand in the Desktop View menu.
- **A full page draws its own cards on Desktop too.** The native window draws no frame around a page. It keeps the window controls, the sidebar and what drags the window.

## Rationale

A page that depends on its shell breaks in the next shell. The width of the page is what the person reads in, so with the sidebar folded a smaller window still has room for both cards. One rule serves Web, where the page does not know the native window, and Desktop.

## Rejected alternatives

- **Give the Desktop page a rail of its own.** The smallest change, but the page still depends on what is around it.
- **Draw the Bot page natively.** The conversation, its cards and its settings would exist twice ([ADR-0087](../../adr/0087-native-desktop-workbench-on-nsh.md)).
- **A second Web view for Bot home.** Drafts, focus and the chosen task would have to be kept equal in two pages.

## Not covered

Files stays the right rail of a Space. Phone and tablet follow `IOSBotChat`.

## Superseded old decisions

- [0133](./0133-unified-flat-right-rail-and-bot-home.md): for Bot home, the rail of the shell, the button pinned to the window corner, and the centered capsule.
- [0137](./0137-bot-home-card-and-settings-forms.md): the empty row above the card, the gear and the centered identity.
- [0051](./0051-bot-home-and-sidebar.md): the header of the Bot home page, and settings behind a gear.
- [0159](./0159-desktop-narrow-window-rail-and-sidebar.md): the breakpoints, for Bot home only.

## Corresponding check rules

- `DeskBotChat` and `DeskBotMaterials` in the manifest: a `desktop` state needs a `desktop-native` test, not a browser test.
- The tests measure the width of the conversation with Bot home open, beside and over.
