---
board: LimitNotice
component: apps/web/src/ui/limit-notice.tsx#LimitNotice
---

# LimitNotice

The inline notice that appears where a plan limit blocks an action: creating a Workspace, joining another Workspace as a Member, creating a Bot, Routine, MCP server or Task, uploading, or opening older version history. Sigo charges people, never Workspaces: a Workspace has no member limit and guests are free on every plan. Board [LimitNotice](../../../../docs/design/LimitNotice.dc.html), [ADR-0046](../../../../docs/adr/0046-feature-plans-own-models-and-one-billing-channel.md), [ADR-0052](../../../../docs/adr/0052-workspace-membership-invitations-and-join-quota.md).

## Structure

- It stands in place of the button of the form that was stopped, and the form keeps what was typed.
- Root: `role="status"`, no surface, no icon and no tint. One semibold sentence says what is blocked, one line in `fg-muted` says why and what else can be done, then the buttons, 12px below, the filled one first (main window rule M7).
- Actions depend on who is looking:
  - A limit on the viewer's own account gets a filled `Upgrade to Pro|Max` capsule and a quiet second button: `Compare plans`, or `Swap Workspaces` in a Workspace that can only be read.
  - A member of someone else's Workspace gets only `Ask <Owner>`, a `fill-regular` capsule.

## Variants

- `workspaces`, `bots`, `storage`, `history`: Free limits. Free owns 1 Workspace.
- `join`: Free joins at most 1 other Workspace as a Member, whatever the Owner's plan. The line also points to joining as a guest, which is always free. It never mentions the Owner's plan.
- `needsMax`: a Pro limit. Routines and custom MCP servers use the same copy pattern.
- `tasksMember`: the active Task limit, seen by a member of someone else's Workspace.
- `readOnlyOwner`, `readOnlyJoined`, `readOnlyMember`: at the bottom of a Workspace page that can only be read, seen by its Owner, by someone with no room for it on Free, and by its members. Not implemented yet.

## States

- `kind`: workspaces / join / bots / needsMax / storage / history / tasksMember / readOnlyOwner / readOnlyJoined / readOnlyMember

## Props mapping

| Board  | Code   | Notes                                                                                                                                                             |
| ------ | ------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `kind` | `kind` | Same variant names. The `readOnly*` kinds are not in the code yet, and the code's `guests` kind is no longer on the board: what is free needs no notice (rule W3) |

## Tokens

- `fg`: title and `Ask <Owner>` text
- `fg-muted`: line under the title, quiet second button
- `fill-primary` / `fg-on-primary`: Upgrade capsule
- `fill-regular`: `Ask <Owner>` capsule
- `fill-hover`: quiet button under the pointer
- `radius-capsule`: button corner radius

## Accessibility

- The row carries `role="status"` so screen readers announce the limit when a blocked action is attempted.
- `Compare plans` and `Upgrade` render as `<a>` when `compareHref` / `upgradeHref` are supplied, or `<button type="button">` when wired to in-app handlers (`onComparePlans` / `onUpgrade`). `Ask <Owner>` is always `<button type="button">`.

## Do not

- Do not show the Owner's plan or tier to members, not even in the copy.
- Do not offer Upgrade for model problems. Those use [ModelNeededCard](../../../../docs/design-system/components/ModelNeededCard.spec.md).
- Do not show a usage percentage or meter here. The Plan page shows meters at 80% and above.

## Deviations

- `Compare plans` and `Upgrade` render as buttons when wired to in-app modal navigation (`onComparePlans` / `onUpgrade` without an external `href`), avoiding dead `#` anchors while preserving link semantics whenever a URL is provided (SIGO-590).
- The code still draws the earlier look, a tinted row with a gauge icon and the buttons at the right, and the `guests` note.
