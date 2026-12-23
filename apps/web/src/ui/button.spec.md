---
component: apps/web/src/ui/button.tsx#Button
---

# Button

Shared action button used across the workbench, settings, and conversation cards. It has no dedicated board; its capsule shape follows design decision [0055](../../../../docs/design/decisions/0055-desktop-macos-native-style.md), shown in [DeskShell](../../../../docs/design/DeskShell.dc.html) and [BotDecisionCard](../../../../docs/design/BotDecisionCard.dc.html).

## Structure

- Root: `button`, horizontal flex centered, `font-medium`, `whitespace-nowrap`.
- Left icon (`leftIcon`) or loading `Spinner`, label text, right icon (`rightIcon`).
- Sizes: `small` height 26, `regular` height 34, `large` height 40; horizontal padding 10 / 14 / 18. `iconOnly` renders a circle of the same height.
- Radius: always `rounded-capsule` (half-height capsule, decision 0056); no alternate radius variants.

## Variants

- `variant`: `accent` / `primary` / `secondary` / `float` / `outline` / `ghost` / `link` / `destructive` (shared vocabulary from `BUTTON_VARIANTS` in `@sigo/design-tokens`, plus Web-only `float` for elevated capsules over terminal/inset surfaces).
- `size`: `small` / `regular` / `large`.

The `link` variant has no fill, so its label is underlined at rest (decision 0176).

## States

- `disabled`: true / false
- `loading`: true / false

When disabled, opacity drops to 50% and pointer events are disabled. When loading, `leftIcon` becomes a `Spinner`, `rightIcon` hides, and `aria-busy` is set. Pressing shifts down 1px (except triggers with `aria-haspopup`).

## Props mapping

| Board | Code      | Notes                                    |
| ----- | --------- | ---------------------------------------- |
| —     | `variant` | No board; see `## Variants` for taxonomy |

## Tokens

- `accent`: `accent` variant fill
- `fg-on-accent`: `accent` variant label
- `fill-primary`: `primary` variant fill
- `fg-on-primary`: `primary` variant label
- `fill-regular`: `secondary` variant fill
- `surface-popover`: `float` variant resting fill
- `surface-modal`: `float` variant hover fill
- `elevation-rest`: `float` variant resting shadow
- `line-hair`: `float` variant 0.5px hairline ring
- `fill-strong`: `outline` / `ghost` hover fill
- `line`: `outline` border
- `danger`: `destructive` fill
- `fg-on-danger`: `destructive` label
- `line-focus`: keyboard focus ring
- `radius-capsule`: capsule corner radius

## Accessibility

Native `button`; callers must pass `aria-label` when `iconOnly` is set. Loading sets `aria-busy="true"` and disables clicks. Focus ring shows only on keyboard focus (`:focus-visible`).

## Do not

- Do not hand-style buttons in app shells or override shape with `rounded-*` at call sites.
- Do not write literal color values.

## Deviations

None.
