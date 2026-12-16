---
id: 0149
title: "Chat display: the agent's text and its runs stay in place, the live run opens, a changes card ends the turn, and a Detailed view shows everything"
group: Chat view (decided 2026-12-16)
date: 2026-12-16
---

# 0149 Chat display: the agent's text and its runs stay in place, the live run opens, a changes card ends the turn, and a Detailed view shows everything

> 2026-12-16. Revises how finished turns fold in [Decision 0102](./0102-chat-finished-turns-fold-their-work.md), the edit previews after the fold line in [0119](./0119-chat-composer-row-menus-live-row-and-edit-diffs.md) §4, the working stream and live row of [0120](./0120-chat-working-text-only-and-settings-after-the-turn.md) §1, the changes row of [0117](./0117-chat-task-board-and-status-line.md) §5 and [0146](./0146-chat-quality-pass-light-composer-and-copy-check.md), and the thinking rows of [0101](./0101-chat-tool-calls-fold-into-groups.md). Web and Desktop; iOS and Android follow with their own boards.

## Background

The owner found that Chat hid too much. While the agent worked, every call of the turn sat behind the live row. Once the turn ended, everything before the last call folded into `Worked for`, including what the agent had said along the way.

The owner asked Chat to follow the Claude app. Its Code tab renders Claude Code sessions with a renderer bundled in the app (`Claude.app`, version 19.9903). That renderer and the [desktop docs](https://code.claude.com/docs/en/desktop#switch-view-modes) show how the Normal view works:

- It keeps every text response.
- It shows each run of calls as one summary line in its place, for example "Read 3 files, edited a file, ran 2 commands".
- The newest run is live, and it settles into its summary line when it ends.
- Thinking is hidden.
- Hook output, errors and compaction are notices.
- A per-turn card lists the files the turn changed.

The same rules apply to every agent: an adapter only translates its agent's records, and one shared layer decides what shows (an ADR for that layering follows).

## Decision

### The stream (Normal view)

- **Text stays.** The agent's messages between runs show where they were written, while it works and after the turn. Nothing folds the turn, so there is no `Worked for` line.
- **A run is one line in its place.** A run is the consecutive calls between two of the agent's messages. It shows as one group line in its place (0101 wording), 14/20 `fg-subtle` with a chevron after the words.
  - When calls failed or were stopped, the line ends in `(1 failed)` or `(1 stopped)`.
  - A lone call keeps its own row.
- **The live row is the run in progress.**
  - It is the stream's last row while the agent works. It shows the call in flight, or `Thinking`, with the time since the user's message and the count of running subagents (0120).
  - It opens to this run's calls so far, one row each. A background subagent's start is one of them, and its progress stays in the background strip (0136).
  - When the agent writes again or the turn ends, the run settles in place as its group line.
- **No separate edit previews.** Edits stay in their run's line. The changes card lists them, and a file in it opens that file's diff.
- **Thinking is hidden in Normal.**

### The end of a finished turn

- **Changes card.**
  - The turn's edited files, its subagents' included, sit in a card after the answer: `radius-card` with a `line-hair` outline.
  - The header reads `Edited 2 files +18 −4`, with `Undo` and `View changes` on the right.
  - Below the header there is one 30px row per file: the name in `fg`, the folder in `fg-subtle`, and the counts on the right.
  - A file row opens the file peek on its diff. `View changes` opens the Changes view ([0038](./0038-changes-view.md)).
  - `Undo` shows on the latest turn only. It sends the agent a message asking it to restore those files, as the Claude app does, so it works with every agent. It is not a checkpoint restore.
- **Time.** Under the answer, the hover row shows the time and how long the turn took: `09:46 · Worked 4m 12s`.

### Notices

These are quiet rows, the same for every agent:

- **Hook output**: `Stop hook · pnpm format · Formatted 2 files`. A blocked message reads `Message blocked by a hook · <reason>`, with a `danger` mark.
- **Errors**: every agent's API and turn errors use the error row. An agent's error never shows as its message text.
- **Slash commands**: a command's output shows in full under its row, in a mono 12/18 `fill-faint` block. It folds past 8 lines.
- **Compaction**: the compaction divider says how much it compacted when the agent records it (`Context compacted · from 120k tokens`).

### Detailed view

- **Switching.** `Chat view` in the pane menu (Normal · Detailed) switches the pane, and so does Ctrl+O while Chat has focus. The choice is kept per pane.
- **What Detailed shows.** Nothing folds:
  - Thinking is an open `Thought for 8s` line over its text, 13/20 `fg-subtle`, with a 1px `line` rule on the left.
  - Every call is its own row, open to its result in the mono block.
- **No other views.** The Claude app's Focus and Thinking views are not added.

### Unchanged

- Subagent groups.
- The task board and `Completed 4 tasks`.
- The background strip.
- The request card.
- Queued messages.

## Rationale

- **Text and runs in place.** The agent's own words carry the story of a turn. Folding them into `Worked for` hid that story. Leaving each run as one line in its place keeps the session readable, and the detail stays one click away.
- **A live row that opens.** It shows progress in the place where the run will settle, so nothing jumps when the run ends.
- **A changes card.** It answers the most common question after a turn, which files changed, without opening each edit.
- **Two views.** Two cover reading and debugging. More views would add a choice few people make.

## Rejected alternatives

- **A Thinking view, as in the Claude app.** Detailed covers the case.
- **A Total row in the changes card.** The header already holds the total.
- **Keeping the first lines of each edit after the turn.** It repeats the card and makes long turns longer.
- **Undo as a checkpoint restore.** Each agent stores checkpoints differently, or not at all.

## Consequences

- **Boards.**
  - ChatThread: the stream, the live row and the changes card.
  - ChatBlocks: the finished turn and notices, plus a new `detailed` block, which is not built yet.
  - PaneCard: the `Chat view` menu item.
- **Code.**
  - The display rules move into the shared Chat layer, so Web and mobile agree. Today some rules exist only in the web UI.
  - Adapters stop hiding output: hook output, full command output, errors and thinking reach the shared layer, and the view decides.
  - The Claude adapter strips `<system-reminder>` text from tool results.
  - `apps/web/src/ui/chat-thread.spec.md` is updated with the code.
