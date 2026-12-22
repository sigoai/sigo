---
board: DeskDevices
component: apps/desktop/src/settings/DevicesSettingsPage.tsx#DevicesSettingsPage
---

# DevicesSettingsPage (Native Desktop)

Your computers, and the phones and browsers that can open this one (`DeskDevices.dc.html`, Decisions 0143 and 0167). A page inside Account.

## Structure

- Header: `Add phone`, and dots with `Link a computer with a code…` for a computer without a browser.
- One tinted block per approval request, above the lists, with the code to compare.
- `Computers` (`ComputersGroup.tsx`) with how many of the plan's computers are used, then `Phones and browsers`.
- `Revoked` opens a page inside this one, and only shows when there is something in it.
- `Ask before a new device connects` stands alone at the end.

## Variants

- `view=revoked`: one row for each revoked device, with `Restore`. Only the start of its id is kept.

## States

- `view`: devices / menu / linkComputer / revoked
- `requireApproval`: true / false
- `removal`: none / menu / confirm / removing / failed / linkChanged / pending / revokeDevice
- `platform`: desktop / web

Loading, and a Host daemon that can't be read (`Try again`), change the second group only. `menu` and the revoke confirmation are native, so a fixture picture does not show them.

## Props mapping

| Board prop        | Component prop                          | Notes                                       |
| ----------------- | --------------------------------------- | ------------------------------------------- |
| `requireApproval` | `source.list()`                         | `askBeforeConnecting` drives the switch     |
| `removal`         | `computerActions.confirmRemoveComputer` | `revokeDevice` is `source.revoke(id, name)` |
| `view`            | component state                         | -                                           |
| `platform`        | native desktop                          | Drawn in the Settings window                |
| -                 | `windowOpen`                            | Pauses refreshing while Settings is closed  |

## Tokens

- `surface-pane`, `surface-popover`, `fill-faint`, `fill-hover`, `fill-primary`, `fill-scrim`, `fill-switch-on`, `fill-switch-off`, `danger`, `fg`, `fg-muted`, `fg-subtle`, `line-focus`, `radius-panel`, `radius-row`, `radius-inner`, `text-body`, `text-label`, `font-mono`.

## Accessibility

- Requests are `status`, failures are `alert`, and every button and menu names its device.

## Do not

- Do not write a word for a device that is online. Only what is not normal is said.
- Do not approve by device alone: send the code and expiry that were shown.
- Do not report a revoke that the person cancelled.
