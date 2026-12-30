---
status: accepted
---

# Comment subjects and Document anchors

Date: 2026-12-29. SIGO-1444 revises [ADR-0112](./0112-task-comments-threads-and-per-person-updates.md) and [ADR-0069](./0069-documents-architecture.md).

## One discussion per subject

The Document design repeats the Task rules for replies, reactions, mentions, resolution and retention. P3 favors extracting those rules now. The comments context owns them in WorkspaceStore. A thread has exactly one subject, identified by kind and ID. The subject provides existence and deletion checks, display information, work to perform when a thread starts, and a purge path. Tasks register first. Documents add an anchor in the transaction that opens the thread. Explainer threads stay with their version.

The first comment supplies the thread ID. A reply names only the thread and reopens it in the same transaction. A resolution can name a reply in that thread. A deleted opening comment leaves a placeholder while replies remain. After 30 days the store forgets the text and keeps enough identity for an offline reply to arrive. Guests can comment without writing to a body.

Followers and unread updates belong to the subject. The creator, commenters and people mentioned follow until they explicitly stop. A mention can still reach a person who stopped. A Task also has an Assignee and changes to track. Only comments generate Document updates. Each person's unread projection stays private under ADR-0113. The comments context migrates Task followers and unread items and republishes waiting mentions to the account Inbox.

## Anchors belong to Documents (P2)

A Document thread has one body range, possibly spanning blocks. It stores two Yjs relative positions, the room generation, the starting block ID, up to 500 characters of quoted text, and a state. A whole-block selection can have an empty quote. The title is outside the range. A thread has no creation revision, so revision pruning and restore never change the discussion.

The client and the room use the same resolver in Collab.

1. In the same generation, use the live relative positions if they still identify the range.
2. Otherwise look for the quote in the starting block by ID. A surviving range is anchored.
3. If the block remains but the text is gone, keep the quote and show `These words are gone:` at the block (`text_removed`).
4. If the block is gone, list the thread at the end (`detached`). Resolve again when the block returns.

The client supplies the initial anchor. Only the room writes it thereafter, including for resolved threads. At settle after two idle seconds it writes changed anchors only, skipping Documents without threads. Before compaction it resolves positions and then re-encodes them in the new generation. If the write fails, readers use the block and quote until the next settle repairs it. P1 favors this recovery over losing a discussion during concurrent edits.

Paste keeps a block ID unless it collides. Cut and paste therefore preserve identity, copying in the same Document gives the copy a new ID, and Duplicate always generates a new ID. The room checks uniqueness. Restore preserves the revision's IDs under ADR-0121.

## Contract and release (P4)

Workspace sync v5 replaces the Task comment collections and mutations. The comments namespace migrates threads, comments, reactions and mentions after Task migrations and moves attachment ownership. Kernel migration 11 discards retained v4 deltas and clears changes in receipts, preserving deduplication. Clients rebuild from a snapshot. The CLI keeps its Task-facing output.

The Service keeps serving version 4 while the latest published Desktop speaks it ([ADR-0090](./0090-versioned-workspace-sync-contract.md)), so the Service, Web, Desktop and CLI do not need one coordinated release. `apps/server/src/workspace-sync-step-v4.ts` converts Task discussions both ways. A version 4 client sees nothing of a Document discussion. The [release notes](../release-notes.md) cover rollout and Inbox changes.
