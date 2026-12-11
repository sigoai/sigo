---
status: accepted
---

# Yjs for Collaborative Rich Text in One Room Object per Document

Date: 2026-12-11. Decided by the owner. Revises [ADR-0034](./0034-board-docs-and-designs.md) ("editing is multi-user but not live", the revision-and-merge model) and the description conflict policy of [ADR-0059](./0059-local-first-workspace-sync.md).

Documents and Task descriptions are rich text that several people, and Bots through Suggestions, edit at once, online and offline. A revision-and-merge model makes people resolve conflicts that a text CRDT resolves by itself, and it cannot show live cursors. So every rich-text body (a Task description now, a Document and a Project brief later) is a Yjs document. Each body is served by its own SQLite-backed Durable Object, `CollabRoom`, in `sigo-server` and reached on the API origin (`/v1/workspaces/:id/rooms/:roomId`): it holds the Yjs update log and compacted state, speaks the Yjs sync and awareness protocols over a hibernating WebSocket, and is built on `y-partyserver`. The editor is Tiptap with its Yjs collaboration and caret extensions; clients keep Yjs state in IndexedDB so offline edits merge on reconnect without any conflict prompt.

## Split between the two sync systems

- **Structured data** (Task properties, statuses, membership, Document titles and tree) stays in `WorkspaceStore` with per-field last-writer-wins ([ADR-0059](./0059-local-first-workspace-sync.md)).
- **Rich text bodies** live only in `CollabRoom`. After edits settle, the room writes a markdown snapshot back to `WorkspaceStore`; that snapshot feeds the local replica, search, list previews, and what Bots read. Markdown is derived, never edited directly.
- **History**: each settled snapshot is a Description revision or Document revision with its authors; restoring one applies it as a new Yjs change, so history never rewrites the log.
- **Access**: a client opens a room with a short-lived capability minted by `WorkspaceStore` naming its Account and role. Guests get read-only rooms. Removing a member makes `WorkspaceStore` close that person's connections in every open room of the Workspace.
- **Bots** never hold a live socket: an applied Suggestion becomes one Yjs change written by the room, attributed to the Bot and its owner.

## Considered Options

- **Loro.** Better rich-text merge semantics (Peritext-style marks, no interleaving) and built-in version history, but its ProseMirror binding (`loro-prosemirror` 0.4) is pre-1.0 and has no Tiptap collaboration extension or Durable Object server. Revisit if those mature; the room boundary keeps a switch local to one module plus a data migration.
- **Automerge 3.** Its ProseMirror binding (`@automerge/prosemirror` 0.2) is early.
- **Electric (Postgres Sync, Durable Streams).** Needs Postgres or Electric's hosted streams; it does not run on D1 and Durable Objects and would break single-account self-hosting.
- **Hosting Yjs inside `WorkspaceStore`.** Simpler access checks, but one object would hold every open document of a Workspace in memory and serialize all typing across it; one room per body is the standard shape and scales per document.
- **Keep revision-and-merge (ADR-0034).** Rejected: overlapping edits still ask people to choose `Keep mine` or `Keep theirs`, and there is no live presence.

## Consequences

- There are no description or Document conflict prompts; three-way text merge is dropped.
- A Task created offline creates its Yjs document on the client. Yjs state for open Tasks is prefetched in the background; a closed Task's description never opened on this device needs one online open before it can be edited offline.
- Yjs is a long-lived data format: changing CRDT later means migrating every body, so the editor and room code access Yjs only through one collaboration module.
