---
board: ChatToolGroup
component: apps/web/src/ui/chat-tool-group.tsx#ChatToolGroup
---

# ChatToolGroup

Two or more tool calls in a row, folded into one 28px line that opens to the calls. Board [ChatToolGroup](../../../../docs/design/ChatToolGroup.dc.html), design decision [0100](../../../../docs/design/decisions/0100-chat-tool-calls-fold-into-groups.md). [ChatThread](./chat-thread.spec.md) draws a `tools` entry with more than one call as a group and a lone call as a [ChatToolRow](../../../../docs/design-system/components/ChatToolRow.spec.md).

## Structure

- Line: `button`, the tool row's line (height 28, padding 0 / 8, gap 8, `radius-row`, 12px text). From left: 10px chevron (`fg-subtle`, turns 90° when open), 13px layers icon (`fg-muted`; `danger` when a finished group has a failure; the `status-active` spinner while a call runs), the counts (`fg`), the running call (`fg-subtle`, monospace for commands, truncated), `· N failed` (`danger`; `fg-muted` once open, where the failed row below carries the danger), `· N interrupted` (`fg-subtle`). An open group keeps a `fill-hover` background, and its subtle text turns `fg-muted` there for contrast.
- Open: the calls as ChatToolRows in a `group` named by the counts, indented 18px so their chevrons sit under the group's icon, 2px apart.

## Variants

None.

## States

- `state`: done / running / failed
- `expanded`: true / false

The counts name finished calls by kind in a fixed order, past tense: commands (`Ran`), files read (`read`), files edited (`edited`), searches (`searched for N patterns`), other tools (`used`). Thinking is never counted; a run of thinking alone reads `Thought N times`. Running and interrupted calls are not counted; with nothing finished the line reads `Running N tools` or `N tool calls`.

## Props mapping

| Board      | Code                           | Notes                                                                  |
| ---------- | ------------------------------ | ---------------------------------------------------------------------- |
| `state`    | `tools[].status`               | `running` while any call runs; `failed` when a finished call failed    |
| `expanded` | local state, `defaultExpanded` | Folded by default; kept across appends because the group keeps its key |

Code also takes `renderLines` and `onOpen`, passed through to each row.

## Tokens

- `fill-hover`: open line background
- `fg`: counts
- `fg-muted`: icon, subtle text on an open line
- `fg-subtle`: chevron, running call, interrupted count
- `status-active`: running spinner
- `danger`: failed count, icon of a finished group with a failure
- `radius-row`: line
- `font-mono`: running command

## Accessibility

- The line is a `button` with `aria-expanded`; its accessible name is the counts, the running call and any failures, plus `, running` while a call runs. Icons are `aria-hidden`.
- Open, the calls sit in a `role="group"` named by the counts, each an ordinary tool row with its own accessible name.
- On an open line, subtle text turns `fg-muted`: `fg-subtle` on `fill-hover` reads 4.45:1 in dark (WCAG 1.4.3).

## Do not

- Do not hide a failure behind the fold: a failed call always shows in the line as `· N failed`.
- Do not count thinking or calls that did not finish as run.
- Do not unfold a group on its own when a call starts or fails; only the user opens it (decision 0091 keeps the list still).
- Do not give empty thinking blocks a row (decision 0100).
