---
component: apps/web/src/ui/native-select.tsx#NativeSelect
---

# NativeSelect

Borderless capsule native `<select>` primitive used in desktop and Web settings (for example, font picker in [DeskAppearance](../../../../docs/design/DeskAppearance.dc.html) and shortcut binding selectors). Follows design decisions [0055](../../../../docs/design/decisions/0055-desktop-macos-native-style.md) and [0056](../../../../docs/design/decisions/0056-concentric-radius-scale.md).

## Structure

- Wrapper (`data-slot="native-select-wrapper"`): relative `w-fit` container that dims to 50% opacity when the inner select is disabled.
- Control (`data-slot="native-select"`): native `<select>` with `appearance-none`, `rounded-capsule`, borderless `fill-regular` surface, `body` text in `fg`, right space (`pr-8`) for the chevron indicator, and subtle `fill-regular/80` hover state.
- Indicator (`data-slot="native-select-icon"`): `ChevronDownIcon` (`size-3.5`, `fg-muted`, `aria-hidden="true"`, `pointer-events-none`) vertically centered at `right-2.5`.
- Helpers: `NativeSelectOption` (`<option>`) and `NativeSelectOptGroup` (`<optgroup>`).

## Variants

- `size`: `default` (height 34 / `h-8.5`, `pl-3`) or `sm` (height 26 / `h-6.5`, `pl-2.5`, matching `CONTROL_HEIGHTS.web.sm` and `DeskAppearance`).

## States

- `disabled`: true / false
- `aria-invalid`: true / false

Disabled selects dim the wrapper to 50% opacity and ignore pointer events. Keyboard focus draws a `line-focus` ring (`focus-visible:ring-[3px] focus-visible:ring-line-focus/50`); invalid state draws a `danger` ring (`aria-invalid:ring-2 aria-invalid:ring-danger/40`).

## Props mapping

| Board | Code   | Notes                                                 |
| ----- | ------ | ----------------------------------------------------- |
| —     | `size` | Maps `default` (34px) and `sm` (26px) capsule heights |

## Tokens

- `fill-regular`: borderless capsule background fill
- `fg`: selected option label text
- `fg-muted`: chevron indicator and placeholder text
- `fill-primary`: text selection highlight fill
- `fg-on-primary`: text selection highlight foreground
- `line-focus`: keyboard focus ring
- `danger`: invalid ring
- `radius-capsule`: capsule corner radius

## Accessibility

Native `<select>` provides built-in `combobox` role, keyboard navigation, and OS option popup semantics. Callers must associate a visible `<label htmlFor>` or pass `aria-label`. The decorative chevron is hidden from assistive technology via `aria-hidden="true"`.

## Do not

- Do not restyle `NativeSelect` locally in shell code with `border-0 bg-fill-regular` overrides; use `size="sm"` directly.
- Do not add a 1px outer border or drop shadow on resting settings selects.

## Deviations

None.
