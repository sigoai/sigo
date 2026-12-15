---
status: accepted
---

# Sub-tasks Are Tasks in an Ordered Tree; Order of Work Is a Relation, Not a Stage

Date: 2026-12-15. Decided by the agent on delegation from the owner under the brief "best user experience, no legacy constraints, no technical debt, large changes are fine". Builds on [ADR-0059](./0059-local-first-workspace-sync.md), [ADR-0064](./0064-project-lifecycle-and-workspace-content-naming.md), and the Document tree of [ADR-0069](./0069-documents-architecture.md). Interaction rules are in [Design Decision 0145](../design/decisions/0145-sub-tasks.md).

A sub-task is an ordinary Task with a parent, not a separate entity. `tasks.parent_task_id` already exists, but siblings have no order, and deleting a parent leaves live children pointing at a deleted row until purge. We surveyed Linear, GitHub, Notion, and others, and read the source of Multica, Plane, Huly, Vikunja, and OpenProject. We give Tasks the same tree rules as Documents, and keep "what is part of what" (the tree) apart from "what must finish first" (`Blocked by`).

## Decision

### Tree

- Nesting has no depth limit. The store checks for cycles inside the write transaction by walking every ancestor, with no hop cap, and every tree walk stops on a repeated id. Two offline moves that would together form a cycle resolve in apply order: the second is refused and reverts on that client with a notice.
- `parent_task_id` and `sort_key` are one last-writer-wins field group (`position`), so concurrent moves cannot combine one move's parent with another's order. `sort_key` is the jittered fractional index Documents use; the generator moves to `@sigo/workspaces/contract` so both contexts share one implementation.
- Sibling order is shared by everyone and applies only among the children of one parent. Top-level Tasks have no `sort_key`; Task lists sort by their own ordering.
- A new or re-parented sub-task goes last unless the caller gives a position. A Task promoted to the top level keeps the Project it had.

### Deleting and restoring

- Deleting a Task deletes its live subtree in one transaction, stamped with one `delete_root_id`. Restoring the root brings back exactly that set within 30 days, under the former parent, or at the top level when that parent is gone. Only the root of a deletion can be restored.
- Purge removes the whole stamped set. It never changes a live Task.
- Delete wins over concurrent edits (ADR-0059), with one exception: creating a sub-task under a parent that was deleted meanwhile creates a top-level Task in the parent's former Project and tells the author. Offline writing is never thrown away.

### Status and progress

- No status moves between parent and child in either direction, and there is no setting for it. Clients offer the follow-up action instead (Decision 0145).
- Sub-task progress is completed direct children out of direct children that are not canceled. It is derived from the replica and never stored. This is the only definition, for every client, the CLI, and Bots.
- Project progress (ADR-0064) still counts every Task once, parents and sub-tasks alike: a parent is accepted separately from its parts.

### Order of work

- There is no `stage` number. Order of work is the `Blocked by` relation (Design Decision 0072), and "ready" and "waiting" are derived from it. Relations ship after sub-tasks, with a bulk `Run in order` action that chains the selected sub-tasks.

### Mutations

- `tasks.move` (one or more Tasks to one parent and position) is the only way to change `position`. `parentTaskId` leaves `tasks.update`.
- `tasks.createMany` (1-50 Tasks, parents before children) and `tasks.updateMany` (one patch for up to 500 Tasks) each apply in one transaction. They serve pasted lists, conversion from the description, closing open sub-tasks, and later bulk edit.
- `tasks.create` and `tasks.createMany` resolve omitted fields of a sub-task with the inheritance rule of Decision 0145. The rule is one pure function in `contexts/tasks`; the Web app uses it to prefill and sends explicit values, while the CLI and Bots may omit them.

### Storage

A forward-only migration rebuilds `tasks`:

| Column or index        | Rule                                                                                    |
| ---------------------- | --------------------------------------------------------------------------------------- |
| `parent_task_id`       | `CHECK (parent_task_id <> id)`                                                          |
| `sort_key`             | New. `CHECK ((parent_task_id IS NULL) = (sort_key IS NULL))`                            |
| `project_id`           | Roots only: `CHECK (project_id IS NULL OR parent_task_id IS NULL)`                      |
| `delete_root_id`       | New. Set exactly when `deleted_at` is set                                               |
| `task_parent_sort_idx` | `(parent_task_id, sort_key, id)` on live sub-tasks; replaces `task_parent_idx`          |
| `task_delete_root_idx` | `(delete_root_id)` on deleted Tasks                                                     |
| `task_events`          | Gains `payload_json`, as `document_events` has, for parent snapshots and sub-task lists |

Existing siblings are ordered by number. Existing live children of a deleted parent become top-level Tasks in their root's Project, which is what purge would have done to them.

### Scope

- Web, Desktop, and the CLI. CLI sub-task commands are written only in the Rust CLI ([ADR-0072](./0072-rust-host-daemon-and-sigo-cli.md)).
- Bots splitting work, Task rows in `Inbox`, and Mobile come later and use this model unchanged.

## Considered Options

- **`stage` numbers on children** (Multica). Quick to type, but a stage waits for every Task in the one before it, so one slow Task holds unrelated work; and next to `Blocked by` there would be two sources of truth for the same question.
- **Detach children when the parent is deleted** (Multica, Vikunja). Rejected: it scatters fragments across the list, and Documents already delete the subtree.
- **Close children or the parent automatically** (optional in Linear). Rejected: a status is a person's decision, and a hidden cascade changes other people's work.
- **A depth limit** (GitHub's eight levels). Rejected: it protects no query we run, and a move could fail for a reason the person cannot see.
- **Closure table or stored ancestors and counters** (OpenProject, Huly). Rejected: every move or rename would rewrite descendants, while the replica holds all live Tasks and derives both.

## Consequences

- Deleting a parent can delete other members' Tasks. The notice names the count, `Undo` restores all of them, and any Member could already delete each one.
- Restoring one sub-task out of a deleted subtree is not possible on its own; restore the root, then delete the rest.
- Shared Task rows gain `sortKey`, so the Web replica, the Host daemon's Workspace replica, and its Rust port change together.
