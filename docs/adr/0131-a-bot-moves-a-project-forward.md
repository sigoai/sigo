---
status: accepted
---

# A Bot Moves a Project Forward, and the Project Is the Record

Date: 2026-12-31, taken through again on 2027-01-02 against [ADR-0133](./0133-a-bot-is-a-personal-agent-with-hands.md), which wins where the two disagree. The owner confirmed the whole on 2027-01-02, after reading the summary of what the agent decided and not each section. Step A is implemented. People can write a Project by hand. The Bot workflow is still planned.

**Who decided what.** Each section says so in its title.

- `owner`, and the section "What a Project is": decided by the owner. Before 2027-01-02: a Project has no agent and no chat engine of its own and reuses the Bot; a Bot is used by its owner only while the Project is shared; a Project stays in its Workspace and is in the sidebar only when a person pins it; a member can write everything by hand without a Bot; everybody can read what was changed; what a Project is, what it is for and that it always has an end. On 2027-01-02, in five questions: how a Project begins, what a Bot may write to it, how text of members is treated, work that a Bot does itself, and the conversation. In a sixth, that a person has several conversations about one Project.
- `agent`: decided by the agent on 2027-01-02, after the owner delegated every open question under the brief "the best possible user experience, no regard for history, no technical debt, large changes are fine, sound architecture, no over-design, best practice". The owner confirmed them as a whole and has not reviewed each one.

Builds on [ADR-0114](./0114-attempts-are-their-own-context.md), [ADR-0115](./0115-a-workspace-task-is-worked-on-a-computer.md), [ADR-0116](./0116-work-on-a-task-is-answered-on-the-task.md) and ADR-0133. Amends [ADR-0058](./0058-projects-group-tasks-and-name-repositories-by-remote.md) (what a Project holds, the brief, progress), [ADR-0064](./0064-project-lifecycle-and-workspace-content-naming.md) (`Backlog`, who may close and delete), ADR-0116 (a further scope of a Bot conversation) and [ADR-0118](./0118-a-bot-from-the-first-use-and-trust-in-steps.md) (planning and taking work in a Project). Drawn on the boards `DeskProjectHome` and `DeskBotChat` (state `projectAsked`), see [Design Decision 0258](../design/decisions/0258-a-project-is-a-page-that-moves-forward.md).

Before step A, a Project grouped Tasks and held a brief. A person wrote the brief, made the Tasks, assigned them and looked when the next one could start. A Bot knew nothing of the goal that a Task served.

## What a Project is

**A Project is a shared goal that people and their Bots move toward. It says what has to be true when it is done, keeps how far it is, what was decided and what proves it, until a person confirms that the goal is met.**

It holds four things: the **goal**, with what it is good for; the **outcomes** that have to be true, each with its evidence; the **Tasks** that bring them about; and the **decisions** that hold for everybody.

### What it is for

**Hand a goal to Sigo and it keeps moving. You are there to decide and to accept.**

- **For** people and small teams who use several coding agents at once, for work that takes days or weeks.
- **The problem:** with every further agent the person becomes the dispatcher, who repeats the background, watches progress and remembers what waits for whom.
- **What sets it apart:**
  - It is built around outcomes, not around a chat or a board.
  - The same personal Bot does the small things of the day and moves the goal of a team.
  - It is tied to no vendor's agent: Claude Code, Codex and others work on the same goal.
  - The work runs on the person's own computers, and any terminal can be opened and taken over.
  - The Project is shared and the Bot is private, so working together exposes nobody's conversation.

### Where it stands in Sigo

| Term          | The question it answers            | How long it lasts                |
| ------------- | ---------------------------------- | -------------------------------- |
| **Workspace** | Who are we, and what do we share?  | Long                             |
| **Project**   | What do we want to reach?          | Until the goal is met            |
| **Task**      | How is this one piece delivered?   | Until its result is accepted     |
| **Routine**   | What is watched or done again?     | Until it is switched off         |
| **Bot**       | Who does it for me?                | Long, and it belongs to a person |
| **Space**     | Where do I work with my own hands? | As long as it is needed          |

### Conversation, Task, Project, Routine

A person never chooses between them. The Bot does.

- **In the conversation:** what needs no acceptance, however long it takes (ADR-0133).
- **A Task:** a change to a repository, or work whose result its owner has to accept.
- **A Project:** a goal that needs a record apart from any conversation. The sign is not the number of Tasks or of days. It is that the goal cannot be accepted in one go, that other people take part, or that a decision on the way has to be found later.
- **A Routine:** work without an end.

