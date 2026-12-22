---
component: apps/desktop/src/ui/Switch.tsx#Switch
---

# Switch

On/off setting that applies at once.

## Structure

- 36 x 20 capsule track with a 16px thumb.

## Variants

- None.

## States

- On, off, focused, disabled.

## Props mapping

| Board prop     | Component prop | Notes                    |
| -------------- | -------------- | ------------------------ |
| `aria-checked` | `checked`      | Controlled by the caller |
| `aria-label`   | `label`        | Required accessible name |

## Tokens

- `fill-switch-on`, `fill-switch-off`, `fill-switch-thumb`, `line-focus`, `radius-capsule`.

## Accessibility

- `role="switch"` with its checked state; Space and Enter toggle it.

## Do not

- Do not use for a choice that needs a separate save.
