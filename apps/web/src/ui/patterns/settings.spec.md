---
component: apps/web/src/ui/patterns/settings.tsx#SettingsSection
---

# Settings Patterns

Inset grouped settings layout primitives (`SettingsSection`, `SettingsGroup`, `SettingsRow`, `SettingsChoiceGroup`, `SettingsChoiceCard`) shared across desktop and Web settings tabs ([DeskAppearance](../../../../../docs/design/DeskAppearance.dc.html), [DeskDevices](../../../../../docs/design/DeskDevices.dc.html), General, and Shortcuts). Follows design decisions [0055](../../../../../docs/design/decisions/0055-desktop-macos-native-style.md) and [0056](../../../../../docs/design/decisions/0056-concentric-radius-scale.md).

## Structure

- `SettingsSection` (`data-slot="settings-section"`): `<section>` linked via `aria-labelledby` to an `h2` section heading (`body` 600 `fg`, inset `px-3` on both sides so the heading and its `actions` line up with row content), optional `description` below the heading, optional right-aligned `actions`, and vertical stack (`gap-2`) of body children.
- `SettingsGroup` (`data-slot="settings-group"`): inset grouped container on `surface-group` with `rounded-card` (12px) and `shadow-rest` (`INSET_GROUP_CLASS`, decision 0134): white above the off-white panel in light, one step lighter than the panel in dark.
- `SettingsRow` (`data-slot="settings-row"`): row inside a `SettingsGroup`, `min-h-row-comfy` (44px), `px-3` (12px) padding, with a `line-hair` top divider inset 12px on both sides on every row after the first (`not-first:mx-3 not-first:border-t not-first:border-line-hair not-first:px-0`), so a divider never touches the group edge. Supports optional `leading`, `label`, `description`, and control `children`.
- `SettingsChoiceGroup` (`data-slot="settings-choice-group"`): equal-width horizontal grid (`gap-3`) built on Radix `RadioGroup`.
- `SettingsChoiceCard` (`data-slot="settings-choice-card"`): radio option card on `surface-card` (`rounded-card`, `p-2`) with an optional decorative `preview` above a regular-weight label.

## Variants

- `SettingsRow` `layout`: `inline` (default, label left + right-aligned control slot) or `stacked` (`data-layout="stacked"`, full-width control block below label and description, `gap-2.5 px-3 pt-3 pb-4`).

## States

- `SettingsChoiceCard` `aria-checked`: true / false

Unchecked choice cards draw a `0.5px` `line-hair` ring (`ring-[0.5px] ring-line-hair`); checked choice cards draw a 2px `accent` ring (`aria-checked:ring-2 aria-checked:ring-accent`). Keyboard focus uses `outline-2 outline-offset-2 outline-line-focus/50` so the focus outline and checked ring remain simultaneously visible.

## Props mapping

| Board | Code     | Notes                                                         |
| ----- | -------- | ------------------------------------------------------------- |
| —     | `layout` | Switches `SettingsRow` between `inline` and `stacked` layouts |

## Tokens

- `surface-group`: inset grouped container background
- `elevation-rest` (`shadow-rest`): inset grouped container edge
- `surface-card`: choice card background
- `fg`: section heading, row label (regular weight) and choice card title text
- `fg-muted`: row description and passive control text (`fg-subtle` measures 4.17:1 on dark `surface-group`, below 4.5:1)
- `fg-subtle`: section description text (on the page ground, 4.97:1 or more)
- `line-hair`: in-group row dividers and unchecked choice card 0.5px ring
- `accent`: checked choice card 2px ring
- `line-focus`: choice card focus outline
- `radius-card`: settings group and choice card corner radius (12px)
- `spacing-panel-p`: row padding and divider left inset (16px)
- `spacing-row-comfy`: minimum inline row height (44px)

## Accessibility

`SettingsSection` exposes a named `region` landmark via `aria-labelledby`. When `SettingsRow` receives `htmlFor`, it renders `<label htmlFor>` and attaches `aria-describedby` for `description` onto a single element child via Radix `Slot`. `SettingsChoiceGroup` / `SettingsChoiceCard` inherit roving tabindex and arrow-key selection from Radix `RadioGroup` with decorative previews marked `aria-hidden="true"`.

## Do not

- Do not hand-roll settings section headers (`px-3 text-body font-semibold text-fg`), inset groups (use `SettingsGroup` or `INSET_GROUP_CLASS`), or row dividers (`SettingsRow` or `INSET_GROUP_DIVIDER_CLASS`) in shell code when these primitives apply.
- Do not add drop shadows or outer 1px borders to `SettingsGroup`.

## Deviations

None.
