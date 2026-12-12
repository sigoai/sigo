---
component: apps/web/src/ui/command.tsx#Command
---

# Command

Spotlight-style command palette primitives built on `cmdk` and `Dialog`, used by [DeskPalette](../../../../docs/design/DeskPalette.dc.html) and inline command pickers.

## Structure

- Root (`Command`): `rounded-panel` (16px) container on `surface-popover` with `fg-on-popover` text.
- Dialog wrapper (`CommandDialog`): wraps `Command` inside `DialogContent` with `size="palette"` (680px), `anchor="top"`, and `surface-popover`.
- Search input (`CommandInput`): 60px header row (`h-15`, `pr-4 pl-5`, `gap-3`, `0.5px` `line-hair` bottom divider), 20px `fg-subtle` search icon, 20px/26px input text, optional `leading` Scope chip before the input, optional `trailing` capsule badge.
- List & Groups (`CommandList`, `CommandGroup`): list padding `6px 8px 8px`, group heading `10px 12px 4px` in `label` (12px/16px) semibold `fg-subtle`.
- Row (`CommandItem`): `min-h-10` (40px), `gap-3`, `px-3`, `rounded-row` (10px), selected state uses `fill-selected`.
- Shortcut (`CommandShortcut`): 20px (`h-5`) `rounded-capsule` `kbd` chip on `fill-regular` with `caption` (11px) `fg-muted` text.

## Variants

None.

## States

- `data-selected`: true / false
- `data-disabled`: true / false

Active keyboard or pointer selection highlights the row with `fill-selected`; disabled rows reduce opacity and ignore pointer events unless overridden.

## Props mapping

| Board | Code              | Notes                                                                          |
| ----- | ----------------- | ------------------------------------------------------------------------------ |
| —     | `leading`         | Renders the Scope chip between the search icon and the input in `CommandInput` |
| —     | `trailing`        | Renders the right-aligned search scope capsule in `CommandInput`               |
| —     | `showCloseButton` | Toggles the close button on `CommandDialog`                                    |

## Tokens

- `surface-popover`: command palette container surface
- `fg`: row title and search input text
- `fg-on-popover`: root foreground text
- `fg-muted`: shortcut chip and empty state text
- `fg-subtle`: search icon, placeholder, and group heading text
- `fill-selected`: active row background
- `fill-regular`: shortcut keycap background
- `line-hair`: search header and separator hairlines
- `radius-panel`: outer container radius (16px)
- `radius-row`: selectable row radius (10px)
- `radius-capsule`: shortcut keycap radius

## Accessibility

`cmdk` manages `combobox` / `listbox` / `option` ARIA semantics, `aria-selected`, and arrow-key navigation. `CommandDialog` provides an `sr-only` `DialogTitle` and `DialogDescription` inside `DialogContent`.

## Do not

- Do not use `fill-strong` or `accent` as the active row fill (use neutral `fill-selected`).
- Do not render bare unstyled shortcut text when a `CommandShortcut` capsule is expected.

## Deviations

None.
