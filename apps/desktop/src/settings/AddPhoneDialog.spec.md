---
board: DeskAddPhone
component: apps/desktop/src/settings/AddPhoneDialog.tsx#AddPhoneDialog
ticket: SIGO-1119
---

# AddPhoneDialog (Native Desktop)

Native phone-pairing flow aligned with `DeskAddPhone.dc.html` (`DP-039`, `Decision 0161`).

## Structure

- Header row with `Add phone` title and close button (standalone modal) or `Account and devices` back button (inline Settings expansion).
- Two-column body: `212px` left column with `212x212` QR code container (or connected confirmation box) and expiry countdown; flexible right column with numbered steps and an account summary card. The modal body switches to one column in compact windows and scrolls when it exceeds the available height.
- The close button stays above the scroll body and status or actions stay below it. A footer row is separated by `border-t border-line-hair` with manual sign-in fallback hint.

## Variants

- Standalone modal (`AddPhoneDialog`): `640px` maximum width, centered in the owning workbench window by the shared `Dialog` over `fill-scrim`.
- Inline right-column expansion (`AddPhoneContent` with `inline=true`): rendered inside `Settings > Account and devices` without stacking a second modal.

## States

- `state`: waiting / connected

`waiting` renders the high-contrast 21x21 QR matrix on white background, countdown, single-use note, and waiting indicator (with internal loading/error retry handling); `connected` renders the green confirmation icon, connected device name, and `Add another` / `Done` actions.

## Props mapping

| Board prop | Component prop              | Notes                                       |
| ---------- | --------------------------- | ------------------------------------------- |
| `state`    | `initialPhase` / live phase | Maps `waiting` and `connected` board states |

## Tokens

- `surface-card`, `fill-scrim`, `fill-regular`, `fill-strong`, `accent`, `fg`, `fg-muted`, `fg-subtle`, `status-done`, `status-attention`, `line-hair`, `radius-panel`, `radius-card`, `radius-capsule`, `text-title`, `text-body-lg`, `text-body`, `text-label`, `text-caption`.

## Accessibility

- Standalone `Dialog` has `accessibilityLabel="Add phone"`. NSH scopes focus and input to the modal, handles Escape, and restores prior focus after dismissal. Escape and the close button close the same controlled dialog.
- QR matrix has `role="image"` and `accessibilityLabel="QR code for adding a phone"`.
- Close, Back, Retry, Add another, and Done controls all carry explicit `accessibilityLabel`s.

## Do not

- Do not invert the QR matrix to dark-on-dark in dark mode; phone cameras require dark modules on white.
- Do not open `AddPhoneDialog` as a stacked modal on top of the Settings window; always expand `AddPhoneContent` inline inside Settings.
