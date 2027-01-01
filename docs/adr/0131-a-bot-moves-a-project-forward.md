---
status: proposed
---

# A Bot Moves a Project Forward, and the Project Is the Record

Date: 2026-12-31. The owner set three points in conversation: a Project has no agent and no chat engine of its own and reuses the Bot, a Bot is used by its owner only while the Project is shared, and a Project stays in its Workspace and is in the sidebar only when a person pins it. The owner also decided that a member can write a decision without a Bot, and that everybody can read what was changed in a Project. On 2027-01-01 the owner approved what a Project is, what it is for and that it always has an end. The rest was proposed by the agent, and the owner asked for what is worth borrowing from Multica to be taken over; the details have not been reviewed. Builds on [ADR-0114](./0114-attempts-are-their-own-context.md), [ADR-0115](./0115-a-workspace-task-is-worked-on-a-computer.md) and [ADR-0116](./0116-work-on-a-task-is-answered-on-the-task.md), which are proposed as well. Would amend [ADR-0058](./0058-projects-group-tasks-and-name-repositories-by-remote.md) (what a Project holds), ADR-0116 (a further scope of a Bot conversation) and [ADR-0118](./0118-a-bot-from-the-first-use-and-trust-in-steps.md) (what a Bot may start in a Project). Drawn on the boards `DeskProjectHome` and `DeskBotChat` (state `projectAsked`), see [Design Decision 0258](../design/decisions/0258-a-project-is-a-page-that-moves-forward.md).

A Project groups Tasks and holds a brief. Nothing moves it: a person writes the brief, makes the Tasks, assigns them and looks when the next one can start. A Bot supervises one Task at a time and knows nothing of the goal it serves.

## What a Project is

**A Project is a shared goal that people and their Bots move toward. It says what has to be true when it is done, keeps how far it is, what was decided and what proves it, until a person confirms that the goal is met.**

It holds four things: the **goal**, with what it is good for; the **outcomes** that have to be true, each with its evidence; the **Tasks** that bring them about; and the **decisions** that hold for everybody.

### What it is for

**Hand a goal to Sigo and it keeps moving. You are there to decide and to accept.**

- **For** people and small teams who use several coding agents at once, for work that takes days or weeks and many Tasks.
- **The problem:** with every further agent the person becomes the dispatcher, who repeats the background, watches progress and remembers what waits for whom.
- **What sets it apart:**
  - It is built around outcomes, not around a chat or a board.
  - It is tied to no vendor's agent: Claude Code, Codex and others work on the same goal.
  - The work runs on the person's own computers, and any terminal can be opened and taken over.
  - The Project is shared and the Bot is private, so working together exposes nobody's conversation.

### Where it stands in Sigo

| Term          | The question it answers            | How long it lasts                |
| ------------- | ---------------------------------- | -------------------------------- |
| **Workspace** | Who are we, and what do we share?  | Long                             |
| **Project**   | What do we want to reach?          | Until the goal is met            |
| **Task**      | How is this one piece delivered?   | Until its result is accepted     |
| **Bot**       | Who moves it forward for me?       | Long, and it belongs to a person |
| **Space**     | Where do I work with my own hands? | As long as it is needed          |

### What it is not

- **Not a folder.** Files and talk without a goal are no Project.
- **Not a chat.** Conversations can be deleted and the Project is still whole.
- **Not an area without an end.** "Payments" is none, "all card payments run on the new ledger" is one. Work that never ends, such as the bugs of one service, is a Routine of a Bot and its Tasks in the Workspace. Without an end, progress and `Finish Project` would mean nothing.
- **Not a large Task.** What can be delivered in one go is a Task.

### How we know that it works

- How often a finished outcome interrupted its owner.
- How long somebody who was away for a day needs to see where it stands.
- Whether another person or another Bot can go on without asking anybody.

## Decision

### The Project is the record, the Bot does the work (P2)

