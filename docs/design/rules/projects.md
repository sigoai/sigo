# Rules: Projects (Desktop)

What holds for the page of a Project that a Bot moves forward. It is decided, drawn in part ([0258](../decisions/0258-a-project-is-a-page-that-moves-forward.md), [ADR-0131](../../adr/0131-a-bot-moves-a-project-forward.md)) and **not built**. Until it is, the app follows [0123](../decisions/0123-projects.md) and the boards `DeskProjectDetail` and `DeskNewProject`.

## The test

**Open it after a week. Do you know in five seconds what is true now, and whether anything waits for you?** Then delete every conversation: can a teammate with another Bot go on from the page alone?

## Rules

### The page

| No. | Rule                                                                                                                                                                                                                                                                                                      |
| --- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| R1  | **A Project stays in its Workspace.** The bar of the Workspace is on its page, also when it was opened from the sidebar. It is in the sidebar only when this person pinned it, from its page, its row in the list or a menu. There is no `+` there.                                                       |
| R2  | From top to bottom: the name, at most two sentences on what it is and what it is good for, one quiet line on what is new, the outcomes, and the card at the bottom. `About` holds what does not change from day to day.                                                                                   |
| R3  | **An outcome is a sentence that is true or not**, never a phase or a topic. Under it stand its open Tasks; finished ones are a number. One that is met shows what proves it. Its evidence stands under it like a Task: a Document, a link or a check. Progress counts outcomes that are met, never Tasks. |
| R4  | With more than five open Tasks under an outcome, those that only wait fold into one line, `9 more wait`. What needs this person or is at work never folds.                                                                                                                                                |
| R5  | **The card at the bottom is the only place that asks**, one thing at a time, and the message field is in it. While a terminal or a Review is open beside the page the card asks nothing, and its field speaks about what is open.                                                                         |
| R6  | A Task opens beside the page: its terminal, or its Review. The page stays, so the outcome that it serves stays in sight.                                                                                                                                                                                  |
| R7  | The line on what is new speaks for the Bot of this person and has its face. Without a Bot, and for a Guest, it has no face and is put together from the record. It goes when it was read.                                                                                                                 |
| R26 | **What a Bot can write here a person can write too,** where it stands: the name, the text at the top, outcomes and Tasks. With a Bot on the Project the buttons come under the pointer and with the keyboard; without one, `Add outcome` and `Add Task` are always there.                                 |
| R27 | **`Met` comes from a Bot with its evidence, or from a person.** `Not met yet` opens an outcome again without asking, and a notice offers `Undo`. Only a person finishes a Project.                                                                                                                        |
| R28 | A Project that is finished, paused or canceled keeps its page. The card says so and has the way back. It asks nothing else. While it is paused, a result that waits for this person still has its red dot.                                                                                                |
| R29 | A Task that no outcome has yet is in the last group, `Not sorted yet`, which has no ring. Without such a Task there is no group.                                                                                                                                                                          |
| R30 | **While a Bot works on an outcome itself, the outcome has one live line** that says what it does. It is no Task and has no menu. The evidence takes its place.                                                                                                                                            |
| R31 | `Finish Project`, `Pause Project`, `Cancel Project`, `Reopen`, `Continue` and `Delete` are shown to the Project lead and to the Owners of the Workspace only.                                                                                                                                             |
| R32 | A Task is moved to another outcome with `Move to…` in its menu. Nothing is dragged.                                                                                                                                                                                                                       |

### Who sees what

| No. | Rule                                                                                                                                                                                                                |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| R8  | **A red dot is only for what this person can answer.** What waits for somebody else says for whom, `Waits for Leen’s review`, and never what is asked.                                                              |
| R9  | A conversation, a terminal and a diff are their owner's. The conversation says `Only you see it`.                                                                                                                   |
| R35 | **A person has several conversations about a Project.** The card beside the page lists them and has `New conversation`. The card at the bottom of the page belongs to the standing one, which is first in the list. |
| R10 | `Start` names the Bot of this person on this Project. A question to a Bot names nothing. A person with one Bot sees no picker.                                                                                      |
| R33 | **What a Bot would write after it read something outside of the Project is shown first,** as the exact text, and `Post to Project` writes it. A Task that somebody else wrote or assigned waits for `Take it`.      |
| R34 | `What Iris may do…` shows the whole range and is read from the computer of the Bot. While that is away it says `Computer offline` and changes nothing.                                                              |
| R11 | When an answer becomes a decision of a Project that somebody else leads, the question says so before it is given.                                                                                                   |
| R12 | A Guest has no Bot, no conversation, no `+` and no card, except for a Review that names them.                                                                                                                       |
| R25 | **On the page of a Bot its Projects are the first group of the tab `Tasks`,** and only while there is one. A row says the one thing that matters now. The Tasks of a Project are not repeated below it.             |

### A narrow window and large text

