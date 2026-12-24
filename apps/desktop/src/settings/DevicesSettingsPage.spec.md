---
board: DeskDevices
component: apps/desktop/src/settings/DevicesSettingsPage.tsx#DevicesSettingsPage
---

# DevicesSettingsPage (Native Desktop)

Your computers, and the phones and browsers that can open this one (`DeskDevices.dc.html`, Decisions 0143 and 0167). A page inside Account.

## Structure

- Header: `Add phone`, and dots with `Server without a screen…`, the only place with a command.
- One line per approval request, above the lists: who, the code to compare, then `Deny` and `Approve`. No tint.
- `Computers` and, when there is one, `Development` (both `ComputersGroup.tsx`), then `Phones and browsers`.
- `Disconnected` opens a page inside this one, and only shows when there is something in it.
- `Ask before a new device connects` stands alone at the end.

## Variants

- `view=development`: development instances (`pnpm dev`, by the origin that the Service returns) have their own group. A release build lists them nowhere else (`settingsOnly` of the snapshot). The count beside `Computers` includes them, because they take a place in the account.
- `view=revoked`: one row for each revoked device, with `Restore`.

## States

- `view`: devices / offline / menu / linkComputer / linkTyped / linkWrong / revoked / development / updateBy / listedTwice / notInAccount
- `requireApproval`: true / false
- `removal`: none / menu / confirm / removing / failed / linkChanged / pending / revokeDevice
- `replace`: none / ask / replacing / failed
- `platform`: desktop / web

`linkTyped` and `linkWrong` are the code dialog with a code in it, and with one no server shows. `updateBy`, `listedTwice`, `notInAccount` and `replace` are decided (Decision 0185, ADR-0100) and not built yet. Loading, and a Host daemon that can't be read (`Try again`), change the second group only. `menu` and the revoke confirmation are native, so a fixture picture does not show them.

## Props mapping

| Board prop        | Component prop                          | Notes                                       |
| ----------------- | --------------------------------------- | ------------------------------------------- |
| `requireApproval` | `source.list()`                         | `askBeforeConnecting` drives the switch     |
| `removal`         | `computerActions.confirmRemoveComputer` | `revokeDevice` is `source.revoke(id, name)` |
| `replace`         | -                                       | Not built yet (Decision 0185)               |
| `view`            | component state                         | -                                           |
| `platform`        | native desktop                          | Drawn in the Settings window                |
| -                 | `windowOpen`                            | Pauses refreshing while Settings is closed  |

## Tokens

- `surface-pane`, `surface-popover`, `surface-float`, `fill-faint`, `fill-regular`, `line-well`, `fill-hover`, `fill-primary`, `fill-scrim`, `fill-switch-on`, `fill-switch-off`, `danger`, `fg`, `fg-muted`, `fg-subtle`, `line-focus`, `radius-panel`, `radius-row`, `radius-capsule`, `text-body`, `text-label`, `font-mono`.

## Accessibility

- Requests are `status`, failures are `alert`, and every button and menu names its device.

## Do not

- Do not write a word for a device that is online. Only what is not normal is said.
- Do not approve by device alone: send the code and expiry that were shown.
- Do not report a revoke that the person cancelled.
