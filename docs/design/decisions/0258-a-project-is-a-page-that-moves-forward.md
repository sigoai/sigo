---
id: 0258
title: "A Project is a page that moves toward its goal with your own Bot"
group: Workspaces (decided 2026-12-31)
date: 2026-12-31
---

# 0258 A Project is a page that moves toward its goal with your own Bot

> 2026-12-31. The owner decided the points under "Decided by the owner". The rest was proposed by an agent and is **not reviewed**. Desktop only. Nothing of it is built: it depends on [ADR-0131](../../adr/0131-a-bot-moves-a-project-forward.md) and [ADR-0115](../../adr/0115-a-workspace-task-is-worked-on-a-computer.md), which are both proposed. Amends [0123](./0123-projects.md) and [0208](./0208-one-review-card-and-the-failed-question.md).

## Background

A Project was a form with a brief and a list of Tasks ([0123](./0123-projects.md)). Nothing on it moved unless a person moved it, and nobody could tell from it what was already true.

## Decided by the owner

- **A Project stays in its Workspace.** The bar of the Workspace stays on its page. There is no list of all Projects in the sidebar and no `+` for one.
- **A person pins a Project by hand** to have it in the sidebar.
- **At the top are two sentences:** what it is, and what it is good for.
- **A rail, `About`,** holds progress, lead, target, repositories, decisions and Documents.
- **Each member works with their own Bot.** A Project has no agent and no chat of its own, and the conversation is private.
- **A decision can be written by hand,** by every Owner and Member, also without a Bot.
- **What was changed in a Project can be read** under `Activity` in the dots of the page.
- **A result can be accepted while the computer is offline,** as ADR-0115 proposes for a Workspace Task.

## Proposed, not reviewed by the owner

- **The page** ([DeskProjectHome](../DeskProjectHome.dc.html)): outcomes as a spine with only the open Tasks under each, one quiet line on what is new, and one card at the bottom that asks and has the message field in it.
- **What the Bot asks has options that look alike,** with their numbers (rule [A5](../rules/answering.md)). What the Bot would do is in the text.
- **A Review opens beside the page,** where a terminal opens, and not in a dialog over it. The outcome that it serves stays in sight, and the card asks nothing meanwhile.
- **Before the plan** the page shows what the Bot has read on the line where the plan will stand. The marks there are gray, because green is an outcome that is met.
- **`What Iris may do…`** shows the range that `Start` approved and changes it: repositories, agents at once, and what it does without asking. What always asks is said and has no switch.
- **The first message to a Bot names it here.** There is no step to set one up. A notice says so and offers `Undo`.
- **A Project from before** keeps its brief and its Tasks. The Bot offers to sort them, and `Only sort them` is a separate answer from `Start`.
- **The list of Projects** says `Needs you` or `Working` on the rows where it is true and puts what needs this person first in its group. Nothing is said of the others.
- **The dots of the page** have `Copy link`, `Change name and icon…`, `Earlier versions`, `Activity`, `Pause Project` and `Delete`. `Delete` does not ask: a notice offers `Undo`, and the Project can be restored for 30 days.
- **A Project has no field for its status.** It is planned until `Start`, then in progress, paused from the menu and completed with `Finish Project`. The list keeps its groups.
- **A decision is written where it will stand:** the `+` beside `Decisions` opens a field on top of the list. The person who made it and the lead have `Edit` and `Take back` in the dots of its row. `Take back` does not ask; a notice offers `Undo`, and `Activity` keeps that it was there.
- **Earlier versions** hold the text at the top and the outcomes. Restoring one changes no Task.
- **Bot home gets a page `Projects`.** Where it opens from is open: it was drawn as a name in the title row, which [0255](./0255-a-bot-says-who-it-is.md) replaced with four tabs in the panel, and a fifth tab does not fit there.

The rules are in [Projects](../rules/projects.md), with who sees what, narrow windows and the keyboard.

## Superseded boards

`DeskProjectHome` takes the place of `DeskProjectDetail`, and its state `new` that of the dialog `DeskNewProject`. **The two old boards and their records stay for now, because they describe what is built.** They can go when the page is built on Desktop and on Web, its records are no longer `not-started`, and no fixture or test names the old boards. The states `list`, `closed` and `guest` of `DeskProjectList` go at the same time, in favor of `moving`.

What the new page does not take over:

- **The Activity list on the page.** It is behind the dots now and opens in the place of `About`, like `Earlier versions`.
- **The lead, the target and the icon in New Project.** The person who starts it leads it, the name and the icon come from the goal, and all of them can be changed on the page.
- **The brief as a field.** Its goal is the text at the top, what has to be true are the outcomes, and what holds is under Decisions. The old text stays among the earlier versions.

## Rationale

People open a Project to see whether it is on its way and whether they are in the way. The outcomes answer the first question and the card the second. A page that asks in one place can be left alone for a day.

## Rejected alternatives

- **A chat as the page.** Everything is said and nothing can be found; a teammate reads somebody else's talk.
- **An agent of the Project for everybody.** Its model, its access and its computer would belong to nobody (ADR-0131).
- **A Review in a dialog over the page.** It hides the outcome that the result is judged against.
- **A filled button for what the Bot recommends.** A tired person presses it without reading.
- **A step that asks a member to choose a Bot first.** It asks before the person knows what the Bot is good for here.

## Superseded old decisions

- [0123](./0123-projects.md): the Overview with the brief and the Activity column, the property row, the tabs inside the page, the dialog of New Project, the banner when every Task is done, and the question before deleting. The `Projects` tab, the groups of the list, repositories by remote, restoring for 30 days and the Project on every Task stay.
- [0208](./0208-one-review-card-and-the-failed-question.md): `Computer offline` stops a Review only when the computer keeps the Task.

## Not covered

- Phone and tablet, and the Web page beyond what it shares with Desktop.
- The way into the page `Projects` of Bot home. The boards keep the four tabs of 0255.

## Corresponding check rules

- Rules R1 to R24 in [Projects](../rules/projects.md), checked by eye on `DeskProjectHome`. `answer-equal-options`, `answer-one-shortcut` and `sample-data` read the board.
