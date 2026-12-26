---
status: accepted
---

# A Bot Is a Real Agent Session That the Host Daemon Wakes

Date: 2026-12-26. Accepted by the owner on 2026-12-26, together with its boards ([Decision 0205](../design/decisions/0205-a-bot-is-one-calm-conversation.md)). **Nothing here is built yet:** until step 1 is merged, the Bot that runs is the old one.

A **Bot** should take work, start agents for it, watch them, and come back only with a question or a result. Today it cannot:

- **It has its own brain.** The Bot turn engine calls a model through `claude --print`, `codex exec` or an API key, with the agent's own tools switched off ([ADR-0030](./0030-container-unified-bot-runtime-and-zero-knowledge-cloud-environments.md), [ADR-0032](./0032-stateful-subscription-cli-provider-adapter-and-quota-coalescing.md)). Everything an agent can do has to be built a second time.
- **That use of a subscription is not allowed.** Anthropic does not let a product drive a Claude subscription without its own program in front of the person (SIGO-676). The person signing in to the unmodified program is allowed, and Chat already works that way ([ADR-0086](./0086-chat-view-over-the-agents-own-program.md)).
- **A Routine never starts a model.** Its trigger is recorded and nothing follows. A trigger that was missed while the computer slept is not handled at all.
- **It has a second task list.** `bot_tasks` stands beside Workspace Tasks, and neither knows of the other.

Everything around a real agent exists by now: Chat, request cards, the Inbox, notifications, worktrees, Changes, Tasks and Documents with a `sigo` command. A Bot that is a real agent has all of it at once.

## Decision

**A Bot is a folder and one long-lived session of a real agent. The Host daemon decides when it is woken, and why. Nothing else in Sigo thinks for it.**

```text
schedule, Task, helper news, message -> queue of this Bot (Host daemon) -> its agent session -> sigo and hc commands -> helpers, Tasks, Documents
```

### What a Bot is made of

| Part          | Where it lives                                                                                   | Who writes it                        |
| ------------- | ------------------------------------------------------------------------------------------------ | ------------------------------------ |
| Who it is     | `SOUL.md` in the Bot's folder                                                                    | The owner, and the Bot when asked to |
| What it knows | `MEMORY.md`, and `skills/`                                                                       | The Bot and the owner                |
| How it starts | `AGENTS.md` and `CLAUDE.md`, generated: read the two files above, and how to use `sigo` and `hc` | Sigo                                 |
| Its session   | The agent's own transcript. The Host daemon keeps the agent's name and session id                | The agent                            |
| Its Routines  | The Host daemon's database                                                                       | The owner, or the Bot through `sigo` |
| Its work      | Tasks of the Workspaces it was added to. There is no other list                                  | People and the Bot                   |

- One session per Bot, one Bot per folder. Chat shows it as any agent conversation ([ADR-0102](./0102-one-chat-state-computed-by-the-host.md)); the terminal behind it is one click away.
- The Bot uses the agent's own sign-in, tools, MCP servers and settings. **Sigo stores no model key and no connector token for a Bot.**
- The first version works with **Claude Code, Codex and Antigravity**: the three agents that passed the tests below and that Chat can read.

### Waking it

1. Every reason to wake a Bot (a message, a Routine, a Task, news of a helper) goes into **one queue per Bot**. One is delivered at a time.
2. The reason is written down first, under a key that makes a second copy harmless.
3. If the session does not run, it is resumed by its session id. If that fails, a new one starts, and the conversation says so.
4. The text is sent only when the agent is idle and its input field holds nothing a person has typed. Otherwise it waits.
5. It counts as `started` only when the agent is seen working, and as `finished` when the turn ends. A send whose outcome is unknown is not repeated; it is shown.

`explainer_follow_ups` already works by these rules. The queue takes them over instead of inventing a second set.

- **A missed Routine runs once** when the computer is back, however often it was missed, and its row says why it is late.
- The shortest interval of a Routine is 5 minutes (today 1 second).
- A Bot without work and without live helpers is put to sleep after 30 idle minutes. An idle Claude Code process holds 156 to 203 MB.
- When the agent's plan is used up, the queue waits until the time the agent names. It does not try again in between.

### Handing out work

