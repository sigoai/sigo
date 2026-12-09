---
id: 0098
title: "Chat tool rows: status on the kind icon, not a dot at the end of the row"
group: Chat view (decided 2026-12-09)
date: 2026-12-09
---

# 0098 Chat tool rows: status on the kind icon, not a dot at the end of the row

## Background

[0088](./0088-chat-tool-row-states.md) put a status dot at the end of every tool row. In the reading column ([0096](./0096-chat-reading-column.md)) a short summary leaves the dot several hundred pixels away from the call it belongs to, so it reads as stray decoration, and a column of green dots repeats "done" on almost every row. Board [ChatToolRow](../ChatToolRow.dc.html).

## Decision

- **No mark at the end of the row.** Status sits on the kind icon at the start, where the eye begins the row:
  - running: a 13px spinner in `status-active` takes the icon's place;
  - failed: the icon turns `danger`; the summary still ends with the reason (`Exit 1 · 3 tests failed`);
  - done and interrupted: the icon stays `fg-muted`. The summary already says the result (`412 passed`, `128 lines`) or `Interrupted`.
- The status is still read out to screen readers with the row.
- Everything else in 0088 stands: kinds, expanded bodies, the 12-line cut, footers.

## Rationale

Success is the normal case, so it stays quiet; only the states that need attention (still running, failed) change how the row looks, and they change it next to the tool's name. A failed tool keeps `danger` and nothing louder, as 0088 decided, because it is the agent's problem, not a request to the user.

## Superseded old decisions

The status dot at the end of the row in [0088](./0088-chat-tool-row-states.md), including the hollow ring for interrupted.

## Corresponding check rules

Pending check: no automated check yet; relies on design review.
