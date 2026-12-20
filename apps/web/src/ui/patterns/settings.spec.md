---
component: apps/web/src/ui/patterns/settings.tsx#SettingsSection
---

# Settings Patterns

Open-list settings layout primitives (`SettingsSection`, `SettingsGroup`, `SettingsRow`, `SettingsChoiceGroup`, `SettingsChoiceCard`) shared across desktop and Web settings tabs ([DeskAppearance](../../../../../docs/design/DeskAppearance.dc.html), [DeskDevices](../../../../../docs/design/DeskDevices.dc.html), General, and Shortcuts). Follows design decisions [0055](../../../../../docs/design/decisions/0055-desktop-macos-native-style.md), [0056](../../../../../docs/design/decisions/0056-concentric-radius-scale.md) and [0158](../../../../../docs/design/decisions/0158-settings-open-list-and-plain-copy.md) (open list, plain copy).

## Structure

- `SettingsSection` (`data-slot="settings-section"`): `<section>` linked via `aria-labelledby` to an `h2` section heading (14/20 600 `fg`, flush with the rows), optional 12/16 `fg-subtle` `description` 4px below the heading, optional right-aligned `actions`, and the rows 10px below. Sections are 36px apart.
- `SettingsGroup` (`data-slot="settings-group"`): the rows of one section as an open list on the page surface: no background, radius or elevation (decision 0158).
- `SettingsRow` (`data-slot="settings-row"`): row inside a `SettingsGroup`, at least 52px with 10px top and bottom padding and 16px between content and control, and a 0.5px `line-hair` line above every row, the first included, flush with the heading on both sides. Dense lists people scan (the Shortcuts list, Usage counts) keep a 44px minimum. Title 13/18 regular `fg`; the optional second line is 12/16 `fg-muted` and is left out when it only restates the title. Supports optional `leading`, `label`, `description`, and control `children`. Row anatomy in lists (decision 0159): a `leading` mark only when it says what kind of thing the row is; the second line starts with a state (6px dot and colored word) only when something is wrong or about to be, otherwise it gives only the detail; the trailing side holds one thing (the fix, a quiet fact, or a routine action), plus a faint chevron when the row opens something; a problem says who it affects.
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

- `surface-card`: choice card background
- `fg`: section heading, row label (regular weight) and choice card title text
- `fg-muted`: row description and passive control text
- `fg-subtle`: section description text
- `line-hair`: the line above each row and the unchecked choice card 0.5px ring
- `accent`: checked choice card 2px ring
- `line-focus`: choice card focus outline
- `radius-card`: choice card corner radius (12px)
- `spacing-row-comfy`: minimum row height of dense lists (44px)

## Accessibility

`SettingsSection` exposes a named `region` landmark via `aria-labelledby`. When `SettingsRow` receives `htmlFor`, it renders `<label htmlFor>` and attaches `aria-describedby` for `description` onto a single element child via Radix `Slot`. `SettingsChoiceGroup` / `SettingsChoiceCard` inherit roving tabindex and arrow-key selection from Radix `RadioGroup` with decorative previews marked `aria-hidden="true"`.

## Do not

- Do not hand-roll settings section headings, groups or row lines in shell code when these primitives apply.
- Do not give `SettingsGroup` a background, radius, shadow or outer border in the Settings dialog (decision 0158). The exceptions are the plan block in Plan and usage and the device notices in Account and devices (decision 0159).
- Do not inset a tinted block's content inside the column: a `fill-faint` notice, plan block or note bleeds outward by its own padding so its mark, text and buttons sit on the rows' lines (decision 0159).
- Do not put a status column on the right of a Settings list, or Working / Ready labels on rows that are fine (decision 0159).

## Deviations

Until the code follows decisions 0158 and 0159, rows still carry right-side status columns and the tinted blocks are inset; and `SettingsSection` still draws the 0143 13/18 heading inset 12px, `SettingsGroup` the `surface-group` card with `rounded-card` and `shadow-rest`, and `SettingsRow` 44px rows with dividers inset 12px.
