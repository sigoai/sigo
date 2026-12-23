---
board: TerminalViewport
component: apps/desktop/src/workbench/TerminalPaneView.tsx#TerminalPaneView
---

# TerminalViewport

## Structure

The terminal card body fills the card edge to edge (`surface-terminal` clipped by `PaneCard`'s `radius-panel`, decision 0055) with a single native scroll container where scrollback history and the live screen share one vertical axis while rendering only one viewport canvas. By default it uses the configured font size and pans horizontally if wider than the pane. `Fit screen` locks the scale captured on click (press again to re-fit, or choose `Original size` to restore). Display controls are floating capsule buttons (`surface-float` + `elevation-rest` + 0.5px `line-hair`) overlaid in the bottom-right corner without reducing terminal height. Rules are documented in design decision 0040.

The terminal grid has 8 points of padding on each edge. It fits whole cells using the same fractional cell dimensions as the renderer. On the alternate screen, the renderer extends a program background shared by at least two thirds of the perimeter cells through the viewport padding and any space beyond the last complete cell. The board illustrates one program color using `surface-float`. The pane surface is the fallback for mixed edges and the main screen.

## History anchoring on the active controller

When new output appends to history, the viewport stays anchored on the history lines the user is reading. Resizing columns while reading history triggers `HISTORY_RESET` from the host, which reflows soft wraps, recomputes physical line numbers, and clears old mirror caches. Before reflow, the viewport records a text snippet from the first visible non-empty history line. If that snippet uniquely matches a loaded history page after reflow, it returns to the same viewport row; if unmatched, duplicated, or split across wrapped lines, the viewport preserves an approximate vertical position by line height. The current protocol has no cross-reflow paragraph ID or intra-paragraph offset, so blank or repeated lines cannot be uniquely matched by text.

The native differ test covering column reflow from 12 to 6 columns verifies that old physical line indices can point to different text. When following live output, the active controller anchors the live screen with a sticky element inside the native scroll container so original font size and hit targets move with the canvas.

## Top of history

`TerminalHistoryBoundary` shows a text capsule at the top center while the oldest retained row is at the top: `Earliest available output`, or `Earlier output exceeded retention limit` once this device has dropped older rows. `PaneSummarySnapshot.historyBoundary` drives it and is empty away from the top, without scrollable history, and on the alternate screen. The capsule is an overlay without pointer events, exposed with the `status` role, and sits below an open search bar or keyboard status capsule.

## Variants

Desktop and Web share one implementation; native mobile terminals are outside this spec.

## States

- `state`: latest / history / earliest / trimmed / fit / original / fullscreen / alternate

## Props mapping

| Board   | Code                                                                                 |
| ------- | ------------------------------------------------------------------------------------ |
| `state` | Scrollback position, viewport scale, fullscreen mode, and the active terminal screen |

## Tokens

- `surface-card`: card background
- `fg`: control label text
- `fg-terminal`: terminal foreground
- `fg-subtle`: scrollbar thumb
- `surface-terminal`: embedded terminal surface
- `surface-float`: floating control surface
- `elevation-rest`: floating control shadow
- `line-hair`: floating control hairline border
- `radius-panel`: outer corner radius clipped by `PaneCard`

Floating controls reuse `Button` `small` / `secondary` capsule styling with `surface-float` (`bg-surface-popover`), `elevation-rest`, and `line-hair` hairline framing per decisions 0055 and 0056.

## Accessibility

The scroll container is a named focusable `region`; when focused, native arrow keys, `PageUp`/`PageDown`, and `Home`/`End` browse history, `Enter` enters terminal input, and `Shift+Escape` returns to the region. `Fit screen` exposes its selection via `aria-pressed`; new output does not force live announcements or steal focus.

## Do not

- Do not stack a second history scrollbar.
- Do not change the PTY size due to local scrolling or display scaling.
- Do not turn local scroll boundary gestures into program input.
- Do not interrupt history reading when focus moves onto the pane.
