---
status: accepted
---

# Personal Accounts and Boards Replace Workspaces

> **Membership revised 2026-12-10 by [ADR-0052](./0052-space-membership-invitations-and-join-quota.md).** Roles add `Guest`; invitations are addressed to emails; Invite links and Access requests exist; Members may invite when the Space allows it.

> **Terminology revised 2026-12-06 by [ADR-0035](./0035-space-and-project-terminology.md).** Read "Board" as "Space" and the local terminal "Space" as "Project" throughout this ADR.

> [ADR-0036](./0036-personal-space-entitlement-and-service-split.md) revises the Space Owner and billing rules and replaces the SIGO-391 rescoping plan.

> **Billing revised 2026-12-09 by [ADR-0046](./0046-feature-plans-own-models-and-one-billing-channel.md).** The platform allowance is gone: plans unlock features, and model access (Sigo's free model, your own key, or a coding plan) is separate from the plan.

Date: 2026-12-06. Decided by the owner. This ADR supersedes the Workspace model of [Design Decisions 0064-0068](../design/decisions/README.md) (SIGO-391).

Sigo is a personal tool first: a person's computers, terminals, Bots, and Bot conversations belong to that person. SIGO-391 added a Workspace as the collaboration and ownership boundary. Every new account started in a one-member Workspace, and Workspaces owned Tasks, Projects, Bots, integrations, and cloud usage. That made Sigo feel like Notion or Slack: an organization is created at sign-up whether or not the person ever collaborates, and Bots, billing, and GitHub become organization property.

Sigo should instead feel like a personal assistant product, such as Grok bots: every account stays an individual, and collaboration is something a person opts into for a specific body of work. The collaboration unit is a **Board**, a lightweight Linear: a shared list of Tasks with its own members.

## Decision

### Accounts stay individual

- Signing up creates only a personal account. It creates no Workspace, organization, team, or Board.
- The account owns everything private: Environments (`Computer` in UI), Spaces, terminals, Bots, Bot conversations, bot memory, Connections, the plan, and usage.
- The Workspace concept is removed from the product, domain, API, and UI. Desktop without sign-in ([Design Decision 0007](../design/decisions/0007-desktop-local-without-login.md)) is unchanged: it has no Boards.

### Boards are the only shared container

- A **Board** has a name, a short **Board key** (2-5 uppercase letters, for example `PAY`), members, and Tasks. Any signed-in account can create Boards and can belong to Boards created by others.
- Solo use is a private Board whose only member is its creator. Nothing is created automatically: the first `New Task` without any Board asks for a Board name, prefilled `Personal`.
- **Board roles** are `Owner` and `Member`. A Board always keeps at least one Owner. Owners rename the Board, manage members and invitations, and delete the Board. Members create, edit, delegate, comment on, and review Tasks.
- **Invitations** belong to a Board. Each one is for a named account, is single-use, can be revoked, and expires after 7 days. The invite dialog always says that members see every Task and every piece of published evidence on the Board, including existing ones.
- When a member leaves, their name stays on past comments and decisions with the label `Former member`. Their Bots leave the Board with them; any in-progress attempt by those Bots stops and stays in the timeline, and the Task loses its delegate.
- Deleting a Board hides it from every member at once. Owners can restore it for 7 days; after that its Tasks, comments, and published evidence are permanently deleted.
- There are no Projects, cycles, labels, or estimates. A Board is the grouping. People who need separate groupings create separate Boards.

> **Revised 2026-12-06 by [Design Decisions 0071-0073](../design/decisions/README.md).** Boards have Board-scoped labels, Task priority, due dates, relations, and sub-tasks, and Board Owners customize statuses inside fixed categories. Projects, cycles, and estimates stay out.

> **Extended 2026-12-06 by [ADR-0034](./0034-board-docs-and-designs.md).** A Board holds Pages and Designs as well as Tasks, under the same membership. The Board is still the only shared container.

### Tasks belong to a Board

- A Task belongs to exactly one Board and is numbered within it: `PAY-41`. It keeps the rest of [Design Decision 0065](../design/decisions/0065-task-first-class.md): title, description, optional human **Task owner** (a Board member), optional delegated Bot, comments, and the workflow status set `Planned`, `In progress`, `In review`, `Changes requested`, `Accepted`, `Canceled`. (Revised by [Design Decision 0071](../design/decisions/0071-board-statuses-linear-categories.md): this is now the default status set inside fixed categories, plus `Backlog` and `Duplicate`.) Execution state remains separate from Task status. `Needs you` is still derived per person, never stored on the Task.
- Moving a Task to another Board gives it a new number in the target Board and keeps its history and a redirect from the old number. Only someone who is a member of both Boards can move it.
- Delivery revisions, published evidence, and review requests keep [Design Decision 0067](../design/decisions/0067-delivery-and-review.md), with "Workspace member" read as "Board member". The Task detail layout keeps [Design Decision 0066](../design/decisions/0066-task-detail.md), minus the Project property.

### Bots belong to people and join Boards

- A Bot is always owned by one account and runs on that account's Environments. Bots never change owner. Rebinding a Bot to another person's computer is removed. Moving a Bot between the owner's own computers keeps working as in [Design Decision 0054](../design/decisions/0054-cloud-environment-quota.md).
- A Bot owner can **add a Bot to a Board** they are a member of. Board members then see the Bot in the delegation picker with its owner, computer, and online state.
- When someone other than the Bot owner delegates a Task to that Bot, the owner receives a `Needs you` delegation request with `Accept` and `Decline`. Per Board, the owner can turn on **Accept delegations automatically**. The default is off, because the owner pays for every run.
- The Bot conversation, bot memory, delegated-answer records, runs, terminals, live previews, and credentials stay private to the Bot owner. Board members see the Task timeline, the execution line (for example `Waiting on Leen`, without question text), and published evidence only. Questions and guardrails go only to the Bot owner.

### GitHub and other services go through connectors

- Boards have no integrations. There is no Board-level GitHub App, repository binding, or Issue sync.
- GitHub, Linear, Sentry, and other services are reached through each person's [Connections](../../GLOSSARY.md), granted to that person's Bots as today.
- Task references to external items, such as a GitHub Issue or PR, are links on the Task. `Import GitHub Issue` uses the importing person's connection and copies the title and body into a new Task. Checks and PR state that reviewers rely on are captured into the delivery revision as published evidence. Board members never need a connection of their own to review.

### Inbox and Reviews are personal and span Boards

> **Revised 2026-12-06 by [Design Decision 0069](../design/decisions/0069-boards-entry-in-sidebar-footer.md).** There is no separate `Reviews` page: review requests live in `Inbox`. Boards open from a footer entry (a Labs feature, on by default), not from a sidebar section, and the Task list title switches Boards.

- `Inbox` stays one personal list. Task rows from every Board the person belongs to appear there under the per-person rules of 0065 and 0067, plus delegation requests for the person's Bots. Each Task row shows its Board key.
- `Reviews` is a personal page across all Boards (`Waiting on me`, `Requested by me`, `Closed`) with a Board filter.
- The sidebar lists the person's Boards in place of the Workspace switcher and the `Tasks` row. Opening a Board shows its Task list. Spaces, agent rows, and Bots stay personal and never change with the selected Board.

### Billing is per account, never per seat

- Sigo charges for usage, not collaboration. Boards, members, and invitations are free on every plan. Abuse limits on Board count and member count are operational settings, not plan features.
- Each account's plan grants one **platform allowance** that covers both hosted model usage and cloud environment runtime, following the Grok-bot model already used in `berth` (berth ADR-0255). BYOK accounts pay their model provider directly. Their cloud environment runtime still draws on the platform allowance.
- A run always draws on the Bot owner's allowance, whichever Board the Task is on and whoever delegated it. Running out of allowance pauses only that owner's funded work. The Task shows `Waiting for cloud time` and published evidence stays readable.
- `Plan and usage` stays in account settings ([Design Decision 0054](../design/decisions/0054-cloud-environment-quota.md)). It does not move to any shared settings.

## Considered Options

- **Keep Workspaces and hide the default one for solo users.** Rejected: Bots, billing, and integrations would still belong to an organization, so a person's assistant could be taken over by an Admin, and pricing pressure would drift toward seats.
- **Workspaces with Boards inside (Linear teams, Trello workspaces).** Rejected: two shared layers to explain, manage, and permission, for small groups that need one shared list.
- **Board-level GitHub App integration.** Rejected: it reintroduces an organization-owned credential and a second way to reach GitHub. Personal connections already exist and are granted per Bot.
- **Let any Board member spend a Bot owner's allowance without asking.** Rejected as the default: it makes adding a Bot to a Board a financial risk. Owners can still opt in per Board.

## Consequences

- Design Decisions 0064 and 0068 are superseded. 0065, 0066, and 0067 survive with Workspace read as Board, and with Projects and Workspace integrations removed. The design boards drawn for SIGO-391 (`DeskTaskList`, `DeskNewTask`, `DeskReviews`, `DeskTaskDetail`, and the Workspace axis of `DeskShell`) must be redrawn Board-scoped. Sample Task numbers like `#41` become `PAY-41`.
- SIGO-391 and its child tickets are rescoped. Workspace onboarding and deletion become Board creation and deletion. Workspace members and invitations become Board members and invitations. Bot binding across people and the GitHub integration tickets are dropped; Bot participation in Boards and delegation requests replace them.
- Every authorization check for shared data becomes "is an active member of this Task's Board". Private data keeps the existing Environment ownership checks.
- Losing Projects removes cross-Board reporting. Anyone who later needs it should introduce it as a personal, cross-Board view, not as an organization layer.
