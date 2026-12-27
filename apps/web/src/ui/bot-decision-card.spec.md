---
component: apps/web/src/ui/bot-decision-card.tsx#BotDecisionCard
---

# BotDecisionCard

Unified interactive DecisionCard rendered inside Bot conversations. What a Local Task asks has cards of its own: `ReviewCard`, `FailedQuestionCard` and `AgentRequestCard` (decision [0208](../../../../docs/design/decisions/0208-one-review-card-and-the-failed-question.md)). Implements the `BotDecisionCard` design board and Decisions [0024](../../../../docs/design/decisions/0024-pane-needs-attention-ring.md), [0050](../../../../docs/design/decisions/0050-bot-chat-and-cards.md), [0055](../../../../docs/design/decisions/0055-desktop-macos-native-style.md), and [0056](../../../../docs/design/decisions/0056-concentric-radius-scale.md).

## Structure

- Root: `<section data-slot="bot-decision-card" data-kind="..." data-state="...">` capped at `max-w-160` (640px).
- Open / Stale layout:
  - Header: semantic kind icon + label, truncated title, and optional time.
  - Optional stale banner (`bg-fill-faint`, `rounded-inner`) when expired or superseded.
  - Kind-specific body (`Question` quick options 1–3, `Guardrail` trigger rule box + command block, `Error` of a turn with its last output, `Setting` prompt).
  - Footer: left `"Reply"` action for quoted replies + right-aligned variant action capsules.
- Settled layout (`resolved` / `resolvedElsewhere`): single collapsed hairline row (`rounded-card`) with green check circle or device icon, summary copy (`"You approved ..."` or `"Approved on <Device>"`), and relative timestamp. Cards about a task from before Local Tasks (`delivery`, and `error` that is not of a turn) always have this layout: they are history and have no actions.

## Variants

- A question with a proposal shows the proposed Task, its description, checklist and two actions. Start waits for Show full text when a field exceeds 600 characters or 12 lines (decision 0219). Don't start is available immediately.
- The origin adds the full speaker and source beneath the title, including on settled cards. Pressing it opens that conversation.

- `question`: 1–3 quick options as 32px `fill-faint` rows (`radius-row`, `fill-hover` on hover, no outline; decision [0148](../../../../docs/design/decisions/0148-chat-quality-pass-light-composer-and-copy-check.md)) + free-text quoted reply.
- `guardrail`: amber attention outline (`ring-status-attention-ring`), neutral rule box (`bg-fill-faint`; the header and ring carry the alert, decision 0148), one labelled block for each value that the approval uses (`bg-surface-terminal`, `"Pending action"` from an older Host daemon), and `"Decline with note…"`, `"Approve ⌘⏎"` actions.
  A value over 12 lines or 600 characters is cut with a mark; `Approve` and its key wait until `"Show full text"` was pressed, and the footer says so (board state `longText`). A new card version closes the text again.
- `error` of a turn: danger header, what happened, the last output of the model or the interrupted message, and `"Retry"`, `"Open model settings"`, `"Dismiss"` actions (decision 0122).
- `guardrail` caused by text from outside (`approvalCause`, decision 0205): the rule box and the line under the action use fixed plain words, and `"Open Bot settings"` leads to `"Start fresh…"` when the surface passes `onOpenBotSettings`.
- `setting`: inline Bot configuration prompt with secondary `"Later"` and primary confirm buttons.

## States

- `open`: interactive card with active actions.
- `resolved`: collapsed single-line confirmation settled on the current device.
- `resolvedElsewhere`: collapsed single-line confirmation settled on another trusted device (device icon + `"on <Device>"`).
- `stale` (`expired` / `superseded`): muted `bg-surface-card-dim` surface, amber outline dropped, stale notice banner, all buttons disabled.

## Props mapping

| Board   | Code                                 | Notes                                                                                            |
| ------- | ------------------------------------ | ------------------------------------------------------------------------------------------------ |
| `kind`  | `card.kind`                          | `question \| guardrail \| delivery \| error \| setting`                                          |
| `state` | `card.status` + `currentDeviceLabel` | `pending -> open`, `answered -> resolved \| resolvedElsewhere`, `expired \| superseded -> stale` |

## Tokens

- `surface-card`: default card background surface
- `surface-card-dim`: stale/expired muted card surface and recessed inner wells
- `fill-regular` / `fill-strong`: secondary action capsule fill / hover, no outline or shadow (decision 0148)
- `surface-terminal`: command preview well inside Guardrail cards
- `line-hair`: hairline border and divider color
- `status-attention-ring`: amber outline on open Guardrail cards
- `fill-faint`: stale notice banner background
- `fg`: primary card text
- `fg-muted`: secondary metadata and body labels
- `fg-subtle`: tertiary timestamps
- `fg-disabled`: muted text on stale/expired cards
- `fg-on-primary`: primary action button label
- `fg-terminal`: command code text inside terminal well
- `fg-terminal-dim`: prompt glyph inside terminal well
- `status-attention`: amber icon and Guardrail header accent
- `status-done`: settled confirmation check and passed check indicators
- `danger`: failed header and destructive action accent
- `fill-primary`: primary action capsule fill (decision 0170)
- `accent`: links; text actions (`Show full text`, `Open Bot settings`) are underlined at rest (decision 0176)
- `radius-card`: outer card radius
- `radius-inner`: nested rule/command/stale banner radius
- `radius-capsule`: action pill and chip radius

## Accessibility

- Explicit `type="button"` on every action, `role="group"` on quick options, `aria-keyshortcuts="Meta+Enter"` on `Approve`.
- Guardrail approval explicitly requires click or `Cmd+Enter` (`Ctrl+Enter` on non-Mac); bare `Enter` is blocked on the Guardrail approve path.

## Do not

- Do not expose the internal word `"Run"` as a user-facing noun.
- Do not approve Guardrail cards on bare `Enter`.
- Do not hardcode colors, shadows, or pixel radii outside design tokens.
