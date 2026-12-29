---
status: accepted
---

# Earlier versions of a Document, Task description or Project brief

Date: 2026-12-29. Decided by the owner in SIGO-1434, including the block alignment decision in SIGO-1436. Revises the history rule in [ADR-0060](./0060-yjs-collaborative-rich-text-in-room-objects.md) and the Revisions section of [ADR-0069](./0069-documents-architecture.md).

## Why block identity matters

A person can restore an old version while someone else types in another paragraph. Markdown loses block IDs. Even with Tiptap JSON, passing a freshly parsed document to `updateYFragment` can rewrite existing Yjs elements by position. In the SIGO-1436 test, restoring A B C D to B C A D produced exactly the requested JSON, yet concurrent typing in B and C appeared in C and A. A cursor follows the Yjs item that holds the text. Copying a block ID onto that item does not move the cursor to the intended text.

## Restore

P1 takes precedence over the simplicity of a whole-document update (P3). Match top-level blocks by stable ID and compatible node type. Keep a longest subsequence in the same relative order. Leave equal nodes in that subsequence untouched and use `updateYFragment` on each changed node. Remove deleted blocks and insert moved, new or retyped blocks from the target JSON. A moved block keeps its application ID but can have a new Yjs identity. Apply a Document title change in the same update. Check the resulting content against the target before accepting the update.

An identical version does nothing. Otherwise the room checkpoints any outstanding edits and returns that checkpoint's ID for Undo. Generate the forward update on a copy of the current state, check the 512 KB limit, append to the log, apply and broadcast. Do not yield between generation, append and application. Keep the Task write reservation and queue. A successful restore adds a revision attributed to the restoring member with a reference to the source. Undo restores the checkpoint through the same path. The live log always moves forward.

## One history per body

The room owns live edits and when to close a revision. Only WorkspaceStore owns the history (P2). Each revision records the Tiptap body, editor schema version, plain Document title when applicable, editors with saved names, cause (`start`, `edit` or `restore`), optional source and optional name. Compare top-level IDs with the preceding revision to count additions, changes and deletions. Record changes to relative order and title separately. Skip duplicate edits.

On first load, record existing nonempty content once if history is empty. Retry a failed start on the next load without blocking the editor. Close edits after five quiet minutes, when the room empties, after 30 minutes of continuous work, before a restore or when naming Now. Collapse whitespace in names, trim them and limit them to 80 characters. An empty name removes the label.

Keep everything for 30 days. After that, keep the last revision per room per UTC day and all named and restored versions. When dropping a revision, merge its editors into its immediate successor and clear that successor's summary. Earlier versions then shows "Edited". WorkspaceStore cleans up in daily batches. Retained bodies count toward attachment references.

## Migration and rollout

P4 requires a migration and an explicit HTTP contract. Rebuild `collab_revisions`, queue external markdown bodies for deletion and leave live documents untouched. Store JSON inline through 32 KB and in R2 above that limit. Purge the objects and pending keys with the entity or Workspace. Confirm loss of old markdown history is acceptable before deploying.

Apply [ADR-0090](./0090-versioned-workspace-sync-contract.md) to revision HTTP routes. Missing or incompatible `Sigo-Collab-Contract` returns HTTP 426 with `upgrade_required` and the required version. Release Desktop before Service in the same rollout. Older Desktop builds only show a loading error. The WebSocket notification invalidates the first page of an open history panel. Older clients ignore unknown messages.

## Earlier versions

Members including Guests can list and read versions of accessible bodies. Only Owners and Members can restore or name them. The list starts with Now and pages backward in groups of 50 by revision number. Numbers stay internal. A detached read-only editor renders the selected version and highlights changes from its predecessor by block and then by text. The live editor remains connected. Task descriptions, Documents and Project briefs share this experience on Web and the Desktop web surface.
