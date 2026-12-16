---
board: ChatBlocks
---

# ChatBlocks (Pending Implementation)

The blocks of the Chat stream besides plain prose and tool rows: Markdown, attachments in user messages, system notices, and subagent summaries. Board [ChatBlocks](../../design/ChatBlocks.dc.html), design decisions [0029](../../design/decisions/0029-chat-messages.md) and [0089](../../design/decisions/0089-chat-message-blocks.md). They render inside [ChatThread](../../../apps/web/src/ui/chat-thread.spec.md); move this spec next to the code once the blocks are implemented.

## Structure

Same column as ChatThread: body 13 / 20, 14px between stream entries, user bubbles right-aligned on `fill-regular` with `radius-bubble`, max width 78%.

- **Markdown** (assistant text, one `article`, 10px between blocks):
  - Headings stay small: `#` 15 / 22, `##` 14 / 20, `###` 13 / 20, all weight 600, 4px extra space above.
  - Lists indent 18–20px with 2px between items. Inline code: `fill-regular`, `radius-inner`, `accent`, monospace 12px. Links: `accent`, no underline.
  - Code block: `figure` on `fill-faint` with a 0.5px inset `line-hair` ring and `radius-row`. A 28px caption shows the language (monospace 11px `fg-subtle`) and a quiet `Copy` button; the code is monospace 12 / 18 with `syntax-*` colours, padding 8 / 12, scrolling sideways instead of wrapping.
  - Table: 12 / 18 in a `radius-row` frame with a `line-hair` ring, header row on `fill-faint` in `fg-muted` weight 500, `line-hair` row rules, cells padded 5 / 10; wide tables scroll sideways inside the frame.
  - Blockquote: 12px left padding, 2px `line` rule, `fg-muted` text.
- **Attachments** (user messages):
  - `@` file references render as inline chips in the bubble: 20px high, `fill-strong`, `radius-inner`, 11px file icon in `fg-subtle`, file name in monospace 11.5px. The full path is the tooltip.
  - Pasted images sit above the bubble, right-aligned, as 152 × 96 thumbnails with `radius-row` and a 0.5px `line-hair` ring, 6px apart. Clicking one opens it in the file peek.
- **Notices**:
  - Compaction is a boundary like `New conversation`: `line-hair` rules on both sides of `Context compacted · time` (11px `fg-subtle`) with a chevron. Expanding shows the kept summary on `fill-faint`, `radius-row`, 12 / 18 `fg-muted`.
  - Other notices are quiet 28px rows, padding 0 / 8, 12px `fg-subtle`: icon, text, time on the right. Interrupted uses a stop icon; an API error uses a `danger` warning icon with the error name in `fg` and the retry state after it; a slash command shows the command in monospace `fg` and its effect.
- **Subagent**: a group on `fill-faint` with a 0.5px inset `line-hair` ring and `radius-row`.
  - 32px header: chevron, branch icon, agent type (`fg`, weight 500), task (`fg-subtle`, truncated), `N tools · time`, status dot.
  - While running, one 11px `fg-subtle` line under the header shows the latest action.
  - Expanded: nested 24px tool rows behind a `line-hair` rule, at most three, then an accent `N more tools` button, then `Result` (11px `fg-subtle`) and the result text (12 / 18 `fg-muted`).

- **Background subagent** (Claude Code agents launched in the background): the same group with `Background ·` before the tool count. The main turn keeps going while it runs.
  - When it finishes, the group's last line reads `Finished at <time> · Result below`, an accent link to the finish notice.
  - The finish notice sits where the finish arrived in the stream: a notice row with a `status-done` check, `<Type> finished` in `fg`, `in the background, <duration>`, and the time. Under it, the result previews in two lines of 12 / 18 `fg-muted`, aligned with the notice text.
- **Agent messages** (Codex `spawn_agent`, `send_message`, `wait_agent`): spawned agents use the subagent group, labelled with the agent role. Sends and waits are 28px rows with tool-row anatomy:
  - `Sent to <agent>`: send icon, message preview, no dot.
  - `<agent> replied`: hourglass icon, wait time, `status-done` dot. Expanding shows the reply as 12 / 18 `fg-muted` prose behind a `line-hair` rule.
  - `Waiting for <agent>`: elapsed time, `status-active` dot.
  - `Stopped waiting for <agent>`: wait timed out, hollow `status-idle` ring.
