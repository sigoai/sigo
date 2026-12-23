---
board: ChatToolRow
component: apps/desktop/src/chat/ChatToolRow.tsx#ChatToolRow
---

# ChatToolRow & ChatToolGroup (Native macOS NSH)

Signal-free virtualized tool call row and consecutive tool group summary components ([ChatToolRow.dc.html](../../../../docs/design/ChatToolRow.dc.html), decisions 0101, 0148, 0150, 0151, `SIGO-1108`).

## Structure

- Collapsed `ChatToolRow`: quiet single line, words first (14/20 `text-fg-subtle`), past tense when settled (`Ran`, `Read`, `Edited`, `Searched`) and `-ing` while running; failure outcomes (`Exit 1`, `Failed`) in `text-danger`; trailing chevron.
- Closed `edit` row renders a 6-line diff preview (`Show N more lines` expands in place).
- Expanded `thinking` row renders quiet prose with a left `line-hair` vertical rule.
- Expanded tool output renders a mono `surface-card` block or native `DiffView`, with footer exit/duration metadata and `Open file` / `Open diff` callback for `SIGO-1112`.

## Variants

- `ChatToolRow`: single tool call line with expandable mono/diff output.
- `ChatToolGroup`: consecutive tool calls folded in-place into one past-tense summary (`Ran 2 commands, read 3 files, edited 2 files`).

## States

- `kind`: group / command / file / edit / search / thinking / other
- `status`: running / done / failed / interrupted
- `expanded`: true / false

## Props mapping

| Board      | Code                                        | Notes                                                                     |
| ---------- | ------------------------------------------- | ------------------------------------------------------------------------- |
| `kind`     | `ChatRowVm.toolKind` / `ChatRowVm.kind`     | Selects the verb and the layout of the result; `group` is `ChatToolGroup` |
| `status`   | `ChatRowVm.status` / `ChatRowVm.streaming`  | Spinner, the outcome in `danger`, or `stopped`                            |
| `expanded` | `expandedIds` / `detailMode === "detailed"` | Parent-owned expansion state (zero per-row signals)                       |
| `words`    | —                                           | Board only: the counts of a group                                         |
| `bare`     | —                                           | Mounted in a conversation: no ground, no padding                          |
| `textSize` | —                                           | Pending: the pane font size                                               |

## Tokens

- `surface-card`, `line-hair`, `fg`, `fg-muted`, `fg-subtle`, `danger`, `accent`
- `fg-diff-added`, `fg-diff-removed`, `fill-diff-added`, `fill-diff-removed`, `fill-hover`
- `radius-row`, `radius-capsule`

## Accessibility

- Toggle rows expose `role="button"` and descriptive `accessibilityLabel` including verb, target, and failure count.

## Do not

- Do not allocate per-row reactive signals inside `ChatToolRow` or `ChatToolGroup`; expansion state lives in parent `ChatPane`.
