---
component: apps/desktop/src/settings/OwnerDevicesSection.tsx#OwnerDevicesSection
---

# OwnerDevicesSection

Devices that can access this computer, in native Account and devices settings (`DeskDevices`, decisions 0143 and 0165).

## Structure

- Title row with `Add phone…`.
- One notice per unconfirmed new device and per approval request, above the list.
- Device rows and revoked or denied devices in one group; the new-device policy in its own group.

## Variants

- None.

## States

- Loading, unreadable (`Try again`), empty, and listed.
- A decision that did not happen because the device or request changed shows one line above the list. A cancelled `Revoke…` shows nothing.

## Props mapping

| Board prop        | Component prop                  | Notes                                            |
| ----------------- | ------------------------------- | ------------------------------------------------ |
| `requireApproval` | `source.list()`                 | `askBeforeConnecting` drives the switch and copy |
| `removal`         | `source.revoke(deviceId, name)` | `revokeDevice` is the native confirmation        |
| -                 | `visible`                       | Pauses the 5 second refresh with Settings closed |

## Tokens

- `surface-card`, `fill-faint`, `line-hair`, `fg`, `fg-muted`, `fg-subtle`, `danger`, `status-done`, `accent`, `status-attention`, `radius-card`, `text-body`, `text-label`.

## Accessibility

- Notices are `status`, failures are `alert`, and every action names its device.

## Do not

- Do not ask for confirmation on `Not me, revoke`: that path stays one press, and `Restore` undoes it.
- Do not approve by device alone: send the code and expiry that were shown.
