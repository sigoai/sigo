---
id: 0093
title: "Running strip above the composer: the turn and every running subagent, with time, tokens and tools"
group: Chat view (decided 2026-12-09)
date: 2026-12-09
---

# 0093 Running strip above the composer: the turn and every running subagent, with time, tokens and tools

> Partly superseded by [0112](./0112-chat-quiet-by-default.md) (2026-12-11): one unframed working line with the elapsed time; tokens and tools only in the subagent rows, which are folded by default and carry no dot.

## Background

[0033](./0033-chat-generating.md) shows "in progress" only through the card's status icon. With background subagents ([0089](./0089-chat-message-blocks.md)), work goes on long after the turn has scrolled away: the user cannot see from the bottom of the conversation what is still running, for how long, or what it costs. Agent TUIs answer this with a line above the prompt. Board [ChatThread](../ChatThread.dc.html) `activity`.

## Decision

- **Strip above the composer** while the turn or any subagent runs, in a `fill-faint` frame with 28px rows:
  - Header: `Working · <elapsed> · <tokens>` for the current turn. When only subagents run, the header reads `<N> agents running`. The right side shows the agent count and a chevron.
  - One row per running subagent: type, task, `<elapsed> · <tokens> · <tools>`, and an amber dot. Clicking a row scrolls to the subagent's group in the stream and expands it.
- **Collapse**: the chevron folds the strip to its header, with totals on the right (`4 agents · 61.2k tokens`). The fold is remembered per pane on this device.
- A subagent leaves the strip when it finishes; its finish notice appears in the stream (0089). The strip disappears when nothing runs.
- With a request waiting, the strip sits above the request card, so the card stays next to the composer.
- Numbers tick live with tabular figures. Tokens are shown as the agent reports them (`18.4k`); Sigo does not price them.

## Rationale

The bottom of the conversation is where the user's attention is while they wait to type, so that is where "still working, for how long, at what cost" belongs, as in the agents' own TUIs. Rows link to the stream instead of repeating its detail, so the strip stays three lines high even with several agents.

The numbers are available (verified locally 2026-12-09):

- Claude Code writes `usage` on every assistant record in each subagent file (`<session>/subagents/agent-<id>.jsonl`), plus timestamps and tool calls.
- Codex writes `token_count` events with `total_token_usage.total_tokens` into each subagent rollout.

## Superseded old decisions

None. Complements [0033](./0033-chat-generating.md).

## Corresponding check rules

Pending check: no automated check yet; relies on design review.
