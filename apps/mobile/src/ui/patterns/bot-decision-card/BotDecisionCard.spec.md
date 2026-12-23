---
board: BotDecisionCard
component: apps/mobile/src/ui/patterns/bot-decision-card/BotDecisionCard.tsx#BotDecisionCard
---

# BotDecisionCard (iOS)

Mobile-enlarged Decision card for Bot conversations, full-screen Decision inspection (`IOSBotChat page=card`), and the mobile Queue (`IOSQueue`). Board [BotDecisionCard](../../../../../../docs/design/BotDecisionCard.dc.html) (`platform=ios`); desktop uses Web [BotDecisionCard](../../../../../web/src/ui/bot-decision-card.spec.md). Design decisions [0050](../../../../../../docs/design/decisions/0050-bot-chat-and-cards.md), [0053](../../../../../../docs/design/decisions/0053-mobile-bots.md), and [0057](../../../../../../docs/design/decisions/0057-mobile-inbox-cards-match-desktop.md).

## Structure

- Root: rounded grouped card (`rounded-card`), `surface-card` fill with `status-attention-dim` + `status-attention-ring` accent when pending on attention-bearing variants (`question`, `guardrail`, `delivery`) and `danger` accent on `error`.
- Header: `Tag` showing the canonical kind (`Question`, `Guardrail`, `Delivery`, `Error`, `Setting`), optional `#N` task badge, and relative timestamp.
- Body: variant-specific structured details (`question`, `guardrail`, `delivery`, `error`, `setting`).
- Settled states (`resolved`, `resolvedElsewhere`, `stale`): collapses into a single summary line without active action controls.

## Variants

- `question`: prompt text, 44pt full-width option buttons (`fill-key`), and inline free-text reply fallback.
- `guardrail`: rule explanation, `"Pending action"` monospace command block (`surface-card-dim`), `"Open terminal"` link, and `Approve` / `Deny` buttons.
- `delivery`: bulleted summary, acceptance criteria checklist, verification checks, media gallery thumbnails, Live Preview banner (`ready`, `asleep`, `unavailable`), file diff links, and `Request changes` / `Accept` / `Merge PR` actions.
- `error` (`failed`): failure summary, diagnostic snippet, `"Open terminal"`, and `Retry` / `Cancel` actions.
- `setting`: configuration prompt and primary/secondary confirmation buttons.

## States

- `platform`: desk / ios
- `kind`: question / guardrail / delivery / failed / setting
- `state`: open / resolved / resolvedElsewhere / stale
- `preview`: ready / unavailable / asleep
- `viewer`: owner / reviewer / teammate
- `cause`: task / model / interrupted (only on `failed` cards; decision 0122)
- `focused`: true / false (always false on `ios`)

## Props mapping

| Board      | Code              | Notes                                                                                                                                                                                                                                                                                                                 |
| ---------- | ----------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `platform` | —                 | Separate Web and Mobile components; this component is always `ios`                                                                                                                                                                                                                                                    |
| `kind`     | `card.kind`       | `question`, `guardrail`, `delivery`, `error`, `setting`                                                                                                                                                                                                                                                               |
| `state`    | `card.status`     | `pending` -> `open`; `answered` -> `resolved` / `resolvedElsewhere`; `expired` / `superseded` -> `stale`                                                                                                                                                                                                              |
| `preview`  | `proof.preview`   | `ready`, `unavailable`, `asleep` on `delivery` cards                                                                                                                                                                                                                                                                  |
| `viewer`   | —                 | Not yet implemented (SIGO-391, decision 0067): `owner` shows Open terminal and the live preview; `reviewer` and `teammate` get a private-preview row; only `owner` and `reviewer` see `Request changes…` / `Accept`                                                                                                   |
| `cause`    | `payload.cause`   | `error` cards (decision 0122): absent or `task` is the failed task card; `model` (label `Error`) shows the cause, the agent's last output, and `Open model settings` / `Retry`; `interrupted` quotes the unanswered message with `Dismiss` / `Retry`; Retry answers `retry`, the Host daemon resends the same message |
| `focused`  | —                 | Desktop and Web only (decision 0173): the phone has no `⌘⏎`                                                                                                                                                                                                                                                           |
| `taskId`   | `card.taskNumber` | Task id on delivery and question cards; will carry the Board key (`PAY-41`) once Boards land (ADR-0033)                                                                                                                                                                                                               |
| `item`     | `card`            | Full `BotDecisionCardView` data object (`payload`, `taskNumber`, `answeredBy`, `staleReason`)                                                                                                                                                                                                                         |

## Tokens

- `surface-card`: default card surface
- `surface-card-dim`: command and diff preview wells
- `status-attention`: attention badge and guardrail highlights
- `status-attention-dim`: pending attention card tint
- `status-attention-ring`: pending attention card border
- `danger`: error badge and destructive emphasis
- `fg`: primary title and prompt text
- `fg-muted`: secondary metadata and summaries
- `fg-subtle`: timestamps and keycaps
- `fill-key`: option button surface
- `accent`: primary action buttons and underlined `"Open terminal"` links
- `font-mono`: command snippets and task numbers

## Accessibility

- Option buttons and decision actions meet the 44pt minimum touch target height and expose `accessibilityRole="button"` with disabled/busy states.
- Settled cards announce their single-line resolution summary cleanly without stale interactive buttons.

## Do not

- Never expose the internal term `Run` in any visible heading or label (use `"Pending action"` instead of `"Will run"`).
- Never render swipe-to-approve or auto-submit actions on `guardrail` or `delivery` cards.
- Never hardcode literal hex colors or font sizes outside design tokens.