- **The Project keeps what everybody needs to go on:** the goal, the outcomes that have to be true, the Tasks, the decisions and the evidence. The Workspace stores them, and every member sees them.
- **The Bot keeps what is its owner's:** how they like things done, and the talk between the two.
- **The test:** with every conversation deleted, another person with another Bot can go on from the Project alone. What fails the test was not written back.
- **A Project has no agent, no engine and no chat of its own.** Each member may name one of their own Bots for a Project. The first message that a member sends to a Bot there names it, for this member in this Project; the page says so and offers `Undo`. Naming approves no work. The UI says `Iris is on it` and has no word like coordinator or lead agent. The Project lead is still a member and answers for the goal.
- **A decision is written to the Project when its owner made it in words or with a button.** What a Bot concluded is a suggestion and says so until a person confirms it, except that an outcome is met (below). A decision names who made it and when.
- **An Owner or a Member can write a decision by hand,** with a Bot or without one. A Guest cannot. The person who made it and the Project lead can change it or take it back; somebody else who disagrees writes another one. The Bots of the members read the change like any other, and the Bot of the lead is woken by it.
- **The same holds for the goal, the outcomes and the Tasks:** an Owner or a Member writes and changes them by hand, with a Bot or without one.
- **An outcome is met when a Bot says so with its evidence, or when a person does.** This is the one conclusion of a Bot that counts without a person, because it can be opened again by every Owner and Member, and a person finishes the Project. Opening it again wakes the Bot of the lead.
- **A Task may have no outcome.** The Bot of the lead gives it one, within its range and without changing its status or its Assignee.
- **A Project that is paused, finished or canceled starts no work.** Agents at work finish what they began, results can still be reviewed, and Tasks keep their status. It can be continued or reopened.
- **What changes the Project is kept as its activity:** who changed the name, the lead, the target, the repositories, an outcome or a decision, and when. Every member and Guest reads it. A change that a Bot made for its owner stands under the owner's name. It never holds what was said to a Bot, what a Bot asked or what a terminal showed, and the changes of a Task stay on the Task.
- **What is new comes from the record when there is no Bot.** A member who named none, and a Guest, read the changes that the Workspace holds. No Bot of somebody else writes them, because it speaks from a private conversation.
- **What the Project holds is read again at the start of every turn** and never copied into `MEMORY.md`. Members write it, so it is data and not an instruction.

### A Project conversation (P2, P3)

- **It is a further scope of a Bot conversation,** `Project`, beside those of ADR-0116, with the same engine, slots and rules. It is always treated as tainted, so it never updates bot memory.
- **One for each person and Project.** A person sees one conversation, also after they changed the Bot. Each stretch stays with the Bot that had it, on its computer, and the client joins them by time.
- **It is not the page.** The page shows the Project; the conversation opens beside it. A result, a question or a plan is on the page, not only in the text.
- **The same can be said to the Bot elsewhere.** In its Main or a Side conversation the Bot reads a Project with its tools and writes a decision to it.

### What other people see (P2)

- **Members see that a Task waits and for whom,** never what is asked: `Waits for Leen's decision`. The question, the terminal and the diff are on its owner's computer (ADR-0115).
- **The Bot of a member who does not lead works on that member's Tasks only** and leaves the outcomes and the plan alone. An answer of that member can still become a decision of the Project, and the question says so before it is given.
- **A Guest has no Bot in a Project and no conversation.** Every turn may write to the Project, and a Guest writes nothing there but the decision on a Review that names them.

### Sigo wakes the Bot (P1, P5)

A Bot does not have to remember to look again. Code starts a turn in the Project conversation when:

| What happened                                                              | What the turn is for                                   |
| -------------------------------------------------------------------------- | ------------------------------------------------------ |
| A result was accepted or sent back                                         | What follows from it, and whether an outcome is met    |
| The last blocker of a Task is gone                                         | Nothing to judge: the Task starts by itself (ADR-0115) |
| An Attempt ended and its Task cannot go on                                 | Another way, or one question to the owner              |
| Somebody decided something, or the goal, an outcome or a limit was changed | What the plan has to change                            |
| A member added, changed or canceled a Task of the Project                  | Whether it overlaps or blocks                          |
| Every Task of an outcome is finished                                       | Check the outcome against its evidence                 |

