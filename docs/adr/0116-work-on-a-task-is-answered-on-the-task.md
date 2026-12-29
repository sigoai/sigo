---
status: proposed
---

# Work on a Task Is Read and Answered on the Task, and a Bot Has a Conversation for Each Task and Topic Beside Its Main One

Date: 2026-12-28. Decided by the agent on delegation from the owner, within the direction and under the brief recorded in [ADR-0114](./0114-attempts-are-their-own-context.md); the owner has not reviewed it yet. Two points are the owner's, set on 2026-12-28 after a [survey of other products](../research/task-assignee-and-bot-supervision-survey.md): a Bot has several conversations with its owner beside a main one, and such a conversation need not belong to a Task, because the owner may start one. The owner also confirmed on 2026-12-28 that an agent works only on a Task and that the Bot makes that Task itself. On 2026-12-29 the owner asked for the side conversation to be built first, with a topic of the direct chat in a chat app as one, and for every decision on it to be made for them under the brief "the best possible user experience, no regard for history, no technical debt, large changes are fine, sound architecture, no over-design, Rust and nsh best practice". The owner read the list of those decisions and accepted it on the same day. They are the three sections from "Side conversations are built first" on; everything else here is still not reviewed. Read for them, not tested: the source of Orca at `da9be680`. The first draft of this ADR kept no conversation for a Task and is listed under the options. Amends [ADR-0104](./0104-bot-as-foreman-attempts-on-the-computer.md) (where a Bot turn about a Task runs, and where its decisions show), [ADR-0105](./0105-outside-conversations.md) ("Exactly one per Bot", "Work on Tasks waits for the Bot conversation only", and where the Attempts of a proposed Task wake the Bot), [ADR-0109](./0109-chat-apps.md) (a topic of the owner's direct chat is a conversation of its own), [Design Decision 0049](../design/decisions/0049-bot-model.md) (a Bot has only one session) and [ADR-0112](./0112-task-comments-threads-and-per-person-updates.md) (a comment that reaches a Bot).

Everything a Bot does about any Task happens in its one conversation with its owner. Read on 2026-12-27:

- **Every wake carries the whole conversation.** `build_turn_prompt` sends `SOUL.md`, `MEMORY.md`, every item of the Bot conversation that is not compacted, and then the wake message. The wake message is already built from the Task alone: its text, its Attempts, the newest Requests with their corrections, the results.
- **One turn for each Bot.** A second wake gets `Busy`. With five Tasks at work, a Request waits behind the check of another Task, and one that is not judged within three minutes goes to the owner.
- **A wake taints the conversation.** What an agent wrote is untrusted, so every wake turn is tainted, and its items taint the context the owner talks in.
- **The reply lands in the conversation,** between whatever the owner was talking about.

## Decision

### A Bot has three conversations with its owner (P2, P3)

|                | Main conversation                                                                                                                    | Side conversation                | Task conversation                              |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------- | ---------------------------------------------- |
| Started by     | Nobody: it exists with the Bot                                                                                                       | The owner, at any time           | Sigo, when a Task is first assigned to the Bot |
| How many       | One                                                                                                                                  | Any number                       | One for each Task of the Bot                   |
| About          | What spans Tasks, and what has no other place: Routines, settings cards, the owner's direct chat in a chat app outside of its topics | One topic the owner chose        | One Task                                       |
| Where it shows | The Bot page                                                                                                                         | The Bot page, in a list          | The Task page                                  |
| Trust          | The owner's word, tainted only as it is today                                                                                        | The same                         | Always tainted                                 |
| `MEMORY.md`    | In the prompt; the Bot may update it                                                                                                 | The same                         | In the prompt; never updated                   |
| Ends           | Never                                                                                                                                | The owner archives or deletes it | Closed with its Task, and kept to read         |

