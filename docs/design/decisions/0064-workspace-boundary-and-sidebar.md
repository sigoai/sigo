---
id: 0064
title: "Workspace is the shared boundary; switcher at the top of the sidebar"
group: Workspace collaboration (decided 2026-12-06)
date: 2026-12-06
---

# 0064 Workspace is the shared boundary; switcher at the top of the sidebar

> **Superseded 2026-12-06 by [ADR-0033](../../adr/0033-personal-accounts-and-boards.md).** There is no Workspace. Accounts stay individual and Spaces are the only shared container. The sidebar lists Spaces in place of the Workspace switcher and the `Tasks` row; `Reviews` and `Inbox` are personal and span Spaces. Kept: private content inside shared surfaces carries a lock label, and actions needing private access are hidden.

> Reading note added by [ADR-0035](../../adr/0035-space-and-project-terminology.md): "Projects" in sentences about the Task list or shared content (a Projects tree, a Project filter, shared Projects) means the Linear-style Task grouping that ADR-0033 removed. "Projects" in sentences about the sidebar or computers means the local Project workbench.

> 2026-12-06, decided by the owner for SIGO-391: the Workspace switcher sits at the top of the sidebar rail, followed by `Tasks` and `Reviews` rows. Projects and terminals stay private to their computers.

## Background

SIGO-391 adds Workspaces so a small team can share Tasks, delivery evidence, and review decisions. Until now every surface was personal: Projects, terminals, Inbox, and Bots ([0010](./0010-sidebar-inbox-spaces.md), [0051](./0051-bot-home-and-sidebar.md)) all belonged to one account and its computers.

The interface now holds two kinds of content side by side:

- **Private**, owned by an Environment: Projects, terminals, agent rows in Inbox, the Bot conversation, delegated answers, live previews, and the changes view.
- **Shared**, owned by a Workspace: Tasks, Projects, comments, published delivery revisions, review requests and decisions, Workspace Bot identities, and membership.

If the shell does not separate them, users cannot tell what a teammate can see.

## Decision

- **Every signed-in user has at least one Workspace.** A new account starts in a one-member Workspace named after the user, for example "Leen's Workspace". A user can belong to many Workspaces.
- **Sidebar order (desktop / Web)**, top to bottom:
  1. The header row from [0058](./0058-sidebar-flat-rail.md) (traffic lights, collapse, search). Unchanged.
  2. **Workspace switcher row**: a 22px rounded-square monogram tile, the Workspace name, and a chevron. Row height 34, the same as Bot rows.
  3. **`Tasks`** and **`Reviews`** rows: icon plus label, single line. `Reviews` shows an amber count of reviews waiting on me and nothing otherwise. `Tasks` shows no count.
  4. **Bots** section ([0051](./0051-bot-home-and-sidebar.md)), listing the current Workspace's Bots.
  5. **Projects** section ([0010](./0010-sidebar-inbox-spaces.md)). Unchanged and private.
  6. **Inbox** section. Agent rows unchanged; Task rows added per [0067](./0067-delivery-and-review.md).
  7. Account row at the bottom ([0058](./0058-sidebar-flat-rail.md)).
- **Switcher menu**: the list of Workspaces with a check on the current one, then `Invite members`, `Workspace settings`, and `Create Workspace`. A Workspace pending deletion is shown grayed with `Deleting` and cannot be opened.
- **What switching changes**: `Tasks`, `Reviews`, the Bots section, and Task rows in Inbox follow the current Workspace. Projects and agent rows in Inbox do not change, because they belong to computers, not Workspaces. When another Workspace has something waiting on me, the switcher row shows an amber dot after the name.
- **Private content inside shared surfaces** carries a lock glyph and a label naming its computer, for example "Private to Leen's MacBook". Shared surfaces never show an action that needs private access to someone who does not have it; the action is hidden, not disabled.
- **Main-area pages**: `Tasks`, `Reviews`, a Task detail, and a non-binder's Bot home ([0068](./0068-workspace-bots.md)) open as full pages in the main area in place of the pane grid, and the tab bar is hidden. Selecting a Project or an agent row returns to the workbench. Addresses are Workspace scoped, for example `/w/acme/tasks/41`.
- **No access**: opening a Workspace address the user cannot access shows one page, "You don't have access to this Workspace", with no name or data. The same page is used for a Workspace that does not exist, so the page does not leak existence.
- **Workspace settings** join the settings dialog ([0039](./0039-settings-dialog.md)) as a `Workspace` group with these sections: General, Members, Bots, Integrations, Plan and usage, Audit log, and Delete Workspace. Sections a role cannot change are read only.
- **Invitations**: the invite dialog takes an email and a role, states "Invitations expire in 7 days", and always shows this disclosure before sending: "Members can see every Task, Project, and published delivery in this Workspace, including existing ones." The accept page has five states: ready, signed in as a different account, expired, revoked, and already used.
- **Desktop without sign-in** ([0007](./0007-desktop-local-without-login.md)) has no Workspace. The switcher, `Tasks`, and `Reviews` rows are not shown, and the rail looks as it does today.
- **Naming**: the UI says `Workspace`. It is never shortened to "project", and Projects keep their name. Next to each other in the rail, the switcher shows the Workspace name, not the word "Workspace", which keeps the two apart.

## Rationale

- The Workspace is the data and ownership boundary (SIGO-391, SIGO-392), so the current one must be visible at a glance. The top-left position is where Linear and Slack put it, and users of those tools already read it that way.
- Two compact rows instead of a Projects tree keeps the rail height for Bots, Projects, and Inbox, which [0051](./0051-bot-home-and-sidebar.md) found to be the tightest resource. Projects become a filter on the Task list ([0065](./0065-task-first-class.md)).
- Keeping Projects and agent rows out of the Workspace switch matches the trust boundary: terminals never leave the Environment, so they should not look shared.
- Hiding actions a user cannot perform avoids teaching teammates that they could reach someone else's computer.

## Superseded old decisions

- [0010](./0010-sidebar-inbox-spaces.md): the sidebar no longer starts with Projects. The Workspace switcher and the `Tasks` and `Reviews` rows come first. Projects above Inbox is unchanged.
- [0051](./0051-bot-home-and-sidebar.md): "from top to bottom: the search button in the header, the Bots section, Projects, and Inbox" gains the switcher and two rows above Bots, and "the list is an account-level summary" becomes a list of the current Workspace's Bots.

## Corresponding check rules

Pending check: none yet; relies on design review. Boards: [`DeskShell`](../DeskShell.dc.html) (Workspace axis, to be added), Workspace onboarding and invitation boards (to be added).
