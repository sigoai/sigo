---
id: 0040
title: Size ownership and viewing adaptation for terminal cards
group: Pane card (decided 2026-11-29)
date: 2026-11-29
---

# 0040 Size ownership and viewing adaptation for terminal cards

## Background

A terminal card can currently show both the browser's canvas panning scrollbar and the terminal engine's history scrollbar. The former moves the canvas beyond the local viewport, and the latter scrolls back through terminal history. The wheel's role also switches depending on whether the outer layer has reached its boundary.

## Size ownership and viewing

- The end that holds input rights decides the PTY rows and columns, laying out according to the available space of that end's terminal pane. Independent events such as window focus are still handled per [ADR-0016](../../adr/0016-size-follows-attention.md). Dragging dividers, local zoom, and panning do not trigger take-over.
- The Web and Electron desktop apps display at the configured font size by default. When another device holds input rights, dragging on this end only adjusts the visible range, and the overflow can be panned to view. The program keeps laying out at the other end's rows and columns.
- The viewing end can actively choose "Full view", which proportionally scales the current screen down to the viewport at that moment, zooming at most to the original font size. This ratio stays fixed during later drags and on release. "Full view" can be chosen again to fit the new range, or "Original size" to restore. After gaining input rights, rows and columns are calculated at this end's configured font size, and the picture updates together with the grid after take-over.
- "Full view" applies only to the current screen. Display controls overlay the content edge and do not change the terminal's usable height. The display ratio is local only; after a refresh it returns to the original font size.

## Dragging dividers

Finalized 2026-12-02. The interaction uses the Herdr App on macOS as its reference.

- When dragging horizontally or vertically, the divider and the adjacent pane boundary move with the pointer, and the character cell width and height stay fixed throughout. The minimum pane size allowed for adjustment should let the terminal display normally at the current cell size.
- When this end holds input rights, rows and columns are calculated in whole cells from the content area's available space. Crossing a whole-cell boundary updates the target rows and columns; repeated sizes are deduplicated, and queued intermediate requests are merged into the latest size. If the drag stops halfway, holding the press should still receive the new layout at that position. On release, commit the split ratio and the final size not yet sent. If the sizes already match, no extra redraw is needed.
- While waiting for a valid picture at the new size, keep showing the previous valid picture. When shrinking, crop by the current cells; when enlarging, the newly exposed area uses the terminal background color. When the picture at the new size is visible, the grid, content, cursor, and mouse coordinates all switch together. During fast reverse dragging, late size frames must not pull the picture back to a state that has already been superseded.
- When a full-screen program clears and redraws, follow [Host's protection against transient blank screens](../../adr/0017-terminal-host-owns-terminal-state.md). When the program truly enters a blank screen, show the picture confirmed by Host. During network or program redraw delays, the divider still tracks the pointer and the picture keeps the cell size.
- If input rights are lost during a drag, stop sending this end's size immediately and discard the pending size. Keep transitioning the currently presented picture to the grid decided by the other end, so local viewing still works.

## Scrolling and history

- Each terminal has only one vertical scroll area, so history output and the current picture form one continuous space. In this mode the terminal engine no longer draws its own extra history scrollbar.
- Use the system's native thin scrollbar with a stable gutter. The track space is constant and does not squeeze the terminal or cause row/column round trips when history first appears. Keep the system's drag, trackpad, and keyboard scrolling.
- At the latest position, follow the output. After scrolling back, keep the reading position and show "Back to latest". Gaining window focus does not pull history back to the bottom.
- At the top of history, a text capsule centered at the top of the viewport says `Earliest available output`, or `Earlier output exceeded retention limit` once this device has dropped older lines. It goes away when the view leaves the top. It never takes the pointer or changes the terminal size, and it sits below an open search bar. The alternate screen and a terminal without scrollable history do not show it.
- On the main screen, a normal wheel scrolls local history by default. When the program enables mouse reporting, the wheel is passed to the program via the mouse protocol. The alternate screen has no main-screen history, so when mouse reporting is not enabled the wheel is converted to arrow keys. Wheel input to the program is sent only when this end already holds input rights. Kitty keyboard enhancement mode decides key encoding separately.
- Shift plus wheel is used for local panning, and horizontal gestures do not turn into program input. At the edge, the original scroll ownership is kept.

## Rationale

A fixed cell size keeps text readable during dragging, and real PTY row/column changes let the program lay out in the new space. The divider follows the pointer first, and the last valid picture covers the redraw gap, so program or network waits are not exposed as visual flicker. The viewing end handles overflow with local panning, which keeps size ownership consistent across multiple devices.

## References

- [Herdr scrollbar geometry](https://github.com/herdrdev/herdr-app/blob/4eec49896b060f60114db94123c07bf97434688f/src/terminal.rs#L1361-L1378): the scrollbar does not take new layout space, so terminal size does not change when history appears.
- [Ovis terminal container](https://github.com/devswha/ovis/blob/2de31c8712b01b463cc21f4cbd889b37dcc95f1f/src/components/PaneTerminal.css#L39-L57): ordinary terminals forbid overflow, and panning is allowed with a fixed grid; the ownership of padding avoids affecting fit.

## Corresponding check rules

`tooling/tests/terminal-viewport.spec.ts` can serve as the regression entry for history following, reading anchors, local zoom, and PTY/input isolation. The checklist below is for `/to-spec` to use.

## Acceptance checklist

- [ ] **Constant cell size.** For horizontal and vertical splits, drag slowly and quickly back and forth. From the start to the end of a drag, the screen width and height of a fixed sample cell stay consistent.
- [ ] **Live reflow.** While the mouse is still pressed, cross a whole cell and stop: the terminal already shows the increased or decreased rows and columns, and content reflows at the new size. Corroborate with the real PTY size from the isolated core. After release, rows and columns match the final pane.
- [ ] **Continuous picture.** On the same macOS machine, with the same refresh rate, similar pane size, and font size, compare Sigo with the Herdr App at normal speed, then check suspicious spots frame by frame. Cover a plain shell, continuous output, and programs that redraw, such as Codex, vim, and tmux. Confirm there is no visible flicker throughout, especially no canvas white flash, transient blank screen, ratio jump, or old size snapping back.
- [ ] **Dragging still works under latency.** On Web and Electron, verify network latency and program redraw lag. The divider tracks first; during waiting, crop by the fixed cell size or fill the background. After the update, content and cursor align, and a program that actively clears the screen still displays correctly.
- [ ] **Multi-device size ownership.** When another device holds input rights, this end's drag can pan to view, and the remote real PTY rows/columns and input rights stay unchanged. "Full view" is triggered explicitly by this end, and during a drag the existing ratio stays constant. If take-over happens mid-drag, the pending size must not overwrite the new holder's grid.
- [ ] **Continuous history.** Start dragging separately from the latest output and from a history reading position. Verify that the latest output keeps following, the original reading content can still be located, and rows and columns do not bounce when the scrollbar appears.
