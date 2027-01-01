---
status: accepted
---

# What Waits for a Person in a Workspace Reaches the Phone

Date: 2026-12-30. Decided by the agent on delegation from the owner, under the brief "ultimate user experience, no historical burden, no technical debt, no over-engineering, large changes are fine, best practice", and accepted by the owner the same day. Not implemented. Builds on [ADR-0112](./0112-task-comments-threads-and-per-person-updates.md), [ADR-0113](./0113-changes-for-one-member-in-workspace-sync.md) and [ADR-0123](./0123-comment-subjects-and-document-anchors.md). Amends [ADR-0052](./0052-workspace-membership-invitations-and-join-quota.md) (how account pushes are sent), [ADR-0090](./0090-versioned-workspace-sync-contract.md) (which clients decide the oldest served version), ADR-0112 (what waits, and the summary for the account Inbox) and [ADR-0115](./0115-a-workspace-task-is-worked-on-a-computer.md) (where a review is announced, and the first page of Mobile).

Somebody who is mentioned in a Workspace Task learns of it at a computer, or not at all. What exists on 2026-12-30:

- `WorkspaceStore` records what is new for each person (`comment_update_items`), with mentions and assignments. A copy of the mention that waited longest, one per Workspace, goes to D1, and the account Inbox returns it. Mobile does not show it.
- The Service pushes invitations and ownership transfers to a phone. The text passes Expo and Apple or Google in the clear, a failed push is not sent again, and nothing takes a push back. The pushes of a computer are sealed, deduplicated and withdrawn.
- Mobile has no Tasks tab in code; the placeholder page is a board only. It has no Workspace client, and `packages/sync-client` stores its replica in IndexedDB.
- One Task with its status and its whole discussion can be read over HTTP (`tasks.getContext`), and a comment can be posted over HTTP.
- A Workspace Task has an Assignee and can be worked by a person's agent. It has no Delivery revision and no Review request. The Service refuses a Bot as its Assignee.
- The Service serves older sync contracts for as long as the published Desktop needs them. No rule mentions Mobile.

## Decision

### Three things wait for a person (P1, P2)

| What waits       | It begins                                                         | It is over                                                                    |
| ---------------- | ----------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| A mention        | Somebody else, or the person's own agent, names them in a comment | They see it or reply in its thread, or the mention or its subject is gone     |
| An assignment    | Somebody else gives them a Task                                   | They see the Task, or it is no longer theirs, or it is gone                   |
| A Review request | A Delivery revision is presented to them (ADR-0115, not built)    | They decide, or a newer revision or a cancellation closes it. Never by seeing |

- All three are treated alike on every device: a red dot, a place under `Needs you`, and a push. An ordinary comment, a new status and one's own writes do none of these.
- An agent that takes a Task for its own person (`sigo task start`) assigns it to them, and that is no news to them.
- `WorkspaceStore` alone decides what waits. D1, the pushes and the lists on devices are copies.
- `comment_updates` rows carry `waiting: { reason, since } | null` in place of `mentionedAt`, and what waits stands before other news. A field that knew only mentions would need a twin for each further reason. This is a breaking change, so it raises the sync contract, with a step for the version before it.
- The copy in D1 holds everything that waits for a person in a Workspace, the longest wait first, up to 50, with the total. One entry was enough for a card and is not enough for a list. The account Inbox returns it as `waiting`. `waitingMentions` is derived from it until no supported client reads it.

### Review is not part of this work

> Built 2026-12-31 for a person's own agent ([ADR-0132](./0132-sigo-is-built-with-sigo-tasks.md)): the third reason is `review`. The alert says who delivered which Task, and `Accept` and `Request changes` are on the page of the Task in Web and Desktop. The phone shows the row and opens the Task; deciding there is not built yet.

A review decides on a Delivery revision. Those need Bots as Assignees, the Execution state and Published evidence, which is the second stage of ADR-0115. That stage is larger than everything here, and its first reviewer is the owner of the Bot, whom the computer can already ask about a Local Task.

- No smaller review is made up in the meantime. An `Accept` without a revision would be data to migrate later (P4).
- Its place is fixed now: a third reason, one more block on the same page, the mutations of ADR-0115 over the same HTTP client. `Accept` and `Request changes` need the page open; there is none on the lock screen (Design Decision 0234).
- For a Workspace Task the Service announces the review and the computer does not, so that one review never rings twice.

