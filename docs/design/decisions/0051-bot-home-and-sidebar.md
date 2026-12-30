---
id: 0051
title: "Bots in the sidebar and home page: flat list, two tabs"
group: Bots (decided 2026-12-03)
date: 2026-12-03
---

# 0051 Bots in the sidebar and home page: a flat list and two tabs

> Amended by [0238](./0238-a-bot-has-more-conversations-with-its-owner.md) (2026-12-29): Bot home has a third page, `Conversations`, with the list of the conversations between the Bot and its owner. The sidebar keeps one row for each Bot.

> Amended by [0225](./0225-a-calm-bot-chat-and-two-pages.md) (2026-12-28): Bot home has two pages, `Tasks` and `Settings`; Materials is gone.

## Background

Bots need an entry point, a session, and a place to see tasks and materials. One comparable approach is a multi-level tree in the sidebar plus a home page with multiple sections. The interface philosophy follows Grok Bot: a flat sidebar and two tabs in the right column.

## Decision

- **Sidebar (desktop / Web / iPad)**
  - From top to bottom (superseded by [0064](./0064-workspace-boundary-and-sidebar.md): the Workspace switcher and the `Tasks` and `Reviews` rows come before Bots): the search button in the header, the **Bots section**, Spaces, and Inbox. Spaces and Inbox follow the rules in [0010](./0010-sidebar-inbox-spaces.md).
  - The Bots section can be collapsed, and a `+` appears when hovering over the section header.
  - Each Bot takes one line (line height 34): a 22px halftone avatar ([0052](./0052-bot-create.md)), the name, and the time on the right. When something is waiting on the user, an amber count replaces the time. There is no subtitle. The last sentence appears only in the hover tooltip and to screen readers.
  - Status is shown by icons and graying out: when the local machine is offline, the avatar is desaturated, the name uses the secondary color, a hollow dot follows the name, and the hover tooltip reads "MacBook offline · N queued". Paused states (including when cloud time runs out) are also grayed out, with a pause icon after the name.
  - A Bot that is manually paused with nothing pending is folded by default into a single line at the end of the section, "Paused N". It is listed only when opened. A Bot that is currently open is never folded.
  - Bots do not have Runs or child conversations below them (amended by [0238](./0238-a-bot-has-more-conversations-with-its-owner.md): this holds for the sidebar, which keeps one row for each Bot; its Side conversations are listed in Bot home). The list is an account-level summary and is not grouped by computer (superseded by [0064](./0064-workspace-boundary-and-sidebar.md): the list shows the current Workspace's Bots).
  - When there are no Bots, only the section header and one gray line, "New Bot", are shown. Right-clicking the section header offers "Hide from sidebar".
- **Main area** is the Bot session ([0050](./0050-bot-chat-and-cards.md); amended by [0238](./0238-a-bot-has-more-conversations-with-its-owner.md): the Main conversation, or the Side conversation that was opened in its place). At the top center is the Bot name capsule; clicking it opens or closes the right column.
- **Right column: Bot home page**, collapsed by default.
  - Header: large avatar, name, and a status line, for example "3 tasks in progress · cloud environment".
  - "Tasks" tab: a single list grouped into Needs you, In progress, and Planned. Empty groups are not shown, and "Done N" is folded into one line. Each row shows only a status icon, number, and title, with at most one type tag. Clicking a row scrolls the session to the most recent card for that task. There is no separate task detail page. (Superseded by [0065](./0065-task-first-class.md) and [0066](./0066-task-detail.md): a row opens the Task detail.)
  - "Materials" tab: delivery evidence (PRs, screenshots, previews, in reverse chronological order), the rules file `SOUL.md`, and the memory file `MEMORY.md`.
  - The gear in the header opens Bot settings as a fallback entry point. Its sections, in order: runtime environment, triggers and automations, connected services (superseded by [0218](./0218-connectors.md): the section is `Connectors`), guardrails and delegated-answer level, and delete Bot.

## Rationale

- A flat sidebar means that even with many Bots, Spaces and Inbox are not pushed out of view. Tasks and Runs are entered from the session or the home page, so they do not need to live permanently in the sidebar.
- The home page has only two tabs (amended by [0238](./0238-a-bot-has-more-conversations-with-its-owner.md): three pages, `Conversations`, `Tasks` and `Settings`). Looking at tasks and looking at materials are two different mindsets, and splitting further would only add switching.
- Configuration is rarely needed day to day. Configuration is done in the conversation first, and the settings page is only for review and changes.

## Superseded old decisions

- Two-line Bot rows (32px avatar, with the last sentence on the second line and the subtitle changed to "MacBook offline · N queued" when the local machine is offline) (original draft of 2026-12-03): changed to single-line rows; reasons are in the revision below. The `DeskBotsList` and `DeskBotDetail` (with 4 tabs) in the SIGO-309 PRD are replaced by this decision.

## Corresponding check rules

Pending check: none yet; relies on design review. Boards: [`DeskShell`](../DeskShell.dc.html) (`bots` axis), [`DeskBotChat`](../DeskBotChat.dc.html).

## Revision

- 2026-12-03: sidebar height revision. Sidebar height is the tightest resource, and two-line rows mean the Bots and Inbox sections together fit only half as many items at the same height. (1) Bot rows become single-line, with status expressed by icons and graying, and the last sentence moves into the hover tooltip. (2) Sidebar Inbox rows are also single-line: a question waiting on the user no longer takes a second line, and the full text appears in the reply-needed bar at the bottom of the pane after the item is opened. (3) The Inbox section header no longer repeats the count: the `⌘J` hint moves from the "Needs you" group header to the right side of the section header, and the amber badge on the section header appears only when the Inbox is collapsed (when expanded, "Needs you N" already gives the same number). (4) Worktree child rows show only one name, and the other goes into the hover tooltip. The Inbox remains below Spaces per [0010](./0010-sidebar-inbox-spaces.md) and was not moved up: the reason for the fixed position is unchanged, and after switching to single-line rows, the Inbox entries visible at the same height have doubled.
- 2026-12-06: SIGO-391 Workspace collaboration. The sidebar gains the Workspace switcher and `Tasks` / `Reviews` rows above Bots ([0064](./0064-workspace-boundary-and-sidebar.md)); Task rows open the Task detail page ([0066](./0066-task-detail.md)); teammates who do not own the bound computer see the Bot home instead of the conversation ([0068](./0068-workspace-bots.md)).
- 2026-12-06: [0069](./0069-workspaces-entry-in-sidebar-footer.md) replaces the Workspace rows of 0064. The sidebar body is Bots, Spaces, and Inbox again; Workspaces open from a footer icon and there is no `Reviews` row.
- 2026-12-26: the list is an account-level summary again, because [ADR-0033](../../adr/0033-personal-accounts-and-boards.md) replaced 0064 and Bots stay personal. Desktop lists the Bots of every connected computer of the account, this computer first. A computer that leaves the account takes its Bots with it.
