---
board: DeskSettingsNav
component: apps/web/src/features/settings/settings-dialog.tsx#DeskSettingsNav
---

# DeskSettingsNav

Section navigation in the left column of the Settings modal. Board [DeskSettingsNav](../../../../../docs/design/DeskSettingsNav.dc.html), reused by `DeskAppearance` and `DeskDevices`; rendered by `SettingsDialog` beneath the `Settings` title.

## Settings modal

- Settings overlays the workbench rather than navigating to a full page. `?settings=<section>` controls whether it is open and which section is active; path and other query params stay intact so closing returns to the previous view (including the active terminal).
- Desktop and Web share one modal (decision 0039): 960 × 680 (capped to viewport height minus 64), radius `radius-panel` (decision 0055), `surface-card` content pane, `surface-card-dim` left column, `elevation-modal` with a 0.5px `line-hair` border over `fill-scrim`. The content pane uses macOS inset grouped styling: `fill-regular` groups with radius `radius-card`, no shadow, 0.5px `line-hair` dividers indented 16px inside groups, 12 / 600 `fg-subtle` group titles above groups, and capsule buttons, selects, and segmented controls.
- Left column (208px wide): `Settings` heading (`body-lg` 600) above the nav; separated from the content pane by `surface-card-dim` fill rather than a divider line.
- Right column: section heading (15 / 700) and circular close button with no bottom border; scrollable content area below, max width 720, padding 16 / 32 / 32, group gap 22.
- Narrow screens (`< sm`) fill the viewport and move the left column into a horizontally scrollable top bar.
- Changes apply immediately with no Save button. `Esc`, backdrop click, close button, and browser Back all dismiss the modal.
- Entry points: sidebar footer gear (default section), signed-out footer account button (Account & devices), `⌘K` Settings, desktop `⌘,`. The account card at the top of the Settings nav holds the user's avatar, name, plan tag, and pending device notice badge.

## Structure

- Navigation: `nav aria-label="Settings"`, 30px-tall rows with radius `radius-row` (decision 0055); selected row uses `fill-selected`, `fg`, weight 500; others use `fg-muted` with `fill-hover` on hover.
- Switching sections keeps the modal and scrim mounted and replaces history so Back closes the modal directly.

## Variants

- Local environment connected (Desktop or local browser): General, Appearance, Account & devices.
- Hosted Web: Appearance, Account & devices. Requesting `general` falls back to `appearance`.
- Default section: `general` on Desktop, `appearance` in browser.

## States

- `page`: general / appearance / terminal / computer / updates / account / plan
- `signedIn`: true / false
- `planTag`: Free / Pro / Max
- `platform`: desktop / web

`page` (`section` in code) highlights the active section. `plan` (Plan & usage, decision 0054) is not yet implemented (SIGO-309). The board also lists `Personal access tokens` after `Models` (board [DeskAccessTokens](../../../../../docs/design/DeskAccessTokens.dc.html), decision 0100), hidden when signed out; not yet implemented (SIGO-536).

## Props mapping

| Board            | Code                             | Notes                                                                                                                                                                                                                                   |
| ---------------- | -------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `page`           | `section`                        | Renamed synonym; driven by `?settings=` query param                                                                                                                                                                                     |
| `signedIn`       | `account` (null when signed out) | Signed out, the account card shows a placeholder avatar, `Not Signed In` and no plan tag (decision 0080); not implemented yet (SIGO-403)                                                                                                |
| `planTag`        | —                                | Plan tag on the account card ([ADR-0046](../../../../../docs/adr/0046-feature-plans-own-models-and-one-billing-channel.md)): Free is neutral (`fill-strong` / `fg-muted`), Pro and Max use `accent-dim` / `accent`; not implemented yet |
| `platform`       | `sections`                       | Code passes the visible section list (`settingsSections`) directly instead of platform                                                                                                                                                  |
| `computerNotice` | `computerNotice`                 | Attention dot on `This computer` on Desktop (decision 0152 & 0158) while a module of this computer is degraded                                                                                                                          |

## Tokens

- `surface-card`: modal content pane background
- `surface-card-dim`: left column background
- `fill-regular`: inset grouped container and capsule control background
- `radius-panel`: modal corner radius (16)
- `radius-card`: group corner radius (12)
- `elevation-modal`: modal shadow
- `fill-scrim`: backdrop scrim
- `fill-selected`: active nav item background
- `fill-hover`: hovered nav item background
- `fg`: active nav text and headings
- `fg-muted`: inactive nav items
- `line-hair`: modal hairline border and in-group row dividers
- `radius-row`: nav row corner radius (10)
- `text-body`: row typography (13)

## Accessibility

- Modal has `role="dialog"` named `Settings`; close button is labeled `Close settings`.
- `nav aria-label="Settings"` marks the active section with `aria-current="page"` and omits `aria-current` on inactive items.
- The right column section heading is an `h2`.

## Do not

- Do not add group headers or icons inside the nav; do not write literal colors.
- Do not show `General` on hosted Web.
- Do not stack a second modal on top of Settings; expand secondary flows inline in the right column.

## Deviations

Recorded under `DeskSettingsNav` in the manifest:

- The board includes a placeholder `Notifications` nav item not yet implemented in code (SIGO-143).
- The board navigation adds a top account card and `Labs` item per decision 0069 (tracked separately from visual alignment).
