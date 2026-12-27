---
component: apps/web/src/ui/connector-card.tsx#ConnectorCard
---

# ConnectorCard (Web)

A turn of a Bot waits for a service: its sign-in expired, nobody connected it, or it is off for this Bot. Board [BotDecisionCard](../../../../docs/design/BotDecisionCard.dc.html) with `kind` `reconnect`, `connect` and `turnOn`, [design decision 0218](../../../../docs/design/decisions/0218-connectors.md).

## Structure

- The surface, header, title and buttons of [ReviewCard](./review-card.spec.md). The header has the mark and the name of the service.
- One button that does it, and `Not now` as plain text at the end.
- A sign-in in the browser waits in the card. A code, a token or an address needs the dialog of [Connectors](../features/connectors/dialog/connector-dialog.tsx), which opens over it.

## Variants

None. `reconnect`, `connect` and `turnOn` differ in their words and their button.

## States

- `open`: the button of the step. `problem` says why the last try changed nothing.
- `waiting`: what has to happen elsewhere. `Cancel` ends only the sign-in. Once the service works, the card says so until the computer settles it.
- `settled`: one line that opens the card again without its buttons. The computer settles the card, so no answer of this device stands in it but `Not now`.

## Accessibility

- The card is named by its title.
- What it waits for, and why a try failed, are announced (`role="status"`).
- No key presses its buttons: they open another program, or widen what a Bot may do.

## Props mapping

| Board   | Code                    | Notes                                                                                            |
| ------- | ----------------------- | ------------------------------------------------------------------------------------------------ |
| `kind`  | `title`, `text`, `mark` | From `payload.ask`; the words are in `@sigo/bots/contract` (`connectorCardText`)                 |
| `state` | `state`                 | `signingIn` is `waiting`; `notSignedIn` is `open` with a `problem`; the last three are `settled` |

## Tokens

- `surface-popover`: the card
- `fill-primary`, `fg-on-primary`: the button of the step
- `fill-regular`: `Open … again`
- `danger`: why a try failed
- `fg`, `fg-muted`, `fg-subtle`: text

## Do not

- Do not settle the card on the device. The computer knows whether the service works.
- Do not give it `⌘⏎`.
