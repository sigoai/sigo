---
id: 0271
title: "The agent that changed last is first in its state"
group: Main window (decided 2027-01-01)
date: 2027-01-01
---

# 0271 The agent that changed last is first in its state

> 2027-01-01, asked for by the owner after comparing the sidebar with Herdr App. Desktop.

## Background

- **The agents of a state stood in the order of their Spaces.** With 69 agents in `Idle`, the one that stopped a minute ago was far below ones that had rested for days. No decision asked for that order.

## Decision

- **Grouped by State, the agent whose state changed last is first in its group**, also in `Without a tab`. Reading a finished agent does not count as a change.
- **Grouped by Space, agents stay in the order of their tabs**, and `Pinned` stays in the order of the places.

## Rationale

P1 decides: the work one comes back to is most often the last that stopped, and the time on the row now explains its place. A row moves only when its agent changes state, never because of a click.

## Rejected alternatives

- **The one that waits longest first in `Needs you`.** Fair to the agents, but it is a second order to learn, and Herdr App has one.

## Corresponding check rules

- Rule [M3](../rules/main-window.md). `apps/desktop/src/sidebar/sidebar-model.test.ts` checks the order.