- A helper is an ordinary agent: `git worktree add`, then `hc run --bg` with the labels `sigo.bot` and the Task's key. It shows up under Agents, in the Inbox and in Changes like every other.
- At most three helpers of one Bot work at once. The rest wait on their Tasks.
- `herdr-core` tells the Bot when a helper is blocked or has exited. **It says nothing when a helper only ends its turn, so the Host daemon adds that.** Helpers are found by label, never by parent: the parent's address changes when the Bot is resumed.
- Agents sometimes run a command twice. Names carry the Task's key, so the second start finds the first helper.

### Who decides

- **Only the owner answers a permission request**, the Bot's own or a helper's. It arrives as the same request card as in Chat, with the agent's own options, and says who asks.
- A helper's ordinary question goes to the owner as well. The owner can let the Bot answer those; this is off by default. An answer the Bot gives is written into the conversation with its reason.
- The Bot asks for no permissions in advance and there is no list of rules to set up. The agent's own `do not ask again` grows with the work.
- This is a rail, not a wall. The Bot runs as the same operating system user, and `hc keys` can type into any terminal. The product must not call it a sandbox.
- `sigo agent reply` has no such check for local agents today, and `approvals.rs` refuses a Bot instead of asking the owner. Both change with the first step.

### Tasks and Documents

- Work given to a Bot has a **Task**; a question in passing does not need one. `Delegate…` puts a Bot on a Task of a Workspace it was added to; when someone else does it, the owner accepts first ([ADR-0033](./0033-personal-accounts-and-boards.md)).
- Status belongs to people and the Bot. Whether something runs or waits is computed by the Host daemon and shown beside it.
- A result is a numbered delivery on the Task (`r1`, `r2`) with its proof: `Accept`, or `Request changes…` with words that go back to the Bot.
- Task writes name the Bot. [ADR-0077](./0077-task-writes-record-the-acting-agent.md) stores and shows `via` and `reason`, but `sigo` does not send them yet.
- Until Suggestions ([ADR-0069](./0069-documents-architecture.md)) exist, a Bot edits only Documents it made.

### Plans

A Bot on the person's own computer is in every plan ([ADR-0046](./0046-feature-plans-own-models-and-one-billing-channel.md)): 1, 5 and 20 Bots, 5, 50 and 200 Routines. What costs money is number and the Cloud computer. Model use is the person's own plan with the agent's vendor. Three rows of ADR-0046 no longer apply to Bots: Sigo's free model, an own API key, and the number of connectors.

### What goes away

The turn engine, `bot_tasks`, proofs and snapshots (25,371 lines), model access (6,310), connectors (5,676) and the separate Runtime process (2,203): about 39,560 lines of Rust, counted by folder with their tests, so an upper bound. 47 files of Web and Mobile use model access and change with it. The old path is not kept beside the new one.

Name, avatar, `SOUL.md`, memory, skills and Routines stay. The old conversation becomes a Markdown file in the Bot's folder. A Bot that used an API key asks which agent it should work with when it is opened. Stored keys are deleted only after the owner has been told.

### In three steps

| Step | What a person can do                                                                                 | Done when                                                                                                                                          |
| ---- | ---------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1    | Make a Bot, talk to it, give it Routines, let it start helpers, answer its questions on every device | A Routine set for the night has run by the morning with a result or a reason; restarting the computer loses neither the conversation nor a trigger |
| 2    | Delegate a Task from the Workspace, accept a delivery there                                          | A Task goes from `Delegate…` to `Accept` without opening a terminal                                                                                |
| 3    | Let outside events wake it (webhooks), and use the Cloud computer                                    | A webhook cannot make a Bot change anything without a yes from the owner                                                                           |

## What Was Tested

2026-12-26, real agents with real sign-ins on an isolated `herdr-core` 0.1.23, macOS. Each got a Bot folder, one message like a Routine's, and one helper to start.

