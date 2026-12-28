---
id: 0227
title: "A navigation at the left edge: Bots, Terminals and Workspaces, each with what waits there"
group: Main window (decided 2026-12-28)
date: 2026-12-28
---

# 0227 A navigation at the left edge: Bots, Terminals and Workspaces, each with what waits there

> 2026-12-28, asked for by the owner, who chose the three places, their order and icons without words, and approved the direction on the board. Details were delegated. Board: [DeskNavigation](../DeskNavigation.dc.html). No code follows this decision yet, and the other Desktop boards still show the sidebar of [0179](./0179-tabs-on-top-places-and-agents.md).

## Background

- **One column held three kinds of things**: Bots, Spaces and agents. Every Bot pushed the agents further down.
- **Workspaces was one small icon in a corner.** A person who had never opened it had no reason to find it.
- **The row of a Bot was only its name.** What it did or asked was in another list.

## Decision

### The navigation

- **Three icons at the left edge, 72px wide: Bots, Terminals, Workspaces.** It is always there, also while the list beside it is folded. No other feature gets an icon here: it goes inside one of the three.
- **Icons only.** The name is a tooltip at the right of the icon, and what a screen reader says.
- **A red number says how many things wait for you in that place**, and there is none at zero. So a place that is not open never hides that somebody waits. `Next that needs you` goes through all three.
- **Every place opens where it was left**, and Sigo opens in the place used last.
- **The account is at the foot**, with Settings in its menu. Signed out, Settings has its own icon there and the account is `Sign in`.
- `Workspaces` is not called `Work`: Bots and terminals are work too, and the product has the word already.

### The list beside it

232px wide, with Search and the button that folds it.

- **Bots**: two lines for each, its name and what it asks or does now, with the time and the state. It lists the Bots of every computer.
- **Terminals**: `Spaces` and `Agents` as before. What a Bot works on is with the Bot and not in `Agents` too, so nothing is counted twice. A terminal lent to a Bot stays here. The row of an agent has two lines, the title and under it the Space, because one line cut off both. The filter by computer holds for this list only.
- **Workspaces**: every Workspace, and under the open one its pages: Tasks, Projects, Documents, Designs, Explainers. A page that is not built yet is not listed.
- **An Explainer can be in two places.** Under a Workspace are those shared with it. `My Explainers`, at the end, has the person's own, shared or not, because a new one belongs to no Workspace ([ADR-0075](../../adr/0075-explainers.md)). It has no `Shared with me`: those are under their Workspace.
- **The title row of a Workspace page is its place, `Payments / Tasks`.** The switcher and the tabs come back there while the list is folded, so changing the page never needs the list.

### Small windows, nothing yet, signed out

- **Below 820px the list folds and the navigation stays.** The button shows the list over the page, beside the navigation.
- **An empty place keeps its icon.** Its list has one line that says what it holds, and its page has the button that fills it.
- **Signed out, all three stay**, so nothing moves on signing in. Terminals works; the other two say what they are for and have `Sign in`.
- **With Workspaces turned off in Labs**, its icon is not there.

## Rationale

P1 decides. The sidebar of 0179 showed every agent at a glance, and three places give that up; the numbers give back the part that matters, that somebody waits and where. P3: the three places are the three things a person comes for, and each list holds one kind of thing.

## Rejected alternatives

- **Words under the icons.** Drawn and turned down by the owner. They need 88px.
- **56px.** The window controls of macOS then stand on the edge of the page while the list is folded.
- **More places**, for Explainers, Search or Settings. A navigation that takes everything is the old column again.
- **A Bot's work in `Agents` as well.** The same question would be counted in two places.

## Not covered

- The browser and the phone.
- Shortcuts for the three places.
- The other Desktop boards, and the code.

## Superseded old decisions

- [0179](./0179-tabs-on-top-places-and-agents.md): Bots, Spaces and agents in one sidebar. Tabs, marks and `Agents` by state stay.
- [0069](./0069-workspaces-entry-in-sidebar-footer.md): Workspaces as an icon in the footer.
- [0146](./0146-explainers.md): `Explainers` in the sidebar, and `Shared with me`.
- [0159](./0159-desktop-narrow-window-rail-and-sidebar.md): below 820px nothing of the sidebar was left.
- [0212](./0212-the-sidebar-lists-one-computer.md): the filter no longer narrows Bots.

## Corresponding check rules

- Rules [M3, M4, M15 and M22](../rules/main-window.md), checked by eye.
