---
status: accepted
---

# Manual Order Is One Workspace-Wide Task Order, Separate from Sub-task Order

Date: 2026-12-19. Decided by the agent on delegation from the owner under the brief "best user experience, no legacy constraints, no technical debt, large changes are fine, follow best practice". Builds on [ADR-0059](./0059-local-first-workspace-sync.md) and [ADR-0074](./0074-sub-task-tree-in-workspace-store.md). Interaction rules are in [Design Decision 0155](../design/decisions/0155-task-drag-and-drop.md).

Task lists and Kanban can only sort by a property, so nobody can put Tasks in the order they mean to work on them, and dragging a card inside a Kanban column does nothing. ADR-0074 gave Tasks a `sort_key`, but it orders only the sub-tasks of one parent; top-level Tasks have none. A Kanban column mixes top-level Tasks and sub-tasks of unrelated parents, and a sibling key cannot say that a sub-task comes before a Task outside its tree. So Tasks get a second, independent order.

## Decision

- Every Task has a **Manual order** key: one fractional-index string per Task, shared by every member and every view of the Workspace. A list or Kanban whose ordering is `Manual` sorts by it; every other ordering ignores it. Linear models issues the same way (`sortOrder` beside `subIssueSortOrder`).
- The existing `sort_key` is renamed `sub_task_order_key` (`subTaskOrderKey` in TypeScript and the replicas) and keeps its meaning from ADR-0074. Moving a Task in Manual order never changes its Sub-task order, and the reverse.
- The new column is `manual_order_key TEXT NOT NULL` on `tasks` in `WorkspaceStore`. Keys come from `generateSortKeyBetween` in `@sigo/workspaces/contract`; ties compare by Task `id`, so two offline clients that pick the same key still agree on one order.
- A new Task gets a key before the Workspace's first key, so it appears at the top of every Manual column it falls into. A move sends the new key computed from its visible neighbours; a batch move sends one key per Task and keeps their relative order.
- The migration fills `manual_order_key` for every live Task in the order of the default list ordering (priority, then last updated, newest first), so switching a view to `Manual` first shows what people already saw.
- When a key grows past 64 characters, `WorkspaceStore` rebalances the Workspace's keys in one transaction and broadcasts the changed rows like any other change. Clients never rebalance.
- Dragging never reparents. The tree changes only through the parent controls of [Design Decision 0145](../design/decisions/0145-sub-tasks.md).

## Considered options

- **Extend `sort_key` to top-level Tasks.** One key cannot order a sub-task against Tasks outside its parent, and reordering the board would scramble sub-task lists.
- **A per-person or per-view order.** Everyone would see a different board, every member would need personal storage, and handing work over would lose its order. Shared order matches how a team plans.
- **Integer positions.** Every move rewrites many rows and conflicts offline; fractional keys change one row per moved Task.

## Consequences

- Task rows change in every replica together: the Web replica, the Host daemon's Workspace replica, and its Rust port (`crates/sigo-workspace-replica`), plus the replica upgrade in `@sigo/workspaces`.
- Sub-task code, fixtures, and tests move to the new field name in the same change; no alias for `sort_key` is kept.
