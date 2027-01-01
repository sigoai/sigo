---
board: DeskDeviceRequest
component: apps/desktop/src/account/DeviceRequestDialog.tsx#DeviceRequestDialog
---

# DeviceRequestDialog (Native Desktop)

A device that waits for approval, in the middle of the main window (`DeskDeviceRequest.dc.html`, Decision 0268).

## Structure

- Two pictures of the device and this computer, a heading, one sentence, the code to compare, three steps (`ConnectSteps`), then `Deny` and `Approve`.
- After `Approve` the same dialog says that the device is connected, with `Done`.
- `notifications/device-notices.ts` says the same in a notification of macOS while no window of Sigo is in front.

## Variants

- None.

## States

- `state`: waiting / connecting / connected
- `platform`: desktop / web
- `computer`: mac / server

Only `platform=desktop` is this component. In a browser the dialog names the computer that is asked (decision 0272).

A device that was put aside stays away, also with a new code, until it stops asking for a minute. It then waits in Settings, under Devices. The dialog waits while Add phone is open, because that page shows the request, and while another dialog is open.

## Props mapping

| Board prop | Component prop  | Notes                                    |
| ---------- | --------------- | ---------------------------------------- |
| `state`    | component state | From `requests` and the answer           |
| `platform` | Not used        | Always `desktop`                         |
| `computer` | Not used        | Desktop asks for the computer it runs on |
| -          | `requests`      | `deviceRequests()` of `device-approvals` |
| -          | `held`          | Something else has the window            |
| -          | `source`        | Approve and deny; the tests replace it   |

## Tokens

- `surface-modal`, `fill-strong`, `fill-primary`, `fg-on-primary`, `fg`, `fg-muted`, `danger`, `status-done`, `font-mono`.

## Accessibility

- The first focus is the text, so it is read. No button has the focus.

## Do not

- Do not answer from the keyboard by itself: a terminal may have it when the dialog opens (rule D13). A click in the first 0.6 seconds is not taken either.
- Do not approve by device alone: send the code and expiry that were shown.
