---
component: apps/web/src/ui/notice.tsx#NoticeCard
---

# NoticeCard (Web)

A message that belongs to a page or to the window: something was closed, moved or deleted, or could not be done. Board [DeskShell](../../../../docs/design/DeskShell.dc.html) `toast` (states in [MainUndoClose](../../../../docs/design/MainUndoClose.dc.html)), rule [M8](../../../../docs/design/rules/main-window.md), decision [0223](../../../../docs/design/decisions/0223-a-notice-is-one-light-line-and-can-be-closed.md). The toasts of `sonner.tsx` have the same look.

## Structure

- One line: a capsule, 36px high, with the sentence at 13 / 18, weight 500.
- With `detail`: a card with `radius-panel`, and the line in `fg-muted` below the sentence.
- `NoticeButton` children after the words: text at 12px in a 28px capsule, with the key that does the same. Never filled.
- `onClose` adds a 28px close button at the end.
- At most 560px wide, and 16px from the edges of what it stands in. Whoever shows it says where it stands.

## Variants

One line, or a card with `detail`.

## States

- `detail`: with or without
- `onClose`: with or without

## Props mapping

| Board `toast` | Code           | Notes                                                                                       |
| ------------- | -------------- | ------------------------------------------------------------------------------------------- |
| `text`        | `text`         |                                                                                             |
| `detail`      | `detail`       |                                                                                             |
| `action`      | `NoticeButton` | As a child; `keys` is the key that does the same                                            |
| `closes`      | `onClose`      | Only for a notice that also leaves by itself. What stays as long as it is true has no close |

## Tokens

- `surface-popover`, `elevation-composer-focus`: the frame of the card in a chat
- `fg-on-popover`, `fg-muted`, `fg-subtle`: the sentence, the line below and the close button, the key
- `fill-hover`: a button under the pointer; `radius-capsule`, `radius-panel`

## Accessibility

- `role` stands on the words only, so that a screen reader does not read the buttons with them. It is left out where a live region is around the notice.
- The close button is named `Close message`. A key is not part of a button's name.

## Do not

- Do not fill a button in it, and do not color it for success or failure. The sentence says it.
- Do not put more than one notice at the same place.
