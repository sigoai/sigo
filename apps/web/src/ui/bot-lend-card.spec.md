---
board: BotLendCard
component: apps/web/src/ui/bot-lend-card.tsx#LendTaskCard
---

# BotLendCard

What a Bot shows in its conversation about terminals it looks after: the ones it proposes, then the Task it drafted. Board [BotLendCard](../../../../docs/design/BotLendCard.dc.html), rules [answering](../../../../docs/design/rules/answering.md), design decisions [0209](../../../../docs/design/decisions/0209-lent-terminals-stay-with-agents.md) and [0220](../../../../docs/design/decisions/0220-a-calm-bot-chat-and-two-pages.md).

## Structure

- Proposal: the top of the card at the bottom of the conversation, after what asks for an answer. The question, the sentence of ADR-0104, then one row for each terminal with its agent, Space and state; a press on the row lends it. Under them why another one is missing, and `None of these`. With nothing to lend: `New terminal…` and `Not now`.
- Settled: one line in the conversation (`LentLine`).
- Task: the surface and sizes of [BotDecisionCard](../../../../docs/design-system/components/BotDecisionCard.spec.md), at most 680px.
- Task: its title, what to do, `Done when` with one line for each thing to check, and when the agent gets it. Then `Edit`, `Take back` and `Open terminal`.
- A Task that the Bot handed out, from Bot home or from its card over a page: the same words and fields, with who works on it in the first line. `Tell <Bot> what to do...` when nobody does, then `Edit`, `Cancel Task...` and, when the conversation shows a card of it, `Show in chat`. Web shows it over the page, a phone in the place of the list.
- `Edit` opens fields in the card with `Save` and `Cancel`.

## Variants

`platform` changes type sizes, corner radius, target height and the direction of the buttons.

## States

- `platform`: desk / ios / android
- `state`: candidates / candidateGone / candidatesNone / candidatesOffline / lent / lentElsewhere / reading / draft / draftWaits / given / edit / editConflict / takenBack / lost / taskOffline / handed / asks / nobody / handedOffline
- `bare`: true / false

## Props mapping

| Board      | Code                                                                                           | Notes                                                                                                                                                                    |
| ---------- | ---------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `platform` | Web `LendProposalCard` and `LendTaskCard` (Desktop shows the same page), Mobile the same names | Separate Web, Desktop and Mobile components                                                                                                                              |
| `state`    | `proposalView()`, `lendTaskView()` and `taskDetailsView()` of `@sigo/bots/contract`            | From the proposal, the Attempt and the Task. `draftWaits` is a draft that cannot be typed because the person has text in the field; `editConflict` is `version_conflict` |
| `bare`     | `LendProposalCard`                                                                             | It has no other form: the proposal stands only in the card at the bottom of the conversation (decision 0220)                                                             |

## Tokens

- `surface-float`, `surface-card`: the card on the desk and on the phone
- `elevation-composer`: the card on the desk
- `fill-regular`, `fill-strong`: the buttons
- `fill-primary`, `fg-on-primary`: `Save`
- `fill-faint`, `line`, `line-well`: the fields; `Computer offline` is a block, as on the Review card
- `danger`: not lent, not saved
- `fg`, `fg-muted`, `fg-subtle`, `fg-disabled`: text

## Accessibility

- The `section` is named by its question or its Task. Each `Lend` is named with its terminal.
- What changes by itself is a status and moves no focus.
- Each field has a label; each line to check has its own remove button.

## Do not

- Do not count a proposal or a draft as `Needs you`.
- Do not give one terminal a filled button, or a number key.
- Do not empty the fields when saving fails.
