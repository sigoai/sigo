---
status: accepted
---

# Yjs for Collaborative Rich Text in One Room Object per Document

Date: 2026-12-11. Decided by the owner. Revises [ADR-0034](./0034-board-docs-and-designs.md) ("editing is multi-user but not live", the revision-and-merge model) and the description conflict policy of [ADR-0059](./0059-local-first-workspace-sync.md).

Documents and Task descriptions are rich text that several people, and Bots through Suggestions, edit at once, online and offline. A revision-and-merge model makes people resolve conflicts that a text CRDT resolves by itself, and it cannot show live cursors. So every rich-text body (a Task description now, a Document and a Project brief later) is a Yjs document. Each body is served by its own SQLite-backed Durable Object, `CollabRoom`, in `sigo-server` and reached on the API origin (`/v1/workspaces/:id/rooms/:roomId`): it holds the Yjs update log and compacted state, speaks the Yjs sync and awareness protocols over a hibernating WebSocket, and is built on `y-partyserver`. The editor is Tiptap with its Yjs collaboration and caret extensions; clients keep Yjs state in IndexedDB so offline edits merge on reconnect without any conflict prompt.

## Split between the two sync systems

- **Structured data** (Task properties, statuses, membership, Document titles and tree) stays in `WorkspaceStore` with per-field last-writer-wins ([ADR-0059](./0059-local-first-workspace-sync.md)).
- **Rich text bodies** live only in `CollabRoom`. After edits settle, the room writes a markdown snapshot back to `WorkspaceStore`; that snapshot feeds the local replica, search, list previews, and what Bots read. Markdown is derived, never edited directly.
- **History**: a revision closes when the body has had no edits for five minutes or the room empties; it stores the markdown snapshot and every Account or Bot that edited since the previous revision. Restoring one replaces the document content through a new Yjs change, so history never rewrites the log.
- **Durability**: every Yjs update a room accepts is appended to the room's SQLite log before it is broadcast. The debounced save only compacts the log into a snapshot, so evicting or restarting the object loses nothing.
- **Seeding**: only a room turns markdown into Yjs, and only once, when it has no state and the body was written as markdown (created by a Bot, the API, or an import). Clients never seed a document from markdown, and a client that creates a Task sends no description markdown; its Yjs document reaches the room on the first sync.
- **One schema**: the editor schema (the Tiptap extensions) is defined once in the collaboration module and used by the client editor and by the room for Yjs-to-markdown snapshots and markdown-to-Yjs seeding, restores, and applied Suggestions. Unsupported markdown is kept as plain text, never dropped.
- **Addressing**: a room is named by its Workspace and body (`<workspaceId>/task-description:<taskId>`) and is reached at `/v1/workspaces/:id/rooms/:roomId`.
- **Access**: on connect a room verifies the Account session itself and asks its `WorkspaceStore` for the person's role and the body's state; non-members and deleted Tasks are refused, Guests are read-only. There is no separate token. `WorkspaceStore` records every room it has created and which are open. When a member is removed or their role changes, or a Task is deleted, restored, or purged, or the Workspace is deleted or purged, it calls each affected room to close connections, switch them to read-only, or delete its storage. Awareness names are set by clients and not verified, which is acceptable among members.
- **Size**: a body's Yjs state is capped (512 KB); edits beyond the cap are refused and the editor says so.
- **Bots** never hold a live socket: an applied Suggestion becomes one Yjs change written by the room, attributed to the Bot and its owner.

## Considered Options

- **Loro.** Better rich-text merge semantics (Peritext-style marks, no interleaving) and built-in version history, but its ProseMirror binding (`loro-prosemirror` 0.4) is pre-1.0 and has no Tiptap collaboration extension or Durable Object server. Revisit if those mature; the room boundary keeps a switch local to one module plus a data migration.
- **Automerge 3.** Its ProseMirror binding (`@automerge/prosemirror` 0.2) is early.
- **Electric (Postgres Sync, Durable Streams).** Needs Postgres or Electric's hosted streams; it does not run on D1 and Durable Objects and would break single-account self-hosting.
- **Hosting Yjs inside `WorkspaceStore`.** Simpler access checks, but one object would hold every open document of a Workspace in memory and serialize all typing across it; one room per body is the standard shape and scales per document.
- **Keep revision-and-merge (ADR-0034).** Rejected: overlapping edits still ask people to choose `Keep mine` or `Keep theirs`, and there is no live presence.

## Consequences

- Ordinary live editing relies on Yjs convergence without a conflict prompt. The detached Document CLI saves checked block changes against its live editor base. It asks for a choice if another editor changed a block the CLI also changed.
- A Task created offline creates its Yjs document on the client. Yjs state for open Tasks is prefetched in the background; a closed Task's description never opened on this device needs one online open before it can be edited offline.
- Yjs is a long-lived data format: changing CRDT later means migrating every body, so the editor and room code access Yjs only through one collaboration module.
