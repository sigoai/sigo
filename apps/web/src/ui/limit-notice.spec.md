---
board: LimitNotice
component: apps/web/src/ui/limit-notice.tsx#LimitNotice
---

# LimitNotice

The inline notice that appears where a plan limit blocks an action: creating a Workspace, joining another Workspace as a Member, creating a Bot, Routine, MCP server or Task, uploading, or opening older version history. Sigo charges people, never Workspaces: a Workspace has no member limit and guests are free on every plan. Board [LimitNotice](../../../../docs/design/LimitNotice.dc.html), [ADR-0046](../../../../docs/adr/0046-feature-plans-own-models-and-one-billing-channel.md), [ADR-0052](../../../../docs/adr/0052-workspace-membership-invitations-and-join-quota.md).

## Structure

- Root: one row with `role="status"`, `fill-regular` background, `radius-card`, and a 0.5px `line-hair` inset ring (`py-3 pr-3 pl-3.5`, `gap-3`). A 18px gauge icon in `status-attention` sits on the left; the informational `guests` note uses a neutral info icon in `fg-muted` instead. Next to it are a semibold title (what is full, with counts such as `You own 1 of 1 Workspaces`) and one line of `label` body copy in `fg-muted`.
- Actions on the right depend on who is looking:
  - A limit on the viewer's own account (owning, joining, Bots, storage, history) gets a quiet `Compare plans` link/button (`fg-muted`) and an `Upgrade to Pro|Max` primary capsule (`fill-primary`, `fg-on-primary`).
  - A member of someone else's Workspace (`tasksMember`) gets only an `Ask <Owner>` secondary capsule (`fill-strong`, `fg`).
  - An informational note (`guests`) has no action.

## Variants

- `workspaces`, `bots`, `storage`, `history`: Free limits; the CTA is `Upgrade to Pro`. Free owns 1 Workspace.
- `join`: Free joins at most 1 other Workspace as a Member, whatever the Owner's plan. The CTA is `Upgrade to Pro`; the body points to joining as a Guest, which is always free. It never mentions the Owner's plan.
- `needsMax`: a Pro limit; the CTA is `Upgrade to Max`. Routines and custom MCP servers use the same copy pattern.
- `guests`: an informational note that guests can view, comment, and review but can't edit, and are free on every plan. No upgrade.
- `tasksMember`: the active Task limit, seen by a member of someone else's Workspace.

## States

- `kind`: all / workspaces / join / bots / needsMax / guests / storage / history / tasksMember

`all` is a board-only gallery that shows every variant with captions; in code, callers render one `LimitNotice` per variant `kind`.

## Props mapping

| Board  | Code   | Notes                                                                                                        |
| ------ | ------ | ------------------------------------------------------------------------------------------------------------ |
| `kind` | `kind` | Same variant names (`workspaces`, `join`, `bots`, `needsMax`, `guests`, `storage`, `history`, `tasksMember`) |

## Tokens

- `fill-regular`: notice surface
- `line-hair`: inset ring
- `status-attention`: gauge icon
- `fg`: title text and `Ask <Owner>` button text
- `fg-muted`: body copy, info icon, `Compare plans` action
- `fill-primary`: Upgrade capsule fill
- `fg-on-primary`: Upgrade capsule text
- `fill-strong`: `Ask <Owner>` capsule fill
- `radius-card`: notice corner radius
- `radius-capsule`: action capsule corner radius

## Accessibility

- The row carries `role="status"` so screen readers announce the limit when a blocked action is attempted.
- `Compare plans` and `Upgrade` render as `<a>` when `compareHref` / `upgradeHref` are supplied, or `<button type="button">` when wired to in-app handlers (`onComparePlans` / `onUpgrade`). `Ask <Owner>` is always `<button type="button">`.

## Do not

- Do not show the Owner's plan or tier to members, not even in the copy.
- Do not offer Upgrade for model problems. Those use [ModelNeededCard](../../../../docs/design-system/components/ModelNeededCard.spec.md).
- Do not show a usage percentage or meter here. The Plan page shows meters at 80% and above.

## Deviations

- `Compare plans` and `Upgrade` render as buttons when wired to in-app modal navigation (`onComparePlans` / `onUpgrade` without an external `href`), avoiding dead `#` anchors while preserving link semantics whenever a URL is provided (SIGO-590).