|                                           | Claude Code 2.1.358                | Codex 0.178.0                                                | Antigravity 1.6.4                   | OpenCode 2.5.1                           | Pi 1.5.2                        |
| ----------------------------------------- | ---------------------------------- | ------------------------------------------------------------ | ----------------------------------- | ---------------------------------------- | ------------------------------- |
| Starts and reports its state              | Yes                                | Yes                                                          | Yes                                 | Yes                                      | Yes                             |
| Knows its soul and memory from the folder | Yes                                | Yes                                                          | Yes                                 | Yes                                      | Not reached                     |
| A Routine's message starts a turn         | Yes                                | Yes                                                          | Yes                                 | Yes                                      | Sign-in on this Mac was invalid |
| Starts a helper                           | Yes                                | **Only with network access in its sandbox**                  | Yes, and ran the command twice      | Yes                                      | Not tested                      |
| Is woken when the helper exits            | Yes                                | Yes                                                          | Yes                                 | Yes                                      | Not tested                      |
| Reports that it waits for permission      | Yes                                | Yes                                                          | Yes                                 | Only with `--standalone` and an ask rule | Not tested                      |
| Remembers after a resume by session id    | Yes                                | Yes                                                          | Yes                                 | Yes                                      | Not tested                      |
| First start in a new folder               | Asks to trust it, `No` preselected | Asked to review changed hooks; trust was passed at the start | Asks to trust it, `Yes` preselected | Asks nothing                             | Asks nothing                    |
| Chat can read it                          | Yes                                | Yes                                                          | Yes                                 | No adapter                               | No adapter                      |

- **Codex** starts with `-s workspace-write -c sandbox_workspace_write.network_access=true`. Without it, `hc` fails with `Operation not permitted`.
- **OpenCode** works as a Bot, but its default start made a file in the home folder without asking. It needs a Chat adapter and an ask rule first.
- The trust question is shown to the person as a request card. Sigo does not answer it for them.
- After `herdr-core` restarted, the terminal held only a shell. Resuming is the Host daemon's task.

Not tested: work over several days, a helper in a large real repository, the Cloud computer, and the phone.

## Considered Options

| Option                                   | Why not, or why                                                                                                                        |
| ---------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| A. Finish the brain that exists          | Keeps about 40,000 lines, still has no tools of its own, and the vendor rule behind SIGO-676 still blocks it                           |
| **B. A real agent session**              | Has every tool the agent has, the person's own sign-in, and one place for new code. It depends on agent versions, as Chat already does |
| C. An agent of our own on the model APIs | Allowed, but people would pay for an API beside the plan they have, and Sigo would have to keep up with Claude Code and Codex for good |

## Risks

- **Vendor rules say nothing about input on a schedule.** The person is signed in to an unmodified program, which is allowed; that a product types into it at 9:00 is not covered by any text we found. Ask Anthropic, OpenAI and Google in writing before Bots are part of a paid release.
- **Outside text can carry instructions.** A Bot reads issues, comments and web pages and has a command line. Webhooks wait for step 3 and start read-only.
- **A permission request at night waits until morning.** The Routine's row says so, and the notification opens the request on the phone, where it can be answered.
- **The computer sleeps.** The Bot sleeps with it, and the place it works says that when it is made.
- **An agent update can change its screen.** Chat's compatibility checks cover the Bot too; the queue stops rather than guesses.

## What This Changes

| Document                                                                                                                                                                                                                                                                | Change                                                                                                                                                                                        |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [ADR-0031](./0031-bot-agent-layering-capability-contexts-and-pi-engine-quarantine.md), [0032](./0032-stateful-subscription-cli-provider-adapter-and-quota-coalescing.md), [0061](./0061-bot-turn-streaming.md), [0070](./0070-model-providers-and-verified-api-keys.md) | Superseded                                                                                                                                                                                    |
| [ADR-0057](./0057-bots-answer-only-with-a-real-model.md)                                                                                                                                                                                                                | Superseded but for one rule: agents are found and started through the login shell                                                                                                             |
| [ADR-0030](./0030-container-unified-bot-runtime-and-zero-knowledge-cloud-environments.md), [0062](./0062-os-managed-host-daemon.md), [0072](./0072-rust-host-daemon-and-sigo-cli.md), [0101](./0101-one-os-managed-daemon-that-follows-desktop.md)                      | Amended: no Bot brain and no separate Runtime process                                                                                                                                         |
| [ADR-0046](./0046-feature-plans-own-models-and-one-billing-channel.md), [0063](./0063-sigo-cli.md), [0077](./0077-task-writes-record-the-acting-agent.md)                                                                                                               | Amended: the three plan rows, the Bot as an agent for `sigo`, and its name on Tasks                                                                                                           |
| [Glossary](../../GLOSSARY.md)                                                                                                                                                                                                                                           | **Bot**, **Bot home** and **Decision card** have their new meaning, **Helper** and **Wake** are new, and the words of the old Bot stand in a group of their own that is deleted with its code |

Other documents describe what runs today and change with the code.
