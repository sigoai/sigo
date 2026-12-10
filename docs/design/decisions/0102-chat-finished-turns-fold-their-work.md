---
id: 0102
title: "Chat turns: once the agent finishes, the work folds into one line above the answer; messages show time and Copy on hover"
group: Chat view (decided 2026-12-10)
date: 2026-12-10
---

# 0102 Chat turns: once the agent finishes, the work folds into one line above the answer; messages show time and Copy on hover

## Background

[0101](./0101-chat-tool-calls-fold-into-groups.md) folds runs of tool calls, but a finished turn still keeps every step: the agent's running commentary, each tool group, the thinking. Scrolling back through a session meant reading past the work to find what the agent concluded. In the Codex app, a turn shows its steps while it runs and, once it finishes, only the final answer, with "Worked for …" marking the work; the Codex CLI likewise closes a turn with "Worked for …" after the final response. Both apps also show a message's time and Copy when the pointer rests on it. Board [ChatBlocks](../ChatBlocks.dc.html) `block=turn`.

## Decision

- **A turn** is the user's message and everything the agent writes until the next one. A message the user sends while the agent works counts as theirs and starts a new turn. A New conversation divider also ends a turn, and so does a background task's finish notice that starts the agent again. A compaction during the work, or a finish notice that arrives while the agent works, is one of the turn's steps and folds with them; a compaction after the agent answered falls between turns. A turn whose only step is a compaction folds nothing.
- **Live, nothing changes**: while the agent works or waits on a request, the current turn shows every step as it arrives ([0101](./0101-chat-tool-calls-fold-into-groups.md) still folds tool runs).
- **Finished, the work folds**: the answer is the agent's last messages after its last tool call or thinking. Everything before it in the turn folds into one left-aligned line, "Worked for 4m 12s", in `fg-subtle` 12px with a chevron and a hairline to the right. The time runs from the user's message to the turn's last record. Opening the line shows the steps in place, on a hairline rule to their left; it stays open as new turns arrive. A turn with nothing before its answer folds nothing; a turn that ended on a tool call folds everything.
- **Message actions**: hovering or focusing the user's bubble, or a finished turn's answer, shows a row under it: the time (`HH:MM`) and Copy. Under the user's bubble the row is right-aligned, time first; under the answer it is left-aligned, Copy first. The row keeps its height while hidden. The steps of a turn, live or inside an open fold, have no actions and no row, so a running turn stays compact.
- **Not included**: rating, read aloud and editing a sent message. Claude Code takes no rating from Chat, and a message already typed into the terminal cannot be edited; rewinding is a terminal command.

## Rationale

The answer is what the user came back for; the steps are how the agent got there. Folding them once the turn ends keeps a session readable as a list of questions and answers, while the live turn still shows progress. The line keeps the work one click away, so nothing the agent did is hidden for good. Left alignment sets the line apart from the centred boundaries, which mark the conversation, not a turn.

## Superseded old decisions

None. [0030](./0030-chat-tool-calls-and-thinking.md), [0088](./0088-chat-tool-row-states.md) and [0101](./0101-chat-tool-calls-fold-into-groups.md) describe the steps, which now show inside an open fold once a turn ends.

## Corresponding check rules

Pending check: no automated check yet; covered by `chat-blocks` in the gallery and the Chat UI end-to-end test.
