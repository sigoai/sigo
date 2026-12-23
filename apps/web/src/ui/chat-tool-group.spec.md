---
board: ChatToolRow
component: apps/web/src/ui/chat-tool-group.tsx#ChatToolGroup
---

# ChatToolGroup

Two or more tool calls in a row, folded into one line that opens to the calls. Board [ChatToolRow](../../../../docs/design/ChatToolRow.dc.html) `kind=group`, design decision [0101](../../../../docs/design/decisions/0101-chat-tool-calls-fold-into-groups.md). [ChatThread](./chat-thread.spec.md) draws a `tools` entry with more than one call as a group and a lone call as a [ChatToolRow](../../../../docs/design-system/components/ChatToolRow.spec.md).

## Structure

- Line: `button`, the tool row's line (full width, height 20, gap 6, no padding or fill, 14 / 20 `fg-subtle`; decision [0148](../../../../docs/design/decisions/0148-chat-quality-pass-light-composer-and-copy-check.md)). Words first: the counts, the running call (monospace for commands, truncated), `· N failed` (`danger`, open or not: the line has no fill), `· N interrupted`; then a 12px spinner while a call runs and the 10px chevron, which turns 90° when open. Hover and an open line darken the text to `fg-muted`.
- Open: the calls as ChatToolRows in a `group` named by the counts, 12px in, 4px apart.

## Variants

None.

## States

- `kind`: group / command / file / edit / search / thinking / other
- `status`: running / done / failed / interrupted
- `expanded`: true / false

This component is `kind=group`; the other kinds are single calls.

The counts name finished calls by kind in a fixed order, past tense: commands (`Ran`), files read (`read`), files edited (`edited`), searches (`searched for N patterns`), other tools (`used`). Thinking is never counted; a run of thinking alone reads `Thought N times`. Running and interrupted calls are not counted; with nothing finished the line reads `Running N tools` or `N tool calls`.

## Props mapping

| Board      | Code                           | Notes                                                                  |
| ---------- | ------------------------------ | ---------------------------------------------------------------------- |
| `kind`     | —                              | Always `group`                                                         |
| `status`   | `tools[].status`               | `running` while any call runs; `failed` when a finished call failed    |
| `expanded` | local state, `defaultExpanded` | Folded by default; kept across appends because the group keeps its key |
| `words`    | —                              | Board only: the counts are made from the calls                         |
| `bare`     | —                              | Board only: no ground, no padding                                      |
| `textSize` | —                              | Pending: the pane font size                                            |

Code also takes `renderLines` and `onOpen`, passed through to each row.

## Tokens

- `fg-subtle`: the line, its chevron and spinner
- `fg-muted`: hovered and open line
- `danger`: failed count
- `font-mono`: running command

## Accessibility

- The line is a `button` with `aria-expanded`; its accessible name is the counts, the running call and any failures, plus `, running` while a call runs. Icons are `aria-hidden`.
- Open, the calls sit in a `role="group"` named by the counts, each an ordinary tool row with its own accessible name.
- On an open line, subtle text turns `fg-muted`: `fg-subtle` on `fill-hover` reads 4.45:1 in dark (WCAG 1.4.3).

## Do not

- Do not hide a failure behind the fold: a failed call always shows in the line as `· N failed`.
- Do not count thinking or calls that did not finish as run.
- Do not unfold a group on its own when a call starts or fails; only the user opens it (decision 0091 keeps the list still).
- Do not give empty thinking blocks a row (decision 0101).
