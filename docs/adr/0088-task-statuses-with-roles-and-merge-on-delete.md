---
status: accepted
---

# Task Statuses Are a Workspace Vocabulary; Sigo Finds Them by Role, and Deleting One Merges It

Date: 2026-12-18. Decided by the agent on delegation from the owner under the brief "best user experience, no legacy constraints, large changes are fine, follow best practice". Builds on [ADR-0059](./0059-local-first-workspace-sync.md) and follows the shape of [ADR-0076](./0076-task-labels.md). Revises [Design Decision 0071](../design/decisions/0071-workspace-statuses-linear-categories.md); interaction rules are in [Design Decision 0154](../design/decisions/0154-workspace-statuses.md).

Amended 2026-12-29 by the owner: the default statuses `Planned` and `Accepted` are named `Todo` and `Done`. Their stored ids (`status_planned`, `status_accepted`) and the `accepted` role do not change, because an id is never shown and every stored Task refers to it.

Decision 0071 fixed five status categories and let Owners add statuses inside them, but locked six statuses (`In progress`, `In review`, `Changes requested`, `Accepted`, `Canceled`, `Duplicate`) so delegation and review always had a target. That kept a solo Workspace stuck with `Changes requested` before review even existed, tied glyph colors to those six, and made deleting a status a dialog that rewrites every Task in it. Labels have since shown a model that works offline and undoes exactly; statuses now use it.

## Decision

### Scope

- Statuses belong to a Workspace and apply only to its Tasks. There is one workflow per Workspace; Projects do not get their own. Project statuses stay fixed.
- `contexts/tasks` owns statuses and their roles. They live in `WorkspaceStore` and sync like other Task content.

### Model

- `task_statuses`: `id`, `name`, `name_key`, `description`, `color`, `category`, `position`, `merged_into_id`, `deleted_at`, and who created and last changed it.
- `task_status_roles`: `role` primary key, `status_id`. Each role has exactly one holder.
- Roles and the categories that may hold them:

  | Role                | What Sigo does with it                            | Allowed categories |
  | ------------------- | ------------------------------------------------- | ------------------ |
  | `new_task`          | New Task, `C`, and sub-task composers start here  | Backlog, Unstarted |
  | `work_started`      | Delegation moves a Backlog or Unstarted Task here | Started            |
  | `review_requested`  | A review request moves the Task here              | Started            |
  | `changes_requested` | `Request changes` moves the Task here             | Started            |
  | `accepted`          | `Accept` and `sigo task done` move the Task here  | Completed          |
  | `canceled`          | `Cancel` moves the Task here                      | Canceled           |
  | `duplicate`         | `Mark as duplicate` moves the Task here           | Canceled           |

- One status may hold several roles, so a Workspace can run on `Todo`, `Doing`, `Done`, and `Canceled`. Because every role needs a holder, the roles alone guarantee at least one status in Started, Completed, and Canceled, and at least one in Backlog or Unstarted. No other minimum exists.
- A status's category is set when it is created and never changes. Changing it would open or close Tasks without a single Task event and would rewrite Project progress history.
- `color` is one of the eight color tokens labels use, never a hex value. The category sets the glyph's shape; the color only helps tell statuses of one category apart. Defaults reproduce today's glyphs.
- `TaskRow.statusId` stays the stored reference. The replica's status row carries its `roles`, so a client finds the target of an automatic move without a join.
- `name_key` follows the label rule (NFKC, trim, collapse spaces, case fold) and is unique among statuses that are not deleted. Limits: name 50 characters, description 255, 50 statuses per Workspace.
- Review and delegation state lives on the delivery revision, review request, and delegation, never in which status a Task is in. A status is what people see; a role is only where Sigo puts a Task.

### Writes

- Create, rename, describe, recolor, and reorder within a category are single-row writes, last writer wins per field.
- Moving a role is one transaction over two rows. The target must be live and in an allowed category.
- Creating a status whose name a live status already has records the new id as merged into the existing status and returns it, as for labels. Two people who add `QA` offline end with one `QA`. Renaming onto a taken name is refused.

### Delete is a merge

- Deleting a status sets `deleted_at` and `merged_into_id` on it, and moves its roles to the target, in one transaction. Task rows are not rewritten and no Task event is added. Undo clears both fields and moves the roles back, and is refused if those roles moved since.
- The target must be live, must not form a cycle, and must keep every Task as open or closed as it was: an open status (Backlog, Unstarted, Started) merges into any open status, a Completed status into a Completed one, a Canceled status into a Canceled one. It must also be allowed to hold every role the deleted status holds.
- A status without Tasks still merges; its target is only where its roles go and where offline writes land. A status with no roles and no Tasks may be deleted without a target.
- One pure function, `resolveTaskStatus`, follows `merged_into_id` to a live status. Every client, the CLI, and Bots use it, with fixtures shared by the TypeScript and Rust implementations. A write queued offline against a deleted status lands on its target.
- Deleted status rows are never purged. They are few, and Task timelines keep naming the status a Task was in at the time.

### Permissions

The Owner and Members create, edit, reorder, delete, and restore statuses and move roles. Guests read. This replaces the Owner-only rule of 0071, for the reason ADR-0076 gives for labels: each action undoes exactly, and a workflow only one person may fix stays wrong.

### Agents and the CLI

- Agents set a status by name through the `sigo` CLI. Names resolve through merges; an unknown name fails with the closest existing statuses. Agents do not create or delete statuses.
- A status's description says when to use it. It is data written by members, never an instruction to an agent.

### Existing Workspaces

Each `WorkspaceStore` migrates forward on first access: every `anchor` becomes the matching role, `is_default` becomes `new_task`, `in_progress` becomes `work_started`, `in_review` becomes `review_requested`, and each status gets its default color. `anchor` and `is_default` are removed from storage, the sync contract, and the Rust replica in the same change.

## Considered Options

- **Locked statuses (0071).** Rejected: they force review statuses on Workspaces without review and give six statuses rules nobody else has.
- **Free statuses with automations that pick by category** (first Started, first Completed). Rejected: reordering would silently change where delegation and review put Tasks.
- **Delete moves every Task and records it on each** (0071, Linear). Rejected: cost grows with use, undo needs a separate record, and an offline write to the old status fails.
- **Changing a status's category.** Rejected: it opens or closes Tasks with no Task event. Create the new status and delete the old one into it instead, which keeps the same rule for open and closed.
- **Owner-only editing.** Rejected for the reason above.

## Consequences

- No client may read `statusId` without `resolveTaskStatus`.
- Glyph code reads `color` and `category`; nothing reads roles to decide how a status looks.
- `TaskStatusRow` and the mutation contract change together in the Web replica and the Rust replica (`sigo-workspace-replica`, `sigo-cli`) under the replica upgrade rules of [ADR-0074](./0074-sub-task-tree-in-workspace-store.md).
