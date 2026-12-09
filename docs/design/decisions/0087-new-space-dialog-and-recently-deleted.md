---
id: 0087
title: "New Space dialog with a suggested key, and Recently deleted in the Space switcher"
group: Spaces (decided 2026-12-09)
date: 2026-12-09
---

# 0087 New Space dialog with a suggested key, and Recently deleted in the Space switcher

> 2026-12-09 (SIGO-475): designs for Space CRUD ([ADR-0044](../../adr/0044-contract-first-orpc-for-space-apis.md), [ADR-0045](../../adr/0045-space-identity-key-aliases-and-membership.md)). Boards: `DeskNewSpace`, `DeskSpaceBar` (`menu=recentlyDeleted`), `DeskTaskList` (`state=switcherDeleted`), `DeskBoardGeneral`.

## Background

The Space switcher has offered `New Space…` since [0069](./0069-boards-entry-in-sidebar-footer.md), and [0074](./0074-board-settings-dialog.md) promised `Recently deleted` with `Restore`, but neither had a screen. ADR-0045 makes the Space key unique per Owner across live, deleted, and former keys, so creation needs a visible conflict state.

## Decision

- **New Space dialog** (board `DeskNewSpace`): a small modal over the current view with `Name`, `Space key`, and `Color`, and a footer saying the Space is "Only you until you invite people", `Cancel`, and `Create Space`. Create opens the new Space's Task list.
  - **Name** is required and focused on open; `Create Space` is disabled while it is empty (state `blank`).
  - **Space key** is suggested from the name until the person edits it, then it stops following the name; input is uppercased as typed (state `suggested`, which shows "Suggested from the name" and an example `MA-1, MA-2`). Suggestion: the initials of a 2-5 word name, otherwise the first 3 letters of a one-word name, non-letters dropped; if that key is taken among your Spaces, append the next letter of the name.
  - **Key errors** show inline under the field with a `danger` ring and disable Create: format "Use 2–5 letters, A–Z." (state `keyInvalid`) and conflict "You already use PLT for another Space or as a former key." (state `keyTaken`, also used when the server reports a conflict on submit).
  - **Color** is one of the four Space tile tones, preselecting the first tone none of your Spaces use (tone 1 when all are used).
  - **Submitting** (state `submitting`): fields, swatches, `Cancel` and Close are disabled and the button reads `Creating…` with a spinner.
- **Recently deleted** (board `DeskSpaceBar`, `menu=recentlyDeleted`): a group in the Space switcher between the Space list and `New Space…`, listing only Spaces you own that were deleted in the last 7 days, so Members never see it; it is absent when empty. Rows are not selectable: faded tile, name in `fg-muted`, time left (`6 days left`; the last day reads "Less than 1 day left" in `status-attention`, like expiring invitations), and a `Restore` button. Restore puts the Space back for every member.
- **General page** under the single-Owner rule: see the revised bullets in 0074 (Owner's `Leave Space…` disabled with a reason, Member read-only state, key conflict state, delete confirmation with a restore date and no type-to-confirm).

## Rationale

- Suggesting a key keeps creation to one required field while still showing the prefix people will see on every Task.
- Keeping Recently deleted in the switcher puts Restore where the Space disappeared, without a separate trash page.

## Superseded old decisions

The last-Owner and Owner-leave guidance in [0074](./0074-board-settings-dialog.md) (revised in place).

## Corresponding check rules

Pending check: none yet; relies on design review. Boards: `DeskNewSpace`, `DeskSpaceBar`, `DeskTaskList`, `DeskBoardGeneral`.
