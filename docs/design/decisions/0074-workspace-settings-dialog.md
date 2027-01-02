---
id: 0074
title: "Workspace settings is a dialog with General, Members, Statuses, and Labels pages"
group: Workspaces (decided 2026-12-06)
date: 2026-12-06
---

# 0074 Workspace settings is a dialog with General, Members, Statuses, and Labels pages

> **Revised 2026-12-16 by [0147](./0147-task-labels.md)**: the Labels page has groups, archive, and restore, and Members can edit it.

> 2026-12-10: the Members page bullets are superseded by [ADR-0052](../../adr/0052-workspace-membership-invitations-and-join-quota.md) (Guest role, email invitations, Invite link, Access requests, `Members can invite`, Task reassignment on removal, top-bar share popover) and will be redrawn.

> [ADR-0036](../../adr/0036-personal-workspace-entitlement-and-service-split.md) and [ADR-0045](../../adr/0045-workspace-identity-key-aliases-and-membership.md) establish exactly one Workspace Owner. 2026-12-09 (SIGO-475): the General page bullets below are revised for that rule; the Members page bullets that mention promoting members to Owner or a last Owner are superseded the same way and are not yet redrawn. The ownership transfer flow requires a separate design.

> 2026-12-06: layout for the `Workspace settings` entry in the Workspace switcher and the members menu ([0069](./0069-workspaces-entry-in-sidebar-footer.md)), needed by [0071](./0071-workspace-statuses-linear-categories.md) and [0072](./0072-task-properties-relations-subtasks.md).

## Background

0071 and 0072 send Owners to `Workspace settings` > `Statuses` and `Workspace settings` > `Labels`, but no screen existed. Account Settings is already a modal dialog with a left nav and inset grouped rows ([0055](./0055-desktop-macos-native-style.md)).

## Decision

- **Frame**: `Workspace settings` opens as the same modal dialog as account Settings, over the Workspaces view. The nav column is headed by the Workspace's tile and name with "Workspace settings" under it, then four pages: `General`, `Members`, `Statuses`, `Labels`. It applies to one Workspace; switching Workspaces closes it.
- **Who edits**: Owners edit every page. Members can open the dialog and read every page; edit controls are hidden and each page says "Only Workspace Owners can change ...".
- **Statuses page** (board `DeskWorkspaceStatuses`): a `Defaults` group with `New Tasks start in` (`Todo` or `Backlog`), then one group per category in category order, its header showing the category, whether it counts as open or closed, and `+` to add a status. Rows show a drag handle (reorder inside the category), the status glyph, name, a lock on anchored statuses ("Used by Sigo: rename only"), the description, a `Default` tag, the Task count, and an actions menu (`Rename`, `Edit description`, `Delete status…`; Delete is disabled on anchored statuses and on the default status). A new status is an inline row at the end of its category. `Delete status…` opens a dialog that names the Task count and asks for the receiving status; the timelines of moved Tasks record it.
- **Labels page** (board `DeskWorkspaceLabels`): a filter field, the label count, `New label`, then one flat list sorted by name with color dot, name, Task count (opens the Task list filtered by that label), and creator with date. `New label` adds an inline row whose color button opens the eight-swatch `label-*` palette, preset to the next unused color. The actions menu has `Rename`, `Change color`, `Merge into…`, `Delete label…`. Merge moves the source label's Tasks to the chosen label and deletes the source; Delete removes the label from every Task after confirmation. No label groups.
- **General page** (board `DeskWorkspaceGeneral`, added 2026-12-06): groups `Workspace`, `Visibility`, `Membership`, and `Danger zone` ([ADR-0033](../../adr/0033-personal-accounts-and-boards.md)).
  - `Workspace` holds the name, the **Workspace key** (2-5 letters A-Z), the **Workspace URL**, and the color (one of the four Workspace tile tones, `fg-on-tile-1`...`4`). Changing the key changes the prefix every Task shows (`PAY-41` becomes `PMT-41`); Task numbers stay, and the former key is kept as an alias so old numbers keep resolving ([ADR-0045](../../adr/0045-workspace-identity-key-aliases-and-membership.md)). The key is unique among the Owner's Workspaces, including deleted Workspaces and former keys; a taken key shows an inline error (board state `keyTaken`). The Owner can save a new Workspace URL here. Earlier links still work ([ADR-0136](../../adr/0136-the-path-names-the-page.md)).
  - `Visibility` is derived, not a switch: "Shared with N members", or private when the only member is you. It links to Members.
  - `Leave Workspace…` is open to Members. ~~Owners included; for the last Owner the button is disabled and the page says to make another member an Owner.~~ Revised 2026-12-09: the Owner is always the only Owner, so for the Owner the button is always disabled and a note says why: delete the Workspace to stop using it; transferring ownership isn't available yet (board state `owner`). Leaving takes the person's Bots off the Workspace and stops their in-progress work there.
  - `Delete Workspace…` (the Owner only) sits in a danger-zone group. Its confirmation names the Task and member counts, says Bots stop their in-progress work, and gives the restore deadline as a date (board state `delete`). Deleted Workspaces stay under `Recently deleted` in the Owner's Workspace switcher with the time left and `Restore` for 7 days (board `DeskWorkspaceBar` `menu=recentlyDeleted`, decision [0087](./0087-new-workspace-dialog-and-recently-deleted.md)); after that the Tasks, comments, and published evidence are permanently deleted. No type-to-confirm, because the deletion is restorable.
- **Members page** (board `DeskWorkspaceMembers`, added 2026-12-06):
  - The member list shows avatar, name, handle with the member's Bot count on this Workspace, role, and joined date. Owners change roles with a role select and remove members from the row menu. The page states that the last Owner can't be removed or made a Member; your own row has no remove, because leaving lives in General.
  - `Invite people` (Owners only) opens a dialog that takes usernames or emails of Sigo accounts as chips. Invitees always join as `Member`; Owners promote them afterwards, so the invite dialog has no role choice. The dialog always carries the disclosure "Members see every Task and published evidence on the Workspace, including existing ones" and notes that Bot conversations, terminals, and computers stay private.
  - `Pending invitations` lists invitee, inviter, and time left (`Expires in 1 day` turns `status-attention`), with `Revoke` for Owners. Expired invitations drop off the list.
  - `Your Bots on this Workspace` is the only editable part for Members: every member adds (`Add Bot` menu of their Bots not yet on the Workspace) and removes their own Bots, and sets the per-Workspace `Accept delegations automatically` switch, default off, with copy saying work runs on their own model setup (revised by [ADR-0046](../../adr/0046-feature-plans-own-models-and-one-billing-channel.md)). Removing a Bot stops its in-progress work on the Workspace and clears its delegations, without a confirmation. Other members' Bots are not managed here; they appear in the delegation picker.
  - `Remove member…` confirms that the person loses access, keeps `Former member` on past comments and decisions, and that their Bots leave too, naming the stopped attempt and how many Tasks lose their delegate.

## Rationale

- Reusing the Settings dialog keeps one settings pattern and one set of components.
- Showing the pages read-only to Members explains why a status or label behaves as it does without granting edits.

## Superseded old decisions

None.

## Corresponding check rules

Pending check: none yet; relies on design review. Boards: `DeskWorkspaceGeneral`, `DeskWorkspaceMembers`, `DeskWorkspaceStatuses`, `DeskWorkspaceLabels`.
