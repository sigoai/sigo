---
status: proposed
---

# A Bot Is There from the First Use, and Trust Is Explained in Steps, Not Stored as a Level

Date: 2026-12-28. The owner leaned towards a Bot for everyone and four levels of trust on 2026-12-27 and left the decision to the agent, within the direction and under the brief recorded in [ADR-0114](./0114-attempts-are-their-own-context.md); the owner has not reviewed it yet. Amends [Design Decision 0052](../design/decisions/0052-bot-create.md) (the first Bot is not created by hand) and leaves the **Autonomy level** of [ADR-0104](./0104-bot-as-foreman-attempts-on-the-computer.md) as it is.

Two things stand between a person and a Bot that supervises. The first Bot has to be created by hand, with a name and a model, before `Assign` has anything to offer. And how far a Bot goes is one setting with two values, while the product wants to open up further: a Bot that splits a Task, and one that takes Tasks by itself.

## Decision

### The first Bot needs no step (P1)

- **Sigo makes a person's first Bot on a computer the first time one is needed there:** the first `Assign`, the first `Lend to a Bot...`, or opening Bots. Until then the pickers show it as if it existed, so nobody meets an empty list or a form.
- **It is made, not installed.** A computer whose owner never uses a Bot keeps no Bot and no running Runtime.
- **It starts with a name and an avatar that can be changed, and with the best ready coding plan of that computer** as its model, as every new Bot does. Without a ready model, `Assign` shows what to fix, through the Model readiness that exists.
- **It is an ordinary Bot.** Nothing marks it as the default, and more Bots are created as today.
- **A second computer gets its own** when one is first needed there. A Bot runs on one computer, and a picker names the computer beside the Bot.

### Trust is four steps for the person, and three separate facts in the model (P2)

> Amended 2027-01-02 by [ADR-0131](./0131-a-bot-moves-a-project-forward.md#start-approves-a-range-p1-p4-p2-agent) (accepted; decided by the agent on delegation): in a Project, steps 2 and 3 are one act. `Start` approves a range once, in which the Bot plans, adds and starts Tasks without a further approval. Step 3 no longer waits for the two numbers of ADR-0104. Outside of a Project a plan is still a proposal that a person approves. The limit of five results and the Autonomy level stay.

The steps are how the product explains itself:

| Step | The person reads                      | What is stored                                                                     |
| ---- | ------------------------------------- | ---------------------------------------------------------------------------------- |
| 0    | I watch it myself                     | The Task is assigned to me                                                         |
| 1    | A Bot watches it for me (the default) | The Task is assigned to a Bot of mine. Its Autonomy level says how much it answers |
| 2    | The Bot plans                         | Nothing. A plan is a proposal that a person approves                               |
| 3    | The Bot takes work by itself          | A Project names one Bot of mine for its Tasks that are ready                       |

- **There is no setting with four values.** The steps differ in what they are about: a Task, a Bot, and a Project. One level would let "takes work by itself" be set without saying for which Project, and would make "no Bot" a setting of a Bot.
- **The Autonomy level keeps its two values,** `Ask me everything` and `Answer for me`.
- **A plan needs no permission, because it changes nothing until approved.** A Bot may propose to split a Task into Sub-tasks with their `Blocked by` relations. The proposal is a `Question` that shows them. Approving creates them as ordinary Tasks, assigned to that Bot. How the parent is closed and what a plan may hold are decided when it is built.
- **Taking work is chosen for one Project.** Its owner's choice names one of their own Bots. That Bot then takes the Tasks of the Project that are assigned to that person, have an Unstarted status, no open blocker and no work on them. It never takes an unassigned Task or one of someone else. In such a Project, assigning a Task to oneself therefore means "mine, and my Bot may start it": a person who wants to do one by hand starts it, which moves its status.
- **Amended 2027-01-02 by the owner ([ADR-0131](./0131-a-bot-moves-a-project-forward.md#what-members-wrote-is-text-from-outside-p4-p3-owner)):** of these Tasks the Bot takes by itself only one that its owner or the Bot made, or that its owner took. One that somebody else wrote or assigned waits for `Take it`, because its description runs in a coding agent with the owner's access.
- **Taking work stops when reviews pile up.** A Bot starts no Task it took by itself while five of its results wait for that person's review. Handing out work faster than it is reviewed only moves the queue. The number is a proposal until it is measured.
- **At every step a person accepts, and a person answers a Guardrail.**

## Order

Steps 0 and 1 and the first Bot ship with [ADR-0115](./0115-a-workspace-task-is-worked-on-a-computer.md). Planning follows `Blocked by`. Taking work comes last, after the two numbers of ADR-0104 have been read for some weeks.

## Considered options

- **One trust level from 0 to 3 on the Bot.** Easy to show as a slider. It joins three scopes into one value, and every later rule would have to ask which part of the level it means.
- **Create the Bot at installation.** It is then really always there. Every computer would run the Runtime for a Bot most of its owners have not used yet.
- **Keep creating the first Bot by hand.** The first `Assign` would lead to a form.
- **A switch that lets a Bot plan.** A plan a person must approve needs no second permission before it.
- **Let a Bot take the unassigned Tasks of the Project.** With one Assignee this is the other reading of "ready". In a team it would take what nobody gave it.
- **Let a Bot take any ready Task of a Workspace.** It would spend its owner's model on other people's work without their word, which ADR-0033 ruled out.

## Consequences

- The clients show a Bot that does not exist yet. Making it is one call that can be repeated, so two devices that need it at once get the same Bot.
- A Project gains one optional field for each member, who takes its ready Tasks. It is added with step 3.
- **Design Decisions to revise:** [0052](../design/decisions/0052-bot-create.md) (the first Bot), [0051](../design/decisions/0051-bot-home-and-sidebar.md) (Bots before the first one), [0123](../design/decisions/0123-projects.md) (who takes ready Tasks) and the Bot settings of [0208](../design/decisions/0208-one-review-card-and-the-failed-question.md) (the steps as explanation).
