---
board: BotDecisionCard
component: apps/mobile/src/ui/patterns/bot-decision-card/BotDecisionCard.tsx#BotDecisionCard
---

# BotDecisionCard (iOS)

Mobile-enlarged Decision card for Bot conversations. What a Local Task asks has cards of its own ([ReviewCard](../review-card/ReviewCard.spec.md), [AgentRequestCard](../review-card/AgentRequestCard.spec.md)). Board [BotDecisionCard](../../../../../../docs/design/BotDecisionCard.dc.html) (`platform=ios`); Android is the same card (`platform=android`) with Roboto, radius 24, a 22 / 28 title in weight 500 and 48dp buttons; desktop uses Web [BotDecisionCard](../../../../../web/src/ui/bot-decision-card.spec.md). Design decisions [0050](../../../../../../docs/design/decisions/0050-bot-chat-and-cards.md), [0053](../../../../../../docs/design/decisions/0053-mobile-bots.md), and [0057](../../../../../../docs/design/decisions/0057-mobile-inbox-cards-match-desktop.md).

## Structure

- Root: rounded grouped card (`rounded-card`), `surface-card` fill with `status-attention-dim` + `status-attention-ring` accent when pending on attention-bearing variants (`question`, `guardrail`) and `danger` accent on `error`.
- Header: `Tag` showing the canonical kind (`Question`, `Guardrail`, `Failed`, `Setting`) and relative timestamp.
- `Guardrail` caused by text from outside (`approvalCause`, decision 0205): fixed plain words for the rule and the reason, and `Open Bot settings` when the surface passes `onOpenBotSettings`.
- Body: variant-specific structured details (`question`, `guardrail`, `error`, `setting`).
- Settled states (`resolved`, `resolvedElsewhere`): collapses into a single summary line without active action controls. Cards about a task from before Local Tasks (`delivery`, and `error` that is not of a turn) always are such a line: they are history.

## Variants

- A question with a proposal shows the proposed Task, its description, checklist and two actions. Start waits for Show full text when a field exceeds 600 characters or 12 lines (decision 0219). Don't start is available immediately.
- The origin adds the full speaker and source beneath the title, including on settled cards. Pressing it opens that conversation.

- `question`: prompt text, 44pt full-width option buttons (`fill-key`), and inline free-text reply fallback.
- `guardrail`: rule explanation, one labelled monospace block for each value that the approval uses (`"Pending action"` from an older Host daemon). A value over 12 lines or 600 characters is cut with a mark, and `Approve` waits until `"Show full text"` was pressed. Blocks use `surface-terminal`, with `Approve` and `Decline with note…` buttons.
- `error` of a turn: what happened, the last output of the model or the interrupted message, and `Retry` / `Open model settings` / `Dismiss` (decision 0122).
- `setting`: configuration prompt and primary/secondary confirmation buttons.
- `reconnect`, `connect`, `turnOn` (decision 0218): a connector the Bot needs, `connector` in code. While it waits it is `ConnectorCard` in `apps/mobile/src/bots/connectors`, because signing in needs the computer; once it is settled it is a line of this component. The head has the mark and name of the service instead of a kind. `Reconnect` opens the sign-in in the browser window of the system, or the code of GitHub in the Connectors sheet; `Turn on` needs none. `Not now` lets the Bot go on without the service. A phone has no `Connect`: the card says where to add a new service. A service whose sign-in on the computer expired has `Reconnect` there too.

## States

- `platform`: desk / ios / android
- `kind`: question / guardrail / setting / reconnect / connect / turnOn / agentQuestion / agentSeveral / agentPermission / agentGuardrail / agentTerminal / agentAnswers / proposal
- `state`: open / longOptions / longText / outsideText / note / confirm / notSent / signingIn / notSignedIn / offline / resolved / resolvedElsewhere / declined / stale
- `cause`: none / worktree / gaveUp / lost / model / interrupted
- `asked`: true / false
- `focused`: true / false

A `proposal` is a Task that the Bot proposes because someone asked for it in an **Outside conversation**; `declined` is its `Don't start`. `asked` puts `Asked by Mei in #eng (Telegram)` under the title of any other card, and a proposal always has it ([decision 0219](../../../../../../docs/design/decisions/0219-outside-conversations-are-read-in-bot-home.md)). No code yet (SIGO-1340, SIGO-1341).

`signingIn` and `notSignedIn` exist only for `reconnect` and `connect`: the sign-in is open in the browser, or it ended without one.

The board is ahead of this component ([decision 0208](../../../../../../docs/design/decisions/0208-one-review-card-and-the-failed-question.md)): the code still has the kind `error` for a turn that failed, and no `worktree`, `gaveUp`, `lost`, `confirm` or `offline`. Those are the cards of a Local Task.

## Props mapping

| Board      | Code              | Notes                                                                                                                                                                                                                                   |
| ---------- | ----------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `platform` | —                 | `ios` or `android`, by the device; the desk card is a component of its own                                                                                                                                                              |
| `kind`     | `card.kind`       | A question with a `cause` is `error` in code; `reconnect`, `connect` and `turnOn` are `payload.ask` of `connector`                                                                                                                      |
| `state`    | `card.status`     | `pending` is `open`; `answered` is `resolved` or `resolvedElsewhere`; `expired` and `superseded` are `stale`; `longText` is a guardrail for which `reviewApproval` is not `ready`; `longOptions`, `note` and `notSent` have no code yet |
| `cause`    | `payload.cause`   | `model` gave no answer, `interrupted` was cut off (decision 0122). The others are failures of a Task, which `FailedQuestionCard` shows. Nothing is sent again by itself                                                                 |
| `asked`    | Pending           | Who asked and where; other people's text, shown as it is                                                                                                                                                                                |
| `focused`  | —                 | Desktop and Web only (decision 0173): the card with the keyboard focus shows its keys                                                                                                                                                   |
| `place`    | -                 | Pending: the header away from the chat                                                                                                                                                                                                  |
| `item`     | `card`            | `setting` cards: `repo` or `connect`                                                                                                                                                                                                    |
| `when`     | `card.answeredAt` | How long ago it was settled                                                                                                                                                                                                             |

## Tokens

- `surface-card`: default card surface
- `surface-card-dim`: the reply box
- `status-attention`: attention badge and guardrail highlights
- `status-attention-dim`: pending attention card tint
- `status-attention-ring`: pending attention card border
- `danger`: error badge and destructive emphasis
- `fg`: primary title and prompt text
- `fg-muted`: secondary metadata and summaries
- `fg-subtle`: timestamps and keycaps
- `fill-key`: option button surface
- `accent`: underlined links
- `font-mono`: command snippets and option keys

## Accessibility

- Option buttons and decision actions meet the 44pt minimum touch target height and expose `accessibilityRole="button"` with disabled/busy states.
- Settled cards announce their single-line resolution summary cleanly without stale interactive buttons.

## Do not

- Never expose the internal term `Run` in any visible heading or label (use `"Pending action"` instead of `"Will run"`).
- Never render swipe-to-approve or auto-submit actions on `guardrail` cards.
- Never hardcode literal hex colors or font sizes outside design tokens.
