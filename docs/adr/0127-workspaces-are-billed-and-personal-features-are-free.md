---
status: accepted
---

# Workspaces Are Billed per Member, and Personal Features Are Free

Date: 2026-12-30. The owner decided the direction: charge only for Workspace collaboration, as Linear does, and make Bots, Routines and the other personal features free. Earlier billing decisions do not bind it. The rules below work that direction out. Every number is a working value. Not implemented yet.

This ADR replaces:

- the `Free`, `Pro` and `Max` Account plans, their limits, the freeze rules and the billing channels of [ADR-0046](./0046-feature-plans-own-models-and-one-billing-channel.md);
- "Billing is per account, never per seat" in [ADR-0033](./0033-personal-accounts-and-boards.md);
- the Owner's entitlement in [ADR-0036](./0036-personal-workspace-entitlement-and-service-split.md);
- the own and join quotas in [ADR-0052](./0052-workspace-membership-invitations-and-join-quota.md).

These stay: Accounts are individual, a Workspace is the only shared container and has one Owner, and Bots, Computers, conversations and Connections belong to a person. There is still no organization or team above a Workspace. Model access stays separate from any plan, with the same small free model allowance for everyone.

## Context

Sigo is starting to serve development teams of tens of people. Under ADR-0046 each of them would buy a personal plan to join several Workspaces, and a team could not pay once for its people. Subscriptions have not shipped, so no paying customer has to be migrated.

## Decision

### A plan belongs to a Workspace

|                    | Free      | Business            |
| ------------------ | --------- | ------------------- |
| Price              | $0        | Per Member, not set |
| Members and Guests | Unlimited | Unlimited           |
| Active Tasks       | 250       | Unlimited           |
| Version history    | 7 days    | Unlimited           |
| Storage            | 1 GB      | 250 GB              |
| Full export        | Yes       | Yes                 |
| Lark verification  | No        | Yes                 |

- **The Owner and every Member are billed. Guests, Bots, coding agents and Members whose access is paused are not.** A person in two paid Workspaces is billed in both.
- **An Account has no plan.** It may own and join any number of Workspaces, within abuse limits. A paid Workspace gives its members nothing outside it.
- **Everyone in a Workspace sees its plan. Only the Owner sees invoices and changes the plan.** The old rule hid the Owner's personal plan, which no longer exists.
- **Someone else's invitation must not spend the Owner's money by surprise (P1).** Upgrading turns `Members can invite` off for the `Member` role and says so. Members can still invite Guests. The Owner can turn it on again. The invite dialog says when an invitation adds a billed Member.

### Personal features are free

- Bots, Routines, Chat apps, Connectors, custom MCP servers and Explainers are never sold or gated by a plan.
- **Free does not mean unbounded.** The Service sets operational limits that are equal for everyone. Reaching one says what the limit is and when it resets, and never offers an upgrade.
- **The Cloud computer is not offered for now.** Its entry points are hidden and no plan mentions it. Offering it again needs a decision on who pays, because each hour costs Sigo money.
- Personal Explainers count against a per-Account storage limit. Those shared with a Workspace follow that Workspace's version history.

### The subscription follows the Workspace

- **Ownership transfer** no longer checks the recipient's plan. The subscription stays, and the new Owner must confirm a payment method before accepting a paid Workspace.
- **Adding a Member** charges the prorated difference when they join, not when they are invited. **Removing one** lowers the next invoice.
- **Deleting a Workspace** stops renewal. Restoring it within 7 days resumes the subscription if the paid period has not ended, and otherwise returns it as Free.
- **Deleting an Account** keeps the rule of ADR-0052: transfer or delete owned Workspaces that have other members first. Subscriptions of solo Workspaces are canceled.

### Over a limit, nothing is deleted and nobody is removed

A failed payment keeps Business for 7 days. After that, or after a cancellation, the Workspace is Free. Everyone stays and existing content stays editable. New Tasks and uploads wait while the Workspace is over a limit, and older versions are kept but hidden. Upgrading restores everything at once. [Lark verification](./0128-lark-verification-guards-a-workspace.md) that is on stays on and can no longer be changed: a missed payment must not open a Workspace.

### One billing channel: Stripe on the web

- Only the Owner buys, through Stripe Checkout, and manages it in the Stripe Customer Portal. Desktop opens the browser.
- The mobile app sells nothing and has no upgrade button. It says that the Owner manages the plan. Check this against the App Store rules before release.
- Stripe is the authority for money. The Service derives the Workspace's plan from its webhooks. Clients never decide a plan.
- A self-hosted Service has no billing, and every Workspace on it has the Business limits.

### Ownership and enforcement (P2)

The `workspaces` context owns the plan and answers every limit check from the Workspace id. `WorkspaceEntitlement` stops asking about an Account. Create a `billing` context for Stripe only when subscriptions are built.

## Considered options

- **Keep Account plans beside Workspace plans.** Rejected (P3): two answers to "why can't I do this?", and people would pay twice.
- **A Team or organization above Workspaces.** Rejected for now (P3): one Workspace with Projects fits a team of tens. Reconsider when several paying customers manage the same people in several Workspaces.
- **Limit members on Free.** Rejected: inviting people is how a team starts, and a member costs almost nothing.

## Consequences

- **Personal features have no revenue of their own.** Workspace revenue must cover the free model. Measure its cost per Account before raising the allowance.
- **Someone who uses only Bots never pays**, however much they use them.
- **Code to change:**
  - Workspaces: replace the Account tiers in `WorkspaceEntitlement`, delete `canOwnWorkspace`, `canJoin` and `JOIN_LIMIT_REACHED`.
  - Cloud environments: hide the entry points, and remove `cloud_account_plans` and the `plan` column of `cloud_runtime_buckets` with a migration (P4).
  - Explainers: stop reading history days from the Account plan.
  - Clients: delete the mobile paywall and its StoreKit code, and replace `Plan and usage` with usage in Account settings and `Billing` in Workspace settings.
- **Boards to redraw first:** `DeskPlanUsage`, `DeskPlans`, `DeskCheckout`, `DeskDowngrade`, `DeskWorkspaceTransfer`, `DeskWorkspaceMembers` and `LimitNotice`. `IOSPaywall` is removed.
- **Not decided here:** an `Admin` role, and taking over from an Owner who has left. A team needs them, and they are a separate membership decision.
