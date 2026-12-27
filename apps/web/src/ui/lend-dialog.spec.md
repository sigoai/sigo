---
board: LendDialog
component: apps/web/src/ui/lend-dialog.tsx#LendDialog
---

# LendDialog

The one step between `Lend to a Bot…` and the loan, and the place that says why a terminal cannot be lent. Board [LendDialog](../../../../docs/design/LendDialog.dc.html), rules [dialogs](../../../../docs/design/rules/dialogs.md) and [phone](../../../../docs/design/rules/phone.md), design decision [0209](../../../../docs/design/decisions/0209-lent-terminals-stay-with-agents.md).

## Structure

- Desktop and Web: a dialog of 400px, padding 24, `radius-panel`. Phone: a sheet with a grabber, the title and one close button.
- Title with the name of the terminal, then the sentence of ADR-0104 with the name of the Bot.
- With several Bots on that computer: one row for each, the last one used chosen.
- What guardrails cannot see, or that the Bot cannot answer now, in the color of the text.
- `Cancel` and one filled button. The phone has only the filled button, full width.

## Variants

`platform` changes the frame, type sizes, target height and the place of the buttons.

## States

- `platform`: desk / ios / android
- `state`: confirm / severalBots / neverAsks / mayNotAsk / botNotReady / lending / notConfirmed / refused / offline / noConversation / conversationUnknown / agentTooNew / noBotHere / remoteMachine / alreadyLent

`confirm` to `offline` can be lent, now or later. From `noConversation` on the terminal cannot be lent, and the button is the next step.

## Props mapping

| Board      | Code                                                           | Notes                                                                                                                                                 |
| ---------- | -------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| `platform` | Web `LendDialog`, Desktop `LendDialogHost`, Mobile `LendSheet` | Separate Web, Desktop and Mobile components                                                                                                           |
| `state`    | `lendDialogView()` of `@sigo/commands/lending`                 | From what the computer says about the terminal: whether it can be lent, and how the agent handles permission. Unknown is `mayNotAsk`, never `confirm` |

## Tokens

- `surface-float`, `elevation-modal`, `line`: the dialog
- `surface-modal`: the sheet
- `fill-primary`, `fg-on-primary`: the filled button
- `fill-regular`, `fill-strong`, `fg-disabled`: a button that is off, `Take back`, the close button
- `fill-selected`, `fill-faint`: the Bot rows
- `danger`: no confirmation, `Computer offline`
- `fg`, `fg-muted`: text

## Accessibility

- A modal dialog named by its title. The focus starts on the filled button, and `Esc` cancels.
- The Bots are a radio group. The note is read with the dialog.

## Do not

- Do not lend before this was shown, or remember that it was shown.
- Do not show the note in red or block `Lend` with it.
- Do not promise a sandbox, or say that guardrails cover what the agent does.
