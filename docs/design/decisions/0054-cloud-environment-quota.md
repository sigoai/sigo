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

- **A cloud environment is just an environment.** In Spaces it appears as a computer group with a cloud icon. The group header shows running, hibernated, or waking up. Hibernation and waking are fully automatic; the MVP offers no manual switch.
- **The usage entry point sits in the account row at the bottom-left of the sidebar** (following Grok). (Scope superseded by [0068](./0068-workspace-bots.md): usage belongs to the Workspace and "Plan and usage" moves to the Workspace settings group.)
  - The account row shows the avatar, the name, and a "Pro" or "Trial" badge.
  - Clicking it opens the "Plan and usage" page newly added to the settings dialog ([0039](./0039-settings-dialog.md)), which contains:
    - the current plan, with the line "Local environments are free forever";
    - a progress bar for this month's cloud time;
    - a list of cloud environments, with each one's status and the Bot using it;
    - an upgrade entry point.
  - No separate cloud environment management page.
- **Usage is not shown in normal times.** When usage reaches 80%, the status line on the Bot home page reads "20% left this month".
- **When creating a Bot, choose the runtime environment** ([0052](./0052-bot-create.md)):
  - If an online computer exists, default to local;
  - If all computers are offline, default to the cloud environment and show the remaining free trial quota;
  - When the quota is used up, "Upgrade to Pro" appears next to the cloud environment option;
  - The first time a cloud environment is selected, it is created automatically, without a separate step.
- **When the quota runs out:**
  - A lock card appears above the input box (following Grok's position and style), explaining that the Bot is paused, new events are queued, and when service resumes next month. Buttons are "Move back to local" and "View plans".
  - The Bot row in the sidebar shows "Paused · cloud time used up".
  - **Only continued work is locked; viewing is not.** History conversations, tasks, delivery evidence, and terminal sessions remain viewable as usual.
  - When the free trial ends, the same card is used, with the copy changed to "Free trial has ended".
- **Migrating a Bot**
  - Entry points: the runtime environment in Bot settings, the offline strip, and the quota lock card.
  - What migrates: `SOUL.md`, `MEMORY.md`, configuration, triggers, and conversation records.
  - When a task is running, migration waits for it to complete by default. The user can also choose to migrate immediately, which interrupts the task; tasks pending acceptance are not affected.
  - After migration completes, an activity record line is added to the session.
  - Hot-migrating a running Space to the cloud mid-run is out of MVP scope and is moved to Phase 1.5.
- **Purchase**: desktop and Web open the plan dialog within the app. The phone is first drawn as an external link jump; whether to use in-app purchase or an external link will be decided after the business conclusion.

## Rationale

- Upgrade prompts appear only in the three moments that truly need them: choosing a runtime environment, the local machine going offline, and the quota running out. Users who only use local machines never see these.
- After the quota runs out, history can still be viewed and the Bot can be moved back to local, so users are not stuck. This is gentler than Grok locking the input box outright, and easier to trust.
- Migrating the whole Bot moves only small files, so the risk is low, and it is also the main upgrade path.

## Superseded old decisions

None. The standalone `DeskCloudEnvironments` page in the SIGO-309 PRD is merged into "Plan and usage". The conclusion for PRD open question 3 is that hot overflow of local tasks is moved to Phase 1.5.

## Corresponding check rules

Pending check: none yet; relies on design review. Boards: [`DeskSettingsNav`](../DeskSettingsNav.dc.html) (the "Plan and usage" entry), [`DeskPlanUsage`](../DeskPlanUsage.dc.html), and [`DeskBotChat`](../DeskBotChat.dc.html) (`env` axis).

## Revision

- 2026-12-06: SIGO-391 Workspace collaboration. Cloud time is attributed to the Workspace, not the account; the account row badge shows the current Workspace's plan ([0068](./0068-workspace-bots.md)).
- 2026-12-06: [0069](./0069-workspaces-entry-in-sidebar-footer.md) removes the bottom-left account row. The avatar, name, and plan badge move to an account card at the top of the Settings nav; `Plan and usage` stays in Settings.