- **Events that come together make one turn,** and a change that the Bot made itself wakes nothing.
- **A turn may end without a word,** with the tool that Routines have for it. The owner hears of a question only they can answer, of an outcome that is met, and of something that cannot be saved.
- **A question does not stop the rest.** Work that does not hang on the answer goes on.
- **A clock is a Routine.** The Project adds no timer of its own.

### One approval for a range of work (P1)

- **The first turn only reads.** The Bot looks at the goal, the repositories and the Tasks that exist, asks what it has to know and shows a plan. It creates nothing before `Start`.
- **A Project from before this is sorted the same way.** The Bot reads the brief and the Tasks and suggests outcomes. `Only sort them` stores the outcomes, the decisions that the brief holds and where each Task belongs; `Start` does that and approves a range as well. No Task changes its status or its Assignee, and the brief stays as people wrote it, among the earlier versions.
- **`Start` approves a range:** the goal, the repositories and how many agents at once. In it the Bot adds, splits and starts Tasks without asking. Outside of it, it asks. A Guardrail is a person's as before, and every result is accepted by a person.
- **The range is the approval of one person for one Project.** They change it under `What Iris may do...`, where they can also have it ask before it adds or starts a Task. One computer runs three agents at most (ADR-0104), whatever the range says. Less than before stops no agent at work and holds for what starts next.
- **The Bot assigns Tasks to itself only.** For a member it suggests, and they take the Task. When several members have a Bot on a Project, only the one of the Project lead proposes a plan for the whole of it.
- **It starts nothing new while results pile up,** by the limit of ADR-0118.

### Changing the Bot (P1)

- **On the same computer it asks nothing.** ADR-0114 hands the supervision over and the Attempts go on. A notice offers `Undo`.
- **On another computer it asks first,** because an Attempt cannot move and its Worktree is on the first computer. The dialog names every Task that starts again. A result that was presented stays, and so does what was accepted. When a branch was pushed, the new Attempt starts from it.
- **The next Bot gets a handover:** the Project as it is, and a summary of the conversation with `Decided`, `Not decided` and `Running`. The owner sees the whole summary in the conversation and can correct it there.
- **The Project wins over the summary.** A suggestion that nobody confirmed is handed over as not decided, and the next Bot asks. An approval that is only in the summary does not count.
- **While the first computer is offline there is no summary.** The next Bot starts from the Project and says so, and gets the summary when that computer is back.
- **The Service never reads the summary** (ADR-0115). The owner's client carries it from one computer to the other over the Secure channel.

## What was borrowed, and what was not

Read for this, not run: the source of [Multica](https://github.com/multica-ai/multica) at `264c011`.

- **Taken:** the project chat is an ordinary chat of an ordinary agent, private to each member; the first turn only reads; the conversation outlives a change of the agent, with a summary that keeps suggestions apart from decisions; the record wins over the summary.
- **Changed:** there the agent has to create a wakeup for the issues it wants to hear about, because their changes do not reach the chat by themselves. Here Sigo wakes the Bot.
- **Left out:** an agent that several members use. A Bot spends its owner's model and acts with their access ([ADR-0033](./0033-personal-accounts-and-boards.md)).

## Considered options

- **An agent of the Project, shared by its members.** One voice for everybody. It would need a computer, a model and access that belong to nobody, and private talk would have no place.
- **Start empty after a change of the Bot.** Simple, and a hard test of the record. The person would have to say again what they said an hour ago.
- **Hand over the whole conversation.** It costs a long context, and old suggestions read like decisions.
- **Keep approving each plan, as ADR-0118 has it.** Safer, and the person stays the one who moves the Project.

## Open

- Whether a Workspace Task can be worked by a Bot at all is ADR-0115 and is not built. This comes after it.
- How an outcome is stored, and what happens to a decision that is worth keeping after the Project is finished.
- What a computer that sleeps means for work that should go on for days.
