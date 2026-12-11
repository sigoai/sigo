---
id: 0101
title: "Chat tool calls: two or more in a row fold into one line, live and finished"
group: Chat view (decided 2026-12-10)
date: 2026-12-10
---

# 0101 Chat tool calls: two or more in a row fold into one line, live and finished

> Partly superseded by [0113](./0113-chat-task-board-and-status-line.md) (2026-12-11): plan calls (`TodoWrite`, `update_plan`) no longer draw tool rows; the plan shows in the task board.

## Background

[0030](./0030-chat-tool-calls-and-thinking.md) and [0088](./0088-chat-tool-row-states.md) give every tool call and thinking block its own line. Real turns run dozens of calls between two messages. One exploration (`ls`, `grep`, four Python scripts) filled the pane with twenty-odd lines, half of them `Thinking` with nothing to open, because Claude Code writes thinking blocks whose text is omitted. The messages the user reads got pushed apart.

Other agent apps fold these runs. Claude Code folds consecutive reads and searches into one line ("Reading…" while live, "Read 3 files, searched for 2 patterns" when done, "· 1 failed" on failures) and, in fullscreen, a whole tool group into a line headed by the running call. Its desktop app folds a batch into "Ran 7 commands" with a chevron. The Codex CLI shows consecutive reads, listings and searches as one "Exploring" / "Explored" entry, and its transcript view folds tool groups into "Ran 4 commands" or "Explored files · ran 2 commands". Board [ChatToolGroup](../ChatToolGroup.dc.html).

## Decision

- **Fold from two**: two or more consecutive tool calls (thinking included) show as one 28px line with a chevron. A lone call keeps its own row ([0088](./0088-chat-tool-row-states.md)).
- **The line says what ran**: counts by kind, in a fixed order, past tense: "Ran 3 commands, read 1 file, edited 2 files, searched for 1 pattern, used 1 tool". Thinking is not counted; a run of thinking alone reads "Thought 2 times". Interrupted calls are not counted as run.
- **Live too**: while a call runs, the group stays folded. The icon becomes the spinner, the counts cover finished calls only, and the running call's label follows in subtle text, so the line always shows what the agent is doing now.
- **Failures stay visible**: "· N failed" in danger follows the counts, and a finished group with a failure tints its icon danger (status on the icon, [0098](./0098-chat-tool-status-on-the-icon.md)). Open, the count turns `fg-muted`, because danger on the open line's `fill-hover` misses 4.5:1 in light and the failed row below carries the danger. "· N interrupted" follows in subtle text.
- **Open shows the calls**: the chevron opens the group in place; the calls list underneath as ordinary tool rows, indented 18px so their chevrons sit under the group's icon. A group the user opened stays open as calls arrive.
- **Empty thinking is dropped**: a thinking block with no text has nothing to show, so it gets no row and does not count toward a group.
- **Icon**: a layers mark for the group; the running spinner and the danger tint follow [0098](./0098-chat-tool-status-on-the-icon.md).

## Rationale

The messages are what the user reads; the calls are how the agent got there. Folding by default keeps a turn to its messages and one line per stretch of work, and the line still answers "what did it do" and "what is it doing now" without opening anything. Counting by kind and naming the running call follow the two apps users know, so the line reads the same way. Folding from two rather than more keeps one rule: any stretch of work is one line.

## Superseded old decisions

[0030](./0030-chat-tool-calls-and-thinking.md) and [0088](./0088-chat-tool-row-states.md) still define a single row and its body; inside a group, rows show only once it is open.

## Corresponding check rules

Pending check: no automated check yet; covered by `chat-tool-group` in the gallery and the Chat UI end-to-end test.
