---
board: DeskSettingsNav
component: apps/web/src/features/settings/settings-dialog.tsx#DeskSettingsNav
---

# DeskSettingsNav

> [Decision 0167](../../../../../docs/design/decisions/0167-settings-window-on-s2.md) redraws this board. States and props below match it; the rest describes today's code and changes with it.

Section navigation in the left column of the Settings modal. Board [DeskSettingsNav](../../../../../docs/design/DeskSettingsNav.dc.html), reused by `DeskAppearance` and `DeskDevices`; rendered by `SettingsDialog` beneath the `Settings` title.

## Settings modal

- Settings overlays the workbench rather than navigating to a full page. `?settings=<section>` controls whether it is open and which section is active; path and other query params stay intact so closing returns to the previous view (including the active terminal).
- Web uses one modal (decisions 0039 and 0164): 880 × 620 (capped to viewport height minus 64), radius `radius-panel` (decision 0055), nav and content on one `surface-pane`, `elevation-modal` with a 0.5px `line-hair` ring, over a lighter scrim (`fill-scrim` at 55%). The content is `SettingsPage`: an open list of sections (see [Settings patterns](../../ui/patterns/settings.spec.md)) with light secondary buttons.
- Left column (200px wide, no background of its own): the `Settings` label (13/18 600 `fg-muted`) above the nav, separated from the content by a `line-hair` line.
- Right column: page title (20/26 600, −0.01em tracking, 32px from the left edge) and circular close button; scrollable `SettingsPage` below, at most 640px wide with 32px side padding, sections 36px apart.
- Desktop opens its standalone native Settings window (decision 0160).
- Narrow screens (`< sm`) fill the viewport and move the left column into a horizontally scrollable top bar.
- Changes apply immediately with no Save button. `Esc`, backdrop click, close button, and browser Back all dismiss the modal.
- Entry points: the sidebar Settings link, the signed-out sidebar account button, and the Settings and Shortcuts keyboard commands. The account card at the top of the Settings nav holds the user's avatar, name, plan tag, and pending device notice badge.

## Structure

- Navigation: `nav aria-label="Settings"`, 30px-tall rows with radius `radius-row` (decision 0055); selected row uses `fill-selected`, `fg`, weight 500; others use `fg-muted` with `fill-hover` on hover.
- Switching sections keeps the modal and scrim mounted and replaces history so Back closes the modal directly.

## Variants

- Web opens Appearance by default. Requesting the native General section on hosted Web falls back to Appearance.
- Account and devices shows the account even when no computer is open. It adds device controls when a computer is open.

## States

- `page`: general / appearance / terminal / shortcuts / notifications / account / plan / models / tokens
- `signedIn`: true / false
- `planTag`: Free / Pro / Max
- `platform`: desktop / web

`page` (`section` in code) highlights the active section. Code also has Shortcuts, Plan and usage (decision 0054), Models and Personal access tokens (board [DeskAccessTokens](../../../../../docs/design/DeskAccessTokens.dc.html), decision 0100); see `settingsSections` for which show on each platform.

## Props mapping

| Board            | Code                             | Notes                                                                                                                                                                                                                                   |
| ---------------- | -------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `page`           | `section`                        | Renamed synonym; driven by `?settings=` query param                                                                                                                                                                                     |
| `signedIn`       | `account` (null when signed out) | Signed out, the account card shows a placeholder avatar, `Not signed in` and no plan tag (decisions 0080 and 0164)                                                                                                                      |
| `planTag`        | —                                | Plan tag on the account card ([ADR-0046](../../../../../docs/adr/0046-feature-plans-own-models-and-one-billing-channel.md)): Free is neutral (`fill-strong` / `fg-muted`), Pro and Max use `accent-dim` / `accent`; not implemented yet |
| `platform`       | `sections`                       | Code passes the visible section list (`settingsSections`) directly instead of platform                                                                                                                                                  |
| `computerNotice` | `computerNotice`                 | Attention dot on `This computer` on Desktop (decision 0152 & 0158) while a module of this computer is degraded                                                                                                                          |

## Tokens

- `surface-pane`: the one surface of nav and content
- `radius-panel`: modal corner radius (16)
- `elevation-modal`: modal shadow
- `fill-scrim`: backdrop scrim, at 55%
- `fill-faint`: account card at rest
- `fill-selected`: active nav item background
- `fill-hover`: hovered nav item background
- `fg`: active nav text and headings
- `fg-muted`: inactive nav items and the `Settings` label
- `line-hair`: modal hairline ring and the line between nav and content
- `radius-row`: nav row corner radius (10)
- `text-body`: row typography (13)

## Accessibility

- Modal has `role="dialog"` named `Settings`; close button is labeled `Close settings`.
- `nav aria-label="Settings"` marks the active section with `aria-current="page"` and omits `aria-current` on inactive items.
- The right column page title is an `h2`.

## Do not

- Do not add group headers inside the nav (icons follow Decision 0167 with the code); do not write literal colors.
- Do not show `General` on hosted Web.
- Do not stack a second modal on top of Settings; expand secondary flows inline in the right column.

## Deviations

Recorded under `DeskSettingsNav` in the manifest:

- The board includes a placeholder `Notifications` nav item not yet implemented in code (SIGO-143).
- The board navigation adds a `Labs` item per decision 0069 (tracked separately from visual alignment).
- The line between nav and content is 1px, not the board's 0.5px: shell code cannot write a `px` value (`sigo/shell-visual-literal`).