- **All three are the `Owner` kind of ADR-0105, with a scope:** `Main`, `Side`, or `Task` with its Task. Each owns what ADR-0105 gives a conversation: its items, its one turn, its checkpoint and taint, its cursor in a subscription CLI and its read position. Nothing new is built for them.
- **A conversation need not belong to a Task. Work always does.** In every conversation the Bot causes work in one way: it creates or changes a Task and assigns it. No agent works without a Task, and no Attempt hangs on a conversation. A side conversation is talk with its own context, and so it is not the "Bot sub-session beside the Task" that the direction ruled out.
- **The Bot makes the Task itself.** When the owner asks in the main or a side conversation for something an agent has to do, the Bot writes a Task, assigns it to itself and starts, in the same turn and without a question. It is a Local Task unless the owner names a Project. The conversation shows it as a card with `Undo`. The owner never makes a Task in order to get work done.
- **What a Bot does without a Task is talk:** it reads, answers, plans and remembers. The Bot itself runs no command and writes no file ([ADR-0104](./0104-bot-as-foreman-attempts-on-the-computer.md)), so whatever needs either is the work of an agent and has a Task, however small it is.
- **What passes from a conversation to a Task is the Task:** the title, description and checklist the Bot wrote. A Task conversation starts from its Task and not from a copy of the talk that led to it.
- **The events of a Task go to its Task conversation and nowhere else.** A conversation that created a Task gets nothing more of it in its context. Its card of the Task is drawn from the record, so it shows where the Task stands now and opens the Task page. When the owner asks there, the Bot reads the Task with its tools.
- **Conversations do not wait for each other.** Each has one turn at a time, and a slot of the Bot stays kept for the main conversation, as ADR-0105 has it.
- **The owner never has to choose.** The Bot page opens on the main conversation, and everything can be said there. `New conversation` is for a topic that should keep its own context.
- **Routines left the main conversation** with [ADR-0122](./0122-a-routine-hit-starts-its-own-conversation.md): each Routine hit has a conversation of its own, and the table above still names them under the main one.

### Side conversations are built first (P1, P2, P3)

Task conversations and the Task page follow as a second piece of work.

- **Until Task conversations exist, the events of a Task wake the main conversation,** as today, whichever conversation created the Task. The second piece replaces that whole path, and nothing of it stays. A Task that the Bot makes in a side conversation is shown there as the main conversation shows it today; the card with `Undo` comes with that second piece.
- **It is built on the scope that [ADR-0122](./0122-a-routine-hit-starts-its-own-conversation.md) gives an owner's conversation.** A side conversation adds its scope, where its title came from and the time it was archived, in one migration. That migration rebuilds the conversation table, as the two migrations of ADR-0122 did, because the check of the table names every scope; no later change for side conversations touches the table. The kind of a conversation is a type: `Owner` with a scope of `Main`, `Side` or `Routine`, `Outside` with its access, or `Webhook`, as ADR-0122 built it. The scope `Routine` carries no hit, and a scope `Task` comes with Task conversations. A side conversation has an ID of its own.
- **Only the owner starts one:** with `New conversation` in Sigo, or with a topic in the direct chat of a chat app. A Bot starts none and proposes none. Sigo starts the conversations of Tasks and of Routine hits, and no others.
- **The first message creates it.** The client makes the ID, and the message and the conversation are stored in one transaction. A message that is sent twice makes one conversation, and no conversation is ever empty. No call only creates one. The conversation keeps the operation of the message that opened it, unique for a Bot, so a repeat finds it even when it names another ID.
- **Its title is the beginning of the first message until the Bot names it,** in its first turn, with a tool that only that turn has. No second request to a model is made for a title, and when the Bot names nothing, the first words stay. The owner can rename it, and a name by the owner is never replaced. A coding plan reads its tools once for a session, so there the tool stays after the first turn; in every case it names a conversation only while the title is still the beginning of the first message. The first turn is the one before any turn of the conversation has ended well, so a first turn that failed or was stopped leaves the tool to the next. A tainted turn names nothing, because a title is read in other conversations.
- **It never closes by itself.** The owner archives it, and it can still be read then. A new message brings it back, from Sigo or from its topic in a chat app. The owner can also delete it, after a question that says what goes: its messages, and the cards in it that are not answered. Its Tasks stay, because no work hangs on a conversation.
- **Conversations share `SOUL.md` and `MEMORY.md`, and nothing else of another one is put into a prompt.** The Bot has a read tool that lists the Bot conversations of its owner by title and reads one. A turn that read a Task conversation or a Routine conversation is tainted from then on, as after any untrusted text, and so is a turn that read a message which a tainted turn wrote in the main or a side conversation; otherwise untrusted text would pass through a side conversation into memory. Outside conversations are not in that list. One read returns the newest messages up to a limit and says how many earlier ones are left, and one list names the newest 30 side conversations and 10 Routine conversations and takes a search on titles.
- **Memory gains one rule.** `MEMORY.md` is written only through a tool that appends. The append reads the file and writes it whole, so the appends of one Bot are done one after another, and two conversations that write at the same time lose no line.
- **One turn at a time in each conversation, and none waits for another.** A message in a conversation whose turn runs steers that turn, as today. The store keeps this rule when it admits a turn; the pure turn machine does not know it. The Bot keeps its four slots: one for the main conversation, and three that all others share (ADR-0105, ADR-0122). When they are taken, a turn waits and is not refused, and a turn that a message of the owner started goes before one of an Outside or a Routine conversation. A Routine turn is not in that line: its hit waits in `sigo-routines` and asks again (ADR-0122), and it takes no slot while a turn waits. No setting is added.
- **With a coding plan the conversations take turns at each step.** Such a Bot asks its model one step at a time, so a side conversation waits for the running step of another conversation, and not for its whole turn. With a model by API key the steps run side by side.