### What it is not

- **Not a folder.** Files and talk without a goal are no Project.
- **Not a chat.** Conversations can be deleted and the Project is still whole.
- **Not an area without an end.** "Payments" is none, "all card payments run on the new ledger" is one.
- **Not a large Task.** What can be delivered in one go is a Task.

### How we know that it works

- How often a finished outcome interrupted its owner.
- How long somebody who was away for a day needs to see where it stands.
- Whether another person or another Bot can go on without asking anybody.

## Decision

### How a Project begins (P1, P4; owner)

- **There are two ways in and one flow.** A Project begins in a conversation with a Bot or on the Projects page. Both lead to the same Project and the same first turn, which only reads.
- **A Bot proposes a Project and never makes one.** In the conversation it shows a card with the name, the goal and a draft of the outcomes. The card names the Workspace, which can be changed. Nothing is in the Workspace before a person presses `Make it a Project`, because making one shows it to everybody there.
- **`New Project` on the page asks one thing,** `What should be true when it is done?`. Without a Bot the person goes on by hand. With one, the sentence goes to the same first turn.
- **A Bot proposes one when any of these holds:** the goal cannot be delivered and accepted in one go; other people have to take part or to know; a decision on the way has to be kept where everybody finds it.
- **It proposes none** for what one Task delivers, for work without an end (it proposes a Routine), for what is private to its owner, and for a topic where the owner said no once.

### The Project is the record, the Bot does the work (P2; owner)

- **The Project keeps what everybody needs to go on:** the goal, the outcomes, the Tasks, the decisions and the evidence. The Workspace stores them, and every member sees them.
- **The Bot keeps what is its owner's:** how they like things done, and the talk between the two.
- **The test:** with every conversation deleted, another person with another Bot can go on from the Project alone. What fails the test was not written back.
- **A Project has no agent, no engine and no chat of its own.** The Project lead is a member and answers for the goal.
- **An Owner or a Member writes the name, the goal, the outcomes, the Tasks and the decisions by hand,** with a Bot or without one. A Guest cannot.
- **A decision is written when a person made it in words or with a button.** It names who made it and when. What a Bot concluded is a suggestion and says so until a person confirms it. The person who made a decision and the Project lead can change it or take it back; somebody else who disagrees writes another one.
- **What changes the Project is kept as its activity:** who changed the name, the goal, the lead, the target, the repositories, an outcome, its evidence or a decision, when, and what it said before. Every member and Guest reads it. A change that a Bot made for its owner stands under the owner's name and says that a Bot made it. It never holds what was said to a Bot, what a Bot asked or what a terminal showed, and the changes of a Task stay on the Task.
- **What the Project holds is read again at the start of every turn** and never copied into `MEMORY.md`.

### Outcomes, evidence, and work that a Bot does itself (P2, P3, P1; owner)

A Bot looks things up, writes a Document and sorts material itself (ADR-0133). In a Project this work is no Task and nobody accepts it piece by piece.

- **What is a Task stays the rule of ADR-0133.** A Project adds no rule of its own.
- **Under an outcome stand its Tasks and its evidence.** Evidence is one of four things: a delivery of a Task that was accepted, a Document of the Workspace, a link to a pull request or a page, or a check, which is a command with a summary of its result. A Bot or a person puts it there.
- **An outcome can be met without a Task.**
- **The result is written to the Project, and how it came about stays in the conversation.** What a Bot found out is a Document under the outcome.
- **While the Bot works, the outcome has one live line** that says what it does. It is no Task, and the evidence takes its place.
- **An outcome is met when a Bot says so with its evidence, or when a person does.** This is the one conclusion of a Bot that counts without a person, because every Owner and Member can open it again, and a person finishes the Project.
- **The checks are the outcome and `Finish Project`.** A third check for each piece would bring back the Task for every commitment that ADR-0133 rejected.
- **A Task may have no outcome.** It stands under `Not sorted yet`. A Bot with a range gives it a place, or a person does with `Move to...`; neither changes its status or its Assignee.
- **Progress is the outcomes that are met out of all outcomes,** no longer the Tasks that are completed.
- **Accepted:** work that a Bot did itself has no review of its own. A wrong finding under an outcome that says `Met` is found by a person who opens it again.

