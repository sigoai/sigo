---
id: 0215
title: "Task comments: threads in the Activity, a draft that is never lost, and a red dot for mentions and assignments"
group: Workspaces (decided 2026-12-06)
date: 2026-12-27
---

# 0215 Task comments: threads in the Activity, a draft that is never lost, and a red dot for mentions and assignments

> 2026-12-27, decided on delegation from the owner, with Linear and Multica as references. Completes "Activity and comments" of [0072](./0072-task-properties-relations-subtasks.md). Architecture: [ADR-0112](../../adr/0112-task-comments-threads-and-per-person-updates.md). Boards: [TaskActivity](../TaskActivity.dc.html) (every state of a comment), [DeskTaskDetail](../DeskTaskDetail.dc.html) (`comments`, `comment-writing`, `comments-unread`, `comment-arrived`, `deleted-comment`), [DeskTaskList](../DeskTaskList.dc.html) (`updates`, `updates-empty`) and [DeskWorkspaceWaiting](../DeskWorkspaceWaiting.dc.html) (`mention`, `assignment`).

> 2026-12-29, revised in place: [Being told](#being-told) covers Documents too. Their comments are drawn in [DeskWorkspaceDocuments](../DeskWorkspaceDocuments.dc.html), see [0077](./0077-workspace-documents-screen.md#comments-m2).

## Background

[0072](./0072-task-properties-relations-subtasks.md) fixed what comments can do: one level of replies, reactions, mentions, attachments, subscriptions, and editing by the author. It left open how a thread ends, what happens to unsent and refused text, how an agent's comment reads, and where a person sees that someone wrote. It also placed mentions in an Inbox that the desktop no longer has ([0179](./0179-tabs-on-top-places-and-agents.md)).

## Decision

### Reading

- A thread stands in the Activity at the time of its first comment, oldest first, with its replies under it. `Leave a reply…` is always at its end, so nobody has to find `Reply` first. The composer `Add a comment` ends the page.
- Comments are there in the first frame. System lines may follow; they never push a comment that is being read.
- A comment written by a coding agent reads `Leen via Codex`. It stays Leen's comment, with Leen's avatar.
- `Edited` stands before the time and says when on hover. There is no version history for comments.
- A long comment is cut after eight lines with `Show all`.
- New comments never move the page. A pill, `2 new comments`, leads to the first of them. Opening a Task with updates goes to the first unread one, under a thin `New` line.

### Writing

- The composer is the editor of the description, for one person: `/`, `@`, `#`, pasted images, dropped files. It is one line high and grows. `⌘Enter` posts, Enter makes a new line, Esc leaves the field and keeps the text.
- `Comment`, `Reply` and `Save` are gray: the one filled button of the page stays the next step. While a composer has the focus, `⌘Enter` belongs to it, and the next step does not show the key (rule A7).
- Every composer keeps its draft on this device: one for the Task, one for each thread, one for each comment being edited.
- Files stand in rows under the text, images too, and never between the lines. Posting waits for them and says so. An upload goes on when the Task is left, and its file waits in the draft. In a comment, today's image types open large in the page; everything else is only ever saved.
- A posted comment is there in the same frame, with no spinner. Offline it reads `Sends when you are online` in the place of the time.
- A comment the service refuses goes back into its field, before anything typed since, with the reason under it. There is no failed comment in the list and no `Retry`: Sigo has already tried again whenever that could help, and `Comment` sends it once more. When the Task itself was deleted, its page shows the text with `Copy text`.

### Changing

- The menu of a comment has `Edit`, `Copy link`, `Copy text`, `Resolve thread` and `Delete`. On a reply, `Resolve with this reply` makes it the conclusion.
- **Resolved**: the thread folds to one line that still says what it was about: a check, the author, the start of the first comment, and `Resolved, 3 replies`. With a conclusion, the first comment and the conclusion stay, and the rest folds between them. Everyone, Guests included, may resolve and reopen. A new reply reopens the thread.
- **Deleted**: no question is asked; a toast offers `Undo`. A comment with replies leaves `Comment deleted` in its place, one without leaves nothing. Authors delete their own, and the Owner may delete any. This revises 0072, which knew only the author.
- A link opens the Task at its comment, unfolds the thread and lights the comment once. A link to a deleted comment opens its thread, or the Task with "This comment was deleted".

### Mentions and reactions

- `@` lists the Workspace's members, Guests included, the people of this Task first. Bots are not in it until a Workspace Task can be handed to one.
- `#` or a typed `PAY-12` links a Task, whose Activity then says "mentioned in PAY-41".
- An edit notifies only people it newly mentions.
- Reactions are chips under the body, with names on hover. Six common ones come first, then the whole emoji list.

### Being told

One set of rules for Tasks and Documents.

| What happened                                         | What you see                                                                                                                                |
| ----------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| Someone mentions you, or your own agent does          | A red dot on the Workspaces icon, and the card of [DeskWorkspaceWaiting](../DeskWorkspaceWaiting.dc.html) with the text, `Open` and `Later` |
| Somebody else gives you a Task                        | A red dot on Workspaces and a card with their name, the Task key and title, `Open` and `Later`                                              |
| A comment or a new status on a Task you follow        | The Task's title is bold in every list, and the Task is in `Updates`                                                                        |
| A comment on a Document you follow                    | The Document's title is bold in the tree, and the Document is in `Updates`                                                                  |
| Someone edits, moves or renames a Document you follow | Nothing. People and agents write in it all day, and that would bury the rest                                                                |
| Your own writes                                       | Nothing                                                                                                                                     |

- `Updates` stands beside `My tasks` and `All tasks`, for Guests too. It lists Tasks and Documents together: `Needs you` first, then `New`, each with the newest on top. A row says what is new where the labels are, and when. A Document has its icon where a Task has its status, and no number, priority or face. `Mark all as read` empties it for both, and can be undone. It has a count only while there is one, and nothing to filter or arrange.
- Opening the Task or the Document reads it, on every device, but only while it is on the screen. A Document opens at the first comment not read yet. A mention is settled by opening it or by replying. An assignment waits until you see the Task, it is no longer yours, or it is deleted. Giving yourself a Task or having your agent take it for you raises no dot. A mention takes precedence on the same Task. These rules follow [ADR-0125](../../adr/0125-what-waits-for-a-person-reaches-the-phone.md).
- **A red dot still means that somebody waits for you.** Ordinary updates never get one, and no dot of any color says unread ([0009](./0009-unread-bold-no-dot.md)).
- The card shows one Task or Document at a time, the longest wait first, and names the Workspace when it is another one. For an assignment it says `gave you PAY-46` and `Open` leads to that Task. For a Document it says `mentioned you in a Document`, its title and how the comment begins; `Open` leads to that comment. `Later` closes it for this Task or Document on this device, and the next one takes its place; it is back when Sigo starts again or when somebody writes again. It does not come up while the person writes, and it never lies over a Task, a Project or a Document that is open.
- The Activity header of a Task and the top of the comments of a Document say `Following`, or `Follow`. Who created it, commented on it or was mentioned in it follows it; so does who has the Task. A Document has nobody like that. Who stopped following stays out, whatever happens later, and hears only of a mention. In words to people it is always follow, never subscribe.

## Rationale

P1 decides most of this. People stop trusting comments when text is lost once, so drafts, offline writes and refused comments all keep their words. The red dot is the scarcest thing Sigo has; if every comment lit it, the agents that wait would no longer be seen.

## Rejected alternatives

- **Replies to replies.** They read as a tree nobody can follow at 712 px.
- **`Enter` posts.** It suits a chat. A comment is often a list or has code, and a half-written one would notify people.
- **A second Inbox page for Workspaces.** 0179 removed such a page. `Updates` is the same Task list with one more view.
- **Pinned comments, notes on selected text of a Task, question cards and AI summaries**, as in Multica and Linear. A conclusion says what a pin would. The rest waits until someone misses it.

## Superseded old decisions

- [0072](./0072-task-properties-relations-subtasks.md): who may delete a comment, who follows a Task automatically, `Subscribe` and the avatars in the Activity header, and mentions as `Needs you` rows of the Inbox.

## Order of delivery

1. **Talk**: threads, replies, edit, delete, resolve, drafts, offline, Guests, links to a comment, and `via` in the CLI.
2. **Refer**: `@`, `#`, reactions, images and files.
3. **Be told**: subscriptions, `Updates`, the red dot and its card.

Each stage ships on Web and Desktop together. A mention shows no promise of a notice before stage 3.

## Corresponding check rules

Pending check: a Playwright spec for each stage. Stage 1 covers posting offline, a refused comment that keeps its text, and a deleted first comment. Stage 3 covers that one member's updates never reach another member's replica.
