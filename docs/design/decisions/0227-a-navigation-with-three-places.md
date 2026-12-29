---
id: 0227
title: "A navigation at the left edge: Bots, Terminals and Workspaces, each with what waits there"
group: Main window (decided 2026-12-28)
date: 2026-12-28
---

# 0227 A navigation at the left edge: Bots, Terminals and Workspaces, each with what waits there

> 2026-12-28, asked for by the owner, who chose the three places, their order and icons without words, and approved the direction on the board. Details were delegated. Board: [DeskNavigation](../DeskNavigation.dc.html). Every Desktop and Web board has it. The owner decided on 2026-12-28 that the browser and Desktop have one design, not two. Built in Desktop and the browser with SIGO-1422.

## Background

- **One column held three kinds of things**: Bots, Spaces and agents. Every Bot pushed the agents further down.
- **Workspaces was one small icon in a corner.** A person who had never opened it had no reason to find it.
- **The row of a Bot was only its name.** What it did or asked was in another list.

## Decision

### The navigation

- **Three icons at the left edge, 72px wide: Bots, Terminals, Workspaces.** It is always there, also while the list beside it is folded. No other feature gets an icon here: it goes inside one of the three.
- **Icons only.** The name is a tooltip at the right of the icon, and what a screen reader says.
- **A red number says how many things wait for you in that place**, and there is none at zero. So a place that is not open never hides that somebody waits. `Next that needs you` goes through all three, and stops once for each thing that is counted.
  - Bots: every question and every Review of a Bot, every Task that failed, and every worktree that was kept because it still has changes.
  - Terminals: every agent that needs you, and every new device and operation that waits for approval.
  - Workspaces: invitations, requests to join, ownership transfers, Review requests that name you, requests to read an Explainer, and mentions you have not read. Other updates are not counted.
- **Every place opens where it was left.**
- **The account is at the foot**, with Settings in its menu. Signed out, Settings has its own icon there and the account is `Sign in`.
- **Place** means these three and nothing else.
- `Workspaces` is not called `Work`: Bots and terminals are work too, and the product has the word already.

### Home is Bots

- **Bots is the first page, on Desktop and in the browser alike.** `/` and the mark of Sigo lead there. The browser's own first page is gone, and there is no other home.
- **Opening Sigo again goes back to where the person was.** Bots opens the first time, when that page is gone, and from the mark.
- **Bots opens on the Bot that has waited longest**, else on the one that was open last.
- **The first Bot is there from the start.** It is shown with its name and `What should Nova do?` before it exists, and is made with the first message, so a computer whose owner never writes to it keeps no Bot ([ADR-0118](../../adr/0118-a-bot-from-the-first-use-and-trust-in-steps.md)). Nobody meets a form or an empty page.
- **Bots need no account** ([ADR-0103](../../adr/0103-one-task-kept-on-a-computer-or-a-workspace.md)). They run on the computer with the person's own model. An account adds what goes beyond it: other computers, the phone, the Cloud computer and Workspaces.
- **A browser whose account has no computer** says how to add one, because a Bot has nowhere to be.

What was on the browser's first page:

| It was there                       | Now                                                                                |
| ---------------------------------- | ---------------------------------------------------------------------------------- |
| Cards that answer an agent         | Its row under `Needs you` in Terminals opens the terminal, where it is answered    |
| A new device or an operation waits | A row under `Needs you` in Terminals. Its card opens over the page, as on Desktop  |
| The computers                      | `Spaces` in Terminals lists them; `My computers` opens from the menu of a computer |

### The list beside it

232px wide, with Search and the button that folds it.

- **Bots**: two lines for each, its name and what it asks or does now, with the time and the state. A Bot whose computer is away says only which one, `Studio is offline`; what waits for it is on its page. It lists the Bots of every computer.
- **Terminals**: `Spaces` and `Agents` as before. What a Bot works on is with the Bot and not in `Agents` too, so nothing is counted twice. A terminal lent to a Bot stays here. The row of an agent has two lines, the title and under it the Space, because one line cut off both. The filter by computer holds for this list only.
- **Workspaces**: every Workspace, and under the open one its pages: Tasks, Projects, Documents, Designs, Explainers. A page that is not built yet is not listed.
- **An Explainer can be in two places.** Under a Workspace are those shared with it. `My Explainers`, at the end, has the person's own, shared or not, because a new one belongs to no Workspace ([ADR-0075](../../adr/0075-explainers.md)). It has no `Shared with me`: those are under their Workspace.
- **The title row of a Workspace page is its place, `Payments / Tasks`.** `Payments` opens the menu of Workspaces, with `Recently deleted` and the settings, as before. While the list is folded `Tasks` is a menu of the pages too, so changing the page never needs the list. There are no tabs.

