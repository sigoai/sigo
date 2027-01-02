---
board: DeskSettingsNav
component: apps/web/src/features/settings/settings-dialog.tsx#DeskSettingsNav
---

# DeskSettingsNav

Section navigation in the left column of the Settings modal. Board [DeskSettingsNav](../../../../../docs/design/DeskSettingsNav.dc.html), reused by `DeskAppearance` and `DeskDevices`; rendered by `SettingsDialog` beneath the `Settings` title.

## Settings modal

- Settings overlays the workbench rather than navigating to a full page. `?settings=<section>` controls whether it is open and which section is active; path and other query params stay intact so closing returns to the previous view (including the active terminal).
- Web uses one modal (decision 0272) with a 760 by 560 frame, a 172-wide sidebar and a 52-high header. The content scrolls below the header. Groups are 26 apart.
- Desktop opens its standalone native Settings window (decision 0160).
- Narrow screens (`< sm`) fill the viewport and move the left column into a horizontally scrollable top bar.
- Changes apply immediately with no Save button. `Esc`, backdrop click, close button, and browser Back all dismiss the modal.
- Settings opens from the sidebar or the keyboard. A device waiting for approval opens Devices. The account sits at the foot of the sidebar.

## Structure

- Navigation: `nav aria-label="Settings"`, 30px-tall rows with radius `radius-row` (decision 0055); selected row uses `fill-selected`, `fg`, regular weight; others use `fg-muted` with `fill-hover` on hover.
- Switching sections keeps the modal and scrim mounted and replaces history so Back closes the modal directly.

## Variants

- Web opens Appearance by default. Requesting the native General section on hosted Web falls back to Appearance.
- Devices opens the account computer list. Selecting a computer shows its devices, requests and policy. Plan, Sign-in methods and Personal access tokens keep Account selected.

## States

- `page`: general / appearance / keyboard / devices / models / connectors / account
- `signedIn`: true / false
- `platform`: desktop / web

`page` (`section` in code) highlights the active section. See `settingsSections` for the order of top-level pages.

`connectors` (decision 0218) is `ConnectorsSettingsPage` in `features/connectors/settings`.

## Props mapping

| Board            | Code                        | Notes                                                                                  |
| ---------------- | --------------------------- | -------------------------------------------------------------------------------------- |
| `page`           | `section`                   | Renamed synonym; driven by `?settings=` query param                                    |
| `signedIn`       | `useAccountSignIn`          | Devices needs a signed-in account.                                                     |
| `platform`       | `sections`                  | Code passes the visible section list (`settingsSections`) directly instead of platform |
| `deviceWaiting`  | `useAccountInbox().devices` | Requests on trusted computers mark Devices.                                            |
| `computerNotice` | -                           | Desktop General only.                                                                  |

## Tokens

- `surface-pane`: the one surface of nav and content
- `radius-card`: modal corner radius
- `elevation-modal`: modal shadow
- `fill-scrim`: backdrop scrim, at 40%
- `fill-selected`: active nav item background
- `fill-hover`: hovered nav item background
- `fg`: active nav text and headings
- `fg-muted`: inactive nav items and the `Settings` label
- `line`: the line between nav and content
- `radius-row`: nav row corner radius (10)
- `text-body`: row typography (13)

## Accessibility

- Modal has `role="dialog"` named `Settings`; close button is labeled `Close Settings`.
- `nav aria-label="Settings"` marks the active section with `aria-current="page"` and omits `aria-current` on inactive items.
- The right column page title is an `h2`.

## Do not

- Do not add group headers inside the nav (icons follow Decision 0167 with the code); do not write literal colors.
- Do not show `General` on hosted Web.
- Confirm deletion, removal and revocation in their own dialogs.
