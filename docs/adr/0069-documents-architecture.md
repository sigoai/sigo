---
status: accepted
---

# Documents: Live Block Documents, Out-of-Band Comments and Suggestions, JSON Revisions

Date: 2026-12-14. Decided by the agent on delegation from the owner under the brief "best user experience, no legacy constraints, no technical debt, large changes are fine, best architecture and technology for this moment, sound domain split, think systemically", and accepted by the owner. Revises [ADR-0034](./0034-board-docs-and-designs.md), [ADR-0060](./0060-yjs-collaborative-rich-text-in-room-objects.md), and [Design Decision 0077](../design/decisions/0077-workspace-documents-screen.md).

Documents are the Workspace's knowledge base on Web and Desktop. The backend can already create, list, nest, and link Documents to Projects, and the CLI edits their bodies, but the Web has only a read-only Markdown preview. Before building the screen we surveyed closed products (Notion, Linear, Confluence, Google Docs, Coda/Superhuman Docs, Craft, Slite, Loop), the source of open products (Outline, Docmost, Plane, AFFiNE/BlockSuite, AppFlowy, Huly, Logseq DB, SiYuan, Notesnook, Anytype, Liveblocks), and the editor, CRDT, and sync ecosystem as of December 2026. The decisions below follow from that survey.

> Amended 2027-01-02 by [ADR-0136](./0136-the-path-names-the-page.md) (accepted, not built): a Document link is `/<address>/documents/<slug>-<shortId>`.

## Decision

### Stack

- Keep **Tiptap 3, Yjs 13.6, and `y-partyserver`** on one `CollabRoom` Durable Object per body. Loro (720 KB WASM, `loro-prosemirror` 0.4), Automerge (1.6 MB WASM, binding 0.2), Lexical (collaboration "not production ready"), Plate (v54 in beta), and Yjs 14 (`@y/y` release candidate, attribution APIs "not finalized") are not ready; no surveyed open product uses Loro or Automerge for documents. Only `@sigo/collab` imports Yjs or `y-tiptap`, so Yjs 14 can be adopted in one place. A Yjs 14 spike is planned for the first half of 2027.
- Tiptap's paid features (Comments, Snapshots, Snapshot Compare, Tracked Changes, AI Toolkit) are not used: they require Tiptap Cloud. Drag handle and unique IDs are MIT since 2025-06 and are used.
- Web and Desktop run the same code. Desktop gets no native storage or search path.

### Bounded context

- New `contexts/documents` (contract, client, headless, server), symmetric with `contexts/tasks`. It owns the Document tree, trash, revisions, comment anchors, Suggestions, backlinks, search, and the Bot read and edit API. `contexts/workspaces` keeps the container, membership, and the sync kernel. Document data stays in the Workspace's `WorkspaceStore` so cross-entity rules (Project inheritance, deletion, membership) commit in one transaction. The Document code now in `contexts/workspaces` moves.

### Blocks and identity

- Every block in the shared schema carries a stable `blockId` (`@tiptap/extension-unique-id`), regenerated on duplicate and on paste only when the ID collides and checked for uniqueness by the room. Task descriptions and Project briefs share the schema and get block ids too.
- Block set: paragraph, headings 1-3, bulleted, numbered, and to-do lists, toggle, quote, callout, code with syntax highlighting, divider, image, and table (cells hold inline content only, no merged cells). Inline: marks, links, and **mention chips** for a member, Task, Document, or Project that show the live title and status. A chip is a link, never an embedded editable object (ADR-0034).
- A Document's **title is part of its collaborative body** (a dedicated top-level Yjs `title` fragment alongside the `default` block fragment, keeping the ProseMirror block schema identical across Documents, Task descriptions, and Project briefs, with the client `UndoManager` tracking both fragments), so concurrent typing merges like any text. `WorkspaceStore` keeps a derived title for the tree, search, and links, updated optimistically on the client and authoritatively by the room. When a Document is created with an initial `documents.title` (for example from the CLI) before any client edits the room, the room seeds the `title` fragment once on first load. This revises ADR-0060, which kept Document titles in `WorkspaceStore`.
- Documents have an optional icon. No covers.
- Markdown stays derived, never edited. The dialect is GFM: callouts as GitHub alerts (`> [!NOTE]`), toggles as `<details>`, mentions as canonical Sigo links. The Bot-facing variant adds `<!-- block:<blockId> -->` before each block so Bots can address blocks.

