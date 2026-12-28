---
status: accepted
---

# Task Comments Are Threads in the Workspace Replica, and Updates Belong to One Person

Date: 2026-12-27. The owner left the decisions to the principles of [ADR-0091](./0091-engineering-principles.md), under the brief "ultimate user experience, no historical burden, no technical debt, large changes are fine, sound architecture, no over-engineering". Builds on [ADR-0059](./0059-local-first-workspace-sync.md), [ADR-0069](./0069-documents-architecture.md) and [ADR-0090](./0090-versioned-workspace-sync-contract.md). What people see is in [Design Decision 0215](../design/decisions/0215-task-comments.md).

Task comments exist in half. `WorkspaceStore` keeps a flat `task_comments` table, the `sigo` CLI writes to it, and every snapshot carries it, but no app reads it: a comment written from a terminal cannot be seen in Web or Desktop. There is no reply, edit, delete or resolve. The glossary lets a Guest comment, while the store refuses every mutation from a Guest. Nobody is told that someone wrote to them.

## Decision

### A thread is an entity (P2)

- `TaskCommentThread` owns `taskId` and its resolution. `TaskComment` belongs to one thread. The first comment of a thread opens it; the others are replies. There is one level, so a reply to a reply and a half-resolved thread cannot be stored.
- The resolution is one value: open, or resolved by a person at a time, optionally with one comment of the same thread as its conclusion.
- A comment keeps its author's Account id and name at the time of writing, so a `Former member` stays readable, and an optional `via`, the coding agent that wrote it for that person.
- Posting is one mutation with two shapes: start a thread on a Task, or reply to a thread. A reply reopens a resolved thread in the same transaction.
- The existing comments become threads of one comment each. `tasks.comment` is removed.

### Comments are part of the replica (P1)

- Threads, comments and reactions are synced collections with client-generated ids and optimistic writes through the existing outbox. Opening a Task never waits for its comments, and writing works offline.
- They are streamed after the Tasks in a snapshot, and the Task list is ready before they arrive.
- Every comment is synced and stored on the device, but a session holds only those of the Tasks that are open. All of them together in memory cost every page of a large Workspace a pause for garbage collection. The Task is the **partition** of a comment, so a comment carries its `taskId`.
- The body is Markdown, at most 65,536 characters. It is not a Yjs document: a comment has one author, and the last save wins.
- A write that is refused for good gives its text back to the draft it came from. It is never dropped with the optimistic row, and there is no state for a failed comment.

### Deleting hides at once and forgets later

- A delete stamps the comment and sends no body. A deleted comment stays as a placeholder only while its thread has other live comments; otherwise the thread leaves every replica.
- The person who deleted it may restore it. The store keeps the body for the 30 days a deleted Task has, then removes it.
- The body is also removed from the retained change log and the recorded mutation results when the comment is deleted, so a client that catches up never receives it. The queue of finished writes on a device lets go of it too, also when the comment was deleted or edited somewhere else.
- A reply that was written offline to a thread deleted meanwhile brings the thread back with its placeholder. Nobody loses text to someone else's delete.

### Each mutation names the lowest role that may send it (P2, P5)

- `WorkspaceContentModule.mutations` declares a role for each mutation, `member` when it says nothing. The kernel checks it in the one place where it now refuses every Guest.
- A Guest may post, react, resolve, follow, and edit or delete their own comments. An Owner may also delete anyone's comment, and nobody may edit another person's.
- Guests may upload attachments, because a comment may carry one. An upload that no body refers to is swept as today.

### Attachments of a comment are counted (P4)

- The weekly sweep reads known tables only and would delete the images of a comment after 30 days. The comment transaction writes its references through `syncEntityAttachmentRefs`, for posting, editing, deleting and restoring.
- The kernel offers the transaction to every module as `syncTextReferences`, so `tasks` does not know the tables of `collab`. The files of a comment are the last lines of its Markdown, which is why there is no collection for them.
- Attachments accept any file up to 25 MB. Everything except the image types of today is served as a download with `nosniff`, never inline.

### A mention is a link in the text, and a row in the store (P2)

- `@Mei` is stored as `[@Mei](sigo://member/<account id>)` and a linked Task as `[PAY-12](sigo://task/<task id>)`, the form that Documents already use. The label of a Task is only its key, because a title would be out of date with the next change. The apps show the names, titles and status of now.
- The transaction of a post or an edit reads these links and writes `task_comment_mentions`. A row stays when an edit takes the mention out, so the store can tell a person who is named for the first time from one who was named before.
- "Mentioned in PAY-41" is read from these rows with the events of a Task and is not an event of its own. It goes and comes back with the mention, its comment, and the Task of that comment.

### Updates belong to one person, and the store decides them