### A topic of the direct chat is a side conversation (P1, P3)

- **A message of the owner in the direct chat goes to one conversation, by the first of three rules that fits.** It quotes a message of the Bot: it goes where that message came from. It is in a topic: it goes to the side conversation of that topic, which the first message there creates. Otherwise it goes to the main conversation.
- **A topic is what the chat app itself keeps as a thread:** on Lark a thread with a `thread_id`, on Telegram a topic of the private chat. A quoted reply outside of one is no topic, as in a group (ADR-0119).
- **The message at the top of a topic decides.** Every message in a topic quotes the message at its top and nothing else, because Lark gives each of them a parent. A topic under a message of the Bot belongs to the conversation that message came from, and opens no side conversation: under a Routine report it reaches the Routine conversation, and under the notice of a question it answers the question. A topic under a message of the owner is a side conversation. When the conversation of the top message is gone, or the owner deleted the side conversation of a topic, the next message there opens a new one.
- **The ID of such a conversation comes from the message that opened it,** so a message that Lark delivers twice, or a stop between the two stores, still makes one conversation. `chat-apps` keeps which topic is which conversation, and `bots` keeps the conversation.
- **Every message the Bot sends into the direct chat is kept as a return address,** not only the parts of a Routine report, so a quote finds its conversation.
- **An answer that Lark refuses for a topic stays in Sigo** and holds up no other answer.
- **The answer goes where the turn was spoken to** (ADR-0109): into the topic when one of its messages came from there, and always into Sigo.
- **Nothing is mirrored.** A side conversation that began in Sigo opens no topic in a chat app, and what the owner writes in Sigo is not posted there.
- **The main conversation stays the direct chat outside of topics.** The direct chat has one person, the owner, so one conversation can take it. Orca gave the same routing up, because its Home had to answer the direct messages of many people.

### Where a side conversation is seen (P1)

The boards come first and decide the rest.

