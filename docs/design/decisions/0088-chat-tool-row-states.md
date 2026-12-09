---
id: 0088
title: "Chat tool rows: six kinds, four statuses, bodies that expand in place"
group: Chat view (decided 2026-12-09)
date: 2026-12-09
---

# 0088 Chat tool rows: six kinds, four statuses, bodies that expand in place

## Background

[0030](./0030-chat-tool-calls-and-thinking.md) fixed the collapsed tool row (28px, chevron, icon, label, summary, dot) but drew only finished commands, file reads and thinking. [ADR-0012](../../adr/0012-chat-view-from-agent-transcripts.md) puts tool calls with their results, thinking and inline diffs for file edits in the V1 Chat scope, so rows also need running, failed and interrupted states and a designed expanded body. Board [ChatToolRow](../ChatToolRow.dc.html).

## Decision

- **Kinds**: `command`, `file` (read), `edit` (Edit, Write, MultiEdit), `search` (Grep, Glob, web search), `thinking`, and `other` (web fetch, MCP and any tool Sigo does not know). Each kind has its own stroke icon; unknown tools never drop out of the stream.
- **Status dot** at the end of the row: running `status-active`, done `status-done`, failed `danger`, interrupted a hollow `status-idle` ring. Finished thinking has no dot. Failed and interrupted rows put the reason at the end of the summary (`Exit 1 · 3 tests failed`, `File not found`, `Interrupted`). (Dot superseded by [0098](./0098-chat-tool-status-on-the-icon.md): status sits on the kind icon.)
- **Expanded body** indents under the kind icon and stays in the stream; it never opens a dialog:
  - command: prompt line plus output on a `fill-faint` code surface;
  - file: numbered, syntax-coloured excerpt;
  - edit: unified inline diff with number and sign columns and `fill-diff-*` line tints; the `+N −M` counts sit on the collapsed row;
  - search: matches grouped by file, each match underlined in `accent`;
  - other: tool input and output as key/value lines;
  - thinking: plain `fg-muted` prose with a hairline on the left.
- **Long content** is cut at about 12 lines. A footer under the surface carries the facts (exit code, duration, line range, match count) and one accent action: `Show all N lines`, or `Open file` / `Open diff`, which open the file peek ([0081](./0081-files-rail-peek-and-file-pane.md)).
- A running command expands to its input and `No output yet`: transcripts append whole blocks ([0033](./0033-chat-generating.md)).

## Rationale

Red already means Needs you on cards and in Inbox ([0008](./0008-agent-status-colors.md)). A failed tool is the agent's problem, not a request to the user, so it takes the `danger` dot and nothing else: no ring and no Inbox entry. Interrupted is not an error either; a hollow idle ring reads as "did not finish" without alarm. Cutting bodies at about 12 lines keeps one tool call from pushing the conversation off screen; the file peek already handles whole files and diffs.

## Superseded old decisions

None. Extends [0030](./0030-chat-tool-calls-and-thinking.md).

## Corresponding check rules

Pending check: no automated check yet; relies on design review.
