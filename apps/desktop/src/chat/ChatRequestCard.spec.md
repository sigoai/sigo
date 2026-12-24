---
board: RequestCard
component: apps/desktop/src/chat/ChatRequestCard.tsx#ChatRequestCard
---

# ChatRequestCard (Native macOS NSH)

Embedded permission prompt, question picker, terminal fallback, and operation approval card rendered inside `ChatComposer` ([RequestCard.dc.html](../../../../docs/design/RequestCard.dc.html), decisions 0057, 0116, 0117, 0119, 0148, `SIGO-1102`, `SIGO-1108`).

## Structure

- Renders inside the floating `ChatComposer` box above the input row so the composer draws the outer frame.
- `options` / `question`: header (`Waiting for reply`), question (15/22 medium), plain 32px option rows with 20px mono keycaps and optional descriptions, plus `Cancel (Esc)` and `Other reply...`. At most three answers of at most 28 characters without a description are a row of capsule buttons instead (`isShortRequest`, decision 0169); a command or diff stays above them. Options all look the same and none has the focus: the arrow keys move to one, and only then does `⏎` pick it. Keys are shown only while they work (decision 0174).
- `terminal`: plain hint with `Open in terminal` secondary capsule button.
- `settled`: check-circle icon (`status-done`), answered header, muted question, and chosen label.
- `approval` / `approval-expired` / `approval-unavailable`: inner `surface-card` frame with `Agent` / `From` / `Target` metadata and `Decline` / `Approve` capsule buttons routed to `SigoInbox.decideOperationApproval` (`InboxService/DecideOperationApproval`).

## Variants

- `desk`: embedded inside `ChatComposer` without an extra outer card frame (except `approval` states).
- `ios`: handled by `apps/mobile`, not rendered by this desktop component.

## States

- `platform`: desk / ios / android
- `requestMode`: options / longOptions / question / terminal / notSent / approval / approval-expired / approval-unavailable
- `settled`: true / false

## Props mapping

| Board         | Code                                               | Notes                                                               |
| ------------- | -------------------------------------------------- | ------------------------------------------------------------------- |
| `platform`    | Native macOS NSH target                            | Always `desk` in `apps/desktop`                                     |
| `requestMode` | `PermissionPromptVm` / `OperationApprovalVm.state` | Switches between options, terminal, and approval layouts            |
| `settled`     | `PermissionPromptVm.settled` / approval `state`    | Switches to neutral answered/approved summary                       |
| `waited`      | `PermissionPromptVm.waitedLabel` / `header`        | Wait duration and optional question header                          |
| `question`    | `PermissionPromptVm.question` / `approval.action`  | Primary prompt headline                                             |
| `textScale`   | None                                               | Phones only                                                         |
| `options`     | `PermissionPromptVm.options`                       | 32px rows with mono keycaps, or capsule buttons when they are short |
| `onTerminal`  | `ChatRequestCardProps.onOpenTerminal`              | Switches same pane back to Terminal view                            |

## Tokens

- `surface-card`, `line-hair`, `fg`, `fg-muted`, `fg-subtle`, `status-done`, `danger`
- `fill-faint`, `fill-hover`, `fill-selected`, `fill-regular`, `fill-primary`, `fg-on-primary`
- `radius-row`, `radius-inner`, `radius-capsule`

## Accessibility

- Option buttons carry `role="button"` and `accessibilityLabel="Pick <key>: <label>"`.
- Approval `Approve` / `Decline` buttons and `Open in terminal` carry explicit `accessibilityLabel` values and `disabled` state while in flight.

## Do not

- Do not render a second outer floating card frame around desktop `options`/`terminal`/`settled` requests when embedded inside `ChatComposer`.
