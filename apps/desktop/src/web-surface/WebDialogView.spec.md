---
component: apps/desktop/src/web-surface/WebDialogView.tsx#WebDialogView
---

# WebDialogView

A dialog that the Web app draws (New Bot), over the whole main window (decision 0197).

## Structure

- Ready: the window's one Web view, see-through, over everything. The page draws only the dialog.
- Not ready: a 480px card in the place of the dialog, with the page's title, a close button and what `WebHostStatus` would say.
- `OutOfFocus` blurs and dims the window behind it. The stage keeps what was open before; a page there is a picture of itself, because the one Web view is in the dialog.

## Variants

- None.

## States

- `opening`, `unreachable` and the other states of `WebHostStatus`, then the page.

## Props mapping

| Board prop | Component prop | Notes                                                       |
| ---------- | -------------- | ----------------------------------------------------------- |
| `state`    | `webSurface`   | `dialog`, `behindRoute` and `host` of `WebSurfaceSnapshot`  |
| -          | `onClose`      | The card's close button and `Escape`; closes the page's tab |

## Tokens

- `surface-popover`, `line`, `radius-panel`.

## Accessibility

- The card is a `dialog` with the page's title and takes the keyboard. Once a dialog over the terminals closes, the focused terminal gets the keyboard back.

## Do not

- Do not put it inside `OutOfFocus`: it would be blurred with the rest.