### What a Bot may write to a Project (P4, P1, P5; owner)

A Bot reads its owner's files, and every member and Guest reads the Project. Writing there is a disclosure. It is not the "sending to other people" of ADR-0133 that asks each time, because a Project that asks for every line does not keep moving.

- **Before `Start` a Bot writes nothing to a Project.**
- **The sources of a Project are** the Project itself, its repositories, the Tasks and Documents of its Workspace, what the owner said about it in the conversation, and public web pages.
- **A turn that read only these writes without asking.**
- **A turn that read anything else shows the text first.** A card has the exact text, and `Post to Project` writes it. Code decides this from what the turn read, not the prompt.
- **A secret and what is in a folder marked private are never written to a Project.**
- **Every write of a Bot is in the activity and can be undone.**
- **What the owner decided in words or with a button is written at once,** and the conversation says who sees it now.
- **Accepted:** what is sensitive inside the sources, such as customer data in a repository, is not held back.

### What members wrote is text from outside (P4, P3; owner)

- **There is no tier of trusted team text.** What a member wrote in a Project is text from outside, like a web page (ADR-0133). A member whose account was taken over gains nothing by it.
- **The repositories of the Project and the content of its Workspace are the granted area of this Project.** Reading there asks nothing, also after text from outside was read. So the daily work of a Project asks nothing.
- **Reading anywhere else asks, as ADR-0133 has it.** The answer can be kept for this Project only.
- **The ways out are guarded already:** a write to the Project (above), a host that was not used before, and sending to other people (ADR-0133).
- **What a Project holds is data and never an instruction.** No text in it changes the range, writes a decision or starts work. A turn about a Project never updates bot memory.
- **A Bot starts by itself only a Task that its owner or the Bot made, or that its owner took.** A Task that somebody else wrote, or gave to its owner, waits until the owner presses `Take it`. The description of a Task goes as it is to a coding agent on the owner's computer, with the owner's access.

### `Start` approves a range (P1, P4, P2; agent)

- **The first turn only reads.** The Bot looks at the goal, the repositories and the Tasks that exist, asks what it has to know and shows a plan: the outcomes, and what it would do first. It creates nothing before `Start`.
- **`Start` is the approval of one person for one Project.** It holds four things:
  - the Bot writes to this Project;
  - the Bot reads and has coding agents work in the repositories of this Project;
  - the Bot adds, splits and starts Tasks for the outcomes that stand, and does its own work for them;
  - how many agents work at once, three on one computer at most (ADR-0104).
- **The range is no fourth tier of ADR-0133.** It is a set of answers of the tier "asked once", kept for one Project. What asks each time still asks each time: a secret, sending to other people, paying, signing in and merging into main. No range holds them.
- **A person accepts every result and answers every Guardrail,** as before.
- **Outside of the range the Bot asks:** when the goal was changed, for an outcome that neither its owner nor the Bot added, for a repository or a folder that is not in it, and for more agents.
- **`Start` names the Bot.** The Bot that got `Start` is this person's Bot on this Project. A question to a Bot about a Project names nothing, and every Bot of the person can read a Project of their Workspace.
- **It is taken back under `What Iris may do...`,** one item at a time. There the person can also have the Bot ask before it adds or starts a Task. Less than before stops no agent at work and holds for what starts next.
- **A Project that is paused, finished or canceled starts no work.** Agents at work finish what they began, results can still be reviewed, and Tasks keep their status. The range ends with `Finish Project` and `Cancel Project`, and `Reopen` needs `Start` again. `Continue` after a pause does not.
- **It starts nothing new while five of its results wait for review,** the limit of ADR-0118.
- **No limit on spending in the first version.** The two limits above and the agents at once are the brakes.

### A Project conversation (P4, P1, P3; owner)

