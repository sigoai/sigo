---
board: PlanBanner
---

# PlanBanner (Pending Implementation)

The account-level or Space-level banner at the top of the main area, shown only when a plan state needs action or warns of a change. Board [PlanBanner](../../design/PlanBanner.dc.html), [ADR-0046](../../adr/0046-feature-plans-own-models-and-one-billing-channel.md). Move next to the component and add `component:` once implemented.

## Structure

- A 40-high row: `role="status"`, `fill-regular`, `radius-card`, 0.5px `line-hair` ring.
- An 8px tone dot: `status-attention` for a failed payment, `fg-subtle` otherwise.
- A bold title followed by muted body copy.
- One action, an optional second action, and a dismiss button, only on variants that can be dismissed.

## Variants

| Variant        | Copy and actions                                                                                                                                   | Dismissible |
| -------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- | ----------- |
| `pastDue`      | Stripe card declined. `Update payment` opens the Customer Portal. Shown through the 7-day grace period.                                            | No          |
| `pastDueApple` | Apple could not renew. `Open App Store`.                                                                                                           | No          |
| `ending`       | The plan was canceled. `Keep Pro`. Shown in the last 7 days.                                                                                       | Yes         |
| `frozenHolder` | Inside a read-only Space, seen by its Owner. `Choose what stays active` and `Upgrade`.                                                             | No          |
| `frozenMember` | Inside a read-only Space, seen by members. `<Space> is read-only. Ask <Owner>, who owns it.` No plan or tier is named.                             | No          |
| `frozenJoin`   | Inside a Space the viewer joined beyond their own join quota (ADR-0052); read-only for that viewer only. `Choose what stays active` and `Upgrade`. | No          |

## States

- `kind`: all / pastDue / pastDueApple / ending / frozenHolder / frozenMember / frozenJoin

## Props mapping

| Board  | Code | Notes                                                                          |
| ------ | ---- | ------------------------------------------------------------------------------ |
| `kind` | —    | Pending: derived from the subscription state, billing channel, and viewer role |

## Tokens

- `fill-regular`: banner surface
- `line-hair`: ring
- `status-attention`: tone dot for a failed payment
- `fg-subtle`: tone dot for other variants
- `fg-muted`: body copy
- `accent` / `fg-on-accent`: primary action
- `fill-strong`: secondary action

## Accessibility

- Use `role="status"`, never `alert`: the banner stays visible and must not be announced again on every render.

## Do not

- Do not show the Owner's plan to members.
- Do not show a banner for normal usage or for approaching a limit. Limits surface where the action is blocked ([LimitNotice](../../../apps/web/src/ui/limit-notice.spec.md)).
