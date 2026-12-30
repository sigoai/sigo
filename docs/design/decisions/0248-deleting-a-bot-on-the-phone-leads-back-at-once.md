---
id: 0248
title: "Deleting a Bot on the phone leads back to the list at once"
group: Bots (decided 2026-12-30)
date: 2026-12-30
---

# 0248 Deleting a Bot on the phone leads back to the list at once

> 2026-12-30, decided by the owner after seeing the board. Board: [`IOSBotsList`](../IOSBotsList.dc.html), states `deleting` and `deleted`.

## Background

After `Delete` was confirmed, the settings of the Bot stayed open without a sign until the computer had answered. Then the pages closed, and nothing said that the Bot was gone. It felt slow and unfinished.

## Decision

- **Confirming leads back to the list at once.** The row of the Bot turns gray, says `Deleting…` with a spinner, and cannot be opened.
- **When the computer has deleted it, the row goes** and `Nova deleted` stands above the tabs for some seconds.
- **If that fails, the row is as before** and a message of the system says so. The draft of the chat is kept until the Bot is gone.

## Rationale

- P2: the state is where the Bot is, in the list, and not in a page about something that will not exist.
- The question before it already says that this cannot be undone, so the notice has no `Undo`.

## Rejected alternatives

- **Taking the row away before the computer has answered.** It would come back when the computer cannot be reached.
- **A spinner on `Delete…` in the settings.** The person would still wait on a page that is about to go.