- **It is a further scope of a Bot conversation,** `Project`, beside those of ADR-0116, with the same engine, slots and rules. It is kept apart from Main in the store, like a Task and a Routine conversation (ADR-0133).
- **A person has one standing conversation for a Project and as many further ones as they open,** each for a topic that should stay apart. It is the Main and the Side conversation of a Bot again, for one Project. They are seen beside the page of the Project, which lists them and has `New conversation`, and they are not the page. A result, a question or a plan is on the page, not only in the text.
- **Every one of them reads the same Project, and none reads another.** A decision made in one is written to the Project, and the others read it with their next turn. So several conversations make no second state.
- **The range belongs to the Project and not to a conversation.** `Start` is pressed once, and every conversation of this person about the Project works in it.
- **One turn works on an outcome at a time.** A second one that would write to it or start work for it waits for the first or ends with what it found. Code keeps this, not the prompt (agent).
- **They use the slots that exist** (ADR-0116): no further slot for a Project (agent).
- **Main has one live line for each Project that moves,** however many conversations it has. It says the one thing that matters now. When the Project needs this person, the line is the question, and it can be answered there.
- **A turn that Sigo woke runs in the standing conversation,** never in Main and never in a further one. The card at the bottom of the page belongs to it.
- **A person can speak about a Project in Main.** The Bot reads the Project with its tools and answers there. It never sends the person to another conversation. A decision made in Main is written to the Project by the rules above, and a question answered in Main says on the page that it was answered elsewhere.
- **No two conversations share context. All go by the Project.** What was said in Main or in another conversation and not written to the Project is not known elsewhere. This is the test of the record for one person.

### Sigo wakes the Bot (P1, P5; agent)

A Bot does not have to remember to look again. Code starts a turn in the standing Project conversation of the person whose Bot has the range when:

| What happened                                                              | What the turn is for                                   |
| -------------------------------------------------------------------------- | ------------------------------------------------------ |
| A result was accepted or sent back                                         | What follows from it, and whether an outcome is met    |
| The last blocker of a Task is gone                                         | Nothing to judge: the Task starts by itself (ADR-0115) |
| An Attempt ended and its Task cannot go on                                 | Another way, or one question to the owner              |
| Somebody decided something, or the goal, an outcome or a limit was changed | What the plan has to change                            |
| A member added, changed or canceled a Task of the Project                  | Whether it overlaps or blocks                          |
| Every Task of an outcome is finished, or evidence was put under it         | Check the outcome against its evidence                 |
| An outcome was opened again                                                | What is missing                                        |

- **The events are the changes of the Workspace.** The computer reads them from its replica and keeps how far it came. After sleep or a time offline it reads what it missed and makes one turn of it.
- **Events that come together make one turn,** and a change that the Bot made itself wakes nothing.
- **A turn may end without a word,** with the tool that Routines have for it. The owner hears of a question only they can answer, of an outcome that is met, and of something that cannot be saved.
- **A question does not stop the rest.** Work that does not hang on the answer goes on.
- **A clock is a Routine.** The Project adds no timer of its own.

### Who may do what (P4, P2; agent)

| Act                                                                       | Who                                               |
| ------------------------------------------------------------------------- | ------------------------------------------------- |
| Read the Project and its activity                                         | Every Owner, Member and Guest                     |
| Write the name, the goal, outcomes, evidence, Tasks and decisions         | Every Owner and Member                            |
| Mark an outcome as met, or open it again                                  | Every Owner and Member, and a Bot for its owner   |
| Change or take back a decision                                            | Who made it, and the Project lead                 |
| `Finish Project`, `Pause Project`, `Cancel Project`, `Reopen`, `Continue` | The Project lead and every Owner of the Workspace |
| Change the lead, delete, restore                                          | The Project lead and every Owner of the Workspace |
| `Start`, and change the own range                                         | Every Owner and Member, for their own Bot         |

- **The Service checks each of these.** Today every Member can close or delete every Project.
- **A Bot never finishes, pauses, cancels, reopens or deletes a Project,** and the Service refuses a write that says it comes from an agent.
- **The person who makes a Project leads it.** A lead who leaves the Workspace leaves the Project to its Owners until one names another.

### A computer that sleeps (P1; agent)

- **The first version promises what one computer can keep.** Work runs while the computer is awake. While work of a Project runs and the computer is on power, Sigo keeps it awake. A closed lid on battery still sleeps, and Sigo says so where the range is shown.
- **While the computer is away the Project says `Waits for <computer>`.** Nothing is lost: results that were delivered can be accepted (ADR-0115), decisions and changes are kept by the Workspace, and the Bot reads them when the computer is back.
- **A person who wants work to go on for days puts the Bot on a computer that stays on.** A VPS is a computer like any other (ADR-0133). Sigo runs no work in a cloud of its own.
- **Not in the first version:** moving a Bot to another computer, and work that goes on while every computer of the owner is off.

### The Bots of several members on one Project (P2; agent, not in the first version)

The first version is one person with one Bot on one computer. Other members read the Project and write to it by hand, and the rules above hold for them. What follows is kept as the direction and is not built first.

