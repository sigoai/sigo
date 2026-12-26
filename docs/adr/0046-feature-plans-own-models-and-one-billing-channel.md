---
status: accepted (amended by ADR-0103)
---

# Feature Plans, Own Models, and One Billing Channel

> **Amended 2026-12-26 by [ADR-0103](./0103-a-bot-is-a-real-agent-session.md).** A Bot works with a coding agent and that agent's own plan. The free model, own API keys and the number of connectors no longer apply to Bots; the numbers of Bots and Routines stay.

> **Revised 2026-12-10 by [ADR-0052](./0052-workspace-membership-invitations-and-join-quota.md).** Workspaces have no member or guest limits. A Free account owns 1 Workspace and joins at most 1 other Workspace as a Member, whatever the Owner's plan; joining as a Guest is never limited. The `Members per Workspace` and `Guests` rows and the Members freeze rule no longer apply.
>
> **Revised 2026-12-14 by [ADR-0070](./0070-model-providers-and-verified-api-keys.md).** The BYOK provider list under "Model access is separate from the plan" now covers Anthropic, OpenAI, Google Gemini, OpenRouter, DeepSeek, Kimi, and Custom endpoints, with real pre-save verification and per-Bot model selection.

Date: 2026-12-09. Decided by the owner.

This ADR replaces three earlier rules:

- the **platform allowance** in [ADR-0033](./0033-personal-accounts-and-boards.md) and GLOSSARY (one pool covering hosted model usage and cloud runtime);
- the paid **Workspace entitlement** in [ADR-0036](./0036-personal-workspace-entitlement-and-service-split.md);
- the metered cloud hours in [Design Decision 0054](../design/decisions/0054-cloud-environment-quota.md).

ADR-0036's single Workspace Owner and its transfer lifecycle stay in force.

## Context

The allowance model made Sigo a reseller of model tokens: plans were sized by hosted usage, and running out sent people to upgrade. That is the wrong incentive for a personal tool whose users often already pay a model provider or a coding subscription. It also forced every plan change to be a usage calculation.

Sigo should charge for what Sigo builds: Workspaces, collaboration, Bots, Routines, and the cloud computer. Plans are tiers that unlock features, in the style of Linear's pricing. Model access is a separate setting.

## Decision

### Plans unlock features

Three plans belong to an Account. Prices are in USD on the web; iOS shows StoreKit's local price for the same products.

|                                 | Free   | Pro       | Max       |
| ------------------------------- | ------ | --------- | --------- |
| Price per month (billed yearly) | $0     | $10 ($8)  | $25 ($20) |
| Workspaces you own              | 3      | Unlimited | Unlimited |
| Members per Workspace           | 3      | 10        | Unlimited |
| Guests                          | —      | —         | Yes       |
| Active Tasks per Workspace      | 250    | Unlimited | Unlimited |
| Version history                 | 7 days | 90 days   | Unlimited |
| Storage                         | 1 GB   | 50 GB     | 250 GB    |
| Bots                            | 1      | 5         | 20        |
| Routines                        | 5      | 50        | 200       |
| Custom MCP servers              | 1      | 10        | 50        |
| Cloud computer                  | —      | 1 h a day | 4 h a day |

The following are included on every plan and never gated:

- Sigo's free model;
- your own model key or coding plan;
- official connectors;
- Bots on your own computers;
- full data export.

Cloud computer time resets daily. It is fair use and is never sold on its own. Sigo sells no top-ups, credit units, or AI usage packs.

### Model access is separate from the plan

- A Bot chats through one of three sources:
  - **Sigo's free model**: a small daily allowance, identical on every plan.
  - **Your own key**: an Anthropic, OpenAI, DeepSeek or OpenRouter key (revised by [ADR-0070](./0070-model-providers-and-verified-api-keys.md) to Anthropic, OpenAI, Google Gemini, OpenRouter, DeepSeek, Kimi, and Custom endpoints).
  - **Coding plan**: a subscription the person already pays for, through the adapter in [ADR-0032](./0032-stateful-subscription-cli-provider-adapter-and-quota-coalescing.md).
- With their own key or plan, the provider bills the person directly. Sigo adds no markup and does not resell usage.
- Upgrading never enlarges the free allowance. When it runs out, the Bot pauses until the daily reset or until the person connects their own model. Every model problem points to **Models** and never to **Upgrade**. This includes a used-up free allowance, a Routine without its own model, a rejected key, and a provider account out of credit.
- **Routines** need the person's own model. Titles and summaries use the free model, and they do not count against the person's chat allowance.

