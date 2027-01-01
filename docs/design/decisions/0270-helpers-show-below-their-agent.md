---
id: 0270
title: "Helpers show below their agent until they are folded"
group: Main window (decided 2027-01-01)
date: 2027-01-01
---

# 0270 Helpers show below their agent until they are folded

> 2027-01-01, asked for by the owner after comparing the sidebar with Herdr App. Desktop.

## Background

- **Helpers were out of sight.** They showed only while their agent, or one of them, was in front, so nobody saw who worked without opening it.
- **An idle agent stood in `Idle` while its helpers worked.** Only a helper that needs you moved its agent.

## Decision

- **Helpers show below their agent, whatever is in front.**
- **A button on the row of the agent folds and opens them**: a 12px chevron before the time, `Hide helpers` or `Show helpers`. The arrow keys do the same. A click on the row still opens the agent.
- **An idle agent is `Working` while one of its helpers works**, in its group and in its mark. A `Done` agent stays `Done` until it is read. One whose helper needs you needs you.

## Rationale

P1 decides: who works can be seen without a click, and the list no longer changes its length because of what is in front, as [0231](./0231-agent-groups-fold-only-by-hand.md) has it for groups. The list gets longer, and the fold is there for an agent with many helpers.

## Rejected alternatives

- **The mark of the agent stays idle in `Working`**, as in Herdr App. While the helpers are folded, nothing on the row would say why it is there.
- **A chevron at the end of the row**, as on a computer. It moves the mark out of the column of the other marks.

## Superseded old decisions

- [0168](./0168-main-window-one-tree-one-sheet.md): helpers showed only while their parent, or one of them, was open.

## Corresponding check rules

- Rule [M3](../rules/main-window.md). `apps/desktop/src/sidebar/sidebar-model.test.ts` checks the states and the folds, `DeskSidebar.test.tsx` the button.
