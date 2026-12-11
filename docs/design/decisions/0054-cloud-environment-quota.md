---
id: 0054
title: "Cloud environments: usage kept in the account; when quota runs out, only continued work is locked"
group: Bots (decided 2026-12-03)
date: 2026-12-03
---

# 0054 Cloud environments: usage is kept in the account; when quota runs out, only continued work is locked

## Background

Local environments are free forever. A 24/7 cloud environment is a paid feature (SIGO-309 PRD §1.3). The upgrade prompts must be clear, but they must not disturb users who only use local machines (PRD §6.5).

## Decision

- **A cloud computer is just an environment.** In Spaces it appears as a computer group with a cloud icon. The group header shows running, hibernated, or waking up. Hibernation and waking are fully automatic; the MVP offers no manual switch.
- **Daily cloud computer time by plan (ADR-0046).** Three plans belong to an Account:
  - **Free**: cloud computer is not included (`0` seconds/day; provisioning a cloud computer requires Pro or Max).
  - **Pro**: `1 h a day` (`3600` seconds/day), resetting daily at UTC midnight.
  - **Max**: `4 h a day` (`14400` seconds/day), resetting daily at UTC midnight.
  - Cloud computer time is fair use and is never sold on its own; there is no Trial tier and no top-up or extra-hours pack.
- **Plan and usage lives in Settings** ([0039](./0039-settings-dialog.md), [0069](./0069-workspaces-entry-in-sidebar-footer.md)).
  - Signed-in accounts on a paid plan show a `"Pro"` or `"Max"` badge in the Settings nav account card and sidebar footer; local-only and Free accounts see no unsolicited badge.
  - The `"Plan and usage"` page contains:
    - the current plan (`Free`, `Pro`, or `Max`), with the line `"Local environments are free forever"`;
    - today's cloud computer usage (`"Not on Free"` on Free; daily progress bar with daily reset time on Pro and Max);
    - a list of cloud computers, with each one's status and the Bot using it;
    - an upgrade or subscription management entry point (never `"Buy more hours"`).
  - No separate cloud environment management page.
- **Usage is not shown in normal times.** When daily usage reaches 80%, the status line on the Bot home page shows today's remaining cloud time (for example, `"20% cloud time left today"` or `"12 min of cloud computer left today"`).
- **When creating a Bot, choose the runtime environment** ([0052](./0052-bot-create.md)):
  - If an online local computer exists, default to local;
  - If all local computers are offline and the account has remaining daily cloud computer time (Pro or Max), default to the cloud computer and show today's remaining time;
  - On Free, or when today's cloud computer time is used up, the cloud computer option is locked and offers an upgrade link (`"Upgrade to Pro"` on Free; `"Upgrade to Max"` when Pro is exhausted today);
  - The first time a cloud computer is selected on a paid plan, it is created automatically, without a separate step.
- **When today's quota runs out:**
  - A lock card appears above the input box (following Grok's position and style), explaining that today's cloud computer time is used up, the Bot is paused, new events are queued, and work resumes at the next daily reset. Buttons are `"Move back to local"` and `"View plans"`.
  - The Bot row in the sidebar shows `"Paused · cloud time used up today"`.
  - **Only continued work is locked; viewing is not.** History conversations, tasks, delivery evidence, and terminal sessions remain viewable as usual.
- **Migrating a Bot**
  - Entry points: the runtime environment in Bot settings, the offline strip, and the quota lock card.
  - What migrates: `SOUL.md`, `MEMORY.md`, configuration, triggers, and conversation records.
  - When a task is running, migration waits for it to complete by default. The user can also choose to migrate immediately, which interrupts the task; tasks pending acceptance are not affected.
  - After migration completes, an activity record line is added to the session.
  - Hot-migrating a running Space to the cloud mid-run is out of MVP scope and is moved to Phase 1.5.
- **Purchase**: desktop and Web use Stripe Checkout / Customer Portal; iOS uses Apple In-App Purchase (one billing channel per account per [ADR-0046](../../adr/0046-feature-plans-own-models-and-one-billing-channel.md)).

## Rationale

- Upgrade prompts appear only in the three moments that truly need them: choosing a runtime environment, the local machine going offline, and today's quota running out. Users who only use local machines never see these.
- After today's quota runs out, history can still be viewed and the Bot can be moved back to local, so users are not stuck. This is gentler than Grok locking the input box outright, and easier to trust.
- Migrating the whole Bot moves only small files, so the risk is low, and it is also the main upgrade path.

## Superseded old decisions

None. The standalone `DeskCloudEnvironments` page in the SIGO-309 PRD is merged into "Plan and usage". The conclusion for PRD open question 3 is that hot overflow of local tasks is moved to Phase 1.5.

## Corresponding check rules

Pending check: none yet; relies on design review. Boards: [`DeskSettingsNav`](../DeskSettingsNav.dc.html) (the "Plan and usage" entry), [`DeskPlanUsage`](../DeskPlanUsage.dc.html), and [`DeskBotChat`](../DeskBotChat.dc.html) (`env` axis).

## Revision

- 2026-12-06: SIGO-391 Workspace collaboration. Cloud time is attributed to the Workspace, not the account; the account row badge shows the current Workspace's plan ([0068](./0068-workspace-bots.md)).
- 2026-12-06: [0069](./0069-workspaces-entry-in-sidebar-footer.md) removes the bottom-left account row. The avatar, name, and plan badge move to an account card at the top of the Settings nav; `Plan and usage` stays in Settings.
- 2026-12-11: [ADR-0046](../../adr/0046-feature-plans-own-models-and-one-billing-channel.md) (SIGO-642) replaces monthly metered hours and the Trial tier with daily fair-use cloud computer time on Account plans: `Free` (not included, 0 h/day), `Pro` (1 h/day), and `Max` (4 h/day), resetting daily at UTC midnight with no top-ups.
