---
board: LimitNotice
---

# LimitNotice (Pending Implementation)

The inline notice that appears where a plan limit blocks an action: creating a Space, joining another Space as a Member, creating a Bot, Routine, MCP server or Task, uploading, or opening older version history. Sigo charges people, never Spaces: a Space has no member limit and guests are free on every plan. Board [LimitNotice](../../design/LimitNotice.dc.html), [ADR-0046](../../adr/0046-feature-plans-own-models-and-one-billing-channel.md), [ADR-0052](../../adr/0052-space-membership-invitations-and-join-quota.md). Move next to the component and add `component:` once implemented.

## Structure

- Root: one row with `role="status"`, `fill-regular` background, `radius-card`, and a 0.5px `line-hair` inset ring. A gauge icon in `status-attention` sits on the left; the informational `guests` note uses a neutral info icon in `fg-muted` instead. Next to it are a title (what is full, with counts such as `You own 1 of 1 Spaces`) and one line of body copy.
- Actions on the right depend on who is looking:
  - A limit on the viewer's own account (owning, joining, Bots, storage) or a Space they own gets a quiet `Compare plans` text link (`fg-muted`) and an `Upgrade to Pro|Max` accent capsule. Both open Compare plans.
  - A member of someone else's Space gets only an `Ask <Owner>` secondary capsule.
  - An informational note (`guests`) has no action.

## Variants

- `spaces`, `bots`, `storage`, `history`: Free limits; the CTA is `Upgrade to Pro`. Free owns 1 Space.
- `join`: Free joins at most 1 other Space as a Member, whatever the Owner's plan. The CTA is `Upgrade to Pro`; the body points to joining as a Guest, which is always free. It never mentions the Owner's plan.
- `needsMax`: a Pro limit; the CTA is `Upgrade to Max`. Routines and custom MCP servers use the same copy pattern.
- `guests`: an informational note that guests can view, comment, and review but can't edit, and are free on every plan. No upgrade.
- `tasksMember`: the active Task limit, seen by a member of someone else's Space.

## States

- `kind`: all / spaces / join / bots / needsMax / guests / storage / history / tasksMember

`all` is a board-only gallery that shows every variant with captions.

## Props mapping

| Board  | Code | Notes                                                                                                       |
| ------ | ---- | ----------------------------------------------------------------------------------------------------------- |
| `kind` | —    | Pending: limit key plus viewer role (Owner or member), from the server; `join` maps to `JOIN_LIMIT_REACHED` |

## Tokens

- `fill-regular`: notice surface
- `line-hair`: inset ring
- `status-attention`: gauge icon
- `fg-muted`: body copy, `Compare plans` link
- `accent` / `fg-on-accent`: Upgrade capsule
- `fill-strong`: `Ask <Owner>` capsule

## Accessibility

- The row is `role="status"` so the reason is announced when the blocked action is tried.
- Upgrade and Compare plans are links to the Compare plans sheet, while `Ask <Owner>` is a button.

## Do not

- Do not show the Owner's plan or tier to members, not even in the copy.
- Do not offer Upgrade for model problems. Those use [ModelNeededCard](./ModelNeededCard.spec.md).
- Do not show a usage percentage or meter here. The Plan page shows meters at 80% and above.
