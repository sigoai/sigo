---
component: apps/web/src/ui/input.tsx#Input
---

# Input

Single-line text input for sidebar search, settings forms, and dialog fields. Shaped as a capsule per design decision [0055](../../../../docs/design/decisions/0055-desktop-macos-native-style.md), shown as the sidebar search box in [DeskShell](../../../../docs/design/DeskShell.dc.html).

## Structure

- Wrapper (when `label`, `hint`, or `error` is present): vertical flex with label, input well, and hint/error text.
- Input well: `rounded-capsule`, `fill-regular` background with `line-well` hairline border; focus brightens the border to `line-well-focus` without a colored ring. Contains optional `leftIcon` (`fg-muted`), native `input`, and optional `suffix`.
- Sizes: `xs` height 16, `sm` height 26, `md` height 40, `lg` height 44; horizontal capsule padding 10 / 16 / 20.

## Variants

- `variant`: `default` / `inside` / `order` (recessed well) / `bare` (borderless square input embedded in another container).
- `align`: `left` / `center`.

## States

- `disabled`: true / false
- `error`: present / absent

Error state switches the border to `danger` (`inside` adds a 10% `danger` tint) and renders the error message with `role="alert"`. Disabled drops well opacity to 50%.

## Props mapping

| Board | Code      | Notes                                                |
| ----- | --------- | ---------------------------------------------------- |
| —     | `variant` | No dedicated board; search box uses `default` + `md` |

## Tokens

- `fill-regular`: input well and autofill background
- `line-well`: default well border
- `line-well-focus`: focused well border
- `danger`: error border and message
- `fg`: input text
- `fg-muted`: placeholder, label, hint, left icon

## Accessibility

`label` connects via `htmlFor`; hints and errors connect via `aria-describedby`, and errors set `aria-invalid`. Callers pass `aria-label` when no visible label is rendered.

## Do not

- Do not draw a colored focus ring.
- Do not override corners back to square with `rounded-*` at call sites; use `Textarea` for multiline input.

## Deviations

The board's sidebar search box is a borderless `fill-regular` capsule; code keeps a subtle `line-well` border that brightens on focus for clear keyboard focus feedback.