- **The list is in Bot home,** opened from the title row beside `Tasks` and `Settings`: the main conversation on top, then the others by their last message, with a dot on what is not read, `New conversation` above them and the archived ones at the end.
- **A side conversation stands in the place of the main conversation,** with its title and an arrow that leads back, as a Routine conversation does ([Design Decision 0233](../design/decisions/0233-a-routine-has-a-page-and-each-time-a-conversation.md)). On the desk the list stays beside it, and the open one is marked in it.
- **The sidebar keeps one row for each Bot,** with no rows under it.
- **Each conversation has its own address, its own draft, and its own `Start fresh` and compaction.** A push opens the conversation it is about.
- **What is not read is counted for each conversation,** and the row of the Bot says whether any of them has something. `Needs you` stays a count of the Bot, and a card opens in the conversation it is in. A push names its conversation, and the phone still groups them by Bot.

### The Task page is the thread (P1)

- **One timeline, from three places.** The shared record comes from the Workspace ([ADR-0115](./0115-a-workspace-task-is-worked-on-a-computer.md)). For the owner of the computer, the private work is read from `attempts` and the Task conversation from `bots`, both on that computer, and put into the same timeline by time: what the Bot answered, what it asks, a Guardrail, the terminal, and what the owner and the Bot said to each other. Each private entry says `Only you`. The client only joins them; no store knows another.
- **A decision is answered where its Task is.** A Question, a Guardrail and a Review are cards on the Task. They are still reached from `Agents` and from `Home` on the phone, as [Design Decision 0208](../design/decisions/0208-one-review-card-and-the-failed-question.md) says. The main conversation no longer lists them.
- **A Local Task has the same page,** with the private part only, read from its computer.
- **The composer has two targets** on a Task assigned to one's own Bot: `Comment`, which the members read, and the Bot by its name, which only its owner reads. It opens on `Comment`, and the private target looks different, so that nothing private is typed into a comment by habit. Everybody else has `Comment` alone. On a Local Task there is only the Bot.
- **A comment of the owner still reaches the Bot.** Under it one line says where it is: `Ada has it`, `The agent has it`, or `Waits for Leen's MacBook`.
- **The Bot answers its owner on the Task, in private.** What the members read of a Bot keeps a kind: the Execution state and a result it presents. A Bot writes no comment, because text a model wrote about a private terminal would reach members unread.
- **Other people's comments do not wake a Bot.** It reads them at its next turn, as data. `@Bot` by another member waits for other people's Bots.

### The record decides, and the conversation remembers (P2)

- **A Task turn** is a Bot turn in a Task conversation, started by an event of the Attempt, or by a comment or a message of the owner. Its context is `SOUL.md`, `MEMORY.md`, the skills, the Task conversation, and the Task as it is now: its text and comments, its Attempts, its Requests with their answers and corrections, its results and feedback. The Task is put in fresh at every turn, as the wake message is built today. It holds nothing from another conversation.
- **What the Bot decided is in the record, with its reason.** An answer to the agent, a check and a send-back are written through `attempts` and Tasks. The conversation holds the talk and the Bot's working context. Where the two differ, the record holds.
- **A Task conversation can be emptied without losing a decision.** After `StartCleanBotContext` or a compaction, the next turn starts from the record. When a Task goes to another Bot, that Bot starts its own Task conversation from the record, and the former Bot's is kept to read.
- **A Task conversation is always tainted.** It cannot write `MEMORY.md`, and a write to the Task waits on a card, as every write of a tainted turn does. The main conversation is no longer tainted by the work of agents. A correction is still kept as memory through the receipt the owner sees.
- **A coding plan resumes the session of its conversation,** through the cursor each conversation has. A Task turn therefore starts warm, and its session has seen its own Task only. Today the one session has seen the wakes of every Task.

### The main conversation is for what spans Tasks (P3)

- **There, and in a side conversation, the Bot works on Tasks with tools:** read, create, change, assign a Task to itself or back to its owner, stop. They write to the Task, and the next Task turn reads the Task.
- **A change of requirements is a change of the Task.** When the owner tells the Bot that PAY-41 must also work in Safari 17, the Bot adds it to the description or its checklist. The Task says `Leen via Ada changed the description`, the conversation shows the change with `Undo`, and the agent gets it at its next empty input. It is never a note beside the Task: the checklist is what the Bot checks and what a reviewer reads. This holds in the Task conversation too, so that a requirement told in private still reaches the shared record.
- **The owner's word needs no second yes** in the main and a side conversation. The change is made at once and can be undone. In a tainted turn it waits on a card.
- **No message for each event.** The Bot reports on Tasks when asked or by a Routine.