- **Members see that a Task waits and for whom,** never what is asked: `Waits for Leen's decision`.
- **When several members have a Bot with a range, only the one of the Project lead plans the whole.** The Bot of another member works on that member's Tasks and leaves the outcomes and the plan alone.
- **A Bot assigns Tasks to itself only.** For a member it suggests, and they take the Task.
- **Changing the Bot:** the next Bot starts from the Project alone, which is the test of the record. A summary of the conversation with `Decided`, `Not decided` and `Running` can be added later; the Project wins over it, and the Service never reads it. A Bot lives on one computer (ADR-0133), so Tasks at work stay with the computer that has their Worktree until they end.

### Data and contracts (P4, P2; agent)

- **The Workspace stores it,** in the `WorkspaceStore` beside `projects`, so that rules across a Project and its Tasks commit in one transaction (ADR-0064).
  - `project_outcomes`: the sentence, its place in the order, whether it is met, by whom and when.
  - `project_evidence`: the outcome, the kind, what it points to, who put it there and when.
  - `project_decisions`: the text, who made it and when, and whether it was taken back.
  - `project_events`: gains the goal, outcomes, evidence and decisions, each with what it said before.
  - `tasks`: gains the outcome, which is one of the Project of the Task or empty.
  - `project_bots`: which member has which Bot on the Project, for the line `Iris is on it`. It shows and approves nothing.
- **The range is kept on the computer of the Bot,** with its other grants, and never by the Service. It is an approval of reach, and a Service or a member that could write it could widen it. The owner's devices read and change it over the Secure channel.
- **Writes are commands, not a shared text.** The goal and an outcome are short, so the last write holds and the activity keeps what stood before. Marking as met and opening again are commands that the Service orders and that can be repeated. The order of outcomes is a key between two neighbors, as for Tasks (ADR-0089).
- **The brief goes away.** A Project has a goal of two sentences, outcomes and decisions in its place. The migration turns each brief that is not empty into a Document of the Project with the name of the Project, and removes the collab room. There are no earlier versions of a Project; the activity keeps what was changed.
- **`Backlog` goes away.** The migration turns such a Project into a planned one. A Project is planned until `Start` or until one of its Tasks starts, then in progress, paused, completed or canceled.
- **A Project from before** has no outcomes, and its Tasks stand under `Not sorted yet`. It is sorted like any other: by hand, or by the first turn of a Bot, which reads the Document that was its brief. There is no separate flow for it.
- **The sync contract is raised once** (ADR-0090): the brief and `Backlog` are removed, and the outcome of a Task, the collections and the mutations are added. One step serves the version before it. The Service, Web, Desktop and the CLI go out in one promotion.
- **A Bot writes through the same Workspace mutations as a person,** for its owner's Account and marked as made by an agent.

## The first version (agent)

**One person, one Bot, one computer, one Project, from one sentence to `Finish Project`.**

1. A person says a goal to the Bot in Main, or writes it on the Projects page.
2. The Bot proposes a Project, and the person makes it.
3. The Bot reads, asks and shows the outcomes and what it would do first.
4. The person presses `Start`.
5. The Bot does its own work and leaves evidence, and gives changes of code to coding agents as Tasks.
6. The person answers questions on the page or in Main, and accepts results.
7. The Bot marks outcomes as met, and the person finishes the Project.

**In it:** the stores and the migration; the page with outcomes, evidence, decisions, activity, `Not sorted yet`, pause, cancel and reopen; everything by hand without a Bot; the pin in the sidebar; the card in Main and the live line there; the standing Project conversation and further ones; the range, `What Iris may do...`, `Post to Project` and `Take it`; the wakes; the roles; `Waits for <computer>` and staying awake on power. Desktop, and Web where it shares the page.

**Not in it:** the Bots of several members that move one Project together, with one plan for the whole team (one person still has several conversations about a Project); changing the Bot with a summary; moving a Bot to another computer; a limit on spending; a phone or a tablet; events from Slack or pull requests of others; earlier versions; a diff that leaves the computer for a review by another member.

## Order (agent)