| No. | Rule                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| --- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| R13 | **What stands beside the page is a card of its own,** with its title row, 8px from the page. `About`, `Activity` and the conversation are 376px, so the page does not move when one takes the place of the other. `About` and what opens in its place stand there while the page keeps 720px, the conversation while it keeps 480px. Otherwise they lie over it, below its title row (rule [M15](./main-window.md)). A terminal and a Review are 560px everywhere, so no terminal changes its size. |
| R14 | A conversation that lies over the page has the message field itself, because the card is under the veil.                                                                                                                                                                                                                                                                                                                                                                                            |
| R15 | The name of a Project and an outcome wrap and are never cut. In a row the name of the Task is cut before what is said of it. Beside a terminal or a Review a row says how it stands only when it needs this person, because a red dot alone says too little.                                                                                                                                                                                                                                        |

### The keyboard

| No. | Rule                                                                                                                                                                                                                                              |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| R16 | Opened because something needs you, the page has the focus on the card and on no button in it. Opened for any other reason, it is in the message field (rule [A16](./answering.md)). A new Project starts in its field.                           |
| R17 | `Tab` goes through the title row, the outcomes, `About` and the card. **The outcomes are one stop:** the up and down arrows go through outcomes and Tasks as one list, right and left open and close what is folded, and `Return` opens the Task. |
| R18 | What opens beside or over the page takes the focus. `Esc` closes it and gives the focus back to the row or button it came from. With nothing open, `Esc` leads to All Projects, except while something is typed.                                  |
| R19 | Only what has the focus has a ring. While it is on a Task, the numbers of the options are fainter and do nothing (rule [A6](./answering.md)).                                                                                                     |
| R20 | **After the card changed it takes no key and no click for 600ms.** The next question comes into the place of the last one, so a second press would answer something nobody has read. A key that is held counts once.                              |

### Decisions and activity

| No. | Rule                                                                                                                                                                                                                                                                                                         |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| R21 | **A decision is written where it will stand.** Every Owner and Member has the `+` beside `Decisions`, also without a Bot. It gets the name of who wrote it and the date. `Return` adds it, `Esc` drops it.                                                                                                   |
| R22 | The person who made a decision and the lead can `Edit` it or `Take back`. Taking back does not ask; a notice offers `Undo` (rule [D10](./dialogs.md)).                                                                                                                                                       |
| R23 | **`Activity` says who changed what the Project holds, and when:** the name, the lead, the target, the repositories, the outcomes and the decisions. Never what was said to a Bot, asked by one, or shown in a terminal. It opens in the place of `About` and keeps what the goal and an outcome said before. |
| R24 | What people wrote stays in their language. A Chinese name wraps and is cut like any other, and a branch keeps its name as it is.                                                                                                                                                                             |

## Words

| Use                                    | For                                            | Not                                   |
| -------------------------------------- | ---------------------------------------------- | ------------------------------------- |
| `What should be true when it is done?` | The one question of a new Project              | `Describe your project`               |
| `Make it a Project`                    | The card of a Bot that proposes one            | `Create`, `Upgrade`, `Promote`        |
| `Post to Project`                      | Writes what the Bot showed first               | `Share`, `Send`, `Publish`            |
| `Take it`                              | A Task of somebody else, before my Bot starts  | `Approve`, `Trust`, `Run`             |
| `Iris is on it`                        | The Bot that this person named here            | `Agent`, `coordinator`, `Assigned to` |
| `Start`                                | Approves the plan and a range of work          | `Approve`, `Run`                      |
| `What Iris may do…`                    | The range, and the place to change it          | `Permissions`, `Settings`             |
| `Met`                                  | An outcome with its proof                      | `Done`, `Completed`                   |
| `Not met yet`, `Mark as met`           | An outcome, by a person                        | `Undo`, `Reject`                      |
| `Reopen`, `Continue`                   | The way back: finished or canceled, and paused | `Restart`, `Resume`                   |
| `Not sorted yet`                       | Tasks that no outcome has yet                  | `Other`, `Backlog`                    |
| `Waits for <computer>`                 | Work of a Project whose computer is away       | `Offline`, `Stuck`, `Paused`          |
| `Move to…`                             | A Task, to another outcome                     | `Reassign`, `Change outcome`          |
| `Pin to sidebar`, `Unpin`              | The sidebar of this person                     | `Favorite`, `Star`                    |

## Boards that show it

`DeskProjectHome` · `DeskProjectList` (`moving`, `rowMenu`) · `DeskBotChat` (`projectAsked`, panel `tasksProjects`) · `DeskBotMaterials` (`tasksProjects`) · `DeskSidebarMenus` · `DeskShell` (`projects`)

## Not settled

- The boards are not redrawn for the rules R30 to R35 and for what changed in R3 and R10 ([0258](../decisions/0258-a-project-is-a-page-that-moves-forward.md#boards-to-change)).
- Japanese and Korean names, and rare Chinese characters. The renderer has a font for the common Chinese ones only.