### Workspaces run on their Owner's plan

- A Workspace has exactly one Owner (ADR-0036), and its Owner's plan sets its limits: members, guests, active Tasks, storage, and history. Members never pay, and inviting them is free.
- Free accounts can create Workspaces, up to the Free limit. This replaces ADR-0036's rule that creating Workspaces needs a paid entitlement.
- Members are never told the Owner's plan. A limit notice tells a member to ask the Owner, by name, and gives no buy button.
- **Transfer.** Moving a Workspace to another plan means transferring ownership, following ADR-0036's lifecycle.
  - The Owner chooses a member, and that member accepts.
  - The recipient sees what the Workspace adds to their usage. They cannot accept until their own plan fits it.
  - The previous Owner stays as a Member.

### Over a limit: freeze, never delete

Going over a limit after a downgrade, a cancellation or a failed payment never deletes anything. The Owner chooses what stays active: Workspaces, Bots and MCP servers. Choosing "Not now" keeps the oldest ones active.

| Resource                 | What happens to the rest                                                                 |
| ------------------------ | ---------------------------------------------------------------------------------------- |
| Workspaces               | Become read-only for every member.                                                       |
| Bots                     | Pause.                                                                                   |
| MCP servers              | Turn off.                                                                                |
| Routines                 | The most-used Routines stay on; the rest pause.                                          |
| Members                  | Everyone stays. New invitations wait until the Workspace is under its limit.             |
| Active Tasks and storage | Nothing is closed or removed. New Tasks and uploads wait until usage is under the limit. |
| Version history          | Older versions are kept but hidden.                                                      |

Upgrading again restores everything at once. Export works in every state.

### One billing channel per account

- **Desktop and web: Stripe.** Purchases use hosted Stripe Checkout, opened in the browser, and return to the app by deep link. Billing is managed in the Stripe Customer Portal.
- **iOS: Apple In-App Purchase only.**
- An account has at most one active paid subscription, through exactly one channel. The other channel shows where the plan is managed ("Managed in the App Store" or "Billed on the web") and offers no purchase.
- **Changing plans.** Upgrades take effect immediately, and only the prorated difference is charged. Downgrades and billing-period switches take effect at the end of the period.
- **Failed payments.** A failed Stripe payment keeps the plan for a 7-day grace period while Stripe retries. Apple billing retry follows Apple's own schedule. After either, the account moves to Free under the freeze rules.
- **Where the truth lives.** Stripe and Apple are the authority for money. `apps/server` keeps subscription state from Stripe webhooks and App Store Server Notifications v2, and derives each Account's plan from that state. Clients never decide a plan.
- v1 has no crypto payments and no top-ups.

## Consequences

- **GLOSSARY.** Replace "Platform allowance" and "Workspace entitlement" with "Plan", "Free model" and "Cloud computer time". Delegation requests exist because runs use the Bot owner's model setup and cloud time, not an allowance.
- **Code to rebuild.** The current Plan and usage panel and the `CloudRuntimeLedger` monthly hour limits reflect the allowance model.
  - Plan limits become a single server-side table keyed by plan.
  - Cloud time becomes a daily limit.
- **Design boards.** These carry the UI:
  - [Plan](../design/DeskPlanUsage.dc.html), [Compare plans](../design/DeskPlans.dc.html), [Checkout handoff](../design/DeskCheckout.dc.html)
  - [Models](../design/DeskModels.dc.html), [Choose what stays active](../design/DeskDowngrade.dc.html), [Transfer a Workspace](../design/DeskWorkspaceTransfer.dc.html)
  - [iOS upgrade](../design/IOSPaywall.dc.html)
  - Components: [LimitNotice](../design/LimitNotice.dc.html), PlanBanner, [ModelNeededCard](../design/ModelNeededCard.dc.html)
- **Prices are working values.** The USD prices may change before launch without a new ADR. The iOS prices must map to App Store price points.

## Considered Options

- **Sell AI usage, or let plans include larger allowances.** Rejected. It turns Sigo into a token reseller with thin margins, and it makes upgrade prompts appear when the real fix is connecting a model.
- **Per-seat billing for Workspaces.** Rejected by ADR-0033: Sigo is personal-first, and inviting people must stay free.
- **A separate "plan holder" distinct from the Owner role.** Rejected. ADR-0036 already has one Owner per Workspace, and a second concept would make limits and privacy harder to explain.
- **Let Stripe and Apple subscriptions coexist.** Rejected. People could be charged twice, and refunds would be split across two systems.