### An alert is written with its cause, and checked before it is sent (P1, P5)

- **Written together.** The transaction that makes something wait also writes one row to `waiting_alerts`, for each person and subject: up to which item it announces, when it is due, and what was sent already. The alarm of the store sends it. No crash between the two can lose it.
- **It waits ten seconds, then looks again.** If the person has seen it by then, nothing is sent. Whoever has the Task on screen has read it within that time. The ten seconds count from the first item that was not announced, so a busy thread cannot put them off.
- **A failure is tried again** after 30 seconds and then ever later, for 24 hours. Each try looks again whether anything still waits. After that it stays under `Needs you`, where it was all along.
- **Each phone has its own delivery record** in D1, keyed by alert and device. A second try skips the phones that the provider accepted. Provider receipts are read once, 15 minutes later, and remove phones that no longer exist.
- **At least once, shown once.** Expo cannot say whether a request with no answer was delivered. We send again rather than lose it. The same alert has the same collapse key on iOS and the same tag on Android, so a repeat takes the place of the first. It may sound twice; that is the price of not missing one.
- **One notification for each Task.** News on the same Task replaces the notification that is there and sounds once. Several assignments that are due together in a Workspace are one notification, `Leen gave you 12 Tasks`, which opens the list. Mentions are never put together: each is a sentence to read.
- **`Undo`, restoring from the trash and an upgrade do not alert.** Only a newly written item writes an alert.

### Seen somewhere is seen everywhere (P1)

- When nothing waits any more on a Task whose alert was sent, the store sends a withdrawal. It is the sealed `handled` replacement that computers already use, without a sound.
- A phone that read the Task clears its own notification and names itself when it marks the Task as read. The withdrawal skips it, or it would show a new notification about what was just read.
- Withdrawal is best effort, because the systems do not promise it. When the app opens, it removes every Workspace notification that is not in the account Inbox. If the Inbox cannot be read, it removes nothing.
- The badge on the app icon is left alone by these pushes. Each computer sets it to its own count, and two senders cannot add up. The app shows the right number inside.

### Account pushes are sealed (P4)

- The phone registers its account push with a key that it made, as it does with a computer. The Service seals the text for each phone, and the notification extension opens it. Expo, Apple and Google see a placeholder. The Service can read comments anyway, so this keeps the text from the companies in between, not from the Service.
- `PushContent` gains `workspace`: Service, Workspace, subject, comment and reason. **The Service writes the title and the sentence.** An app that does not know a later reason shows the text and opens the Task.
- Invitations and transfers go the same way, and the plain path is deleted. The key becomes required, and the migration removes registrations without one. An app from before this gets no account pushes until it is updated. It is on TestFlight for internal testers only, invitations also come by email and stand in the Inbox.
- Account pushes go to account registrations only and no longer also to the tokens of linked computers, for which the Service has no key.
- A self-hosted Service sends through the official gateway with a push credential that the registration carries, as its computers do. The gateway takes sealed messages only.
- A push says who, where and the whole sentence, up to the size limit: `Mei in PAY-12`, then the text. It is `active`, not `time-sensitive`: a person can wait through a Focus, an agent that is blocked cannot. There are no actions on it.

### The phone reads one Task over HTTP and has no replica (P3)

- The page uses the existing Workspace HTTP client: `tasks.getContext`, `comments.post` and `comments.markUpdatesRead`. Sync, the replica and IndexedDB stay out of Mobile.
- `tasks.getContext` also returns what is new for the caller, with `through`, so the page can start at the right comment and mark exactly what it showed.
- **It opens at once.** The sentence from the notification is there in the first frame, and the Task as this phone last read it, if it did. The rest fills in around it without moving it.
- **It stays right while it is open**: it reads again on coming to the front, on a push for this Task, after a reply, and every 15 seconds on screen.
- **It reads the Task only while it is on screen**, and only up to the `through` of a fresh answer. A cached page marks nothing.
- **A reply is never lost and never doubled.** The draft is kept on the phone for each thread. Sending stores the reply with its comment id and mutation id first, and sends it until the Service answers. The Service keeps receipts for seven days; after that `CONFLICT` for a comment with our own id also means that it arrived. Offline it reads `Sends when you are online`. A refused reply goes back into its field with the reason (Design Decision 0215).
- iOS may stop the app before a reply is sent. It goes out the next time the app runs, and the page says that it has not been sent yet.

