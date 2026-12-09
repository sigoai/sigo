---
id: 0074
title: "Space settings is a dialog with General, Members, Statuses, and Labels pages"
group: Spaces (decided 2026-12-06)
date: 2026-12-06
---

# 0074 Space settings is a dialog with General, Members, Statuses, and Labels pages

> [ADR-0036](../../adr/0036-personal-space-entitlement-and-service-split.md) establishes exactly one Space Owner and revises the role promotion and last-Owner guidance below. The ownership transfer flow requires a separate design.

> 2026-12-06: layout for the `Space settings` entry in the Space switcher and the members menu ([0069](./0069-boards-entry-in-sidebar-footer.md)), needed by [0071](./0071-board-statuses-linear-categories.md) and [0072](./0072-task-properties-relations-subtasks.md).

## Background

0071 and 0072 send Owners to `Space settings` > `Statuses` and `Space settings` > `Labels`, but no screen existed. Account Settings is already a modal dialog with a left nav and inset grouped rows ([0055](./0055-desktop-macos-native-style.md)).

## Decision

- **Frame**: `Space settings` opens as the same modal dialog as account Settings, over the Spaces view. The nav column is headed by the Space's tile and name with "Space settings" under it, then four pages: `General`, `Members`, `Statuses`, `Labels`. It applies to one Space; switching Spaces closes it.
- **Who edits**: Owners edit every page. Members can open the dialog and read every page; edit controls are hidden and each page says "Only Space Owners can change ...".
- **Statuses page** (board `DeskBoardStatuses`): a `Defaults` group with `New Tasks start in` (`Planned` or `Backlog`), then one group per category in category order, its header showing the category, whether it counts as open or closed, and `+` to add a status. Rows show a drag handle (reorder inside the category), the status glyph, name, a lock on anchored statuses ("Used by Sigo: rename only"), the description, a `Default` tag, the Task count, and an actions menu (`Rename`, `Edit description`, `Delete status…`; Delete is disabled on anchored statuses and on the default status). A new status is an inline row at the end of its category. `Delete status…` opens a dialog that names the Task count and asks for the receiving status; the timelines of moved Tasks record it.
- **Labels page** (board `DeskBoardLabels`): a filter field, the label count, `New label`, then one flat list sorted by name with color dot, name, Task count (opens the Task list filtered by that label), and creator with date. `New label` adds an inline row whose color button opens the eight-swatch `label-*` palette, preset to the next unused color. The actions menu has `Rename`, `Change color`, `Merge into…`, `Delete label…`. Merge moves the source label's Tasks to the chosen label and deletes the source; Delete removes the label from every Task after confirmation. No label groups.
- **General page** (board `DeskBoardGeneral`, added 2026-12-06): groups `Space`, `Visibility`, `Membership`, and `Danger zone` ([ADR-0033](../../adr/0033-personal-accounts-and-boards.md)).
  - `Space` holds the name, the **Space key** (2-5 letters A-Z), and the color (one of the four Space tile tones, `fg-on-tile-1`...`4`). Changing the key renumbers every Task on the Space (`PAY-41` becomes `PMT-41`); old numbers keep redirecting, as for a Task moved to another Space.
  - `Visibility` is derived, not a switch: "Shared with N members", or private when the only member is you. It links to Members.
  - `Leave Space…` is open to every member, Owners included. For the last Owner the button is disabled and the page says why: make another member an Owner, or delete the Space. Leaving takes the person's Bots off the Space and stops their in-progress work there.
  - `Delete Space…` (Owners only) sits in a danger-zone group. Its confirmation names the Task and member counts, says Bots stop their in-progress work, and gives the restore deadline. Deleted Spaces stay under `Recently deleted` in the Owners' Space switcher with `Restore` for 7 days; after that the Tasks, comments, and published evidence are permanently deleted. No type-to-confirm, because the deletion is restorable.
- **Members page** (board `DeskBoardMembers`, added 2026-12-06):
  - The member list shows avatar, name, handle with the member's Bot count on this Space, role, and joined date. Owners change roles with a role select and remove members from the row menu. The page states that the last Owner can't be removed or made a Member; your own row has no remove, because leaving lives in General.
  - `Invite people` (Owners only) opens a dialog that takes usernames or emails of Sigo accounts as chips. Invitees always join as `Member`; Owners promote them afterwards, so the invite dialog has no role choice. The dialog always carries the disclosure "Members see every Task and published evidence on the Space, including existing ones" and notes that Bot conversations, terminals, and computers stay private.
  - `Pending invitations` lists invitee, inviter, and time left (`Expires in 1 day` turns `status-attention`), with `Revoke` for Owners. Expired invitations drop off the list.
  - `Your Bots on this Space` is the only editable part for Members: every member adds (`Add Bot` menu of their Bots not yet on the Space) and removes their own Bots, and sets the per-Space `Accept delegations automatically` switch, default off, with copy saying work runs on their own model setup (revised by [ADR-0046](../../adr/0046-feature-plans-own-models-and-one-billing-channel.md)). Removing a Bot stops its in-progress work on the Space and clears its delegations, without a confirmation. Other members' Bots are not managed here; they appear in the delegation picker.
  - `Remove member…` confirms that the person loses access, keeps `Former member` on past comments and decisions, and that their Bots leave too, naming the stopped attempt and how many Tasks lose their delegate.

## Rationale

- Reusing the Settings dialog keeps one settings pattern and one set of components.
- Showing the pages read-only to Members explains why a status or label behaves as it does without granting edits.

## Superseded old decisions

None.

## Corresponding check rules

Pending check: none yet; relies on design review. Boards: `DeskBoardGeneral`, `DeskBoardMembers`, `DeskBoardStatuses`, `DeskBoardLabels`.
