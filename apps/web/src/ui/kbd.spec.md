---
component: apps/web/src/ui/kbd.tsx#Kbd
---

# Kbd

Keyboard shortcut chip primitive rendered with semantic `<kbd>` elements across shortcut settings, calibration dialogs, tooltips, and button hints. Follows design decisions [0055](../../../../docs/design/decisions/0055-desktop-macos-native-style.md) and [0056](../../../../docs/design/decisions/0056-concentric-radius-scale.md).

## Structure

- `Kbd` (`data-slot="kbd"`): inline flex `<kbd>` using `font-sans`, non-interactive (`pointer-events-none select-none`), sizing optional leading/trailing icons to 12px.
- `KbdGroup` (`data-slot="kbd-group"`): inline flex wrapper (`gap-1`) grouping multi-key chords.

## Variants

- `variant`:
  - `default`: 20px (`h-5 min-w-5`) `rounded-inner` chip on `fill-regular` with `label` medium `fg-muted` text (adapts automatically inside `tooltip-content`).
  - `capsule`: `rounded-capsule` pill (`px-2 py-0.5`) on `fill-strong` with `body` regular `fg-muted` text for inset settings rows (for example, Shortcuts list and binding recorder).
  - `plain`: unboxed inline `caption` hint (`bg-transparent p-0 text-current opacity-70`) embedded inside buttons (for example, `⌘↵` inside the Create button in `DeskNewTerminal`).

## States

None. `Kbd` is static and non-interactive.

## Props mapping

| Board | Code      | Notes                                                              |
| ----- | --------- | ------------------------------------------------------------------ |
| —     | `variant` | Selects `default` keycap, `capsule` settings pill, or `plain` hint |

## Tokens

- `fill-regular`: `default` keycap background
- `fill-strong`: `capsule` pill background over `fill-regular` settings groups
- `fg-muted`: `default` and `capsule` key text
- `radius-inner`: `default` keycap radius (6px)
- `radius-capsule`: `capsule` pill radius

## Accessibility

Uses native `<kbd>` markup so assistive technologies recognize keyboard input hints. Keep `Kbd` non-focusable and non-interactive; wrap clickable actions in `Button`.

## Do not

- Do not override `Kbd` shape, background, or typography locally in shell code when `capsule` or `plain` fits.
- Do not use `Kbd` as an interactive button.

## Deviations

None.
