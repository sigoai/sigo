---
board: BotDecisionCard
component: apps/mobile/src/ui/patterns/bot-decision-card/BotDecisionCard.tsx#BotDecisionCard
---

# BotDecisionCard (iOS)

Mobile-enlarged Decision card for Bot conversations, full-screen Decision inspection (`IOSBotChat page=card`), and the mobile Queue (`IOSQueue`). Board [BotDecisionCard](../../../../../../docs/design/BotDecisionCard.dc.html) (`platform=ios`); Android is the same card (`platform=android`) with Roboto, radius 24, a 22 / 28 title in weight 500 and 48dp buttons; desktop uses Web [BotDecisionCard](../../../../../web/src/ui/bot-decision-card.spec.md). Design decisions [0050](../../../../../../docs/design/decisions/0050-bot-chat-and-cards.md), [0053](../../../../../../docs/design/decisions/0053-mobile-bots.md), and [0057](../../../../../../docs/design/decisions/0057-mobile-inbox-cards-match-desktop.md).

## Structure

- Root: rounded grouped card (`rounded-card`), `surface-card` fill with `status-attention-dim` + `status-attention-ring` accent when pending on attention-bearing variants (`question`, `guardrail`, `delivery`) and `danger` accent on `error`.
- Header: `Tag` showing the canonical kind (`Question`, `Guardrail`, `Delivery`, `Error`, `Setting`), optional `#N` task badge, and relative timestamp.
- `Guardrail` caused by text from outside (`approvalCause`, decision 0205): fixed plain words for the rule and the reason, and `Open Bot settings` when the surface passes `onOpenBotSettings`.
- Body: variant-specific structured details (`question`, `guardrail`, `delivery`, `error`, `setting`).
- Settled states (`resolved`, `resolvedElsewhere`, `stale`): collapses into a single summary line without active action controls.

## Variants

- `question`: prompt text, 44pt full-width option buttons (`fill-key`), and inline free-text reply fallback.
- `guardrail`: rule explanation, one labelled monospace block for each value that the approval uses (`"Pending action"` from an older Host daemon). A value over 12 lines or 600 characters is cut with a mark, and `Approve` waits until `"Show full text"` was pressed. Blocks use `surface-terminal`, `"Open terminal"` link, and `Approve` / `Deny` buttons.
- `delivery`: bulleted summary, acceptance criteria checklist, verification checks, media gallery thumbnails, Live Preview banner (`ready`, `asleep`, `unavailable`), file diff links, and `Request changes` / `Accept` / `Merge PR` actions.
- `error` (`failed`): failure summary, diagnostic snippet, `"Open terminal"`, and `Retry` / `Cancel` actions.
- `setting`: configuration prompt and primary/secondary confirmation buttons.
- `reconnect`, `connect`, `turnOn` (decision 0208, no code yet): a connector the Bot needs. The head has the mark and name of the service instead of a kind. `Reconnect` and `Connect` open the sign-in in the browser; `Turn on` needs none. `Not now` lets the Bot go on without the service. A phone has no `Connect`: the card says where to add a new service.

## States

- `platform`: desk / ios / android
- `kind`: question / guardrail / delivery / failed / setting / reconnect / connect / turnOn
- `state`: open / longOptions / longText / outsideText / note / notSent / signingIn / notSignedIn / resolved / resolvedElsewhere / stale
- `preview`: ready / unavailable
- `cause`: task / model / interrupted
- `focused`: true / false

`signingIn` and `notSignedIn` exist only for `reconnect` and `connect`: the sign-in is open in the browser, or it ended without one.

## Props mapping

| Board      | Code                        | Notes                                                                                                                                                                                                                                   |
| ---------- | --------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `platform` | —                           | `ios` or `android`, by the device; the desk card is a component of its own                                                                                                                                                              |
| `kind`     | `card.kind`                 | `failed` is `error` in code                                                                                                                                                                                                             |
| `state`    | `card.status`               | `pending` is `open`; `answered` is `resolved` or `resolvedElsewhere`; `expired` and `superseded` are `stale`; `longText` is a guardrail for which `reviewApproval` is not `ready`; `longOptions`, `note` and `notSent` have no code yet |
| `preview`  | `card.payload.previewState` | `unavailable` when there is nothing to open; a sleeping Cloud computer wakes when `Open preview` is pressed                                                                                                                             |
| `cause`    | `payload.cause`             | Only on `failed` (decision 0122): `task` gave up, `model` gave no answer, `interrupted` was cut off. Nothing is sent again by itself                                                                                                    |
| `focused`  | —                           | Desktop and Web only (decision 0173): the card with the keyboard focus shows its keys                                                                                                                                                   |
| `item`     | `card`                      | `setting` cards: `repo` or `connect`                                                                                                                                                                                                    |
| `when`     | `card.answeredAt`           | How long ago it was settled                                                                                                                                                                                                             |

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
