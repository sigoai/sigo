---
board: RequestCard
component: apps/desktop/src/chat/ChatRequestCard.tsx#ChatRequestCard
---

# ChatRequestCard (Native macOS NSH)

Embedded permission prompt, question picker, terminal fallback, and operation approval card rendered inside `ChatComposer` ([RequestCard.dc.html](../../../../docs/design/RequestCard.dc.html), decisions 0057, 0116, 0117, 0119, 0148, `SIGO-1102`, `SIGO-1108`).

## Structure

- Renders inside the floating `ChatComposer` box above the input row so the composer draws the outer frame.
- `options` / `question`: header (`Waiting for reply`), question (15/22 medium), plain 32px option rows with 20px mono keycaps and optional descriptions, plus `Cancel (Esc)` and `Other reply...`.
- `terminal`: plain hint with `Open terminal` secondary capsule button.
- `settled`: check-circle icon (`status-done`), answered header, muted question, and chosen label.
- `approval` / `approval-expired` / `approval-unavailable`: inner `surface-card` frame with `Agent` / `From` / `Target` metadata and `Decline` / `Approve` capsule buttons routed to `SigoChat.decideOperationApproval` (`InboxService/DecideOperationApproval`).

## Variants

- `desk`: embedded inside `ChatComposer` without an extra outer card frame (except `approval` states).
- `ios`, `android`: handled by `apps/mobile`, not rendered by this desktop component.

## States

- `platform`: desk / ios / android
- `requestMode`: options / longOptions / question / terminal / notSent / approval / approval-expired / approval-unavailable
- `settled`: true / false

## Props mapping

| Board         | Code                                               | Notes                                                    |
| ------------- | -------------------------------------------------- | -------------------------------------------------------- |
| `platform`    | Native macOS NSH target                            | Always `desk` in `apps/desktop`                          |
| `requestMode` | `PermissionPromptVm` / `OperationApprovalVm.state` | Switches between options, terminal, and approval layouts |
| `settled`     | `PermissionPromptVm.settled` / approval `state`    | Switches to neutral answered/approved summary            |
| `waited`      | `PermissionPromptVm.waitedLabel` / `header`        | Wait duration and optional question header               |
| `question`    | `PermissionPromptVm.question` / `approval.action`  | Primary prompt headline                                  |
| `textScale`   | Omitted on desktop                                 | iOS only: the largest text size                          |
| `options`     | `PermissionPromptVm.options`                       | Rendered as 32px rows with mono keycaps                  |
| `onTerminal`  | `ChatRequestCardProps.onOpenTerminal`              | Switches same pane back to Terminal view                 |

## Tokens

- `surface-card`, `line-hair`, `fg`, `fg-muted`, `fg-subtle`, `status-done`, `danger`
- `fill-faint`, `fill-hover`, `fill-selected`, `fill-regular`, `fill-primary`, `fg-on-primary`
- `radius-row`, `radius-inner`, `radius-capsule`

## Accessibility

- Option buttons carry `role="button"` and `accessibilityLabel="Pick <key>: <label>"`.
- Approval `Approve` / `Decline` buttons and `Open terminal` carry explicit `accessibilityLabel` values and `disabled` state while in flight.

## Do not

- Do not render a second outer floating card frame around desktop `options`/`terminal`/`settled` requests when embedded inside `ChatComposer`.
