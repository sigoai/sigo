---
id: 0258
title: "A Project is a page that moves toward its goal with your own Bot"
group: Workspaces (decided 2026-12-31)
date: 2026-12-31
---

# 0258 A Project is a page that moves toward its goal with your own Bot

> Amended by [0278](./0278-what-a-person-pins-is-on-top-of-the-sidebar.md) (2027-01-02, not built yet): pinned Projects are in one group with pinned Bots, Spaces and agents.

> 2026-12-31, taken through again on 2027-01-02 against ADR-0133. The owner decided the points under "Decided by the owner". On 2027-01-02 the owner delegated every open question to the agent; those decisions are under "Decided by the agent on delegation"; the owner confirmed them as a whole and has not reviewed each one. **The boards are not redrawn yet:** "Boards to change" lists what they still show of the earlier proposal. Desktop only. Nothing of it is built: it depends on [ADR-0131](../../adr/0131-a-bot-moves-a-project-forward.md) and [ADR-0115](../../adr/0115-a-workspace-task-is-worked-on-a-computer.md), of which ADR-0115 is still proposed. Amends [0123](./0123-projects.md), [0208](./0208-one-review-card-and-the-failed-question.md) and the tab `Tasks` of [0255](./0255-a-bot-says-who-it-is.md).

## Background

A Project was a form with a brief and a list of Tasks ([0123](./0123-projects.md)). Nothing on it moved unless a person moved it, and nobody could tell from it what was already true.