- `task_followers` says who follows a Task and is visible to members. The creator, the Task owner, everyone who comments and everyone mentioned follow it. Stopping wins over every automatic reason; a mention still arrives, once. That somebody stopped is known to the store only. Followers are in the partition of their Task, so a large Workspace does not load them with its Task list.
- A person has at most one **update** for each Task: the latest news or the latest mention that waits, when it came, since when somebody waits, the first unread comment in the order of the discussion, and how far it goes. It is there only while something is unread. Clients sync it as `task_updates`, with the Task list and not with the comments, because every list shows which Tasks are unread.
- The store keeps what an update is made of: `task_update_items` has one row for each person and each comment, status change or hand-over that is news to them, written in the transaction that causes it. Counting on the update itself would be wrong as soon as a comment is deleted, restored or edited. The items refer to the comment and hold no text. A status that is back where the person knew it is no news.
- An update quotes the start of its comment, because no list has comments in memory. The store keeps it once, beside the text of the comment. It changes and goes with that text, and deleting the comment takes it out of the change log and the receipts as well.
- A Task is read while somebody can see its page: the document, the native surface and its Desktop tab are all shown. `usePageOnScreen` is the one owner of that answer. Behind another tab nothing is read, and the page reads when it comes back.
- Reading says up to where: a device that was offline never reads something it did not show. A read item stays for a day, so that `Undo` can bring it back. Whoever replies to a thread has dealt with what was said in it.
- **The sync kernel learns an audience.** A change goes to everyone, as now, or to one Account. Broadcast, catch-up and snapshot all apply it. `task_updates` is private to its person and must not reach another member's replica.
- **Other Workspaces are a summary.** Only the open Workspace has a session, so after commit the store writes one row per person and Workspace to D1: the mentions that wait, one for each Task and the longest wait first, or none. The existing account Inbox endpoint returns them in a field of its own, because installed apps refuse an Inbox with a `kind` they do not know. The transaction that changes a mention notes whose row is out of date, and the store's alarm publishes it, again and again if that fails; D1 is never the authority. It named only the longest until SIGO-1425: the number of Workspaces counts each of them ([decision 0227](../design/decisions/0227-a-navigation-with-three-places.md)), so the rest are in an optional `later` list that an older row does not have, and a person gets at most 100. The row has no counts of other updates, because no app shows them and every ordinary comment would write one. It goes with its person, its comment, its Task and its Workspace.
- A person's own writes do not notify them, except a comment with `via`. An agent that finishes work and mentions the person it works for is the most useful notice of all.

### No shared comment domain yet (P3)

Tasks, Documents and Explainers share the composer, the comment body and the author line. They do not share tables or mutations: a Document thread is anchored in a Yjs body and an Explainer thread in a version. If the Document comments of ADR-0069 repeat the thread rules unchanged, that is the third use and the time to extract them.

### Contract

The threads change the shape of `task_comments`, so the sync contract is raised to version 3 in the first stage, and the Service, Web, Desktop and the CLI go out together (ADR-0090). Later stages only add collections and mutations.

## Considered options

- **A `parentId` on a flat comment.** Fewer tables, but depth, a resolved reply and a cycle all become states that code must refuse. Multica nests this way and then flattens the result for display.
- **Comments fetched when a Task opens.** Smaller replicas, but every Task would open with a wait, and an offline reader would see none. Every description is synced already, and comments are of the same order.
- **A Yjs body for comments.** It would allow writing together, which nobody asked of a comment, at the price of a room for each.
- **Unread state only on the device.** No server work, but a phone or a second computer would show everything as new again.
- **Notifications as rows in D1.** It would add a cross-database write to every comment and a second authority beside `WorkspaceStore`.
- **`@Bot` starts work.** Rejected for now. Workspace Tasks cannot be delegated to a Bot yet, and a mention would become a second way to hand out work. When delegation ships, `@Bot` calls it.

## Consequences

- `via` is reported by the client. It says how a comment was written and never grants or removes a right. The CLI needs the running Host daemon for it, because only the daemon sees which process called. Without the daemon, an agent's comment looks like one that the person typed, and its mention of that person notifies nobody. The CLI does not guess from its environment, which anybody can set.
- A Workspace with 10,000 Tasks and 50,000 comments of 500 bytes adds about 25 MB to a first replica (an estimate). The first stage measures it against the budgets in Design Decision 0124 before it ships.
- `@sigo/sync-client` owns the rule, for every collection whose rows each belong to one page. `definePartitionedSyncCollection` names the page of a row, the Service sends the collection as deferred, and only `getPartition` reads it, so asking for all rows does not compile. A partition is read when a page opens it, stays live, and goes 30 seconds after the last page closed it. A change to a closed one is written to the device without loading it. A device that cannot store them keeps them in memory.
- A later collection that belongs to a discussion, such as reactions, is in the partition of its Task. What a page needs from all Tasks at once, such as a count or `Updates`, comes from its own rows and never from the comments.
- Mobile has no Task page. It gets comments with that page, and push notifications for mentions are decided there.
