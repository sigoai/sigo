---
id: 0087
title: "New Workspace dialog with a suggested key, and Recently deleted in the Workspace switcher"
group: Workspaces (decided 2026-12-09)
date: 2026-12-09
---

# 0087 New Workspace dialog with a suggested key, and Recently deleted in the Workspace switcher

> 2026-12-09 (SIGO-475): designs for Workspace CRUD ([ADR-0044](../../adr/0044-contract-first-orpc-for-workspace-apis.md), [ADR-0045](../../adr/0045-workspace-identity-key-aliases-and-membership.md)). Boards: `DeskNewWorkspace`, `DeskWorkspaceBar` (`menu=recentlyDeleted`), `DeskTaskList` (`state=switcherDeleted`), `DeskWorkspaceGeneral`.

## Background

The Workspace switcher has offered `New Workspace…` since [0069](./0069-workspaces-entry-in-sidebar-footer.md), and [0074](./0074-workspace-settings-dialog.md) promised `Recently deleted` with `Restore`, but neither had a screen. ADR-0045 makes the Workspace key unique per Owner across live, deleted, and former keys, so creation needs a visible conflict state.

## Decision

- **New Workspace dialog** (board `DeskNewWorkspace`): a small modal over the current view with `Name`, `Workspace key`, `Workspace URL`, and `Color`, and a footer saying the Workspace is "Only you until you invite people", `Cancel`, and `Create Workspace`. Create opens the new Workspace's Task list.
  - **Name** is required and focused on open; `Create Workspace` is disabled while it is empty (state `blank`).
  - **Workspace key** is suggested from the name until the person edits it, then it stops following the name; input is uppercased as typed (state `suggested`, which shows "Suggested from the name" and an example `MA-1, MA-2`). Suggestion: the initials of a 2-5 word name, otherwise the first 3 letters of a one-word name, non-letters dropped; if that key is taken among your Workspaces, append the next letter of the name.
  - **Key errors** show inline under the field with a `danger` ring and disable Create: format "Use 2–5 letters, A–Z." (state `keyInvalid`) and conflict "You already use PLT for another Workspace or as a former key." (state `keyTaken`, also used when the server reports a conflict on submit).
  - **Workspace URL** follows the name or the key for names with non-Latin letters. The Service suggests a numbered address when another Workspace already uses it. A person can edit it before creating the Workspace ([ADR-0135](../../adr/0135-the-path-names-the-page.md)).
  - **Color** is one of the four Workspace tile tones, preselecting the first tone none of your Workspaces use (tone 1 when all are used).
  - **Submitting** (state `submitting`): fields, swatches, `Cancel` and Close are disabled and the button reads `Creating…` with a spinner.
- **Recently deleted** (board `DeskWorkspaceBar`, `menu=recentlyDeleted`): a group in the Workspace switcher between the Workspace list and `New Workspace…`, listing only Workspaces you own that were deleted in the last 7 days, so Members never see it; it is absent when empty. Rows are not selectable: faded tile, name in `fg-muted`, time left (`6 days left`; the last day reads "Less than 1 day left" in `status-attention`, like expiring invitations), and a `Restore` button. Restore puts the Workspace back for every member.
- **General page** under the single-Owner rule: see the revised bullets in 0074 (Owner's `Leave Workspace…` disabled with a reason, Member read-only state, key conflict state, delete confirmation with a restore date and no type-to-confirm).

## Rationale

- Suggesting a key keeps creation to one required field while still showing the prefix people will see on every Task.
- Keeping Recently deleted in the switcher puts Restore where the Workspace disappeared, without a separate trash page.

## Superseded old decisions

The last-Owner and Owner-leave guidance in [0074](./0074-workspace-settings-dialog.md) (revised in place).

## Corresponding check rules

Pending check: none yet; relies on design review. Boards: `DeskNewWorkspace`, `DeskWorkspaceBar`, `DeskTaskList`, `DeskWorkspaceGeneral`.
