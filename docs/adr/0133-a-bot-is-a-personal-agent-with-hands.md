---
status: accepted
---

# A Bot Is Its Owner's Personal Agent, and It Has Hands

Date: 2027-01-01. The owner decided the position, the three tiers of reach, what a Task is, when a Bot makes contact and the order of work, in four rounds of questions, under the brief "the best possible user experience, no regard for history, no technical debt, large changes are fine, sound architecture, no over-design". The points under "How it is built" were decided by the agent on delegation. Step 1 of the [order](#order) is built (SIGO-1569), and nothing of the later steps.

Amends [ADR-0055](./0055-ai-workbench-positioning.md) (the Bot is the main way into Sigo; the name AI workbench stays), [ADR-0104](./0104-bot-as-foreman-attempts-on-the-computer.md) (a Bot that runs no command and writes no file), [ADR-0114](./0114-attempts-are-their-own-context.md) and [ADR-0116](./0116-work-on-a-task-is-answered-on-the-task.md) (all work is a Task), ADR-0116 (what a person sees of the conversations of a Bot) and [ADR-0061](./0061-bot-turn-streaming.md) (the text of a subscription CLI stays hidden until its run ends). [ADR-0118](./0118-a-bot-from-the-first-use-and-trust-in-steps.md) is taken up again with step 4.

A Bot can only talk and delegate. To ask how a piece of business logic works takes a Task, an agent in a new Worktree and an `Accept`, and a file in `Downloads` cannot be moved at all. With a subscription CLI, the answer appears only when it is complete, a message sent meanwhile throws the finished answer away, and a message that meets a usage limit is never answered.

## Decision

### What a Bot is (P1)

- **A personal agent on its owner's computer or server, on the owner's own subscriptions.** It is for developers first. It does small work itself and gives changes of code to coding agents, which it supervises. That second half is what sets it apart.
- **It is the first place a person turns to in Sigo.** Terminals, Tasks and Documents are where its work is done and seen, and a person can still use them without it.
- **One Bot is enough.** More can be made for another role or another reach. Each has its own memory, Bot folder, permissions and grants; nothing is shared but the sign-ins of the computer.
- **A Bot lives on one computer and can be moved as a whole.** A VPS is a computer like any other. It works only on the computer where it lives.

### What a Bot may reach (P1, P4)

Each Bot has a **Bot folder** where its commands start. The folder says where it works. What it may reach is a separate decision:

| Tier            | What                                                                                   | Rule                                             |
| --------------- | -------------------------------------------------------------------------------------- | ------------------------------------------------ |
| Goes ahead      | Read and write in the Bot folder and in granted folders; read ordinary files elsewhere | No question                                      |
| Asked once      | Write elsewhere; use another folder                                                    | The answer can be kept, is visible and revocable |
| Asked each time | Secrets, sending to other people, paying, signing in, merging into main                | Can never be allowed for good                    |

- **After a turn has read text from outside, reading elsewhere asks too.** Otherwise a web page could have the Bot read a file and send it away. Web pages, mail and files of others are text from outside.
- **The network is on.** Once a conversation has read something from the third tier or from a folder marked private, a host that it has not used before asks first.
- **The operating system enforces the first two tiers,** not the prompt and not a list of dangerous commands. Where the sandbox does not work, every command asks, and Sigo says what is missing and how to install it. It never falls back in silence.
- **`SOUL.md` and `MEMORY.md` are shown in the Bot folder and written only through Sigo.** A command cannot change them.
- **What needs an answer waits while the owner is away.** It never goes ahead after a time, and it does not hold up other work.
- **People in an Outside conversation get none of this.** They can ask, and propose a Task that the owner starts, as before.

### What is a Task (P2, P3)

- **A Task is a change to a repository, or work whose result its owner has to accept.** A coding agent works it, with evidence and `Accept`, as today.
- **Everything else is done in the conversation,** however long it takes: answering from code, looking something up, sorting files. The conversation shows the progress, and the owner can go on talking or stop it.
- **To watch for something and report it is a Routine.**
- **A plain reply to a result goes to the agent that made it.** After `Accept` it opens a linked Task. Words count as `Accept` only when the owner says so plainly; the Bot asks when they do not. Merging stays in the third tier. The limits on approval in a chat app stay.

### What a person sees (P1)

- **The Main conversation is enough.** Another conversation is there for a topic that should stay apart. Task and Routine conversations are seen on their own pages and have one live line in Main, which becomes the question when one of them needs an answer. They stay separate in the store, for the reasons of ADR-0116.
- **Every message has an outcome.** It shows at once. When the computer is offline, the model is at its limit or signed out, it waits and goes on by itself. An old one asks first whether it is still wanted.
- **Text shows as it is written.** A message sent while a tool runs reaches the running turn. One sent while the answer is being written is taken up right after it, so that no written text is thrown away. Text that has to be withdrawn is marked as withdrawn, never swapped.
- **A Bot remembers by itself, says what it saved, and can undo it.** When it does not remember, it searches the conversation. When it finds nothing, it says so.
- **It interrupts for three things:** a decision, a failure, and the result of what it was asked to watch. The rest waits for the owner's return.

### How it is built (P2, P3)

- **All models use one set of tools, Sigo's own.** The native tools of Claude Code and Codex stay off. So there is one place for permissions, records and taint, and a change of model changes no right.
- **A command runs in the same write-ahead journal as every tool call.** A command that a crash cut off is `uncertain` and is not repeated.
- **Each conversation keeps a CLI process for a while:** Claude with streamed input, Codex as a thread in one shared `app-server`. It closes after 10 minutes without use, or earlier when memory is short. A process is a cache. `bots.sqlite` stays the record, and a lost process or session is built again from it.
- **A call of a tool that is not offered is refused and the turn goes on,** when it is proven that nothing ran. Only a call that ran ends the turn and withdraws its text. The built-in `exec` of Codex runs no command, but `apply_patch` inside it can test guesses about any file. Codex text is shown once that is switched off.
- **Compaction runs after a turn, not before one.** It keeps today's form of summary, because a structured one was slower and showed no gain. A failure is visible and keeps the summary before it; the last lines of the conversation never take its place. The full history can be searched by its text.
- **One policy type describes reach,** and each operating system compiles it: Seatbelt with a custom profile on macOS, bubblewrap with seccomp on Linux. The compiler returns what it cannot keep, and Sigo asks in that case. Coding agents start outside of it, from the Runtime.
- **On Linux the network always goes through Sigo's proxy** in a network of its own, because bubblewrap alone leaves the services of the computer open while the network is on.
- **A check with a planted file runs at the start and after each update of the operating system.** When it fails, every command asks.
- **No compatibility layer in code.** Conversations, memory and Tasks are migrated once.

## What a prototype showed (2027-01-01)

Measured on macOS 27.2.1, and for bubblewrap in a Debian container with its filters off. A stock VPS, Landlock and seccomp were not tested.

- **Seatbelt kept every promise about paths, processes, services and network that was tried,** except for a file that already had a second hard link. It adds about 20 to 40 ms to a command at the median. Git, rg, node, python and curl worked; cargo and pnpm 12 need caches of the Bot, `git commit` in a linked Worktree needs the common `.git`, and `ps` and `gh` have to ask and run outside.
- **bubblewrap kept the promises about folders,** but not for an `.env` file made later. Ubuntu 24.04 needs a one-time setup as root.
- **Apple calls Seatbelt deprecated.** Codex and Claude Code contain it too, and no date of removal was found. The risk is accepted, and the policy type keeps the way to another mechanism open.

**What Sigo says about the sandbox, and no more:** it protects a published list of secret places. A token in an ordinary file can be read and sent away, a list of hosts does not stop data that leaves through an allowed one, and a file that the Bot wrote can do harm when its owner runs it.

## What a baseline showed (2027-01-01)

Measured on one busy computer with synthetic text: 8 runs for each way of starting, and one run for each memory result.

- **A kept process gives the first words in 0.95 s with Claude and 1.81 s with Codex, at the median.** Today a resumed turn shows its text after 3.35 s and 8.10 s.
- **The model summary kept 20 of 20 facts after five compactions and invented none. The fallback kept 1 of 20 after the first.** The test was easy, so it does not show that real conversations are as safe.
- **Half of the summaries by Codex took longer than the limit of 30 s** that leads to the fallback, with several processes at once.
- **One token for four characters is about three to four times too low for Chinese.**

## How the search through the history works (2027-01-01)

Decided by the agent on delegation with SIGO-1574 (P1, P3).

- **A search reads the stored messages. There is no index.** SQLite keeps its full-text module switched off ([ADR-0072](./0072-rust-host-daemon-and-sigo-cli.md)). FTS5 with its `trigram` tokenizer finds no word of one or two characters, and most Chinese words have two, so it would need the same scan beside it. For 100,000 synthetic messages (98 MB of text, mostly Chinese) it took 583 MB more on the disk, next to 181 MB of messages. Reading all of them took 0.6 to 1.0 s on a busy computer, which is years of daily use and less than one model request. An index becomes worth it when real histories are ten times as large.
- **What a tool gave back is kept in at most 2,000 characters,** its beginning and its end, and is found like a message. Results that repeat something with a place of its own are not kept: conversations, `SOUL.md`, `MEMORY.md`, skills, Routine reports, and the text of an Attachment, which belongs to one conversation ([ADR-0124](./0124-a-bot-conversation-takes-images-and-files.md)). They move with a Bot, the newest 2 MiB of them, and count as text from outside there, because the turns that read them stay behind.
- **The link leads to the message.** It is an address of the Web app that names the conversation, or the Task that it is about, and the `seq` of the message. In the chat of the same Bot, every client opens it in place. The message is scrolled to and lit for a moment. When it is gone, the page says so.

## What a message does while a turn runs (2027-01-02)

Decided by the agent on delegation with SIGO-1580 (P1, P4), and measured with Claude Code 2.1.358. The rules are in the [state machine](../bot-durable-turn-state-machine.md#35-messages-while-a-turn-runs).

- **It waits in a turn of its own, and the running turn takes it in when it can.** So a crash, Stop or a failure of that turn never takes the message with it, and two answers are two turns.
- **Claude Code takes it between the result of a tool and its next request.** Sent later than that, it is answered right after the answer, in the same process.
- **The model is told that what it wrote stays.** Without that line Claude Code wrote the whole answer again; with it, it answered only the new message, in the two cases tried.
- **Stop does not stop what waits.** It ends the answer, and the message that waits is answered next.
- **Codex and API models work the same way.** Codex gets the message through `turn/steer`, and an API model is asked again after each round of tools. A CLI that takes no message in a turn answers it next.
- **Outside conversations keep one answer for all that was said meanwhile.** Nobody there has read the answer that is thrown away.

## Order

1. **Talking works:** text as it is written, messages that reach the running turn, messages that are never lost, a memory that holds.
2. **It has hands:** Bot folder, reach and sandbox, reading code, commands, web search and reading a page without signing in, the new rule for a Task, replies to a result.
3. Later: its own browser with sign-ins, mail and calendar, rules learned from approvals.
4. Later: the summary after an absence, suggestions, the first meeting without a form.

## Considered options

- **Stay a foreman without hands.** Safest, and it cannot do what a personal agent is asked most.
- **Let the Bot change repositories itself,** as OpenBot and MausBot do. Fewer parts, but no separate evidence, no review, and its conversation fills with code.
- **Full access by default,** as Orca and the desktop app of MausBot have it. Nothing ever asks, and nothing stops a mistake or injected text.
- **Every command asks.** People stop reading the questions.
- **The native tools of each CLI in a sandbox.** They are well tuned, but each has its own permissions and records, and an API model would still need ours.
- **A Task for every commitment,** as the Items of Orca. The list grows until the person manages the Bot.
- **Run in the cloud by default,** as Grok Bot does. Always on, but it gives up the owner's computer and subscriptions.

## Consequences

- The sentence of ADR-0104 that the Bot runs no command and writes no file is no longer true once step 2 ships. Bot settings then say what the Bot can reach, in place of the promise.
- The sandbox becomes a trust boundary with its own tests on each operating system.
- `GLOSSARY.md` has the new meaning of **Bot** and the term **Bot folder**.
