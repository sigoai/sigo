---
status: accepted
---

# Local-First Workspace Content in One Durable Object per Workspace

Date: 2026-12-11. Decided by the owner. Applies to Tasks first; Projects, Documents, and Designs live in the same store and sync over the same channel. Revises [ADR-0003](./0003-drizzle-on-d1.md) for Workspace content.

Task lists, filters, grouping, Kanban, and keyboard actions must respond with zero network latency and open with content already on screen, so each client keeps a local replica of a Workspace's content and queries it locally. Workspace content grows without bound (Tasks, events, Documents and their revisions), while one D1 database is capped at 10 GB and serializes every write from every Workspace. So each Workspace's content lives in its own SQLite-backed Durable Object, `WorkspaceStore`, which is the single writer, the change log, and the WebSocket hub for that Workspace. D1 keeps the control plane only. Large bodies go to R2.

## Split of data

- **D1 (control plane, one database per deployment)**: Accounts, the Workspace registry (id, name, key, Owner, deleted state), key aliases, memberships and roles, invitations, invite links, access requests, ownership transfers, and plan counts. Workspace content never goes here.
- **`WorkspaceStore` Durable Object (one per Workspace, in `sigo-server`)**: Tasks, statuses, Task events, Document revisions, and later labels, comments, Projects, Documents, and Designs; the per-Workspace `seq`, the Task number counter, the change log, and the idempotency record of applied mutations. It keeps a roster of members and roles pushed from D1.
- **R2 (`sigo-cloud`)**: attachments and any revision body above a size threshold, under `workspaces/<id>/`.
- **Client (IndexedDB)**: one replica per Workspace with its `seq` cursor and an outbox of unsent mutations.

## Sync protocol

- A client opens one hibernating WebSocket to each Workspace's `WorkspaceStore` on the API origin (`/v1/workspaces/:id/sync`), which `sigo-server` hands to the object. Relay stays admission and transport for environments only and never holds Workspace content ([ADR-0040](./0040-separate-api-and-relay-origins.md)); the roster push is an in-process call inside `sigo-server`. On connect it sends its `seq`; the object replies with the changes since then, or with a full snapshot (streamed) when the cursor is older than the retained window.
- Mutations travel on the same socket as oRPC calls (contract-first per [ADR-0044](./0044-contract-first-orpc-for-workspace-apis.md), over oRPC's WebSocket hibernation adapter), each with a client-generated `mutationId`. The object applies a mutation in one SQLite transaction (content row, event, change log entry, `seq` + 1), acknowledges it with its `seq`, and broadcasts the change to every other socket. An HTTP route to the same handler serves clients without a socket.
- Writes apply to the local replica first, enter a persisted outbox, and replay in order after reconnecting, so writes work offline. A replayed write the object rejects (access revoked, Task deleted) is reverted locally and reported in an undoable toast. Replays are idempotent by `mutationId`.
- The replica holds every non-deleted Task row of the Workspace, descriptions and closed Tasks included. Document revisions load on demand while online. The Task timeline is fetched on demand and cached. Task comments are in the replica as well, but a session holds in memory only those of the Tasks that are open ([ADR-0112](./0112-task-comments-threads-and-per-person-updates.md)).

## Membership and authority

- D1 stores control-plane rows. Under P4, admission also requires an exact match with the last confirmed state in the independent `WorkspaceGrants` object (SIGO-1518). Account authentication remains separate. A restored roster, even one with a higher version, never grants access by itself.
- Each grant change records an intent before the D1 write. While the outcome is uncertain, the entire affected Workspace stays closed, including both parties to a transfer. The Worker checks the resulting grants against the intended change and confirms the state before pushing a roster. A known refusal can release the fence only if grants are unchanged.
- The store checks membership on each mutation. A removal closes the removed person's sockets and the client clears its replica. Live room messages and sync requests recheck authorization. Guests retain the comment and review capabilities defined by the current contract.
- Deletion hides the Workspace. Only a matching permanent decision in D1 and the independent journal allows destructive cleanup. The alarm cannot make that decision.

## Conflict policy

- Scalar Task properties (title, status, priority, owner, due date, and later ones) are last-writer-wins per field, in the object's apply order. They do not carry the whole-row `version` check from [ADR-0045](./0045-workspace-identity-key-aliases-and-membership.md).
- Rich text bodies (the Task description, later Documents and Project briefs) are not synced here. They are Yjs documents served by `CollabRoom` objects ([ADR-0060](./0060-yjs-collaborative-rich-text-in-room-objects.md)), which write a markdown snapshot back to this object.

## Considered Options

- **One shared D1 database with a change log and a notify-only Durable Object.** Rejected: one database caps every Workspace's content together at 10 GB, serializes all writes across Workspaces, and needs a second hop to notify clients.
- **One D1 database per Workspace.** Rejected: Workers cannot bind databases created at runtime, so every query would go through the REST API.
- **Postgres through Hyperdrive with a Postgres sync engine (Zero, ElectricSQL).** Rejected: adds an external database and breaks one-click self-hosting on a single Cloudflare account ([ADR-0002](./0002-accounts-and-relay-replace-invites.md)).
- **Server-authoritative reads with optimistic mutations.** Rejected: every filter and view switch waits on the network, and nothing works offline.

## Consequences

- A Workspace is limited to one object's storage (10 GB) and write throughput, which is far above any single team's Task and Document volume; Workspaces scale out independently.
- There is no server-side query across Workspaces. A cross-Workspace view (such as Tasks in `Inbox`) is computed on the client from its replicas, or each object pushes per-person summaries to D1.
- Each object migrates its own schema on first access after a deploy, inside `blockConcurrencyWhile`; migrations must be forward-only and fast. SQLite point-in-time recovery covers one object for 30 days. [ADR-0129](./0129-workspace-recovery.md) defines recovery across the Workspace, its rooms, access rules, files and clients.
- Analytics and admin views read exported events, never live object storage.
