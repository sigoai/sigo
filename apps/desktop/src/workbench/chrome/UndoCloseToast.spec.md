---
board: MainUndoClose
component: apps/desktop/src/workbench/chrome/UndoCloseToast.tsx#UndoCloseToast
ticket: SIGO-1111
---

# UndoCloseToast

Says what was just closed or opened again, with the way back ([MainUndoClose.dc.html](../../../../../docs/design/MainUndoClose.dc.html), `DP-060..062`, `DU-012`).

## Structure

- One `Notice` of `src/ui` at the bottom center of the page: a sentence, sometimes a line under it, and `Undo` with `⇧⌘T`. It has no close button (rule M8).
- The notice of a closed Space says both sentences in one line and has `End them…` before `Undo`, in plain text. It asks once (`Question` of `src/ui`), then ends what runs in the Space (decision 0181).
- The words come from `sigo-layout-machine`.

## Variants

- Actionable close offer (`offer`, `several`, `space`), post-reopen status (`fallback`, `partial`), and failure alert (`failed`).

## States

- `undo`: offer / several / space / fallback / partial / failed

## Timing

- Hides itself after 5 seconds for `offer` / `several` / `space` and 8 seconds for `fallback` / `partial` / `failed` (decision 0153), by dispatching `dismissUndoToast` with the notice's `seq` so an older timer never hides a newer notice.
- The timer restarts when `seq` changes, stops while the pointer is on the notice, and starts again when it leaves.

## Props mapping

| Board prop | Component prop                                            | Notes                                            |
| ---------- | --------------------------------------------------------- | ------------------------------------------------ |
| `undo`     | `layout().undoToast.variant`, `text`, `detail`, `canUndo` | The words, the alert and the button              |
| -          | `layout().undoToast.terminalIds`                          | What `End them…` ends                            |
| -          | `layout().undoToast.seq`                                  | Notice identity that keys the auto-dismiss timer |

## Tokens

- `surface-popover`, `line-overlay`, `radius-card`, `fg-on-popover`, `fg-muted`, `text-body`, `text-label`, all from `Notice`.

## Accessibility

- `failed` is an alert and the others are a status, each named by its whole text. The button is named `Undo close`.

## Do not

- Do not draw it in the pane layout.