### Words (ADR-0029)

- **One field, one word, everywhere.** `Assign to Ada`, `Assign to me`, `Unassign` and `Unassigned` in the interface, and Assignee in code and documents ([ADR-0114](./0114-attempts-are-their-own-context.md)). There is no second word for the interface.
- **`Task owner` goes.** "Owner" is left for who owns a Workspace, a computer or a Bot.
- **Delegation** stays as the name for a Task whose Assignee is a Bot, and for the delegation request of ADR-0033. The interface never says it.
- **Bot conversation** is the name for all three. Main conversation, Side conversation and Task conversation name one each. "Thread" stays with comments and with chat apps.

## Considered options

- **One conversation for each Bot,** as Design Decision 0049 has it. Nobody chooses where to speak. Every topic and every Task then share one context, which grows, mixes and runs one turn at a time. Of the products surveyed, those with a single chat still give each piece of work a session of its own.
- **No conversation for a Task: build every Task turn from the record alone.** The first draft of this ADR. One account of the work, and nothing to compact. Once the owner can talk to the Bot on a Task, those words need a place, and that place is a conversation under another name. Every turn would also start cold.
- **Bind every conversation to a Task.** A question, a plan or a topic that delivers nothing would need a Task made up for it.
- **Conversations without the Task as the thread,** each job with a chat of its own beside its record. The same job is then told in a chat, in a work item and in a workspace, and they are matched by links.
- **Let a conversation start an agent with no Task,** for a small job or a look at something. Nothing to name and nothing left in a list. The question of that agent, its guardrail, its result and the landing would then need a second home in the conversation, which is the sub-session beside the Task again. The output of the agent would taint a conversation that can write memory, and the work could not be handed to a person, be blocked by another Task or be found in `Agents`. The cost it avoids is making the Task, and the Bot pays that.
- **Send the events of a Task back to the conversation that created it.** That conversation becomes a second place where the Task is worked, and one that created three Tasks gets the events of all three.
- **Public replies of the Bot under a comment.** Text a model wrote about a private terminal would reach members unread.
- **One target for the composer, comments only.** The first draft: nobody chooses, and nothing told to the Bot is missing from the shared record. The owner then has to leave the Task to ask the Bot about it. A requirement told in private is written to the Task instead.
- **Ask before the Bot changes a Task.** One more decision for something the owner just said and can undo.
- **Task conversations first.** They end the waiting between Tasks and the taint of the main conversation, which weighs more. They need the Task page of ADR-0114 and ADR-0115, and the owner asked for topics first.
- **Give the direct chat a conversation of its own and keep the main one inside Sigo,** as Orca does now. The owner could then not go on in Sigo with what was said in the chat app.
- **Open a topic in the chat app for a conversation that began in Sigo.** Orca mirrors for Slack only, and for it holds answers back, tries again and checks who may read.
- **Close a quiet conversation after seven days,** as Orca does. The owner comes back to a topic and finds it closed, and an archived one costs nothing.
- **Let the Bot start a side conversation.** One more thing to list and to end, and no case needs it yet.
- **A request to a model for each title.** One more request that can fail, for words that the first turn can write.
- **A list of the other conversations in every prompt.** Orca sends the last ten of two days. The prompt of each conversation would change whenever another one moves, and the read tool costs nothing until it is asked.
- **The list of conversations in the sidebar.** Every Bot would grow rows there, and Orca has to fold them after a day.

## Consequences

