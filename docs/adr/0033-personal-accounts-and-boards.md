---
status: accepted
---

# Personal Accounts, with Workspaces as the Only Shared Container

> **Revised 2026-12-30 by [ADR-0127](./0127-workspaces-are-billed-and-personal-features-are-free.md).** Sigo bills a Workspace per Member, personal features are free, and the account has no plan. The owner also decided that a person assigns Tasks only to their own Bots, so delegation requests and `Accept delegations automatically` are dropped.

> **Amended 2026-12-26 by [ADR-0103](./0103-one-task-kept-on-a-computer-or-a-workspace.md).** A Task is kept on one Workspace or on one computer (a **Local Task**), so a Bot works without an account or a Workspace. A Workspace Task is unchanged.

> **Membership revised 2026-12-10 by [ADR-0052](./0052-workspace-membership-invitations-and-join-quota.md).** Roles add `Guest`; invitations are addressed to emails; Invite links and Access requests exist; Members may invite when the Workspace allows it.

> [ADR-0036](./0036-personal-workspace-entitlement-and-service-split.md) revises the Workspace Owner and billing rules and replaces the SIGO-391 rescoping plan.

> **Billing revised 2026-12-09 by [ADR-0046](./0046-feature-plans-own-models-and-one-billing-channel.md).** The platform allowance is gone: plans unlock features, and model access (Sigo's free model, your own key, or a coding plan) is separate from the plan.

Date: 2026-12-06. Decided by the owner. This ADR supersedes the organization Workspace model of [Design Decisions 0064-0068](../design/decisions/README.md) (SIGO-391).

Sigo is a personal tool first: a person's computers, terminals, Bots, and Bot conversations belong to that person. SIGO-391 added an organization Workspace as the collaboration and ownership boundary. Every new account started in a one-member organization, and that organization owned Tasks, Projects, Bots, integrations, and cloud usage. That made Sigo feel like Notion or Slack: an organization is created at sign-up whether or not the person ever collaborates, and Bots, billing, and GitHub become organization property.

Sigo should instead feel like a personal assistant product, such as Grok bots: every account stays an individual, and collaboration is something a person opts into for a specific body of work. The collaboration unit is a **Workspace**, a lightweight Linear: a shared list of Tasks with its own members.

## Decision

### Accounts stay individual

- Signing up creates only a personal account. It creates no Workspace, organization, or team.
- The account owns everything private: Environments (`Computer` in UI), Spaces, terminals, Bots, Bot conversations, bot memory, Connections, the plan, and usage.
- The organization layer is removed from the product, domain, API, and UI. Desktop without sign-in ([Design Decision 0007](../design/decisions/0007-desktop-local-without-login.md)) is unchanged: it has no Workspaces.

### Workspaces are the only shared container

- A **Workspace** has a name, a short **Workspace key** (2-5 uppercase letters, for example `PAY`), members, and Tasks. Any signed-in account can create Workspaces and can belong to Workspaces created by others.
- Solo use is a private Workspace whose only member is its creator. Nothing is created automatically: the first `New Task` without any Workspace asks for a Workspace name, prefilled `Personal`.
- **Workspace roles** are `Owner` and `Member`. A Workspace always keeps at least one Owner. Owners rename the Workspace, manage members and invitations, and delete the Workspace. Members create, edit, delegate, comment on, and review Tasks.
- **Invitations** belong to a Workspace. Each one is for a named account, is single-use, can be revoked, and expires after 7 days. The invite dialog always says that members see every Task and every piece of published evidence on the Workspace, including existing ones.
- When a member leaves, their name stays on past comments and decisions with the label `Former member`. Their Bots leave the Workspace with them; any in-progress attempt by those Bots stops and stays in the timeline, and the Task loses its delegate.
- Deleting a Workspace hides it from every member at once. Owners can restore it for 7 days; after that its Tasks, comments, and published evidence are permanently deleted.
- There are no Projects, cycles, labels, or estimates. A Workspace is the grouping. People who need separate groupings create separate Workspaces.

> **Revised 2026-12-06 by [Design Decisions 0071-0073](../design/decisions/README.md).** Workspaces have Workspace-scoped labels, Task priority, due dates, relations, and sub-tasks, and Workspace Owners customize statuses inside fixed categories. Projects, cycles, and estimates stay out.

> **Extended 2026-12-06 by [ADR-0034](./0034-board-docs-and-designs.md).** A Workspace holds Documents and Designs as well as Tasks, under the same membership. The Workspace is still the only shared container.

### Tasks belong to a Workspace

- A Task belongs to exactly one Workspace and is numbered within it: `PAY-41`. It keeps the rest of [Design Decision 0065](../design/decisions/0065-task-first-class.md): title, description, optional human **Task owner** (a Workspace member), optional delegated Bot, comments, and the workflow status set `Planned`, `In progress`, `In review`, `Changes requested`, `Accepted`, `Canceled`. (Revised by [Design Decision 0071](../design/decisions/0071-workspace-statuses-linear-categories.md): this is now the default status set inside fixed categories, plus `Backlog` and `Duplicate`.) Execution state remains separate from Task status. `Needs you` is still derived per person, never stored on the Task.
- Moving a Task to another Workspace gives it a new number in the target Workspace and keeps its history and a redirect from the old number. Only someone who is a member of both Workspaces can move it.
- Delivery revisions, published evidence, and review requests keep [Design Decision 0067](../design/decisions/0067-delivery-and-review.md). The Task detail layout keeps [Design Decision 0066](../design/decisions/0066-task-detail.md), minus the Project property.

### Bots belong to people and join Workspaces

- A Bot is always owned by one account and runs on that account's Environments. Bots never change owner. Rebinding a Bot to another person's computer is removed. Moving a Bot between the owner's own computers keeps working as in [Design Decision 0054](../design/decisions/0054-cloud-environment-quota.md).
- A Bot owner can **add a Bot to a Workspace** they are a member of. Workspace members then see the Bot in the delegation picker with its owner, computer, and online state.
- When someone other than the Bot owner delegates a Task to that Bot, the owner receives a `Needs you` delegation request with `Accept` and `Decline`. Per Workspace, the owner can turn on **Accept delegations automatically**. The default is off, because the owner pays for every run.
- The Bot conversation, bot memory, delegated-answer records, runs, terminals, live previews, and credentials stay private to the Bot owner. Workspace members see the Task timeline, the execution line (for example `Waiting on Leen`, without question text), and published evidence only. Questions and guardrails go only to the Bot owner.

### GitHub and other services go through connectors

- Workspaces have no integrations. There is no Workspace-level GitHub App, repository binding, or Issue sync.
- GitHub, Linear, Sentry, and other services are reached through each person's [Connections](../../GLOSSARY.md), granted to that person's Bots as today.
- Task references to external items, such as a GitHub Issue or PR, are links on the Task. `Import GitHub Issue` uses the importing person's connection and copies the title and body into a new Task. Checks and PR state that reviewers rely on are captured into the delivery revision as published evidence. Workspace members never need a connection of their own to review.

### Inbox and Reviews are personal and span Workspaces

> **Revised 2026-12-06 by [Design Decision 0069](../design/decisions/0069-workspaces-entry-in-sidebar-footer.md).** There is no separate `Reviews` page: review requests live in `Inbox`. Workspaces open from a footer entry (a Labs feature, on by default), not from a sidebar section, and the Task list title switches Workspaces.

- `Inbox` stays one personal list. Task rows from every Workspace the person belongs to appear there under the per-person rules of 0065 and 0067, plus delegation requests for the person's Bots. Each Task row shows its Workspace key.
- `Reviews` is a personal page across all Workspaces (`Waiting on me`, `Requested by me`, `Closed`) with a Workspace filter.
- The sidebar lists the person's Workspaces in place of the organization switcher and the `Tasks` row. Opening a Workspace shows its Task list. Spaces, agent rows, and Bots stay personal and never change with the selected Workspace.

### Billing is per account, never per seat

- Sigo charges for usage, not collaboration. Workspaces, members, and invitations are free on every plan. Abuse limits on Workspace count and member count are operational settings, not plan features.
- Each account's plan grants one **platform allowance** that covers both hosted model usage and cloud environment runtime, following the Grok-bot model already used in `berth` (berth ADR-0255). BYOK accounts pay their model provider directly. Their cloud environment runtime still draws on the platform allowance.
- A run always draws on the Bot owner's allowance, whichever Workspace the Task is on and whoever delegated it. Running out of allowance pauses only that owner's funded work. The Task shows `Waiting for cloud time` and published evidence stays readable.
- `Plan and usage` stays in account settings ([Design Decision 0054](../design/decisions/0054-cloud-environment-quota.md)). It does not move to any shared settings.

## Considered Options

- **Keep organization Workspaces and hide the default one for solo users.** Rejected: Bots, billing, and integrations would still belong to an organization, so a person's assistant could be taken over by an Admin, and pricing pressure would drift toward seats.
- **Organizations with Workspaces inside (Linear teams, Trello workspaces).** Rejected: two shared layers to explain, manage, and permission, for small groups that need one shared list.
- **Workspace-level GitHub App integration.** Rejected: it reintroduces an organization-owned credential and a second way to reach GitHub. Personal connections already exist and are granted per Bot.
- **Let any Workspace member spend a Bot owner's allowance without asking.** Rejected as the default: it makes adding a Bot to a Workspace a financial risk. Owners can still opt in per Workspace.

## Consequences

- Design Decisions 0064 and 0068 are superseded. 0065, 0066, and 0067 survive with the organization layer, Projects, and Workspace integrations removed. The design boards drawn for SIGO-391 (`DeskTaskList`, `DeskNewTask`, `DeskReviews`, `DeskTaskDetail`, and the organization axis of `DeskShell`) must be redrawn for this Workspace. Sample Task numbers like `#41` become `PAY-41`.
- SIGO-391 and its child tickets are rescoped. Organization onboarding and deletion become Workspace creation and deletion. Organization members and invitations become Workspace members and invitations. Bot binding across people and the GitHub integration tickets are dropped; Bot participation in Workspaces and delegation requests replace them.
- Every authorization check for shared data becomes "is an active member of this Task's Workspace". Private data keeps the existing Environment ownership checks.
- Losing Projects removes cross-Workspace reporting. Anyone who later needs it should introduce it as a personal, cross-Workspace view, not as an organization layer.
