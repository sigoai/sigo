---
component: apps/desktop/src/web-surface/ExplainerPeek.tsx#ExplainerPeek
ticket: SIGO-1111
---

# ExplainerPeek

Detached floating Explainer Peek overlay positioned above the pane stage without resizing or unmounting underlying terminal panes (`DP-132`, `DU-012`).

## Structure

- Absolute floating container over the pane stage (`top-[48px]`, `bottom-[6px]`, `left-[272px]` or `left-[6px]`, `right-[6px]`), `bg-surface-modal`, `border-line-overlay`, `rounded-(--radius-card) corner-squircle`.
- 40px header with `book-open` icon, Explainer title, route subtitle, `Open as tab` pill button, and `Close peek` icon button.

## Variants

- Default open floating peek over inline or collapsed sidebar layouts.

## States

- Closed (renders nothing) and open (`presentation.kind === "peek"`, animates opacity via `AnimatedValue`, snapping under `reduceMotion`).

## Props mapping

| Board prop | Component prop                                             | Notes                                           |
| ---------- | ---------------------------------------------------------- | ----------------------------------------------- |
| `peek`     | `webSurface().presentation.kind`, `peekTitle`, `peekRoute` | Drives visibility, title, route, pin, and close |

## Tokens

- `surface-modal`, `fill-regular`, `fill-hover`, `fg`, `fg-subtle`, `line-overlay`, `line-hair`, `radius-card`, `radius-capsule`, `text-body`, `text-body-sm`, `text-label`.

## Accessibility

- `role="dialog"` with `accessibilityLabel="<title> peek"`, focusable `Open as tab` and `Close peek` buttons, and `Escape` key dismissal restoring pane focus.

## Do not

- Do not render inline in the pane stage or resize underlying PTY grids when opening or closing.
