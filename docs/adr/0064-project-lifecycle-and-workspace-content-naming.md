---
status: accepted
---

# Project Lifecycle, Links, and Workspace Content Naming

Date: 2026-12-12. Decided by the owner. Builds on [ADR-0058](./0058-projects-group-tasks-and-name-repositories-by-remote.md) and [ADR-0059](./0059-local-first-workspace-sync.md); revises [Design Decision 0123](../design/decisions/0123-projects.md).

A Project stays a goal with an end, stored in the Workspace's `WorkspaceStore` next to its Tasks and Documents so that cross-entity rules commit in one transaction. We add a `Backlog` status for ideas nobody has committed to, start a Project by itself only when its first Task starts, restore deleted Projects on the same terms as Tasks, link Projects by a short id instead of a number, and name every content table after its synced collection.

> Amended 2027-01-02 by [ADR-0131](./0131-a-bot-moves-a-project-forward.md) (accepted, not built): `Backlog` goes away and a migration makes such a Project a planned one; a Project also moves to `In progress` with `Start`; progress is the outcomes that are met; the Project lead and the Owners of the Workspace finish, pause, cancel, reopen, delete and restore a Project, no longer every Member; the brief and its collab room are removed. Until ADR-0131 is built, this ADR says what the code does.

> Amended 2027-01-02 by [ADR-0135](./0135-the-path-names-the-page.md) (accepted, not built): a Project link is `/<address>/projects/<slug>-<shortId>`.

## Decision

- **Status** is one of `Backlog`, `Planned`, `In progress`, `Paused`, `Completed`, `Canceled`, fixed and not customizable. The only automatic move is `Backlog` or `Planned` to `In progress` when one of its Tasks first enters the started category; the Activity records it as done by Sigo. A `Paused` Project never moves by itself, and nothing completes a Project by itself: when every Task is done, the lead is offered `Complete project`.
- **Progress** is completed Tasks out of Tasks that are not canceled. It is derived on read, never stored, and has no estimate weighting.
- **Deleting** a Project is open to Members and the Owner. The person who deleted it or the Workspace Owner can restore it for 30 days, like a Deleted Task (revises 0123's 7 days). Its Tasks and Documents keep their Project reference while it is deleted and lose it only when it is purged, so restore re-links them with no bookkeeping.
- **Inheritance**: a sub-task follows its parent Task's Project, and a child Document follows its root Document's Project. Only the root stores the reference; the store refuses a direct change on a child and moves children with their root in the same transaction.
- **Links** are `?workspaces=<id>&project=<slug>-<shortId>`. `shortId` is the first 12 hex digits of the Project id, unique in the Workspace, and is the only part used to resolve; the slug is cosmetic and is rewritten after a rename. Projects get no per-Workspace number.
- **People**: a Project has no member list. Its people are its lead and the owners of its Tasks.
- **Repositories** stay an ordered list on the Project, the first being the default. There is no Workspace-level repository entity; suggestions are derived from remotes already used by the Workspace's Projects.
- **Table names match synced collection names**: primary tables are the plural entity (`projects`, `tasks`, `documents`), dependent tables are `<entity>_<noun>` (`project_events`, `task_events`, `task_statuses`, `task_comments`). `@sigo/sqlite-store` namespaces gain an explicit `primaryTable` that is allowed besides the namespace prefix, and the existing `*_items` tables are renamed by forward-only migrations.

## Considered Options

- **Project as a long-lived area** (Multica's repository-bound Project, Linear's Team). Rejected: the Workspace is already the long-lived boundary, and progress, target date, and completion stop meaning anything.
- **Custom Project statuses**, as Task statuses allow. Rejected: little value for a handful of Projects per Workspace.
- **Stored progress or in-progress Tasks counting half.** Rejected: stored progress must be kept consistent with every Task write, and partial credit makes the number look invented.
- **Keeping `*_items` table names.** Rejected: the same entity had one name on the wire and another on disk, and the suffix existed only to satisfy the prefix check. Deriving the primary table by pluralizing the prefix was also rejected because plurals are not regular.

## Consequences

- Deferred, not rejected: Project milestones, Project updates with health (a Bot could draft them), start date and a timeline view, favorites in the sidebar, Designs in Projects.
- The brief is a CollabRoom body like a Task description ([ADR-0060](./0060-yjs-collaborative-rich-text-in-room-objects.md)); its room is created on the first edit, and its markdown snapshot is what Bots read and search indexes. A device can edit a nonempty brief offline after syncing its authoritative Yjs room state. Until then it can display the replicated markdown.
