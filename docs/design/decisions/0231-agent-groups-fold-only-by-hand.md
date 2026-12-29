---
id: 0231
title: "The groups of Agents fold only by hand, and Done stands above Working"
group: Main window (decided 2026-12-28)
date: 2026-12-28
---

# 0231 The groups of Agents fold only by hand, and Done stands above Working

> 2026-12-28, asked for by the owner after using the desktop app.

## Background

- **`Idle` opened and folded by itself.** It was open only while the agent in front was in it, so choosing another Space made the list below jump. Neither the earlier desktop app nor Herdr App did that.
- **`Done` stood below `Working`.** What has finished waits for a person, what works does not.

## Decision

- **Only a person folds or opens a group.** `Idle` and `Without a tab` start folded, all others start open, and a change of what is in front changes none of them.
- **The order is `Needs you`, `Done`, `Working`, `Snoozed`, `Idle`.**
- **`Done` shows only while an agent is in it.** `Needs you`, `Working` and `Idle` stay with `0` while empty.

## Rationale

P1 decides: a list one clicks in must not move because of a click elsewhere. The agent in front can be out of sight in a folded `Idle`; its tab and its Space still say where one is.

## Rejected alternatives

- **`Idle` open for the agent in front.** It shows the row of that agent, but the list jumps with every change of Space.
- **`Done` with `0`.** Nothing to look at is not worth a row above what works. The groups below it move by one row when the first agent finishes, which is news.

## Superseded old decisions

- [0195](./0195-files-and-agents-read-at-a-glance.md): `Needs you`, `Working`, `Done` and `Idle` were always there, in this order.

## Corresponding check rules

- Rule [M3](../rules/main-window.md). `apps/desktop/src/sidebar/sidebar-model.test.ts` checks the order, the empty groups and the folds; `apps/web/src/features/shell/sidebar/agents.test.tsx` does so for the browser, which has the same list ([0227](./0227-a-navigation-with-three-places.md)).
