---
board: ChatToolRow
---

# ChatToolRow (Pending Implementation)

What an agent did between two pieces of text, as one line that reads like a sentence and opens to what is behind it. Board [ChatToolRow](../../design/ChatToolRow.dc.html), design decisions [0101](../../design/decisions/0101-chat-tool-calls-fold-into-groups.md) and [0151](../../design/decisions/0151-chat-plain-notices-past-tense-calls-and-composer-plus-menu.md). `kind=group` is a run of calls; it had a board of its own.

## Structure

- One line, 14 / 20 `fg-subtle`, no icon, no fill: the verb in the past (`Read`, `Edited`, `Ran`), the object, the outcome only if it is not simply done, a light through the first words while it runs, a chevron.
- A group counts its finished calls by kind and names the running one. Open, its calls are the same lines 16px in.
- Open, a call shows at most twelve lines on `fill-faint` in mono 12 / 19, then its time and one way to see all: `Show all 412 lines`, `Open file`, `Open changes`.
- Thinking opens to plain text.

## Variants

None. Kinds are a state axis.

## States

- `kind`: group / command / file / edit / search / thinking / other
- `status`: running / done / failed / interrupted
- `expanded`: true / false

`interrupted` reads `stopped`. The outcome of a failed call says what failed (`3 tests failed`), in `danger`; the words around it stay quiet.

## Props mapping

| Board      | Code          | Notes                                                                       |
| ---------- | ------------- | --------------------------------------------------------------------------- |
| `kind`     | `tool.kind`   | `group`: two or more calls in a row; `other`: a tool with a name of its own |
| `status`   | `tool.status` | A turn that ends without a result makes it `interrupted`                    |
| `expanded` | local state   | Closed by default; only the person opens it                                 |
| `words`    | —             | Board only: the counts of a group                                           |
| `bare`     | —             | Mounted in a conversation: no ground, no padding                            |
| `textSize` | —             | Pending: the pane font size                                                 |

## Tokens

- `fg-subtle`, `fg-muted`: the line, closed and open
- `fill-faint`: ground of the result
- `fill-strong`: the found words
- `danger`: what failed
- `fg-diff-added`, `fg-diff-removed`, `fill-diff-added`, `fill-diff-removed`: changes
- `syntax-keyword`, `syntax-string`, `syntax-variable`: file excerpts

## Accessibility

- The line is a button with `aria-expanded`; its name has the outcome and `running`.
- The result is a region named by what it holds. Line numbers and signs are hidden from a screen reader; added and removed lines are announced.

## Do not

- Do not hide a failure behind the fold.
- Do not use `status-attention` for a failure: it means needs you.
- Do not count a call that has not finished.
