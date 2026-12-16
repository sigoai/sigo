---
id: 0136
title: "Chat background work gets its own strip above the composer; the stream keeps one row where it started"
group: Chat view (decided 2026-12-14)
date: 2026-12-14
---

# 0136 Chat background work gets its own strip above the composer; the stream keeps one row where it started

> 2026-12-14, asked for by the owner: a running background subagent was drawn as a live card inside the turn's activity list, between the "Ran N commands" groups, so background work and the turn's own steps were mixed together. Board: [ChatThread](../ChatThread.dc.html) `activity=agents`, `activity=collapsed`, and `status=open, activity=agents, plan=done`. Revises the presentation in [0121](./0121-chat-background-work-runs-until-its-notice.md); its data rules stay.

## Background

Background work runs on its own clock. It outlives the turn that started it, so it is not a step of that turn. With the live card in the activity list, the reader had to scan past it to follow the turn. Once the turn folded, the live progress was gone, and only the fold line's count was left.

## Decisions

- **The stream keeps one row.** Where a background subagent was started, the turn's activity list shows one ordinary tool row: the subagent mark, "Started in background", the type and description, and a running dot while it runs. No live card. Background commands and monitors keep their rows from 0121.
- **A background strip above the composer.** The strip sits in the bottom stack, below the task board ([0117](./0117-chat-task-board-and-status-line.md)) and above the composer, styled like the task board. It has one row per background item of the conversation: subagents, background commands and monitors.
  - Line 1: the bare mark, the name, the description, then `N tools · elapsed`, the running dot and a chevron.
  - Line 2: the latest action in mono, truncated.
  - Rows are separated by dividers inset 12px on both sides, and a row opens the item's transcript.
- **It follows the work, not the turn.** The strip stays across turns until each item ends. A finished item shows a check and `Finished · 8m 12s`, then leaves. A failed item shows `Failed` in danger and stays until dismissed.
- **Three or more collapse.** With three or more running items, the strip folds into one summary row, `N running in the background`. When opened, about three rows show and the rest scroll. Finished and failed rows do not count toward the three.
- **A finish draws no row (owner, 2026-12-14).** On web, a background task's "completed" notice is not drawn in the stream: the strip shows the finish, the agent's next answer reports it, and the row only added a tall gap before the next turn. It still starts the agent's next turn. Failed and stopped notices and monitor events keep their row. Mobile keeps the row until it has a strip, because its subagent group links to it ("Result below").
- **Counts stay.** The live turn header keeps `· N agents`, and a finished turn's fold line keeps `· N running in the background` (0121).

## Rationale

- Turn steps and background work answer different questions: "what is it doing now in this turn" and "what is still running". Giving background work its own place keeps the turn readable and keeps the progress visible after the turn folds.
- The bottom stack is already where Chat shows state that lasts beyond one message: the task board and the status line.

## Superseded old decisions

- [0121](./0121-chat-background-work-runs-until-its-notice.md): the running subagent card inside the turn's activity list, superseded by the stream row and the strip. Its data rules (running until the finish notice, `TaskStop` ends it, monitors named by their description) stay.

## Corresponding check rules

Pending check: Gallery entries for the strip (running, ended, collapsed) and unit tests for collapse, finished rows leaving, and failed rows being dismissed.
