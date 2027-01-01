---
board: MarkIcon
---

# MarkIcon (Pending Implementation)

Who does the work, drawn the same on every screen: an agent's logo, a Bot's dots, a person's letter or the terminal glyph. Board [MarkIcon](../../design/MarkIcon.dc.html), [design decision 0177](../../design/decisions/0177-the-phone-follows-the-same-line.md). Desktop has the marks inside its sidebar code already. The phone has [AgentMark](../../../apps/mobile/src/ui/primitives/agent-mark/AgentMark.tsx) for an agent and a terminal, and [PersonMark](../../../apps/mobile/src/ui/primitives/person-mark/PersonMark.spec.md) for a person. Move next to the component and add `component:` once implemented.

## Structure

- A square of `size` (16 in a Desktop row, 18 on a Desktop card, 24 in a phone row, 26 on a phone card) without a background.
- Inside it one of: the agent's logo in its own colors (OpenCode and Pi have one color, `fg-muted`), the Bot's dots in its `fg-bot-*` color (7 columns up to 24, 9 below 48, 11 from there, and every Bot goes the whole way from faint to strong), a letter on `fill-strong`, or the terminal glyph in `fg-subtle`.

## Variants

`platform` only picks the stylesheet; the drawing is the same.

## States

- `platform`: desk / ios / android
- `who`: claude / codex / opencode / agy / pi / shell / iris / sentry / acceptance / nova / person
- `state`: idle / working
- `quiet`: true / false

`state` is only for a Bot, and only where the Bot itself stands: its row in a list and the name of its page. `working` closes its dots from the edge to its brightest spot and opens them again in 1.7 s, then rests, every 3 s. All Bots share that beat, and `row`, the place in a list, starts a mark 0.07 s after the one above, at most 0.5 s. Draw the 26 pictures once and shift them, forward and back, or let one native clock drive all marks. Never let JavaScript draw a picture. Never with reduced motion: then a solid amber dot stands at the end of the row.

`quiet` is an agent that is not chosen, or a Bot that is offline or paused: no color, half as strong.

## Props mapping

| Board      | Code | Notes                                                        |
| ---------- | ---- | ------------------------------------------------------------ |
| `platform` | -    | Follows the shell                                            |
| `who`      | -    | Pending: the agent's kind, the Bot, the member or a terminal |
| `state`    | -    | Pending: whether the Bot works                               |
| `row`      | -    | Pending: the place of a working Bot in its list              |
| `quiet`    | -    | Pending                                                      |
| `size`     | -    | Pending: 16, 18, 24 or 26                                    |
| `letter`   | -    | Pending: the first letter of the person's name               |

## Tokens

- `fg-bot-1`: a Bot's dots, one color per Bot
- `fill-strong`: behind a person's letter
- `fg-muted`: a person's letter, and a logo of one color
- `fg-subtle`: the terminal glyph

## Accessibility

- `role="img"` with the name of the agent, Bot or person. Hide it from screen readers where the name is written beside it.

## Do not

- Do not draw the first letter of a Space or a computer.
- Do not put a colored tile behind it.
