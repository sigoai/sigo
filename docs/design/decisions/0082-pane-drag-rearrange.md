---
id: 0082
title: "Pane drag-to-rearrange: drag the title bar, drop on five zones per pane or on the layout edge"
group: Pane cards (decided 2026-12-07)
date: 2026-12-07
---

# 0082 Pane drag-to-rearrange: drag the title bar, drop on five zones per pane or on the layout edge

> Partly superseded by [0168](./0168-main-window-one-tree-one-sheet.md) (2026-12-22, desktop): a pane is dragged by its icon and name; there is no grip in the middle. The drop zones stay.

## Background

Users keep several agents and shells in one tab. Moving a pane today means closing it and splitting again, which interrupts the agent and loses the split ratios. herdr-app and tern both let the user drag a pane title bar to rearrange; both show a drag grip in the middle of the title bar on hover, a convention that comes from the three dots at the top of an iPadOS multitasking window. Sigo follows that convention. The pane card shell ([0021](./0021-pane-card-shell.md)) and its header ([0025](./0025-pane-card-header.md)) stay as they are; this decision only adds the drag interaction on top of them. Parent spec: SIGO-433. Board states: `PaneCard` `drag` axis. Grip refined 2026-12-22: six-dot icon, title-bar-only hover and a hover highlight replace the three-dot capsule shown on pane hover.

## Decision

- **The whole title bar drags**: any part of the header that is not an interactive control starts a drag, including the title text. The pane menu button, the `Terminal | Chat` switch and other buttons never start one.
- **Grip**: while the pointer is over the title bar (not the pane body), a grip fades in at the horizontal center at the `fast` duration: a 16px drag-handle icon of six dots in two rows (`grip-horizontal`) in `fg-muted`, on a 24x18px `radius-inner` area painted with the pane surface, so it shows no capsule or edge yet title text under it never shows through. It disappears when the pointer leaves the title bar. It is a hint only; dragging does not require aiming at it, but dragging the grip itself works too. Board state `drag=grip`.
- **Grip highlight**: while the pointer is over the grip, its area takes a `fill-hover` fill and the dots turn `fg`; pressing it shows `fill-selected`. Board state `drag=gripHover`.
- **Click versus drag**: the pointer must move 4px after pressing before a drag starts. Below 4px nothing on screen changes, and a release is an ordinary click that focuses the pane ([0012](./0012-implicit-take-control.md) is unaffected).
- **Cursor**: `grab` (open hand) over the grip; the rest of the title bar keeps the default arrow even though it drags too; `grabbing` everywhere, set globally on the document, from the moment the drag starts until it ends. A drag that was cancelled or dropped restores the previous cursor at once.
- **Dragged pane**: it stays in place and is dimmed by a `surface-ground` wash at 55%, (the board draws it as a layer over the card; the implementation paints it in the canvas stage), with no change of size, position or content. Board state `drag=dragSource`.
- **Follow-the-pointer label**: a capsule near the pointer showing the dragged pane's agent icon (16px) and its title (one line, truncated at 220px). Style: `surface-popover`, `elevation-overlay`, 12px medium. It follows the pointer without lag and has no spring. Board state `drag=ghost`.
- **Drop zones**: every pane has five. The four edges are the outer 25% strip of the target; the rest is the center.
  - Edge: the dragged pane is inserted beside the target, which splits in half. The overlay shows exactly the half it will take.
  - Center: the two panes swap places and every split ratio stays where it was. The overlay covers the whole target and shows a swap icon.
  - Layout edge: a strip about 24px wide along each of the four outer edges of the layout takes priority over the pane zones. Dropping there inserts the pane across the whole row or column. The overlay shows a band along that edge sized as an equal share of the root's children after the insert (the board shows the top edge of a root with two children, so one third).
  - Overlay style: `accent-dim` fill and a 1.5px `accent` inner stroke, inset 6px from the target (`radius-row`); the layout-edge band touches the layout border and is square on that side.
  - Board states `drag=dropLeft`, `dropRight`, `dropTop`, `dropBottom`, `dropSwap`, `dropOuter`.
- **Hysteresis**: once a zone is active, the pointer has to move 8px past the zone boundary before another zone takes over, so the overlay does not flicker at a seam.
- **Minimum size**: if either resulting pane would be smaller than 96px on the split axis, the edge zone is not offered and that area counts as center (swap).
- **Motion**: switching from one overlay to another animates the overlay's position and size with the `snappy` spring and its opacity with `fast`; only transform and opacity change. After the drop each pane moves from its old rectangle to its new one (FLIP) at the `slow` duration with the `standard` easing; the terminal is resized once, after the move settles. If an edit is rolled back, the same animation runs in reverse and a toast says why. With "Reduce motion" the overlay only cross-fades at `fast` and panes jump to their new place; the grip and label fade the same way. All values come from `packages/design-tokens` motion tokens, never literals.
- **Cancel**: `Esc`, a drop on the pane's own place, or a drop outside any zone puts everything back and writes nothing. A layout change from another device cancels the drag.
- **No focus change, no control**: dragging and dropping neither take control nor move focus ([0012](./0012-implicit-take-control.md)); Observing devices can still rearrange, like split and close.
- **When dragging is off**: the grip is not shown and the title bar is not draggable when the tab has a single pane, when a pane is zoomed, or when the computer runs a Sigo version that does not support moving panes (the first rejected move shows one notice, "Update Sigo on this computer to rearrange panes", and turns it off for that computer for the session). It is never available on phones and tablets (Mobile is out of scope).
- **Scope**: rearranging happens inside one tab. Dragging to another tab or window, live reflow of the other panes while dragging, and file drags from the operating system ([0045](./0045-insert-file.md), [0081](./0081-files-rail-peek-and-file-pane.md)) are separate.

## Rationale

Making the whole title bar the handle removes the aiming cost of a small grip, while the 4px threshold keeps click-to-focus intact. A dimmed source plus a ghost label answer "what am I moving", and an overlay that is exactly the final rectangle answers "where does it land" before the pointer is released. Five zones are enough for every rearrangement without a modifier key; the layout-edge strip makes full-width panes reachable without precision. Hysteresis and the minimum size keep the preview stable and the result usable. FLIP with a single resize afterwards keeps terminals from flickering or reflowing while panes travel.

## Superseded old decisions

None.

## Corresponding check rules

Pending check: no automated check yet; relies on design review. Implementation tracks the `PaneCard` `drag` axis in `docs/design/manifest.json` (SIGO-433).
