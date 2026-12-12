---
id: 0079
title: "Bot session sits in an inset card, like pane cards and Workspace screens"
group: Visual (decided 2026-12-06)
date: 2026-12-06
---

# 0079 Bot session sits in an inset card, like pane cards and Workspace screens

> 2026-12-06, decided by the owner: every main area should read as a card. The Bot session was the last flush screen.

## Background

[0055](./0055-desktop-macos-native-style.md) spread the main area on the canvas with no framed card, taking the Grok desktop Bot interface as a reference. [0070](./0070-workspace-main-area-card.md) revised that for Workspace screens only, so the Bot session stayed flush on `surface-canvas` while the workbench and Workspaces used cards on `surface-ground`.

## Decision

- The Bot session (chat and the first-message screen) renders inside **one inset card** on `surface-ground`: 8px from the top, right and bottom window edges, 12px from the sidebar, `radius-panel`, `surface-card`, a `line-hair` hairline and `elevation-rest`, the same geometry as [0070](./0070-workspace-main-area-card.md).
- The floating name capsule, round tool buttons, 680 max body width, and floating composer from 0055 stay, now inside the card.
- The Bot Home panel is a **second card** beside the chat card, with an 8px gap, not nested inside it.
- The composer opens a **Skills** menu above its leading `+` on Desktop and Web. It lists the current Bot's enabled skills, marks untrusted skills, and inserts the selected slash invocation into the draft. Existing draft text becomes the invocation's prompt, and the draft remains ready to edit or send.

## Consequences

- Revises 0055's "no bordered cards" rule for the Bot session, completing what 0070 started.
- `DeskBotChat` and the `firstMessage` step of `DeskBotNew` updated.
