---
board: DeskAddPhone
component: apps/desktop/src/settings/AddPhoneDialog.tsx#AddPhoneDialog
ticket: SIGO-1128
---

# AddPhoneDialog (Native Desktop)

Native phone-pairing flow aligned with `DeskAddPhone.dc.html` (`DP-039`, `Decision 0161`).

## Structure

- Header row with `Add phone` title and close button (standalone modal) or `Account and devices` back button (inline Settings expansion).
- Two-column body: `212px` left column with `212x212` QR code container (or connected confirmation box) and expiry countdown; flexible right column with in-app scanning instructions and an Account, Service, and Computer summary. The modal body switches to one column in compact windows and scrolls when it exceeds the available height.
- The close button stays above the scroll body and status or actions stay below it.

## Variants

- Standalone modal (`AddPhoneDialog`): `640px` maximum width, centered in the owning workbench window by the shared `Dialog` over `fill-scrim`.
- Inline right-column expansion (`AddPhoneContent` with `inline=true`): rendered inside `Settings > Account and devices` without stacking a second modal.

## States

- `state`: waiting / approval / connected

Rust checks prerequisites before showing `Create QR code`. The waiting state renders the encoded QR modules with a four-module quiet zone and a countdown to the earlier credential expiry. Access-confirmed trust unlocks `Phone added`, the phone name when known, and `Add another` and `Done`. Recovery actions are available for sign-in, linking, service availability, and expired codes.

## Props mapping

| Board prop | Component prop     | Notes                                                 |
| ---------- | ------------------ | ----------------------------------------------------- |
| `state`    | `pairing.snapshot` | Maps `waiting`, `approval`, and `added` render states |

## Tokens

- `surface-card`, `fill-scrim`, `fill-regular`, `fill-strong`, `accent`, `fg`, `fg-muted`, `fg-subtle`, `status-done`, `status-attention`, `line-hair`, `radius-panel`, `radius-card`, `radius-capsule`, `text-title`, `text-body-lg`, `text-body`, `text-label`, `text-caption`.

## Accessibility

- Standalone `Dialog` has `accessibilityLabel="Add phone"`. NSH scopes focus and input to the modal, handles Escape, and restores prior focus after dismissal. Escape and the close button close the same controlled dialog.
- QR matrix has `role="image"` and `accessibilityLabel="QR code for adding a phone"`.
- Close and Back have explicit accessible labels. Text buttons use the visible label by default.

## Do not

- Do not invert the QR matrix to dark-on-dark in dark mode; phone cameras require dark modules on white.
- Do not open `AddPhoneDialog` as a stacked modal on top of the Settings window; always expand `AddPhoneContent` inline inside Settings.

## Device approval

Under New-device approval, the QR matrix gives way to the phone name and matching Verification code. The Approve phone action targets the exact request and stays in the persistent action row. The same Access request remains available in Inbox after dismissal. A cancelled, declined, expired, or revoked request shows its own recovery message.