- **Finished turn** ([0150](../../design/decisions/0150-chat-display-follows-the-claude-app.md), revising 0102): nothing folds the turn. The agent's text stays, and each run of calls stays in its place as one group line, 14/20 `fg-subtle` with a chevron after the words, ending in `(1 failed)` or `(1 stopped)` when calls failed or were stopped.
- **Detailed view** ([0150](../../design/decisions/0150-chat-display-follows-the-claude-app.md)): the pane menu's `Chat view` (Normal · Detailed), or Ctrl+O while Chat has focus, switches the pane. Detailed shows thinking as an open `Thought for 8s` line over its text (13/20 `fg-subtle`, a 1px `line` rule on the left) and each call as its own row, open to its result in a `fill-faint` mono 12/18 block. Normal shows no thinking.
- **Hooks and slash commands** ([0150](../../design/decisions/0150-chat-display-follows-the-claude-app.md)): a hook's output is a quiet notice row (`Stop hook · pnpm format · Formatted 2 files`); a blocked message says `Message blocked by a hook` and why, with a `danger` mark. A slash command's output shows in full under its row in the same mono block, folding past 8 lines. Compaction says how much it compacted when the agent records it (`Context compacted · from 120k tokens`).
- **Message actions** ([0102](../../design/decisions/0102-chat-finished-turns-fold-their-work.md)): a 24px row under the user's bubble and under a finished turn's answer, shown on hover or focus: the time (`HH:MM`, 11px `fg-subtle`) and a 24px `Copy message` button. Under the answer the time is followed by how long the turn took (`09:46 · Worked 4m 12s`). Right-aligned with the time first under the bubble; left-aligned with Copy first under the agent's message. The row keeps its height while hidden. The steps of a turn, live or folded, have none.

## Variants

None.

## States

- `block`: markdown / attachments / notices / subagent / background / messages / turn / detailed

The board shows one block family per state. Subagent dots follow [ChatToolRow](./ChatToolRow.spec.md) (`status-active` running, `status-done` done, `danger` failed).

## Props mapping

| Board   | Code         | Notes                                                                                             |
| ------- | ------------ | ------------------------------------------------------------------------------------------------- |
| `block` | `entry.kind` | One board state per entry family: Markdown agent text, user attachments, notices, subagent groups |

## Tokens

- `surface-card`: board background (the pane card surface)
- `surface-ground`: image thumbnail backdrop
- `fill-regular`: user bubble, inline code
- `fill-faint`: code block, table header, compaction summary, subagent group
- `fill-strong`: file chip
- `line-hair`: code block and table rings, table rules, compaction rules, subagent ring and nested rule
- `line`: blockquote rule
- `fg`: body text, chip names, notice emphasis
- `fg-muted`: quotes, table header, summaries, results
- `fg-subtle`: captions, notices, times, tool summaries
- `accent`: links, inline code, `N more tools`
- `danger`: API error icon
- `status-active`: running subagent and waiting dots
- `status-idle`: timed-out wait ring
- `fg-diff-added`: edit counts in the background example
- `fg-diff-removed`: edit counts in the background example
- `status-done`: done subagent, nested tool and reply dots, finish notice check
- `radius-bubble`: user bubble
- `radius-row`: code block, table, thumbnails, summary, subagent group
- `radius-inner`: inline code, file chips
- `radius-capsule`: Copy button, dots
- `font-mono`: code, chips, commands
- `syntax-keyword`: code block keywords
- `syntax-function`: function names
- `syntax-type`: types
- `syntax-string`: strings
- `syntax-number`: constants
- `syntax-variable`: identifiers
- `syntax-operator`: punctuation

## Accessibility

- Markdown renders as real elements (`h1`–`h3`, `ul` / `ol`, `table` with `th`, `blockquote`, `pre` / `code`); the Copy button has `aria-label="Copy code"` and announces `Copied`.
- File chips keep the file name as text; images are `role="img"` with `Pasted image N of M` labels inside a labelled group.
- The compaction boundary is a `button` with `aria-expanded`; its summary is a labelled `section`. Other notices use `role="note"`.
- Subagent groups are `section`s labelled with type and status (`Background subagent Review, done`); the header is a `button` with `aria-expanded`. `Result below` links to the finish notice, which is a labelled `section`.
- Send and wait rows are `button`s; rows with a reply carry `aria-expanded`.

## Do not

- Do not use document-sized headings in Chat; the largest heading is 15px.
- Do not wrap code; scroll it sideways.
- Do not put notices in bubbles or colour whole notice rows; only the error icon takes `danger`.
- Do not show more than three nested tools in an expanded subagent.
- Do not write literal color values.

## Deviations

None.
