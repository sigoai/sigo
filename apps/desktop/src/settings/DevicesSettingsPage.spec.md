---
board: DeskDevices
component: apps/desktop/src/settings/DevicesSettingsPage.tsx#DevicesSettingsPage
---

# DevicesSettingsPage (Native Desktop)

Your computers, and the phones and browsers that can open this one (`DeskDevices.dc.html`, Decisions 0143, 0167, 0190 and 0268). A page of the Settings menu.

## Structure

- Header: `Add phone`, and dots with `Server without a screen…`, the only place with a command.
- One line per approval request, above the lists: who, the code to compare, then `Deny` and `Approve`. No tint. The same request is in the middle of the main window (`account/DeviceRequestDialog.tsx`).
- One line for each device that just connected: `It was me` keeps it, `Disconnect it` removes it in one press. Neither is filled, because Sigo cannot know which is right.
- Then what is wrong with the place of this computer in the account, if anything (`ComputerConflictNotice.tsx`): one title, one sentence and the only filled button of the page.
- `Computers` and, when there is one, `Development` (both `ComputersGroup.tsx`), then `Phones and browsers`.
- `Disconnected` opens a page inside this one, and only shows when there is something in it.
- `Ask before a new device connects` stands alone at the end.

## Variants

- `view=development`: development instances (`pnpm dev`, by the origin that the Service returns) have their own group. A release build lists them nowhere else (`settingsOnly` of the snapshot). The count beside `Computers` includes them, because they take a place in the account.
- `view=listedTwice`: both Sigos of this computer are in the account. `Keep this one…` replaces the other one. When that one is offline, the sentence says `was running too`.
- `view=notInAccount`: another Sigo has the place. This computer is then not in the list, nor in its count. When the other one left the account too, the sentence says so and `Use this one` takes the free place without a question.
- `view=updateBy`: a computer that has not reported its origin shows `Update Sigo by <date>` in place of its state. The date is a setting of the Service (`SIGO_COMPUTER_UPDATE_BY`); without it the state shows as usual. A computer that waits for approval or refused keeps its own message.
- `view=newDevice`: a device that connected and nobody has confirmed yet.
- `view=computer`, `view=computerOffline` and `view=waiting`: only the browser (`platform=web`), where each computer opens a page of its own (decision 0272).
- `view=revoked`: one row for each revoked device, with `Restore`.

## States

- `view`: devices / offline / menu / linkComputer / linkTyped / linkWrong / revoked / development / updateBy / listedTwice / notInAccount / newDevice / computer / computerOffline / waiting
- `requireApproval`: true / false
- `removal`: none / menu / confirm / removing / failed / linkChanged / pending / revokeDevice
- `replace`: none / ask / replacing / failed
- `platform`: desktop / web

`linkTyped` and `linkWrong` are the code dialog with a code in it, and with one no server shows. The dialog of `replace` keeps asking about the Sigo that it named when it opened. If another one got the place in the meantime, nothing is replaced: the dialog says so and asks about that one. A full account has its own sentence. Loading, and a Host daemon that can't be read (`Try again`), change the second group only. `menu` and the revoke confirmation are native, so a fixture picture does not show them.

## Props mapping

| Board prop        | Component prop                          | Notes                                       |
| ----------------- | --------------------------------------- | ------------------------------------------- |
| `requireApproval` | `source.list()`                         | `askBeforeConnecting` drives the switch     |
| `removal`         | `computerActions.confirmRemoveComputer` | `revokeDevice` is `source.revoke(id, name)` |
| `replace`         | `computerActions.takeAccountPlace`      | Sends the generation that was agreed to     |
| `view`            | `computers().conflict`                  | `listedTwice` and `notInAccount`            |
| `view`            | component state                         | -                                           |
| `platform`        | native desktop                          | Drawn in the Settings window                |
| -                 | `windowOpen`                            | Pauses refreshing while Settings is closed  |

## Tokens

- `surface-pane`, `surface-popover`, `surface-float`, `fill-faint`, `fill-regular`, `line-well`, `fill-hover`, `fill-primary`, `fill-scrim`, `fill-switch-on`, `fill-switch-off`, `danger`, `fg`, `fg-muted`, `fg-subtle`, `line-focus`, `radius-panel`, `radius-row`, `radius-capsule`, `text-body`, `text-label`, `font-mono`.

## Outside this page

- `ComputerPlaceNotice.tsx` says once in the main window that this computer lost its place, with `Open Settings`. It stays quiet after a restart, until the computer had its place back and lost it again.
- Signing in on a computer whose place is taken opens this page.

## Accessibility

- Requests are `status`, failures are `alert`, and every button and menu names its device.

## Do not

- Do not replace a computer without a press on `Replace`, and never one that the dialog did not name.
- Do not write a word for a device that is online. Only what is not normal is said.
- Do not ask for confirmation on `Disconnect it`: that path stays one press, and `Restore` undoes it.
- Do not approve by device alone: send the code and expiry that were shown.
- Do not report a revoke that the person cancelled.
