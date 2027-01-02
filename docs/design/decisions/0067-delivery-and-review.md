---
id: 0067
title: "Delivery and review: accept a revision, merge stays on GitHub, one Inbox"
group: Workspace collaboration (decided 2026-12-06)
date: 2026-12-06
---

# 0067 Delivery and review: accept a revision, merge stays on GitHub, one Inbox

> **Amended 2027-01-01 by [0273](./0273-the-task-page-answers-each-item-once.md).** The verdicts of a person's own agent stand in the description in the order the person wrote, `Recorded by Sigo` is the one heading in the Result, and the next step is one row that offers `Review next` and `Undo` after `Accept`.

> **Amended 2026-12-31 by [ADR-0132](../../adr/0132-sigo-is-built-with-sigo-tasks.md).** A person's own agent delivers revisions to a Workspace Task as well. See [A person's own agent](#a-persons-own-agent), which replaces the reviewer picker, the rows of the Inbox table and the lock label for such a Task.

> Amended by [0208](./0208-one-review-card-and-the-failed-question.md) (2026-12-26): the card for a Local Task, with the results of the checklist.

> **Amended 2026-12-26 by [ADR-0103](../../adr/0103-one-task-kept-on-a-computer-or-a-workspace.md).** A revision exists only once it is presented for review. A Bot names the delegator, or else the Task owner. An accepted Task takes no further revisions.

> **Amended 2026-12-06 by [ADR-0033](../../adr/0033-personal-accounts-and-boards.md).** `Reviews` is a personal page across all Workspaces with a Workspace filter. PR state and checks come from published evidence captured through the bot owner's connection.

> **Revised 2026-12-06 by [0069](./0069-workspaces-entry-in-sidebar-footer.md).** The `Reviews` page and sidebar row are removed. Review requests live only in `Inbox` under `Needs you` and in the Task timeline.

> 2026-12-06, decided by the owner for SIGO-391: review requests go into the existing Inbox; the `Reviews` sidebar row opens a full list. Acceptance is a Sigo decision on one revision and does not merge.

## Background

[0050](./0050-bot-chat-and-cards.md) defined the delivery decision card with the buttons "Request changes…" and "Approve merge", answered by the single user who owned the Bot. SIGO-391 changes three things:

- a named teammate reviews, and only that person decides (SIGO-399);
- Task acceptance and GitHub merge stay independent (user story 31);
- a newer revision closes reviews of older ones, and the reviewer may see evidence while the executing computer is offline.

## Decision

- **One delivery card, three places.** The Delivery variant of [0050](./0050-bot-chat-and-cards.md) is reused in the Task detail timeline ([0066](./0066-task-detail.md)), the Bot conversation, and the Inbox quick view.
  - Header: "Revision r2", short commit SHA and branch, `+N −M`, and time.
  - Body: unchanged from 0050 (summary items, acceptance criteria check, checks, QA media, preview, change list).
  - `Open terminal` and the live preview served from the computer are shown only to the owner of the bound computer. Everyone else sees published evidence only: screenshots, recordings, artifacts, the PR, and a hosted preview when the repository publishes one. In their place the card shows the lock label "Live preview private to Leen's MacBook".
- **Buttons**, by viewer:

  | Viewer                                   | Card actions                                 |
  | ---------------------------------------- | -------------------------------------------- |
  | Named reviewer, request open             | `Request changes…`, `Accept` (primary)       |
  | Task owner or delegator, no open request | `Request review…`                            |
  | Anyone else                              | none; status line "Waiting for Mei's review" |

  `Accept` requires an explicit click; on desktop `⌘⏎` works and a bare `⏎` does not ([0050](./0050-bot-chat-and-cards.md)). After accepting, the card collapses to "Mei accepted r2 · 2 min ago" with a plain `Open PR` link. There is no merge button.

- **Request review** opens a picker of active members. One reviewer per request. In a one-member Workspace the picker preselects the user, so a solo developer can review their own work. Changing the reviewer closes the old request and opens a new one.
- **Request changes** opens an inline box; feedback text is required. The feedback appears in the timeline and is delivered to the delegated Bot. Below it, one line states delivery: "Ada will pick this up", or "MacBook offline · feedback queued".
- **Superseded revisions**: publishing r3 closes the open request on r2 in the same step. The r2 card turns gray, reads "Superseded by r3", and its buttons are disabled. By default the Bot requests review of r3 from the previous reviewer, and the timeline records it as a system line.
- **Stale and retried decisions**: if r3 arrives while the reviewer is deciding on r2, the submit returns "r3 was published while you reviewed" and the card refreshes to r3. Retrying a timed-out submit shows the original recorded decision without a second entry.
- **One Inbox.** Task rows join the existing Inbox groups ([0010](./0010-sidebar-inbox-spaces.md), [0062](./0062-inbox-agent-icon-and-trailing-status.md)) for the current Workspace:

  | Task situation for me              | Inbox group | Trailing label |
  | ---------------------------------- | ----------- | -------------- |
  | Review request names me            | Needs you   | `Review`       |
  | My Task's latest attempt failed    | Needs you   | `Failed`       |
  | My Task, no Bot, Changes requested | Needs you   | `Changes`      |
  | My Task In progress or In review   | In progress | status glyph   |
  | My Task accepted, unread           | Done        | `Accepted`     |

  "My Task" means I own it or delegated it. A Task row leads with the delegated Bot's 16px halftone avatar, as [0062](./0062-inbox-agent-icon-and-trailing-status.md) defines for Bot task rows, or with the Task glyph when no Bot is delegated; then `#41` and the title. Clicking opens the Task detail, not a pane. Read, pin, and mute marks on Task rows are stored per member in the Workspace, separate from the per-environment agent marks ([0043](./0043-inbox-pin-and-unread.md)).

- **Reviews page** (main area): two sections, "Waiting on me" and "Requested by me", with closed reviews folded into "Closed N". Each row: `#41`, title, revision, requester or reviewer, and age.

## A person's own agent

Boards: [`TaskResult`](../TaskResult.dc.html), [`DeskTaskDetail`](../DeskTaskDetail.dc.html) (`review` and what follows it), [`DeskTaskList`](../DeskTaskList.dc.html) (`updates`) and [`DeskWorkspaceWaiting`](../DeskWorkspaceWaiting.dc.html) (`review`).

- **The result is part of the page, above the Activity.** It is what the reviewer came for, so it is no card in the timeline. Earlier revisions are one line each below it and open in their place.
- **What the agent says and what Sigo recorded have a heading each.** Nobody has checked the first, so the title of the next step says that something waits and never that it is done. What Sigo recorded are the branch, the commit and the changed files. It says where the changes themselves stay.
- **What is not met or not verified comes first,** is never folded, and is counted beside `Accept`: "1 of 3 items is not verified. Accept includes it."
- **`Accept` and `Request changes...` are the next step of the page,** in the one place where every state of a Task asks for something. It keeps its room below what is read. `Cmd Enter` works while the card has the focus, as on every card.
- **Whoever has the Task reviews it.** There is no picker. A teammate sees whom it waits for and can take it with `Review it myself`; when nobody has the Task, the page offers `Assign to me` and `Assign to...`. Guests read.
- **One round of work is reviewed once.** While an agent works on a Task above, or its result waits, the page of a Sub-task says "r1 is reviewed with PAY-40", opens that Task, and keeps `Request changes...`. It has no `Accept`. On the Task above, the card says how many Sub-tasks `Accept` also settles and names those with items that are not met or not verified.
- **After `Request changes` the card gives the command for the next agent,** and goes once one has started. The feedback stands above the result until there is a newer one.
- **What was written is never lost.** It stays on the device until it is sent. When a newer revision came first, it is back in its field with the reason.
- **A newer result never takes the place of the one that is looked at.** The card says that it came in and has one button, `Show r3`. Only then can it be decided.
- **In lists a red dot says that a result waits for you.** The title is bold only for what is unread, and reading does not take the dot away. `Updates` says who delivered. The card over the Workspace leads to the page and is not shown on it.

## Rationale

- Naming the button `Accept` and leaving merge to GitHub matches what the decision actually records and keeps branch protection authoritative (SIGO-391 user story 31).
- Gray "Superseded" cards follow the existing "Expired" lifecycle in [0050](./0050-bot-chat-and-cards.md), so users already know a gray card cannot be acted on.
- Re-requesting the previous reviewer by default keeps the review loop moving without the owner coming back.
- One Inbox keeps a single answer to "what needs me". The `Reviews` page is for overview, not for triage.

## Superseded old decisions

- [0050](./0050-bot-chat-and-cards.md): the Delivery variant's buttons "Request changes…" and "Approve merge" become "Request changes…" and "Accept", shown only to the named reviewer.
- [0049](./0049-bot-model.md): the "Task status → Inbox group" table is replaced by the table above.

## Corresponding check rules

Pending check: none yet; relies on design review. Boards: [`BotDecisionCard`](../BotDecisionCard.dc.html) (Delivery variant, viewer axis to be added), Reviews page and Inbox Task rows (to be added). Glossary: the `Inbox` entry in [GLOSSARY.md](../../../GLOSSARY.md) needs Task rows.