**What the page has**: key, title, status, who has it, the description, the threads, and one message field. The field answers the thread of the notification, or starts a thread when there is none. Names can be mentioned. **What it does not have**: changing properties, files to attach, reactions, resolving, editing, the event lines, sub-tasks. Each is on the computer, and none is needed to answer.

**The ways in** are the notification and a row under `Needs you` on the first page, so that a push that was turned off or swiped away hides nothing. The `Tasks` tab keeps its placeholder until there is a list to put in it. That list is when a replica on the phone is worth deciding, with SQLite under `packages/sync-client`. Until then a Task that was never opened on this phone cannot be read offline.

### Phones decide with Desktop how long an old contract is served (P4, P5)

- The phone sends the contract version that it was built with, like every client, and the steps of ADR-0090 serve it.
- Every build that leaves for TestFlight or a store is tagged `mobile-v<version>-<build>`. `pnpm check:sync-contract` fails when the oldest served version is newer than that of the last Desktop release, **or of any Mobile build tagged in the last 90 days, or of the newest one**. TestFlight builds expire after 90 days, and the same time is fair for a store. No list is kept by hand.
- What the phone reads joins the exported contract: the result of `tasks.getContext`, the first query to do so. Today only review can find a missing conversion there. Its schemas drop unknown keys instead of refusing them, because a strict object makes every added field a breaking change.
- After that time the Service answers `426`. The page then says `Update Sigo to open this Task`, with a button to the store build, and keeps the drafts and unsent replies. After the update an unsent reply is offered in its field again and is not sent by itself (ADR-0090). Pushes still arrive and can be read, because their text needs no contract version.

## Boards to change

No board was changed with this ADR. Decisions 0215 and 0234 are revised with the boards, and one new Design Decision covers the page.

| Board                                        | Change                                                                                                                                                                                                              |
| -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `IOSTaskDetail` (new, iOS and Android)       | States: from a mention, from an assignment, writing, sending, offline with an unsent reply, refused reply, first load, not readable, comment deleted, Task deleted, no longer a member, update needed. Review later |
| `IOSLockScreen`                              | A mention, one assignment, several assignments, handled elsewhere                                                                                                                                                   |
| `PhoneTerminals`, `IOSInbox`, `AndroidInbox` | Rows for a mention and an assignment under `Needs you`, beside invitations                                                                                                                                          |
| `DeskWorkspaceWaiting`                       | A card for an assignment, beside `mention`                                                                                                                                                                          |
| `DeskTaskList`                               | `Updates`: the first group holds everything that waits, so `Mentions you` becomes `Needs you`                                                                                                                       |
| `IOSTasks`, `PhoneTabs`                      | None                                                                                                                                                                                                                |

## Considered options

- **The full replica on the phone, with a SQLite store.** Everything offline, and the base for a Task list. It brings a second storage engine, background sync and a replica to rebuild with each contract, to show one page that a person opens because of a push.
- **An HTTP API of its own for the phone, with its own version.** It would age more slowly. It is a second contract for the same Task, and the steps already do this work.
- **Put the second stage of ADR-0115 in this work.** The phone could then review at once, and nobody would be reached before all of it is done.
- **A push for each event from the request that caused it,** as invitations do today. The least code, and it loses a push with each outage and rings for what is on the screen.
- **A queue between the store and the gateway.** The store has alarms and a transaction already. A queue adds a place where an alert can be out of date.
- **Suppress pushes while a computer is in use.** Being at the computer does not mean having seen it. Ten seconds and the read state ask the right question.
- **Remove a notification with a silent push instead of replacing it.** Cleaner to look at, but iOS holds silent pushes back as it likes, and the replacement was verified on devices.

## Consequences

- An assignment now lights the red dot on the desktop as well. Whoever is given many Tasks sees one card at a time, as with mentions.
- `comments` owns what waits and when to say so; `notifications` owns phones, sealing and delivery records. The Service wires the two, and neither imports the other.
- A mention in a Document stands under `Needs you` on the desktop as today. The phone has no page for a Document, so a push for it and its row on the phone come with a page that shows the thread alone. Until then the phone does not mention it, and this gap is known.
- Mobile builds need a tag to be counted. `pnpm ship:ios` makes it after the upload is accepted.
- Reading every 15 seconds costs one request for each open page. If long discussions make that heavy, the answer is a version check in the query and not a socket.
