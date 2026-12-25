---
board: TerminalViewport
component: apps/desktop/src/terminal/TerminalSurface.tsx#TerminalSurface
---

# TerminalSurface (Native macOS NSH)

The terminal inside a pane, the Scratch sheet and the terminal peek ([TerminalViewport.dc.html](../../../../docs/design/TerminalViewport.dc.html), decisions [0040](../../../../docs/design/decisions/0040-terminal-card-viewport.md), 0055 and 0162).

## Structure

- `sigo.pane` is a Metal view drawn by Rust. It fills its card, and the card clips it.
- The room around the text comes from `padding` (8 points by default). Only whole cells are drawn. On the alternate screen, a background that at least two thirds of the outer cells share also covers the room around them.
- History and the live screen scroll on one axis. New output does not move a person who reads history; `Back to latest` (`ViewportScrollPill`) floats at the bottom right until they return.
- The default background is the token of the card it is in, so the title row and the terminal are one surface. A color scheme of its own keeps its own background.

## Top of history

`TerminalHistoryBoundary` shows a text capsule at the top center while the oldest kept row is at the top: `Earliest available output`, or `Earlier output exceeded retention limit` once this device has dropped older rows. `PaneSummarySnapshot.historyBoundary` drives it and is empty away from the top, without scrollable history, and on the alternate screen. It takes no pointer events, has the `status` role, and sits below an open search bar or the keyboard status.

## Variants

- `backgroundToken` set: follows the card (panes, Scratch). Not set: the background of the color scheme.

## States

- `state`: latest / history / earliest / trimmed / fit / original / fullscreen

`fit` and `original` belong to a window that observes a terminal of another size.

## Props mapping

| Board   | Code                                     | Notes                                                     |
| ------- | ---------------------------------------- | --------------------------------------------------------- |
| `state` | Scroll position and scale in `sigo.pane` | `atBottom` and `scrollbackRowsFromBottom` come from Rust  |
| -       | `mountKey`                               | A pane that gets another terminal draws and types into it |

## Tokens

- `surface-pane`, `surface-pane-dim`, `surface-card`: background taken from the card
- `surface-float`, `line-hair`: `Back to latest`

## Accessibility

- The terminal is a region named `Terminal output`. New output is not announced and does not take the keyboard.

## Do not

- Do not change the size of the PTY because of local scrolling or scaling.
- Do not turn a scroll at the end of the history into input for the program.
- Do not report a new default color when the focus moves: programs would draw again (ADR-0028).
