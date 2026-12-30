---
component: apps/mobile/src/ui/primitives/unread-title/UnreadTitle.tsx#UnreadTitle
---

# UnreadTitle

Renders an `Inbox` row title styled by read state, following the iOS and Android Inbox board unread rules.

## Structure

Native `Text` holding the title; callers supply font size, layout, and `numberOfLines`.

## Variants

None.

## States

- `unread`: true / false

Unread titles use weight 700 and `fg`; read titles use weight 500 and `fg-muted`.

## Props mapping

| Code                | Notes                                     |
| ------------------- | ----------------------------------------- |
| `unread`            | Controls font weight and foreground color |
| `children`          | Title content                             |
| `className`/`style` | Caller-provided layout and typography     |
| `numberOfLines`     | Truncation line count passed to `Text`    |

## Tokens

- `fg`: unread title color
- `fg-muted`: read title color

## Accessibility

Callers use `unreadLabel(unread)` to merge `Not read` into the row's accessibility label.

## Do not

- Do not indicate unread state with colored dots or badges.
- Do not override title weight or color at call sites.

## Deviations

No standalone component board.
