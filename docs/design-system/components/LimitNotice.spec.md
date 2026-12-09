---
board: LimitNotice
---

# LimitNotice (Pending Implementation)

The inline notice that appears where a plan limit blocks an action: inviting people, creating a Space, Bot, Routine, MCP server or Task, inviting a guest, uploading, or opening older version history. Board [LimitNotice](../../design/LimitNotice.dc.html), [ADR-0046](../../adr/0046-feature-plans-own-models-and-one-billing-channel.md). Move next to the component and add `component:` once implemented.

## Structure

- Root: one row with `role="status"`, `fill-regular` background, `radius-card`, and a 0.5px `line-hair` inset ring. A gauge icon in `status-attention` sits on the left. Next to it are a title (what is full, with counts such as `Payments has 3 of 3 members`) and one line of body copy.
- Actions on the right depend on who is looking:
  - The account or Space Owner gets a quiet `Compare plans` text link (`fg-muted`) and an `Upgrade to Pro|Max` accent capsule. Both open Compare plans.
  - A member of someone else's Space gets only an `Ask <Owner>` secondary capsule.

## Variants

- `members`, `spaces`, `bots`, `storage`, `history`: Free limits; the CTA is `Upgrade to Pro`.
- `needsMax`: a Pro limit; the CTA is `Upgrade to Max`. Routines and custom MCP servers use the same copy pattern.
- `guests`: guests are Max only.
- `tasksMember`: the active Task limit, seen by a member of someone else's Space.

## States

- `kind`: all / members / spaces / bots / needsMax / guests / storage / history / tasksMember

`all` is a board-only gallery that shows every variant with captions.

## Props mapping

| Board  | Code | Notes                                                                  |
| ------ | ---- | ---------------------------------------------------------------------- |
| `kind` | —    | Pending: limit key plus viewer role (Owner or member), from the server |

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