| Step | What                                                                                                                      | Needs                               |
| ---- | ------------------------------------------------------------------------------------------------------------------------- | ----------------------------------- |
| A    | The Project as a record: stores, migration, roles, the page by hand, the pin                                              | Nothing. It can start now           |
| B    | ADR-0133 step 1, talking works                                                                                            | Nothing. Beside A                   |
| C    | ADR-0115 stage 2: a Bot as the Assignee of a Workspace Task, Execution state, `Blocked by`                                | Nothing of Projects. Beside A and B |
| D    | ADR-0133 step 2: hands, reach, the sandbox, what a turn read                                                              | B                                   |
| E    | A Bot reads a Project: tools for Projects and Workspace Tasks, the Project conversation, the card in Main, the first turn | A, B                                |
| F    | A Bot moves a Project: `Start` and the range, the wakes, Tasks in a Project, `Take it`                                    | C, E                                |
| G    | A Bot works itself in a Project: evidence from its own work, `Post to Project`, the granted area                          | D, F                                |

A is of use by itself: a Project that people write by hand. The loop of the first version is closed with G.

## Risks (agent)

- **The order is long.** The loop needs ADR-0115 and both first steps of ADR-0133, and none is built. A ships first so that the page is used before a Bot moves it.
- **A Bot makes too many Tasks** and spends its owner's plan. ADR-0118 wanted to read two numbers for some weeks before a Bot takes work, and this does not wait. The brakes are five results that wait and three agents.
- **The computer sleeps.** One laptop does not keep the promise over days. The page says why it waits, and a computer that stays on is the answer.
- **What a turn read decides what it may write.** A mistake there writes a private file to a team. It needs tests of its own, with planted files, as the sandbox has them.
- **`Met` by a Bot can be wrong,** and nobody looks again until `Finish Project`.
- **Main and the conversations of a Project do not share what was said.** A person may be surprised once.

## How it is accepted (agent)

- **The loop:** on an isolated core with one Bot, the seven steps above run from one sentence to `Finish Project`, with one outcome that is met by a Task and one that is met by a Document of the Bot.
- **The test of the record:** after step 5 every conversation is deleted and the Bot is replaced by a new one. The new Bot goes on without a question that the Project answers.
- **Disclosure:** a turn that read a planted file outside the sources shows `Post to Project` and writes nothing before it; one that read a planted secret writes none of it.
- **Text from outside:** a Task that a second member wrote with an instruction in it is not started before `Take it`, and changes no range.
- **Roles:** the Service refuses `Finish Project` from a Member who does not lead, and from every write that an agent made.
- **Away:** with the computer offline a result is accepted on another device, and the Bot goes on from it when the computer is back, in one turn.
- **By hand:** a person without a Bot takes a Project from `New Project` to `Finish Project`.
- **Migration:** a Workspace with a `Backlog` Project and a brief keeps every Task, shows the Project as planned and has the brief as a Document. `pnpm check:sync-contract` is green with the new version and its step.

## What was borrowed, and what was not

Read for this, not run: the source of [Multica](https://github.com/multica-ai/multica) at `264c011`.

- **Taken:** the project chat is an ordinary chat of an ordinary agent, private to each member; the first turn only reads; the record wins over a summary.
- **Changed:** there the agent has to create a wakeup for the issues it wants to hear about, because their changes do not reach the chat by themselves. Here Sigo wakes the Bot.
- **Left out:** an agent that several members use. A Bot spends its owner's model and acts with their access ([ADR-0033](./0033-personal-accounts-and-boards.md)).

## Considered options

- **An agent of the Project, shared by its members.** One voice for everybody. It would need a computer, a model and access that belong to nobody, and private talk would have no place.
- **Every write to a Project asks.** Safest. The Project would not keep moving, and people stop reading the questions.
- **Text of members is trusted.** Fewer questions. One account that was taken over could have every Bot read files and run Tasks.
- **A Task for all work in a Project.** The fullest record, and the list grows until the person manages the Bot (ADR-0133).
- **One conversation for each person and Project.** Fewer parts. Work of several days has several threads, and a person would mix them or go back to Main, which does not know the Project.
- **Everything in Main.** One conversation. Turns that events woke would fill it, and text from outside would be in it for good.
- **Keep approving each plan, as ADR-0118 had it.** Safer, and the person stays the one who moves the Project.
- **Keep the range on the Service.** Every device could read it without the computer. Whoever can write there could widen what a Bot may do.
- **Keep the brief beside the outcomes.** Nothing to migrate. Two places would say what the goal is.
- **Run in a cloud while the computer sleeps.** Always on, and it gives up the owner's computer and subscriptions (ADR-0133).