What a Project is, whom it is for and what it is not is in [ADR-0131](../../adr/0131-a-bot-moves-a-project-forward.md#what-a-project-is). The page follows from its promise: **hand a goal to Sigo and it keeps moving; you are there to decide and to accept.**

## Decided by the owner

- **A Project is a shared goal with an end,** built around outcomes and not around a chat or a board (2027-01-01).
- **A Project stays in its Workspace.** The bar of the Workspace stays on its page. There is no list of all Projects in the sidebar and no `+` for one.
- **A person pins a Project by hand** to have it in the sidebar.
- **At the top are two sentences:** what it is, and what it is good for.
- **A rail, `About`,** holds progress, lead, target, repositories, decisions and Documents.
- **Each member works with their own Bot.** A Project has no agent and no chat of its own, and the conversation is private.
- **A decision can be written by hand,** by every Owner and Member, also without a Bot.
- **What was changed in a Project can be read** under `Activity` in the dots of the page.
- **A result can be accepted while the computer is offline,** as ADR-0115 proposes for a Workspace Task.
- **A Project begins in a conversation with a Bot or on the Projects page, and both lead to the same first turn** (2027-01-02). In the conversation the Bot shows a card with the name, the goal, a draft of the outcomes and the Workspace; `Make it a Project` makes it, and nothing is in the Workspace before. The Bot never makes one by itself. This card has no drawing yet.
- **`Start` approves that the Bot writes to this Project** (2027-01-02). After it, a turn that read only the sources of the Project writes without asking. A turn that read anything else of its owner shows the exact text in a card, and `Post to Project` writes it ([ADR-0131](../../adr/0131-a-bot-moves-a-project-forward.md#what-a-bot-may-write-to-a-project-p4-p1-p5-owner)). This card has no drawing yet, and `What Iris may do…` does not show the approval yet.
- **A Task that somebody else wrote or assigned waits for `Take it`** before this person's Bot starts it (2027-01-02). A folder outside the Project that the Bot may read is kept for this Project and listed under `What Iris may do…`. Neither has a drawing yet.
- **Under an outcome stand its Tasks and its evidence, and progress counts outcomes** (2027-01-02). Work that the Bot does itself is no Task: the outcome has one live line while it works, and then the Document, link or check that it left. `7 of 14 Tasks done` on the boards becomes outcomes that are met.
- **A person has several conversations about one Project** (2027-01-02): one standing conversation, to which the card at the bottom belongs, and further ones that the person opens for a topic. The card beside the page lists them and has `New conversation`. All read the same Project. The list has no drawing yet.
- **The Project conversation stays, beside the page, and Main has one live line for each Project that moves** (2027-01-02). The line is the question when the Project needs this person. A person can also speak about a Project in Main and decide there. The line in Main has no drawing yet; `DeskBotChat` `projectAsked` shows the talk in Main.

## Agreed in the review of 2026-12-31

The owner agreed to these four directions and has not looked at the boards yet.

- **Everything on the page can be written by hand,** by every Owner and Member, with a Bot or without one: the name, the text at the top, the outcomes and the Tasks. Each is written where it stands, as a decision is. Somebody who has no Bot starts in the name (state `made`) and goes on with the outcomes (`byHand`). The card only offers a Bot and has no message field, because there is nobody to write to.
- **A Bot marks an outcome as `Met`, with what proves it.** Every Owner and Member can open it again with `Not met yet` in its dots (`outcomeMenu`); a notice offers `Undo`, and the field asks what is missing (`reopened`). Without a Bot a person marks it with `Mark as met` in the same place. `Finish Project` is the one confirmation by a person.
- **A Project that is finished, paused or canceled stays the same page** (`finished`, `paused`, `canceled`). The card says so and has the way back, `Reopen` or `Continue`. `Cancel Project` is in the dots of the page. `Backlog` goes away: when this is built, a migration turns such Projects into planned ones, and [ADR-0064](../../adr/0064-project-lifecycle-and-workspace-content-naming.md) is amended.
- **A Task that no outcome has yet stands in the last group, `Not sorted yet`** (`unsorted`). It counts in the progress of the Project. The Bot of the lead gives it a place, or a person does.

## Proposed, not reviewed by the owner

- **The page** ([DeskProjectHome](../DeskProjectHome.dc.html)): outcomes as a spine with only the open Tasks under each, one quiet line on what is new, and one card at the bottom that asks and has the message field in it.
- **What the Bot asks has options that look alike,** with their numbers (rule [A5](../rules/answering.md)). What the Bot would do is in the text.
- **A Review opens beside the page,** where a terminal opens, and not in a dialog over it. The outcome that it serves stays in sight. Beside a Review or a terminal the card asks nothing, and the rows that need this person still say so.
- **Before the plan** the page shows what the Bot has read on the line where the plan will stand. The marks there are gray, because green is an outcome that is met.
- **`What Iris may do…`** shows the range that `Start` approved and changes it: repositories, agents at once up to the three that one computer runs ([ADR-0104](../../adr/0104-bot-as-foreman-attempts-on-the-computer.md)), and what it does without asking. What always asks is said and has no switch.
- **`About` is a card of its own beside the page,** 376px wide like the conversation, with its own title row. `Activity` opens in the same card. It was a column of 280px inside the page, without an edge: the owner found it too narrow and not set apart (2027-01-01).
- **`Start` names the Bot,** not the first message (changed 2027-01-02). A question to a Bot about a Project names nothing.
- **A Project from before** keeps its Tasks under `Not sorted yet`, and its brief is a Document of the Project (changed 2027-01-02). It is sorted like any other Project. `Only sort them` and `Suggested, from your brief` go away.
- **The list of Projects** says `Needs you` or `Working` on the rows where it is true and puts what needs this person first in its group. Nothing is said of the others.
- **The dots of the page** have `Copy link`, `Change name and icon…`, `Activity`, `Pause Project`, `Cancel Project` and `Delete`. `Delete` does not ask: a notice offers `Undo`, and the Project can be restored for 30 days.
- **A Project has no field for its status.** It is planned until `Start`, then in progress, paused or canceled from the menu and completed with `Finish Project`. The list keeps its groups.
- **A decision is written where it will stand:** the `+` beside `Decisions` opens a field on top of the list. The person who made it and the lead have `Edit` and `Take back` in the dots of its row. `Take back` does not ask; a notice offers `Undo`, and `Activity` keeps that it was there.
- **There are no earlier versions** (changed 2027-01-02). `Activity` keeps what the goal and an outcome said before.
- **The Projects of a Bot stand on top of its tab `Tasks`** (board `DeskBotMaterials`, view `tasksProjects`). That tab says what the Bot does, and a Project is the largest thing it does. Each has one row with its icon, its name and the one thing that matters now, and the row opens the Project in its Workspace. A Task of a Project is not repeated under `Now`, `Not started` or `Done`. Without a Project there is no such group, so a Bot that has none sees nothing new.

The rules are in [Projects](../rules/projects.md), with who sees what, narrow windows and the keyboard.

## Decided by the agent on delegation (2027-01-02)

Confirmed by the owner as a whole, not one by one. The reasons are in [ADR-0131](../../adr/0131-a-bot-moves-a-project-forward.md).

- **The page built around outcomes holds.** It gains evidence and the live line under an outcome, and counts outcomes.
- **The one card at the bottom holds,** and it still asks one thing at a time. It gains three things to ask: `Post to Project` with the exact text, `Take it` for a Task of somebody else, and a folder outside of the Project.
- **`Iris is on it` holds as a word.** What it meant changes: the Bot is named by `Start`, and a person with one Bot sees no picker.
- **The Projects on the tab `Tasks` of a Bot hold.** A row says the one thing that matters now, in outcomes and never as `7 of 14 Tasks done`.
- **`The plan` on the page before `Start`** shows the outcomes and what the Bot would do first, which can be its own work and not only Tasks.
- **`What Iris may do…` shows the whole range:** that it writes to the Project, the repositories, the folders outside of them that were granted for this Project, adding and starting Tasks, and the agents at once. Each can be switched off. What always asks is said and has no switch. It is read from the computer of the Bot, so it says `Computer offline` when that is away.
- **Who may finish, pause, cancel, reopen and delete** is the Project lead and every Owner of the Workspace. Somebody else does not see these in the dots.
- **A Task is moved to another outcome with `Move to…`** in its menu, by every Owner and Member. There is no dragging in the first version.
- **A decision stays on the Project after it is finished.** The finished page is what is kept. Somebody who wants one to hold beyond the Project writes it into a Document by hand.
- **A Project whose computer is away says `Waits for <computer>`** in the line on what is new, and where the range is shown it says that a closed lid on battery stops the work.
- **The other points under "Proposed" are taken as drawn:** options that look alike, a Review beside the page, gray marks before the plan, `About` as a card of 376px, the list of Projects, no field for the status, a decision written where it stands, and `Delete` with `Undo`.

## Boards to change

Nothing is redrawn in this round.

| Board                                   | What to change                                                                                                                                                                      |
| --------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `DeskProjectHome`                       | Evidence rows and the live line under an outcome; progress in outcomes in `About`; no `0 of 1 done` that counts Tasks                                                               |
| `DeskProjectHome` `firstMessage`        | Goes away. A question names no Bot, so there is no notice `Iris is your Bot in this Project now`                                                                                    |
| `DeskProjectHome` card                  | New states: `Post to Project`, `Take it`, a folder outside of the Project, `Waits for <computer>`                                                                                   |
| `DeskProjectHome` `What Iris may do…`   | The whole range, with writing to the Project and the granted folders; `Computer offline`                                                                                            |
| `DeskProjectHome` dots                  | No `Earlier versions`. The states for a Project from before (`Only sort them`) go away. Who is not the lead or an Owner sees no `Pause`, `Cancel`, `Delete` and no `Finish Project` |
| `DeskProjectHome` conversation card     | A list of this person's conversations about the Project, `New conversation`, and which one is the standing one                                                                      |
| `DeskProjectHome` Task menu             | `Move to…`                                                                                                                                                                          |
| `DeskProjectHome` the Bot in the title  | A picker only for a person with more than one Bot                                                                                                                                   |
| `DeskProjectList`                       | `7 of 14 done` becomes outcomes; `No Tasks` becomes `No outcomes yet`; no group `Backlog`                                                                                           |
| `DeskBotChat` `projectAsked`            | The card of a Project says outcomes, not `7 of 14 Tasks done`. New: the card that proposes a Project with `Make it a Project`, and the live line of a Project in Main               |
| `DeskBotChat` panel, `DeskBotMaterials` | `tasksProjects`: the row of a Project in outcomes                                                                                                                                   |
| `DeskNewProject`, `DeskProjectDetail`   | Still superseded, as below                                                                                                                                                          |

## Superseded boards

`DeskProjectHome` takes the place of `DeskProjectDetail`, and its state `new` that of the dialog `DeskNewProject`. **The two old boards and their records stay for now, because they describe what is built.** They can go when the page is built on Desktop and on Web, its records are no longer `not-started`, and no fixture or test names the old boards. The states `list`, `closed` and `guest` of `DeskProjectList` go at the same time, in favor of `moving`.

What the new page does not take over:

- **The Activity list on the page.** It is behind the dots now and opens in the place of `About`.
- **The lead, the target and the icon in New Project.** The person who starts it leads it, the name and the icon come from the goal, and all of them can be changed on the page.
- **The brief as a field.** Its goal is the text at the top, what has to be true are the outcomes, and what holds is under Decisions. The old text becomes a Document of the Project.

## Rationale

People open a Project to see whether it is on its way and whether they are in the way. The outcomes answer the first question and the card the second. A page that asks in one place can be left alone for a day.

## Rejected alternatives

- **A chat as the page.** Everything is said and nothing can be found; a teammate reads somebody else's talk.
- **An agent of the Project for everybody.** Its model, its access and its computer would belong to nobody (ADR-0131).
- **A page or a fifth tab `Projects` in Bot home.** The panel is 332px wide and the four tabs of [0255](./0255-a-bot-says-who-it-is.md) fill it. A page of its own would need a way in, and it would hold two rows most of the time.
- **A Review in a dialog over the page.** It hides the outcome that the result is judged against.
- **A filled button for what the Bot recommends.** A tired person presses it without reading.
- **A step that asks a member to choose a Bot first.** It asks before the person knows what the Bot is good for here.

## Superseded old decisions

- [0123](./0123-projects.md): the Overview with the brief and the Activity column, the property row, the tabs inside the page, the dialog of New Project, the banner when every Task is done, and the question before deleting. The `Projects` tab, the groups of the list, repositories by remote, restoring for 30 days and the Project on every Task stay.
- [0208](./0208-one-review-card-and-the-failed-question.md): `Computer offline` stops a Review only when the computer keeps the Task.

## Not covered

- Phone and tablet, and the Web page beyond what it shares with Desktop.
- The Bots of several members that move one Project together, and changing the Bot with a summary. They are not in the first version (ADR-0131).

## Corresponding check rules

- Rules R1 to R35 in [Projects](../rules/projects.md), checked by eye on `DeskProjectHome`. `answer-equal-options`, `answer-one-shortcut` and `sample-data` read the board.
