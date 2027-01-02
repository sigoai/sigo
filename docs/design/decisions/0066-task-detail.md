---
id: 0066
title: "Task detail: one timeline on the left, properties on the right"
group: Workspace collaboration (decided 2026-12-06)
date: 2026-12-06
---

# 0066 Task detail: one timeline on the left, properties on the right

> **Amended 2027-01-01 by [0273](./0273-the-task-page-answers-each-item-once.md).** The whole page scrolls and the facts stay; the title row has the number of the parent, the place in the list and the title once it scrolled away; a narrow window has the facts in one line.

> **Amended 2026-12-06 by [ADR-0033](../../adr/0033-personal-accounts-and-boards.md).** The Project property is removed, and GitHub references are links plus evidence captured in delivery revisions, not a live Workspace integration.

> **Revised 2026-12-28 by [0065](./0065-task-first-class.md#one-assignee-and-who-works-on-it)**: Owner and Bot are one property, `Assignee`, with `Agent` under it while someone works on the Task, and `Assign` starts the work of a Bot.

> 2026-12-06, decided by the owner for SIGO-391: Task detail is a full page in the main area. The left column holds the description and one chronological timeline. The right column holds properties.

## Background

The Task detail is where delegation, execution, delivery evidence, review, GitHub references, and discussion meet (SIGO-394 through SIGO-399). Reviewers must be able to decide from this page alone, including when the executing computer is offline. Three layouts were considered: timeline plus properties, a peek panel over the list, and a tabbed page. A peek panel is too narrow for delivery evidence, and tabs split review context across views.

## Decision

- **Page header**: breadcrumb (`Project / #41`, or `Tasks / #41` without a Project), editable title, status dropdown, one contextual primary button on the right, and an overflow menu (`Copy link`, `Move to Project`, `Cancel Task`). The primary button follows the state:

  | State                              | Primary button                         |
  | ---------------------------------- | -------------------------------------- |
  | Todo, no Bot                       | `Assign`                               |
  | Delivery published, no open review | `Request review…`                      |
  | In review, I am the reviewer       | none; decision is on the delivery card |
  | Latest attempt failed              | `Retry`                                |
  | Otherwise                          | none                                   |

- **Left column** (readable width, centered in the remaining space):
  1. **Description**: markdown, no heading. A `- [ ]` list in it is the acceptance checklist that the delivery card checks against ([0075](./0075-task-description-no-acceptance-field.md)).
  2. **Timeline**: one chronological list, oldest first, with the composer at the bottom. Entry types:
     - **System line**: one gray line with actor, action, and relative time, for example "Leen assigned it to Ada · 2h". Used for creation, Assignee and Project changes, Bot rebind, GitHub Issue import, and PR link.
     - **Execution line**: "Ada started on Leen's MacBook · 12m", "Attempt failed: tests timed out · Retry". Several attempts stay as separate lines; the word "Run" never appears.
     - **Delivery revision card**: the card from [0067](./0067-delivery-and-review.md). The current revision is expanded. Older revisions collapse to one line, for example "Revision r1 · superseded by r2 ›".
     - **Review block**: the request ("Leen requested review from Mei") and the decision ("Mei requested changes" with the feedback quoted, or "Mei accepted r2").
     - **Comment**: avatar, name, time, body. Bot comments use the Bot's halftone avatar ([0052](./0052-bot-create.md)).
  3. **Composer**: comments only. Review decisions are never made from the composer.
- **Right column** (fixed width, about 280): Status, Assignee, Agent, Project, Reviewer, GitHub, Created, Updated. Each value is editable inline when the role allows it.
  - **Agent** shows who works on the Task, its computer, and when it started, without an online dot. For anyone except the computer's owner, the computer line carries the lock label from [0064](./0064-workspace-boundary-and-sidebar.md).
  - **GitHub** lists the imported Issue and the linked PR with a checks summary (`5/5 checks`). When the GitHub connection is revoked, links stay and the checks summary is replaced by "Live checks unavailable".
- **Computer offline**: the page stays fully readable and reviewable. The execution state reads `Waiting for computer` (step 2 of ADR-0115). `Assign` and `Retry` stay enabled and add "Queued until MacBook is online" under the button. No banner across the page.
- **Former members**: names stay, followed by a gray "Former member" label. Their comments and decisions stay in place.
- **Narrow windows** (main area under about 1100 wide): the right column folds into a row of property chips under the title.

## Rationale

- One timeline answers "what happened and why" in reading order, which is the durable record SIGO-391 asks for. Splitting it into tabs would separate feedback from the revision it refers to.
- Properties on the right are the Linear convention the shell already follows ([principles](../principles.md)), and they keep the current state visible while reading history.
- Putting decisions only on the delivery card means a reviewer always decides on a specific revision, never on the Task in general (SIGO-399).
- No offline banner: the shared record does not depend on the computer, and a banner would suggest the page is degraded.

## Superseded old decisions

None beyond those listed in [0065](./0065-task-first-class.md).

## Corresponding check rules

Pending check: none yet; relies on design review. Board: Task detail (to be added), with states for planned, running, failed, in review as reviewer and as non-reviewer, changes requested, accepted, computer offline, revoked GitHub connection, and narrow width.
