---
board: ChatToolRow
---

# ChatToolRow (Pending Implementation)

One tool call or thinking block in the Chat stream: one quiet line of text that expands into its input and output. Board [ChatToolRow](../../design/ChatToolRow.dc.html), design decisions [0030](../../design/decisions/0030-chat-tool-calls-and-thinking.md) and [0088](../../design/decisions/0088-chat-tool-row-states.md). Today the collapsed done rows for command, file and thinking render inside [ChatThread](../../../apps/web/src/ui/chat-thread.spec.md); move this spec next to the component and add `component:` once it is extracted.

## Structure

- Row: `button`, full width, height 20, gap 6, no padding or fill, 14 / 20 text (`body-lg`) in `fg-subtle`, aligned with the reply's text (decision [0148](../../design/decisions/0148-chat-quality-pass-light-composer-and-copy-check.md)). Words first, no chevron or kind icon before them: the verb, in the past tense once the call settles (`Ran`, `Read`, `Edited`, `Wrote`, `Searched`, `Thought for 12s`) and in the -ing form while it runs (`Running`, `Reading`, `Editing`, `Searching`, `Thinking…`), with other tools keeping their own name; a command's text after `Ran` in monospace 13px, at most half the line; the summary (single line, truncated); a failed call's outcome in `danger` (`Exit 1`, `File not found`) with what it adds in the row's colour, while its verb and subject stay quiet (decision [0151](../../design/decisions/0151-chat-plain-notices-past-tense-calls-and-composer-plus-menu.md)); `+N −M` counts for edits (`fg-diff-added` / `fg-diff-removed`, tabular figures), a 12px spinner while it runs, then a 10px chevron that turns 90° when expanded. The words never stretch, so the chevron follows them. Hover and an expanded row darken the text to `fg-muted`.
- Expanded body: starts under the words, with no indent.
  - Command, file, edit, search and other: one code surface (`fill-faint`, 0.5px inset `line-hair`, `radius-row`, monospace 12 / 18, padding 6 / 0). File and edit lines carry a 44px number column; edit lines add a 14px sign column and `fill-diff-added` / `fill-diff-removed` line tints, hunk headers on `fill-segment`. Search groups matches under a sans 11px file line and underlines each match with `accent`. File excerpts use `syntax-*` colours; diffs stay in `syntax-plain`.
  - Thinking: plain `fg-muted` prose at 12 / 18 with a 1px `line-hair` rule on the left, no code surface.
  - Footer under the surface, 11px `fg-subtle`: exit code and duration, line range, or match count on the left (a failed exit code in `danger`), one accent text action on the right: `Show all N lines`, `Open file`, `Open diff`, `Show all`.

## Variants

None. Kinds are a state axis, not separate components.

## States

- `kind`: command / file / edit / search / thinking / other
- `status`: running / done / failed / interrupted
- `expanded`: true / false

No status dot or icon (decision 0148): a running call shows a spinner after its words; a failed call shows its outcome in `danger` (decision 0151); an interrupted call ends its summary with `Interrupted`. Failed and interrupted rows replace the summary tail with the reason (`Exit 1 · 3 tests failed`, `File not found`, `Interrupted`); an expanded failed row puts the reason in the footer instead of an action. A running command expands to its input and `No output yet`, because transcripts append whole blocks (decision 0033).

## Props mapping

| Board      | Code          | Notes                                                                                    |
| ---------- | ------------- | ---------------------------------------------------------------------------------------- |
| `kind`     | `tool.kind`   | `edit` covers Edit, Write and MultiEdit; `other` covers web fetch, MCP and unknown tools |
| `status`   | `tool.status` | Derived from the tool result; a turn that ends without a result makes it `interrupted`   |
| `expanded` | local state   | Collapsed by default; toggled by the row button                                          |

Code also takes `label`, `summary`, `counts` and `detail` (the expanded lines), which the board hardcodes.

## Tokens

- `fill-faint`: code surface
- `line-hair`: code surface ring, thinking rule
- `fill-segment`: diff hunk header
- `fill-diff-added`: added line tint
- `fill-diff-removed`: removed line tint
- `fg`: labels, matched text
- `fg-muted`: hovered and expanded row text, output text
- `fg-subtle`: row text, chevron, spinner, line numbers, footer
- `fg-diff-added`: added counts and `+` signs
- `fg-diff-removed`: removed counts and `−` signs
- `status-done`: done dot
- `status-idle`: interrupted ring
- `danger`: failed dot, `FAIL` markers, failed exit code
- `accent`: footer action, search match underline
- `radius-row`: row and code surface
- `radius-capsule`: footer action
- `font-mono`: commands, code
- `syntax-plain`: diff text, plain output
- `syntax-comment`: prompt `$`, hunk headers, muted output
- `syntax-keyword`: keywords in file excerpts
- `syntax-string`: strings
- `syntax-type`: types
- `syntax-variable`: identifiers
- `syntax-operator`: punctuation
- `syntax-attribute`: keys in tool input

## Accessibility

- The row is a `button` with `aria-expanded`; its accessible name is the label and summary plus a visually hidden status word (`Running`, `Done`, `Failed`, `Interrupted`). The chevron and spinner are `aria-hidden`.
- The code surface is a `region` labelled by what it holds (`Command output`, `File excerpt`, `Changes`, `Search results`, `Tool input and output`). Line numbers and diff signs are `aria-hidden`; added and removed lines must also be announced, for example through visually hidden `Added` / `Removed` prefixes.
- Footer actions are buttons reachable after the row in tab order.

## Do not

- Do not use `status-attention` for failed tools: Needs you is reserved for requests waiting on the user (decision 0008).
- Do not stream characters into an expanded body (decision 0033).
- Do not show more than about 12 lines inline; cut with the footer action and open long files and diffs in the file peek (decision 0081).
- Do not write literal color values.

## Deviations

None.
