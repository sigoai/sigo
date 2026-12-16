---
id: 0151
title: "Chat rows: notices are plain lines, calls read in the past tense with only a failure's outcome in red, and the + menu wears the composer's menu look"
group: Chat view (decided 2026-12-16)
date: 2026-12-16
---

# 0151 Chat rows: notices are plain lines, calls read in the past tense with only a failure's outcome in red, and the + menu wears the composer's menu look

> 2026-12-16. Revises the notice rows of [Decision 0150](./0150-chat-display-follows-the-claude-app.md), the call labels of [0088](./0088-chat-tool-row-states.md) and the failed call of [0148](./0148-chat-quality-pass-light-composer-and-copy-check.md). Web and Desktop; iOS and Android follow with their own boards.

## Background

The owner reviewed the 0150 Chat code against its boards and found three problems.

- **Notices looked messy.** Each notice row had a coloured icon and its time pushed to the right edge. So a run of notices read like a log table, the red triangle and red ban sign were loud, and the gaps between rows varied.
- **The composer's `+` menu was the app's generic dropdown.** Its icons were 20px and its radius, shadow and row height differed from the composer and its `/` menu.
- **The boards disagreed with each other.** The 0150 boards drew calls in the past tense ("Ran", "Searched") with only `Exit 1` in red. The ChatToolRow and ChatToolGroup component boards still said "Search", showed a command without a verb, painted a failed call red as a whole, and wrote `· 1 failed`. The code followed the component boards.

The Claude app (`Claude.app` 19.9903, the renderer of its Code tab) handles these cases as follows:

- A notice is a plain line of the reply in the secondary colour, with no icon and no time, and its details fold away.
- A call reads "Read {file}" or "Searched for {pattern}" once done, and "Editing {fileName}…" while it runs.

## Decision

### 1. Notices are plain lines

- One line per notice, 14/20 in `fg-muted`, with `·` separators in `fg-subtle`. There is no icon and no time in the row. Hovering a notice shows its time after the words, as caption text in `fg-subtle`.
- Only a failure's name is `danger`: `API error`, `Message blocked by a hook`, a failed turn. Everything else stays `fg-muted`, including `Stopped`, hook output and a finished background task.
- A slash command's name and a hook's command are set in mono at 13px.
- Notices in a row sit 6px apart. A long notice wraps.
- A slash command's output follows under its line, flush with it, in a `fill-faint` block. Past 8 lines it folds (0150).
- The compaction divider keeps its look (0150).

### 2. Calls read in the past tense

- **A settled call reads in the past tense:** `Ran`, `Read`, `Edited`, `Wrote` (a new file), `Searched`, then its subject. A command is its subject, set in mono at 13px after `Ran`.
- **A running call uses the -ing form:** `Running`, `Reading`, `Editing`, `Writing`, `Searching`.
- **Thinking** reads `Thinking…` while it runs and `Thought for 12s` once done.
- **Other tools** keep their own name, such as an MCP tool.
- Group lines keep their 0101 wording ("Ran 3 commands, read 1 file").

### 3. Only a failure's outcome is red

- A failed call keeps its words quiet. Only its outcome is `danger`, for example `Exit 1` or `File not found`, followed by what it adds in the row's colour.
- A group line ends in `(1 failed)` in `danger` (0150).
- An open call's body starts flush under its words, in Normal and in Detailed (0148).

### 4. The `+` menu wears the composer's menu look

- The menu opens 2px above the `+`, 224px wide, on `surface-popover` at `radius-card` with the overlay shadow and a hairline, like the `@` and `/` menus.
- Rows are 32px at `radius-row`: a 15px icon in `fg-muted`, then 14px words in `fg`. The pointed row fills with `fill-selected`.
- `Reference a file` ends in a mono `@`, since typing `@` does the same.
- When the agent takes no images, `Attach image…` is greyed and says why under its words.
- While the menu is open, the `+` keeps its hover fill.

## Boards

- [ChatBlocks](../ChatBlocks.dc.html):
  - `block=notices` shows the plain lines.
  - `block=background` shows the edit as an ordinary call line and the finished review as a plain notice.
  - `block=subagent` shows the nested command after `Ran`.
  - `block=detailed` shows each output flush under its call.
- [ChatToolRow](../ChatToolRow.dc.html): every kind in the past tense or the -ing form, and a failed call's outcome alone in `danger`.
- [ChatToolGroup](../ChatToolGroup.dc.html): `(1 failed)`, with the open rows in the past tense.
- [ChatComposer](../ChatComposer.dc.html): `state=plus` shows the open menu.
