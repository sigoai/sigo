---
id: 0089
title: "Chat message blocks: compact Markdown, chips and thumbnails, quiet notices, grouped subagents"
group: Chat view (decided 2026-12-09)
date: 2026-12-09
---

# 0089 Chat message blocks: compact Markdown, chips and thumbnails, quiet notices, grouped subagents

## Background

[0029](./0029-chat-messages.md) drew user bubbles, plain assistant prose with inline code, and the `New conversation` divider. [ADR-0012](../../adr/0012-chat-view-from-agent-transcripts.md) also puts Markdown with code highlighting, `@` file references, image paste, system notices and nested subagent summaries in the V1 Chat scope. Board [ChatBlocks](../ChatBlocks.dc.html).

## Decision

- **Markdown stays at chat size.** Headings run 15 / 14 / 13px at weight 600, not document sizes. Code blocks sit on `fill-faint` with a language caption and a `Copy` button and scroll sideways instead of wrapping. Tables get a hairline frame and a `fill-faint` header row. Quotes get a 2px `line` rule. Links and inline code use `accent`.
- **Attachments**:
  - `@` file references become inline chips in the user bubble: `fill-strong`, file icon, monospace name, full path on hover.
  - Pasted images sit above the bubble as right-aligned thumbnails and open in the file peek.
- **Notices**:
  - Compaction is a context boundary, so it uses the `New conversation` divider style (`Context compacted · time`) and expands to the summary that was kept.
  - Interrupted turns, API errors and slash commands are quiet 28px rows in `fg-subtle` with an icon and a time. Only the API error icon takes `danger`.
- **Subagents** are one group on `fill-faint`: type, task, tool count, time and status dot. While running, one line shows the subagent's latest action. Expanded, the group shows at most three nested tools, `N more tools`, and the result.
- **Background subagents** are the same group with `Background ·` in front of the count.
  - Their finish arrives later in the stream, so it gets its own notice where it arrived: a done check, `<Type> finished · in the background, <duration>`, the time, and a two-line result preview.
  - The group itself switches to done and links down to that notice (`Finished at <time> · Result below`).
- **Agent messages** (agents that message each other, as Codex does) are rows with tool-row anatomy, named by agent: `Sent to <agent>` with the message preview, `<agent> replied` with the wait time (expands to the reply), `Waiting for <agent>`, and `Stopped waiting for <agent>` when a wait times out.

## Rationale

Chat lives in a pane card next to terminals, so Markdown must not shout: compact headings keep a long answer readable at 13px body size. Compaction changes what the agent remembers, like `/clear`, so it reads as a boundary rather than a tool call. A subagent can run dozens of tools; showing its latest action and capping nested rows keeps the parent conversation readable while still answering "what is it doing". Most Claude Code subagents run in the background (92 of 99 `Agent` calls in a local sample on Claude Code 2.1.340), so their result lands minutes after the group: the notice puts the result where the main agent reads it, and the link keeps the two connected.

The data exists in both sources (verified locally 2026-12-09):

- Claude Code writes each subagent to `<session>/subagents/agent-<id>.jsonl` with a `.meta.json` (`agentType`, `description`, `toolUseId`, `spawnDepth`, `finished`). The parent holds the `Agent` tool call. Its result is either `completed` (with `totalToolUseCount`, `totalDurationMs`) or `async_launched`, in which case a later `<task-notification>` user message carries the finish.
- Codex 0.174 writes each subagent to its own rollout whose `session_meta.source.subagent.thread_spawn` holds `parent_thread_id`, `depth`, `agent_role` and `agent_nickname`. The parent holds `spawn_agent`, `send_message` and `wait_agent` calls (`wait_agent` returns `message` and `timed_out`).

## Superseded old decisions

None. Extends [0029](./0029-chat-messages.md).

## Corresponding check rules

Pending check: no automated check yet; relies on design review.
