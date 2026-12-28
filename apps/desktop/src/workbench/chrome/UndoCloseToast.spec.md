---
board: MainUndoClose
component: apps/desktop/src/workbench/chrome/UndoCloseToast.tsx#UndoCloseToast
ticket: SIGO-1111
---

# UndoCloseToast

Says what was just closed or opened again, with the way back ([MainUndoClose.dc.html](../../../../../docs/design/MainUndoClose.dc.html), `DP-060..062`, `DU-012`).

## Structure

- One `Notice` of `src/ui` at the bottom center of the page: a sentence, sometimes a line under it, `Undo` with `⇧⌘T`, and a close button (rule M8, decision 0223).
- What was closed ends when the notice goes, by itself or by its close button (decision 0184). `sigo-native` does that, not this component.
- The words come from `sigo-layout-machine`.

## Variants

- Actionable close offer (`offer`, `several`, `space`), post-reopen status (`fallback`, `partial`), and failure alert (`failed`, `stuck`).

## States

- `undo`: offer / several / space / fallback / partial / failed / stuck

## Timing

- Hides itself after 5 seconds for `offer` / `several` / `space` and 8 seconds for `fallback` / `partial` / `failed` / `stuck` (decision 0153), by dispatching `dismissUndoToast` with the notice's `seq` so an older timer never hides a newer notice.
- The timer restarts when `seq` changes, stops while the pointer is on the notice, and starts again when it leaves.

## Props mapping

| Board prop | Component prop                                            | Notes                                            |
| ---------- | --------------------------------------------------------- | ------------------------------------------------ |
| `undo`     | `layout().undoToast.variant`, `text`, `detail`, `canUndo` | The words, the alert and the button              |
| -          | `layout().undoToast.seq`                                  | Notice identity that keys the auto-dismiss timer |

## Tokens

- `surface-popover`, `line`, `radius-capsule`, `radius-panel`, `fg-on-popover`, `fg-muted`, `text-body`, `text-label`, all from `Notice`.

## Accessibility

- `failed` and `stuck` are alerts and the others are a status, each named by its whole text. The buttons are named `Undo close` and `Close message`.

## Do not

- Do not draw it in the pane layout.