### A new device or an operation

- **Its row under `Needs you` in Terminals and `Next that needs you` open one card over the page**, in Desktop and the browser, with who asks, from where and what (rule A18). It says how it ended and stays until the person leaves.
- **Only a computer that answers can say that a request is over.** While it is away the card says so and cannot be answered.
- **Signed out, the card of a new device has `Sign in`** and no way to approve. Letting a device in needs the account.

### The browser

**It is the same frame, from the same boards.** Only what a browser has or lacks differs:

- It has no window controls, so the mark of Sigo stands in their corner and leads to Bots.
- It runs on none of the computers: they have their names, none is `This computer`, and there is no filter ([0212](./0212-the-sidebar-lists-one-computer.md)).
- Its shortcuts are those a page can have.

### Menus

- **The name of the list of Bots** has `New Bot` and `Show hidden Bots`; a Bot has `Hide` and `Delete…`. There is no sidebar to hide them from any more.
- **A Workspace** has `Invite people…` and `Workspace settings` on its row, as in its title row.
- **The account** has no `Explainers`: they are under Workspaces.

### Small windows, nothing yet, signed out

- **Below 820px the list folds and the navigation stays.** The button shows the list over the page, beside the navigation.
- **Bots that cannot be read** say so on the page of Bots, with the one step to take. Terminals is not affected and does not mention it.
- **An empty place keeps its icon.** Its list has one line that says what it holds, and its page has the button that fills it.
- **Signed out, all three stay**, so nothing moves on signing in. Bots and Terminals work; Workspaces says what it is for and has `Sign in`.
- **With Workspaces turned off in Labs**, its icon is not there.

### A Review away from its conversation

The card of [0208](./0208-one-review-card-and-the-failed-question.md) opened from the row of the Bot in `Agents`, which is gone. `Next that needs you` opens it now, over the terminal in front. A press on the Bot, in Bots, opens the conversation, where the same card is.

## Rationale

P1 decides. The sidebar of 0179 showed every agent at a glance, and three places give that up; the numbers give back the part that matters, that somebody waits and where. P3: the three places are the three things a person comes for, and each list holds one kind of thing.

## Rejected alternatives

- **Always opening on Bots.** It would take a person away from the terminal they left open.
- **A first page of the browser alone**, with what waits and the computers. It says again what the numbers and the lists say.
- **`Sign in` in place of Bots.** An earlier draw of this decision had it; nothing in a Bot needs an account.
- **The old sidebar in the browser.** Workspaces are the same pages in both, so every page would be drawn and built for two frames.
- **Words under the icons.** Drawn and turned down by the owner. They need 88px.
- **56px.** The window controls of macOS then stand on the edge of the page while the list is folded.
- **More places**, for Explainers, Search or Settings. A navigation that takes everything is the old column again.
- **A Bot's work in `Agents` as well.** The same question would be counted in two places.

## Not covered

- The phone and iPad.
- Shortcuts for the three places.

## Superseded old decisions

- [0179](./0179-tabs-on-top-places-and-agents.md): Bots, Spaces and agents in one sidebar. Tabs, marks and `Agents` by state stay.
- [0069](./0069-workspaces-entry-in-sidebar-footer.md): Workspaces as an icon in the footer.
- [0146](./0146-explainers.md): `Explainers` in the sidebar, and `Shared with me`.
- [0159](./0159-desktop-narrow-window-rail-and-sidebar.md): below 820px nothing of the sidebar was left.
- [0123](./0123-projects.md) and [0146](./0146-explainers.md): the tabs in the title row of a Workspace.
- [0208](./0208-one-review-card-and-the-failed-question.md): the way to a Review from `Agents`.
- [0212](./0212-the-sidebar-lists-one-computer.md): the filter no longer narrows Bots.

## Corresponding check rules

- Rules [M3, M4, M15 and M22](../rules/main-window.md) and [A11 and A20](../rules/answering.md), checked by eye.