### Live collaboration

- Editing is live for everyone with remote carets, selections, and presence avatars. There is no conflict dialog: Design Decision 0077's `Keep mine` / `Keep theirs` flow and its "no realtime cursors" scope are withdrawn.
- Sync state is always visible: `Offline`, `N changes pending`, and a persistent banner with `Retry` when a sync fails. A sync failure is never silent and never stops editing: changes keep saving on the device. Editing pauses only when the device itself cannot save them.
- **Room generations**: a room's identity carries a generation. When a room has no open connections (or is idle past the compaction window) and its Yjs state exceeds about 250 KB, the room flattens it into a fresh state under the next generation; if any idle sockets are still open when compaction runs, the room notifies and closes them so no updates encoded against the old Yjs clock apply to the new document. A client on an older generation receives `stale_generation`; comparing its local Yjs state against its last-synced base state, it replays only the blocks (and title) it actually added, edited, or deleted as block-level patches against the new generation instead of overwriting untouched blocks or dropping edits. The 512 KB cap stays; state size is measured per body. This prevents the history inflation that made Outline documents unopenable.

### Tree, trash, and links

- The tree lives in `WorkspaceStore`: `parentId` plus a jittered fractional-index string for sibling order, unlimited depth. A move carries its subtree; a child follows its root's Project (ADR-0064). The store refuses cycles in the same transaction and keeps a tree checksum so clients detect drift.
- Deleting a Document moves it and its subtree to trash for **30 days** (revises ADR-0034's 7 days, matching Tasks and Projects). The person who deleted it or the Workspace Owner restores it to its former parent, or to the top level with a notice when that parent is gone. No subtree skips the trash.
- Links are `?workspaces=<id>&document=<slug>-<shortId>`, resolved by `shortId` like Projects (ADR-0064). Because `documents.id` is a client-generated UUIDv7 whose first 12 hex digits are the 48-bit millisecond timestamp with zero randomness, a Document's `shortId` is its **last 12 hex digits** (`rand_b`, 48 random bits, unique in the Workspace). The `page` resource kind is removed without a compatibility path.
- **Backlinks**: each Document lists the Documents, Tasks, and Projects that mention it, derived from mention chips.

### Offline

- A device keeps a Document available offline for explicit reasons: recently opened, marked `Available offline`, or a descendant of an offline Document. A Document stays while any reason holds. Partially downloaded Documents are hidden, and reconnecting fetches only changed bodies. There is no fixed size budget. This replaces ADR-0060's "open once online first" rule for Documents.

### Search

- The server indexes each Document's derived title and text with SQLite FTS5 in `WorkspaceStore` and joins the existing cross-Workspace palette search. Offline, the client searches titles and the bodies of offline Documents locally (MiniSearch).

### Revisions

[ADR-0121](./0121-document-revisions.md) revises this rule. Document revisions use Tiptap JSON for all three body types. Earlier versions shows names and changes without numbers. Restoration preserves stationary blocks and adds a new revision.

### Comments

[ADR-0123](./0123-comment-subjects-and-document-anchors.md) revises this section, the storage table and paste behavior. Documents own anchors and the comments context owns threads.

- A Document comment thread lives in `WorkspaceStore`, outside the body. Its anchor is a pair of Yjs relative positions plus the `blockId` and quoted text as a fallback. The editor renders the highlight as a decoration. Commenting therefore needs no write access to the body, so Guests comment while their room connection stays read-only.
- When the anchored text is deleted, the thread stays open, labelled `These words are gone:`, attached to its block or, if the block is gone, listed at the end. Threads are never resolved automatically.
- Threads sit in the right margin, collapse to markers on narrow windows, and have a panel with a resolved filter. Member mentions in comments notify through `Inbox`.

### Suggestions and Bots

- A **Suggestion** is a record outside the body: its author (a Bot and its owner), base revision, and operations addressed by `blockId` with the exact text each replaces. The editor renders it as inline additions and deletions. Rules follow Notion's agent suggestions: pending Suggestions never overlap; when anyone edits text a Suggestion covers, it becomes stale and can only be dismissed; members apply or dismiss each change or all at once. Applying closes a revision first and then writes one Yjs change in the room, attributed to the Bot, its owner, and the member who applied it.
- Bots read the Bot-facing markdown with block ids and leave a **Read receipt** per revision. Bots write only through a server block-edit API that creates Suggestions and requires the base revision (Docmost's pattern); they never hold a socket or edit the body directly.
- A human suggesting mode is deferred. When built, it creates the same Suggestion records and never stores suggestion marks in the body.

### Delivery order

1. Foundation: block ids, `contexts/documents`, tree and trash, Documents tab with tree and editor, full block set, title in the body, mention chips and backlinks, live presence, room generations, links, offline reasons, sync status, search.
2. Revisions and comments.
3. Bot reading, read receipts, Suggestions, and the block-edit API.
4. Human suggesting mode.

The `DeskWorkspaceDocuments` board is updated before each stage's UI is built.

### Storage and domain model

**Tiers.** `WorkspaceStore` (one SQLite Durable Object per Workspace) holds the tree, derived content, search, comments, Suggestions, read receipts, backlinks, and revision metadata. `CollabRoom` (one per body) holds only the Yjs log, snapshot, and generation. R2 holds oversized revision bodies and attachments. Clients keep the existing Workspace replica and Yjs cache in IndexedDB plus two device-only stores. D1 holds nothing for Documents.

**`WorkspaceStore` tables** (forward-only; the current `documents` table is rebuilt):

| Table                                                  | Holds                                                                                                                                                                                                                                                                                                           | Synced                             |
| ------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------- |
| `documents`                                            | id (client UUIDv7), `short_id` (last 12 hex digits of `id`, unique), `parent_id`, `sort_key` (jittered fractional index), `project_id` (roots only, enforced by `CHECK`), derived `title`, `icon`, creator, `last_edited_by` / `_at`, soft-delete fields, `delete_root_id` (indexes use the `document_` prefix) | Yes, as the tree. No body content. |
| `document_contents`                                    | Derived `markdown`, `plain_text`, block and word counts, the revision it was derived at                                                                                                                                                                                                                         | No. Read by Bots, search, export.  |
| `document_search`                                      | FTS5 over title and body, text pre-segmented with `Intl.Segmenter` so CJK words are searchable; the client uses the same segmenter for MiniSearch                                                                                                                                                               | No                                 |
| `document_events`                                      | Activity: created, moved, project changed, deleted, restored, revision restored, Suggestion applied; actor type, actor, on behalf of                                                                                                                                                                            | No (queried)                       |
| `document_comment_anchors`                             | One range per shared thread with relative positions, block ID, quote, state and generation (ADR-0123).                                                                                                                                                                                                          | Yes                                |
| `document_suggestions` / `document_suggestion_changes` | Base revision, Bot and owner, context; per change: op, `block_id`, `expected_text`, room-computed anchors, Tiptap JSON content, state, decision, applied revision                                                                                                                                               | Yes                                |
| `document_reads`                                       | Bot, owner, revision, context (Task attempt or Bot turn)                                                                                                                                                                                                                                                        | No (queried)                       |
| `document_backlinks`                                   | Target Document, source type and id; replaced wholesale on each settle                                                                                                                                                                                                                                          | No (queried)                       |
| `collab_revisions` (shared by all bodies)              | Per-entity number, optional name, trigger, `restored_from`, editor schema version, Tiptap JSON inline or `r2_key`, editors with on-behalf-of                                                                                                                                                                    | No (queried)                       |
| `collab_attachment_refs`                               | Uploaded attachment registry (`uploaded_at`, `unreferenced_since`) and references across all live bodies and retained `collab_revisions` for weekly mark-and-sweep after 30 unreferenced days                                                                                                                   | No                                 |
| `ws_rooms.generation`                                  | Current room generation per body                                                                                                                                                                                                                                                                                | No                                 |

Three deliberate splits: body content stays out of `documents` so syncing the tree never ships bodies; `parent_id` and `sort_key` are one last-writer-wins field group (`position`) so concurrent moves cannot combine one move's parent with another's order; `delete_root_id` lets a restore bring back exactly what one deletion removed.

**`CollabRoom`.** The existing `collab_meta`, `collab_snapshot`, and `collab_update_log` stay; `collab_meta` gains `generation` and `schema_version`. A generation change happens inside the same Durable Object; clients present their generation on connect and receive `stale_generation` when it differs.

**Client.** The Workspace replica gains the `documents`, `document_comment_anchors`, `comment_threads`, `comments`, `comment_reactions`, `document_suggestions`, and `document_suggestion_changes` collections, and the outbox supports generic field-group patches so optimistic `position` (`parent_id` + `sort_key`) and local Yjs title projections compose without overwriting unrelated columns. Local Yjs persistence records each body's `generation` and last-synced base state for `stale_generation` block replay. New device-only IndexedDB stores: `document_offline_reasons` (`recent` keeps the last 50 Documents or 30 days, `pinned`, `inherited`) and `document_search_index` (debounced serialized MiniSearch per Workspace).

**Aggregates.** `Document` (tree position, Project link, icon, lifecycle) and its tree invariants are enforced by the store transaction. The body and its revisions belong to Collab, shared with Task descriptions and Project briefs. Each shared thread on a Document has one Document-owned anchor. `Suggestion` owns its changes. `DocumentRead` is append-only. Contents, search, and backlinks are read models rebuilt from the body. Offline availability exists only on a device.

**Events and flows.** `BodySettled` (room, two seconds idle) updates the title projection, last editor, contents, search row, backlinks, thread anchor states, and attachment references. `RevisionClosed` writes `collab_revisions`. On compaction the room re-encodes every thread and Suggestion anchor before flattening. Applying a change runs store (check `pending`), then room (checkpoint revision, one Yjs change), then store (mark `applied`); a failure before the last step leaves the change `pending` and retryable. Deleting stamps every live node in the subtree with one `delete_root_id`, switches all affected open rooms to read-only without disabling reconnect (so an immediate undo or restore re-enables live editing seamlessly), hides soft-deleted sources from backlink queries, and schedules a 30-day alarm to purge rows, room storage, and unreferenced R2 objects.

**Permissions.** Owners and Members create, move, edit, delete, restore (the deleter or the Owner), apply, dismiss, and name or restore revisions. Guests read and comment. Bots read through the Bot API and only propose Suggestions.

**Capacity.** Ten thousand Documents of about 30 KB put roughly 0.6 to 1 GB of derived content and index in `WorkspaceStore`, well under the 10 GB Durable Object limit. If a Workspace outgrows that, search moves to its own store.

## Considered Options

- **Switch to BlockNote.** Notion-style blocks out of the box and early Yjs 14 suggestion support, but block-only schema control, AI and export packages under GPL or a commercial license, and a schema we would no longer share with Task descriptions. Rejected.
- **Loro or Automerge.** Better rich-text merge semantics, but immature ProseMirror bindings and large WASM. Revisit in 12 months.
- **Keep Yjs update logs forever as history** (per-update attribution, closer to Yjs 14). Rejected: unbounded growth, and it fights room generations. Per-update attribution can come with Yjs 14.
- **Comments as marks in the body** (Outline, Docmost, Liveblocks). Rejected: commenting would require write access to the body, contradicting read-only Guests who can comment.
- **Bots edit the shared document live and show a diff** (Liveblocks AI toolbar). Rejected: collaborators see unaccepted text, and a bad edit needs recovery (Confluence Rovo reports).
- **Title as a `WorkspaceStore` field.** Rejected: last-writer-wins on a whole string loses characters when two people type the title at once.
- **Depth limit** (Linear's 5 levels). Rejected: Linear limits depth because its documents attach to many contexts; ours live in one tree.

## Consequences

- Design Decision 0077 must be revised for live editing, sync status, `These words are gone:`, per-change Suggestions, the block set, chips, and backlinks; the board drops the `conflict` state.
- Adding block ids and tables to the shared schema changes Task descriptions and Project briefs; existing bodies are migrated once by the room on load.
- Because `documents` sync rows no longer carry `markdown`, the Host daemon's Workspace replica syncs metadata only, `sigo document view` reads derived markdown via `documents.get` (and `--web` uses `document=<slug>-<shortId>`), and the CLI's checked block saves address blocks by `blockId`.
- Mobile is out of scope, but the schema and contracts are shared so it can follow.
