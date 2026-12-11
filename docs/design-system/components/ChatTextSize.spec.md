---
board: ChatTextSize
---

# ChatTextSize (Pending Implementation)

How Chat text follows the pane's Font size (decision 0114): the same setting sizes the terminal and the Chat. Board [ChatTextSize](../../design/ChatTextSize.dc.html), applied to [ChatThread](../../../apps/web/src/ui/chat-thread.spec.md) and [ChatComposer](./ChatComposer.spec.md).

## Structure

- Body: the pane font size minus 1px (13px at the default 14px). Messages, assistant text and the composer's text use it.
- Other text keeps its offset from the body: 12px text (tool rows, lists, inline code) is body − 1, 11px text (meta, captions) is body − 2.
- Line heights keep their ratio: 20 / 13 for the body, 16 / 12 and 16 / 11 for the rest.
- Floor: no Chat text goes below 10px.
- Fixed chrome: toolbar, selectors, `+`, Send or Stop, icons, the composer box's padding and radius, and the pane's title row.

## Variants

None.

## States

- `size`: 12 / 14 / 18

The pane font size. `14` is the default and matches today's Chat; `12` and `18` show smaller and larger text with the same chrome.

## Props mapping

| Board  | Code           | Notes                                                     |
| ------ | -------------- | --------------------------------------------------------- |
| `size` | pane font size | the value the pane menu's Font size and its shortcuts set |

## Tokens

- `surface-card`: board background
- `surface-float`: composer box
- `elevation-rest`: composer box
- `line-hair`: box ring
- `fill-regular`: user message, inline code
- `fill-primary`: Send
- `fg-on-primary`: Send arrow
- `fg`: text
- `fg-muted`: selectors, icons, list names
- `fg-subtle`: meta, list results, caption
- `accent`: inline code
- `status-done`: list dots
- `radius-bubble`: user message
- `radius-card`: composer box
- `radius-capsule`: selectors, Send
- `radius-inner`: inline code
- `font-mono`: inline code, list names

## Accessibility

- Text size changes never move focus or the reading position: the thread keeps the message at the top of the view in place.
- The pane menu's Font size and the font shortcuts work while focus is in the Chat.

## Do not

- Do not scale chrome or icons with the text.
- Do not go below 10px.
- Do not keep a separate Chat text size.

## Deviations

None.
