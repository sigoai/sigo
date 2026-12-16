---
status: accepted
---

# Task Labels Are a Workspace Vocabulary; a Task Holds a Set of References

Date: 2026-12-16. Decided by the agent on delegation from the owner under the brief "best user experience, no legacy constraints, large changes are fine, follow best practice, and look at Linear and Multica when unsure". Builds on [ADR-0059](./0059-local-first-workspace-sync.md) and the undo rules of [ADR-0074](./0074-sub-task-tree-in-workspace-store.md). Interaction rules are in [Design Decision 0147](../design/decisions/0147-task-labels.md).

Labels are the first Task property that holds several values, and the first vocabulary that members and agents both extend. Two things make them hard here. Per-field last-writer-wins loses a label when two people add different ones at once, and a local-first client can create, rename, or use a label that someone else has just merged or deleted. We read the schemas of Linear, Multica, Plane, and Huly before choosing.

## Decision

### Scope

- A label belongs to a Workspace and can be put only on Tasks. Linear and Multica both give each kind of object its own vocabulary; if Projects ever need labels they get a separate one, because `Safari` and `Q3` do not belong in one picker.
- `contexts/tasks` owns labels, label groups, and assignments. They live in `WorkspaceStore` and sync like other Task content.

### Model

- `task_labels`: `id`, `name`, `name_key`, `description`, `color`, `group_id`, `merged_into_id`, `archived_at`, `deleted_at`, and who created and last changed it.
- `task_label_groups`: `id`, `name`, `name_key`, `selection` (`one` or `many`). A group is its own entity, not a label with an `is_group` flag, so a group can never be put on a Task and groups can never nest.
- `task_label_assignments`: `(task_id, label_id)` primary key, with an index on `(label_id, task_id)`.
- `TaskRow` carries `labelIds`, the stored references, so a replica filters and draws a row without a join. Names and colors are never copied into Tasks, so a rename is one row for everyone.
- `name_key` is the name after NFKC, trimming, collapsing spaces, and case folding, computed in code because SQLite `LOWER` handles only ASCII. It is unique in the whole Workspace among labels that are neither merged nor deleted; archived labels keep their name. A name is therefore enough to identify a label in the CLI.
- `color` is one of the eight `label-*` tokens, never a hex value, so every label stays legible in both themes.
- Limits: name 50 characters, description 255, 500 labels and 50 groups per Workspace, 20 labels per Task.

### Writes are differences, not lists

- `tasks.create` takes `labelIds`. `tasks.update` and `tasks.updateMany` take `addLabelIds` and `removeLabelIds`. No mutation replaces the whole set.
- The last write wins per label on a Task, so two people adding different labels both succeed.
- The sync client gains a set operation for optimistic rows. A whole-array patch would hide another member's label until the write is acknowledged.
- Adding a label from a group with `selection: one` removes that group's other labels from the Task in the same transaction. If one write names several, the last one stays.
- Switching a group to `one`, moving a label into such a group, or merging can leave a Task with two labels from it. These are kept until someone changes the group's label on that Task. No background job chooses for people.

### Merge, archive, and delete are one-row writes

- **Merge** sets `merged_into_id` on the source. Assignments are not rewritten; readers follow the pointer. Merging is instant at any size, its undo clears the pointer and is exact, and a write queued offline against the source still lands on the target. The target must be a live label, so a cycle cannot form.
- **Archive** hides a label from pickers and suggestions. Tasks keep it, and filters still find it. The store accepts an archived label from a write made offline; pickers and the CLI do not offer it.
- **Delete** sets `deleted_at` and hides the label everywhere. It can be restored for 30 days with its Tasks intact, then the purge alarm removes the label, the labels merged into it, and their assignments. If its name was taken in the meantime, restoring asks for a new one.
- One pure function, `resolveTaskLabels`, turns `labelIds` into the labels a Task shows: follow merges, drop deleted and unknown ids, remove duplicates, sort. Every client, the CLI, and Bots use this rule, with fixtures shared by the TypeScript and Rust implementations. Removing a label removes every stored id that resolves to it.

### Same name, created twice

When a create arrives with a name that already exists, the store records the new id as already merged into the existing label and returns the existing one. Two people who create `Bug` offline end with one label and no error, and writes queued against either id work. Renaming onto a taken name is refused and offers a merge instead.

### Permissions

The Owner and Members create, edit, group, merge, archive, delete, and restore labels. Guests read. This replaces the Owner-only rule of Design Decision 0072: each of these actions can be undone exactly, and a label that only one person may fix stays wrong.

### Agents

- Agents use labels through the `sigo` CLI, by name. An unknown name fails with the closest existing labels and never creates one. `sigo label create` is separate and refuses a near-duplicate unless told to allow it.
- A label's description says when to use it. It is data written by members, never an instruction to an agent, the same as a Project brief.
- Labels an agent adds take effect at once. There is no approval queue and no confidence score; [ADR-0077](./0077-task-writes-record-the-acting-agent.md) records which agent made the change and why.
- Sigo calls no model to suggest labels. Suggestions come from a pure local function over the replica.

## Considered Options

- **A JSON array on the Task, last writer wins.** Rejected: concurrent additions lose labels.
- **Assignments as their own synced collection.** Rejected: every row, filter, and group needs a client-side join, and 10,000 Tasks add tens of thousands of replica rows.
- **Rewriting assignments on merge and delete** (Linear and Multica both remove them on delete). Rejected: the cost grows with use, undo needs a separate record of who had what, and an offline write to the old label fails.
- **Labels without groups** (Multica, Design Decision 0072). Rejected: without exclusive sets people write `type/bug` by hand, and Multica users ask for scoped labels. Linear started with single-select groups and later added multi-select, so both exist from the start.
- **`key::value` names that imply a group** (GitLab). Rejected: a rename would silently change behavior.
- **Suggested labels that wait for approval** (GitHub, Linear). Rejected for now: adding a wrong label costs one key to undo, while a queue is new work for people.

## Consequences

- A merged label's row stays as long as its target does, and no client may read `labelIds` without `resolveTaskLabels`.
- Two labels of one name in different groups, which Linear allows, are not possible here.
- `TaskRow` and the mutation contract change together in the Web replica and the Host daemon's replica, under the replica upgrade rules of ADR-0074. The CLI and daemon part is written only in Rust ([ADR-0072](./0072-rust-host-daemon-and-sigo-cli.md)), after that port is on `main`.