- The conversation tables gain a scope and a Task, and `build_turn_prompt` puts the Task in fresh for a Task turn. The migration of ADR-0105 is in Desktop 0.1.35 already, so the tables are not rebuilt together with it: the scope comes with ADR-0122, and side conversations and Task conversations each add one migration to it, which rebuilds the conversation table as those of ADR-0122 did.
- **Side conversations change contracts with a version (P4).** In `sigo.bots.v1`, from Bot conversation protocol 8, a message may name a conversation that it creates (`opens_conversation`); one call reads a conversation of any kind, in place of the items inside `GetBot`, of `GetOutsideConversation` and of `GetRoutineConversation`; conversations can be listed, renamed, archived and deleted; and what is not read is told for each one. The encrypted snapshot and the package that moves a Bot carry side conversations. `chat-apps` maps a topic of the direct chat to a conversation, and a reply there names its topic. A push names its conversation.
- ADR-0109 is amended in one place: a topic of the owner's direct chat is a side conversation, and only what is outside of topics is the main one.
- **Side conversations are accepted when:** (1) a message in a side conversation is answered there while a turn of the main conversation runs, and steers nothing; (2) a first message that is delivered twice makes one conversation; (3) a topic in the direct chat on Lark makes one side conversation, which Sigo lists and whose answers appear in the topic, and a message in an archived one brings it back; (4) a turn that read a Task conversation or a Routine conversation is tainted; (5) deleting a conversation leaves its Tasks; (6) after the upgrade every Bot has its main conversation with all that was in it.
- ADR-0105 is amended in three places: a Bot has more than one conversation with its owner; work on a Task waits for its Task conversation only; and the Attempts of a Task that was started from a proposal wake the Bot in that Task's conversation.
- Each Task conversation has its own compaction. A long Task is compacted like any conversation, and loses no decision by it.
- A comment or a message by the owner costs one Task turn. Tasks at work are few, and such a message matters.
- The glossary's **Bot**, **Bot conversation**, **Bot turn**, **Decision card**, **Delegated answer** and **Task turn** change, and **Main conversation**, **Side conversation** and **Task conversation** are new.
- **Design Decisions to revise:** [0049](../design/decisions/0049-bot-model.md) (a Bot has only one session) and [0050](../design/decisions/0050-bot-chat-and-cards.md) (what a Bot conversation holds), [0051](../design/decisions/0051-bot-home-and-sidebar.md) (the list of conversations is in Bot home, and the sidebar keeps one row for each Bot), [0225](../design/decisions/0225-a-calm-bot-chat-and-two-pages.md) (the title row opens that list) and [0203](../design/decisions/0203-bot-page-owns-its-two-cards.md) (the `Tasks` tab opens the Task page), [0066](../design/decisions/0066-task-detail.md) (private entries, the two targets of the composer, the line under a comment, `Assign`), [0208](../design/decisions/0208-one-review-card-and-the-failed-question.md) (the third place of a card is the Task), [0209](../design/decisions/0209-lent-terminals-stay-with-agents.md) (where a Guardrail opens) and [0215](../design/decisions/0215-task-comments.md) (a comment that reaches a Bot). The boards `DeskTaskDetail`, `DeskBotChat`, `IOSBotChat` and `BotBlocks` follow, and a Task page for a Local Task is new.

## Open

- **Topics in a private chat on Telegram.** What the owner has to switch on for them was read in the documents of Orca and not tried.
- **Whether a change of `MEMORY.md` ends the warm session of every conversation of a coding plan.** A changed prompt drops the cursor of a conversation today. To be measured once several conversations run.
- **Whether four slots are enough when each Task has a conversation.** Decided with Task conversations.
- **How reliably a real model names a conversation in its first answer.** Only a scripted provider and a scripted coding plan CLI called the tool. Not measured.
- **Whether a side conversation of a coding plan should run its steps beside those of another conversation.** Today one step runs at a time for a Bot. To be decided with the measurement above.
- **Read on 2026-12-29:** the code that gives an owner's conversation its scope (SIGO-1445), once it was on the main branch. What differed from the text of SIGO-1456 is written into the section on side conversations: the migration rebuilds the table, the type of a kind, the line that Routine turns are not in, the steps of a coding plan, the append to `MEMORY.md`, the three calls that one replaces, and the card with `Undo`.
