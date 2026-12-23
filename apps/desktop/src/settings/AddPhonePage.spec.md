---
board: DeskAddPhone
component: apps/desktop/src/settings/AddPhonePage.tsx#AddPhonePage
ticket: SIGO-1128
---

# AddPhonePage (Native Desktop)

Add a phone, one picture and one sentence at a time (`DeskAddPhone.dc.html`, Decisions 0161 and 0167). A page inside Devices; the sidebar's `Add phone` opens it too.

## Structure

- One centered column: a picture when the step has one, a heading, at most one sentence, then the way on.
- The picture is the QR code, the code to compare, or a check mark.
- The page opens on the QR code: opening it is the choice, and the computer checks the account and the link first.
- `add-phone-model.ts` follows `SigoPhonePairing`; `add-phone-copy.ts` has the words for each phase.

## Variants

- None.

## States

- `state`: waiting / approval / connected / problem / denied / offline

Rust checks the account, the link and the Host daemon before `waiting`, which names the account under the code. `problem`, `denied` and `offline` are three of the phases that need something first; each has its own sentence and button.

## Props mapping

| Board prop | Component prop     | Notes                                                   |
| ---------- | ------------------ | ------------------------------------------------------- |
| `state`    | `pairing.snapshot` | `waiting`, `pending` and `added`; the rest are problems |

## Tokens

- `surface-pane`, `fill-primary`, `fg-on-primary`, `fill-hover`, `fg`, `fg-muted`, `fg-subtle`, `danger`, `status-done`, `line-hair`, `radius-card`, `radius-capsule`, `text-body`, `text-label`, `font-mono`.

## Accessibility

- The QR code has `role="image"` and a label. The heading is a `status`, so each step is read when it changes.

## Do not

- Do not invert the QR code in dark mode: phone cameras need dark modules on white.
- Do not show a code past its time, and do not replace an expired one by itself (Decision 0161).
- Do not say that a phone is connected before Access confirms it.
