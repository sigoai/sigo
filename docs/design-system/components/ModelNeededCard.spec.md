---
board: ModelNeededCard
---

# ModelNeededCard (Pending Implementation)

The in-thread card shown when a Bot cannot reach a model. Every case points to `Models`, never to `Upgrade`, because a plan does not add model usage. Board [ModelNeededCard](../../design/ModelNeededCard.dc.html), [ADR-0046](../../adr/0046-feature-plans-own-models-and-one-billing-channel.md). Move next to the component and add `component:` once implemented.

## Structure

- The Bot's last words stay above the card, unchanged.
- Card: `role="status"`, `fill-regular`, `radius-card`, and a 0.5px `line-hair` ring.
  - A sparkle icon, a title that names the Bot and the cause (`Iris paused: …`), and a body that says what is kept.
  - One accent capsule action, with an optional muted alternative line next to it.

## Variants

| Variant                                                                 | Action               | Alternative line                   |
| ----------------------------------------------------------------------- | -------------------- | ---------------------------------- |
| `dailyUsedUp`: the free model is used up for today                      | `Connect your model` | `or wait until 8:00`               |
| `routineNeedsKey`: a Routine was created without the person's own model | `Connect your model` | —                                  |
| `keyRejected`: the provider rejected the person's key                   | `Replace key`        | `or use Sigo's free model for now` |
| `outOfCredit`: the provider account is out of credit                    | `Switch model`       | `or add credit with <Provider>`    |

## States

- `kind`: all / dailyUsedUp / routineNeedsKey / keyRejected / outOfCredit

## Props mapping

| Board  | Code | Notes                                                 |
| ------ | ---- | ----------------------------------------------------- |
| `kind` | —    | Pending: the model-access failure reason from the run |

## Tokens

- `fill-regular`: card surface
- `line-hair`: ring
- `fg-muted`: icon, body, alternative line
- `accent` / `fg-on-accent`: action capsule

## Accessibility

- The card is `role="status"`, so the pause reason is announced once, when the card appears in the thread.
- The action is a button. The alternative line is plain text unless it carries its own action.

## Do not

- Do not show Upgrade, Compare plans, or any price.
- Do not drop the partial answer. The card says the Bot's work so far is kept.
