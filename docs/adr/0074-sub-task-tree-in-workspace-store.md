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
- Delete wins over concurrent edits (ADR-0059). An offline creation under a parent deleted in the meantime survives as a top-level Task. Promote only the rows whose external parent disappeared. Keep the batch's internal links and sibling order. Tell the author where the work went.
- A deleted parent is unavailable even before purge. On promotion, including restore, keep the former effective Project. Capture that reference before detaching a deletion root and with pending offline creates so recovery can survive parent purge. Validate the reference in this Workspace and keep soft-deleted Project links per [ADR-0064](./0064-project-lifecycle-and-workspace-content-naming.md). If the Project was purged, recover without a Project and notify the author. A recovery hint never assigns a Project to a live child or turns an arbitrary invalid parent into a valid create.

### Status and progress

- No status moves between parent and child in either direction, and there is no setting for it. Clients offer the follow-up action instead (Decision 0145). Accepting a result is no status move: `Accept` on a parent also decides about the results below it that the person saw ([ADR-0132](./0132-sigo-is-built-with-sigo-tasks.md#amended-2027-01-01-one-round-of-work-is-reviewed-once)).
- Sub-task progress is completed direct children out of direct children that are not canceled. It is derived from the replica and never stored. This is the only definition, for every client, the CLI, and Bots.
- The prompt to accept a parent checks the entire live subtree. It requires at least one non-canceled descendant and no open descendants, even below closed Tasks. This check is independent of the direct progress count and view filters.
- Project progress (ADR-0064) still counts every Task once, parents and sub-tasks alike: a parent is accepted separately from its parts.

### Order of work

- There is no `stage` number. Order of work is the `Blocked by` relation (Design Decision 0072), and "ready" and "waiting" are derived from it. Relations ship after sub-tasks, with a bulk `Run in order` action that chains the selected sub-tasks.

### Mutations

- `tasks.move` (one or more Tasks to one parent and position) is the only way to change `position`. `parentTaskId` leaves `tasks.update`.
- `tasks.createMany` (1-100 Tasks, parents before children, with their relations to each other and to Tasks that exist, [ADR-0132](./0132-sigo-is-built-with-sigo-tasks.md)) and `tasks.updateMany` (one patch for up to 500 Tasks) each apply in one transaction. They serve pasted lists, conversion from the description, closing open sub-tasks, and later bulk edit.
- `tasks.create` and `tasks.createMany` resolve omitted fields of a sub-task with the inheritance rule of Decision 0145. The rule is one pure function in `contexts/tasks`; the Web app uses it to prefill and sends explicit values, while the CLI and Bots may omit them.

### Undo under concurrent edits

Group related writes by user action. Keep the affected IDs, prior values and evidence of which writes are still current. At apply time, including replay, `WorkspaceStore` checks permissions and those preconditions in the same transaction as the inverse changes. A retry must not apply the inverse twice. A conflict rejects the whole batch with an explanation. Never overwrite a later edit or silently undo only part of a batch.

- For a move, restore the previous parent, order and effective Project only if the position still belongs to this action and the destination is still valid. Leave unrelated field edits intact.
- For a parent close and its optional follow-up, restore each changed Task's own previous status. A uniform `tasks.updateMany` patch cannot express this inverse. The 500 limit applies to the follow-up's open descendants. If exceeded, leave the parent change undoable and all descendants untouched.
- For paste and conversion, undo may remove only Tasks created by that action. Reject the batch if a Task has since been edited, moved or gained other work, including a new child or comment. Never apply an unchecked subtree delete. Undo of an ordinary deletion restores only its original deletion batch.

### Converting description items

Task creation belongs to `WorkspaceStore` and description edits belong to [CollabRoom](./0060-yjs-collaborative-rich-text-in-room-objects.md). Persist the conversion intent, stable source item identities, Task IDs and retry IDs before sending writes. Reuse the existing outbox and Yjs persistence. Reserve the same source items only once across clients, even when concurrent attempts have different mutation IDs.

Create the batch idempotently, then replace only the matching source items in Yjs. Offline previews must reconcile to the confirmed IDs. Creation failure leaves the source intact. Resume unfinished work after disconnect or restart, including a lost acknowledgement from either system. If an item changed incompatibly, preserve the edit and report the conflict with a path to recover the created Tasks. Apply the same recovery rules to Undo. Check the batch and the target mentions before reverting, restore only the converted text, and preserve unrelated edits. Do not assume a transaction spans both stores.

### Replica upgrades

Version the Task row and mutation contracts across Web, Desktop and both Host daemon implementations. On an incompatible cached schema, obtain a fresh snapshot even with a current sync cursor. Preserve pending writes across the refresh and replay them once. Migrate queued parent edits to `tasks.move` only when their full intent can be preserved. Otherwise report the conflict and keep the input recoverable.

Require explicit subtree-delete support before a delete can affect descendants. A legacy ID-only request, including one replayed from an old outbox, must never silently expand to a subtree delete. Reject unsafe requests with an actionable upgrade or retry message.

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
