---
board: ChatBlocks
---

# ChatBlocks (Pending Implementation)

What a conversation is made of besides the work lines: the agent's text, pictures and files, things that happened, other agents, and a finished turn. Board [ChatBlocks](../../design/ChatBlocks.dc.html), design decisions [0089](../../design/decisions/0089-chat-message-blocks.md) and [0150](../../design/decisions/0150-chat-display-follows-the-claude-app.md).

## Structure

- One column of text, 15 / 24, 16px between blocks. Nothing is in a frame.
- The person's messages: at the right, `fill-regular`, at most 78% wide.
- Markdown: headings are the text size in 600; inline code on `fill-regular`; code on `fill-faint` with `Copy`; a table is rows with a hairline between them; a quote stands in, without a bar; a link is underlined, not colored.
- Files: a path the agent names is inline code with the underline of a link. It opens in the peek; its menu has `Peek`, `Open in default app`, `Reveal in Finder` and `Copy path`, and on another computer only the first and the last (decision 0247).
- Pictures sit above the words they came with. A picture from the agent is at the left.
- Notices: one quiet sentence each, 14 / 20 `fg-subtle`. Only what went wrong is in `danger`.
- Other agents: a line with who, what for and how long. What one found opens in place.
- A turn under the pointer: when, how long the work took, `Copy`, and `Edit` on the person's message.

## Variants

None.

## States

- `block`: markdown / files / files-remote / attachments / notices / agents / turn

## Props mapping

| Board   | Code         | Notes                             |
| ------- | ------------ | --------------------------------- |
| `block` | `entry.kind` | One board state per kind of entry |

## Tokens

- `fill-regular`: the person's messages, inline code, pictures
- `fill-faint`: code and output
- `line`: between table rows
- `line-control`: under a link
- `danger`: what went wrong
- `fg`, `fg-muted`, `fg-subtle`: text
- `syntax-keyword`, `syntax-string`, `syntax-variable`, `syntax-comment`: code

## Accessibility

- Real headings, lists, tables and quotes. `Copy` says `Copy code`.
- The actions of a turn show on keyboard focus too and keep their place.

## Do not

- Do not use the accent color for code or links in the text.
- Do not put notices or other agents in boxes.
- Do not draw a colored bar beside a quote or a message.
