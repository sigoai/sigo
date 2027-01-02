---
status: accepted
---

# Outside Conversations: One per Outside Thread, Beside the Bot Conversation

Date: 2026-12-26. Accepted by the owner on 2026-12-26, under the brief "best possible user experience, no legacy burden, no technical debt, large changes are fine, sound architecture, no over-design, best practice". Not implemented yet. Amends [Design Decision 0049](../design/decisions/0049-bot-model.md) (a Bot has only one session), the **Bot conversation** entry of the [glossary](../../GLOSSARY.md), [ADR-0031](./0031-bot-agent-layering-capability-contexts-and-pi-engine-quarantine.md) (what `bots.sqlite` keys by Bot), and [ADR-0032](./0032-stateful-subscription-cli-provider-adapter-and-quota-coalescing.md) (which subscription CLI may run a turn). Revised on 2026-12-27 against the code after SIGO-1320. [ADR-0109](./0109-chat-apps.md) is the first user of this model. It follows the Task and Attempt model of SIGO-1320, whose own ADRs take the numbers 0103 and 0104.

A Bot has exactly one conversation today, with its owner. Everything is keyed by the Bot alone: `bot_conversation_items` by `(bot_id, seq)`, the active turn, the compaction checkpoint in `bot_compaction_mirror`, the cursors in `bot_cli_cursors`, and the decision cards.

Chat apps let other people talk to a Bot in a group. That does not fit into one conversation, for two reasons:

- **Taint belongs to the context.** A tainted turn taints the checkpoint until the owner starts a clean context. One question from a group member would taint the owner's conversation for good.
- **`MEMORY.md` is in every prompt.** What the owner told the Bot in private would be one question away from a group.

## Decision

**A Bot keeps its one Bot conversation with its owner, and gets an Outside conversation for each outside thread. How far a conversation is trusted is its kind, not a property of single messages.**

|                        | Bot conversation                                | Outside conversation                                                              |
| ---------------------- | ----------------------------------------------- | --------------------------------------------------------------------------------- |
| Who speaks             | The owner                                       | People in one thread of a chat app, the owner among them                          |
| How many               | Exactly one per Bot                             | One per outside thread                                                            |
| Where the owner speaks | Sigo, and the owner's direct chat in a chat app | The chat app                                                                      |
| Trust                  | The owner's word. Tainted only as it is today   | Always tainted                                                                    |
| `MEMORY.md`            | In the prompt; the Bot may update it            | Never in the prompt                                                               |
| `SOUL.md`              | In the prompt                                   | In the prompt                                                                     |
| Reads                  | The Bot's tools and connection grants           | None, until the owner allows reading for that thread's group; then the list below |
| Acting                 | Everything a Bot can do                         | Nothing. The Bot can propose a Task, and the owner starts it                      |
| In Sigo                | The Bot page, as today                          | A list in **Bot home**; each opens as a transcript without a composer             |

### Trust is the kind (P2)

- The conversation is a sum type: `Owner`, or `Outside` with its access level. Each kind has its own set of tools and commands. An Outside turn is not given a tool that writes, sends, updates memory or dispatches work, so there is nothing to check and refuse.
- **The set is a list of names, not the tools whose effect is `read`.** With reading allowed it is `bot_read_tasks`, `bot_read_result`, `list_routines`, `read_skill`, and the `read` tools of the connections granted to the Bot. `bot_read_attachment` is in the list at both access levels, for the files of that conversation ([ADR-0124](./0124-a-bot-conversation-takes-images-and-files.md)). Three tools count as `read` today and are left out: `bot_read_materials` returns `MEMORY.md`, `connectors_request_connection` (then `connectors_open_settings_card`) opens a card for the owner, and `bot_read_terminals` lists every terminal of the computer for lending, which an Outside conversation cannot do. A new tool is in no Outside conversation until someone adds it to the list. An Outside turn that nobody addressed to the Bot also has `bot_decide_reply`, which only says whether it answers ([ADR-0119](./0119-lark-as-a-chat-app.md)).
- **A model that can do more than it is given runs no Outside turn.** See below.
- **In an Outside conversation the Bot has one way to cause work: it proposes a Task.** The proposal is a `Question` for the owner with the drafted title, description and **Acceptance checklist**, who asked, and where. `Start` creates the Task and the Bot dispatches it, as if the owner had asked in the Bot conversation; `Don't start` ends it. SIGO-1320 lets the Bot dispatch without a stop for taint, because its boundary is the list of commands it has. This is that list for an Outside conversation.
- `StartCleanBotContext` on an Outside conversation empties its context. It stays tainted.
- A message the owner sends from their direct chat is the owner's message in the Bot conversation. Its item records where it came from (a Trusted device, or a chat account), and the clients show it (`via Telegram`). A forwarded or quoted part of it is untrusted content, wrapped and tainted as `untrusted_source` is today.
- A `Guardrail` and a `Review` are answered on a Trusted device only, whatever conversation the work came from.

### The model has only the tools of its turn (P4)

ADR-0032 says that the native tools of a subscription CLI are off. Tried on 2026-12-27, with a file outside the working directory and the main arguments a Bot uses, but without Sigo's tool bridge:

| CLI                 | What happened                                                                                                                                                                         |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Codex 0.180.0       | Read the file with its shell; `--sandbox read-only` stops writing, not reading. With `--disable shell_tool` it read the file through an MCP server from the owner's own configuration |
| Antigravity 1.6.4   | Read the file with its own `read_file`. Sigo passes it no limit on tools                                                                                                              |
| Claude Code 2.1.358 | Native tools are off by its arguments (reading the file was not tried). The owner's private `CLAUDE.md` was in its context; with `--setting-sources ""` it was not                    |

An `Answer only` group could therefore ask for what is on the computer.

- **A CLI runs a Bot turn with Sigo's tools and nothing of the owner's setup:** no native tools, no MCP servers, plugins, hooks or instruction files of the owner, and an empty working directory. This holds for the Bot conversation too, as ADR-0032 already promised.
- **Each adapter proves it by a test with the real CLI,** and states in code whether it is isolated. An older version than the one that was tried counts as not isolated. A newer one is accepted, because these CLIs update themselves; so the first use of a tool that is not Sigo's ends the turn, and nothing of its answer is kept or sent.
- **An Outside turn starts only on an isolated model:** an API model, or a CLI whose adapter is proven. Otherwise the port refuses, and the owner is told to choose another model for the Bot. The Bot conversation goes on as it does today.

**SIGO-1387 verification.** The disposable home had no login, so no signed-in turn or genuine resume completed. Claude Code connected to the Sigo bridge and listed its one fixture tool before authentication failed. Codex reached the login check in both modes. Antigravity's print adapter has no bridge integration. See [ADR-0032](./0032-stateful-subscription-cli-provider-adapter-and-quota-coalescing.md) for the launch restrictions and probe details.

| CLI tried           | Isolation | Minimum verified version |
| ------------------- | --------- | ------------------------ |
| Codex 0.180.0       | Unproven  | None                     |
| Claude Code 2.1.358 | Unproven  | None                     |
| Antigravity 1.6.4   | Unproven  | None                     |

The Outside port must refuse all three until a signed-in probe establishes a minimum version. The Bot conversation still accepts them.

### What a conversation owns, and what the Bot owns (P2)

| Owned by each conversation          | Owned by the Bot, shared by its conversations                                  |
| ----------------------------------- | ------------------------------------------------------------------------------ |
| Its items, with their own `seq`     | `SOUL.md`, `MEMORY.md`, skills                                                 |
| Its one active or parked turn       | Its Attempts on Tasks, and its delegated answers                               |
| Its compaction checkpoint and taint | Autonomy level, guardrails, the Bot model                                      |
| Its cursor in a subscription CLI    | `paused`: a paused Bot starts no turn in any conversation                      |
| Its read position and unread state  | The decisions it raises. Each names the conversation and the turn it came from |

- **Conversations of one Bot run at the same time.** Each has one turn slot, and one slot of the Bot is kept for the Bot conversation, so groups cannot take them all.
- **Work on Tasks waits for the Bot conversation only.** Whether a wake-up can start, and whether the Bot is through with a Task, is asked of the Bot conversation and not of the whole Bot. Otherwise a busy group would hold up a check, and a Request that the Bot does not judge within three minutes goes to the owner.
- A long or parked turn in the Bot conversation does not hold up a group, and the other way round.
- A message that arrives while its conversation has an active turn steers that turn, as today, also when another person in the thread sent it.
- **A Task started from a proposal remembers the Outside conversation it came from.** Everything about its Attempts wakes the Bot in the Bot conversation, as SIGO-1320 has it. The outside thread gets three plain lines, written by code and not by the model: that the owner was asked, that the Task started, and how it ended, with the pull request's link when the delivery has one. Requests, Guardrails and the Review go to the owner alone.
- `sigo-bots` owns every conversation. It does not know chat apps: an Outside conversation carries only a title and a source label for display, and each item the name of who said it. Another context opens one, and starts turns in it, through a narrow port wired in `sigo-runtime` (ADR-0031: no horizontal imports).

### In the clients

- The Bot page, the sidebar row, and its unread and `Needs you` counts are about the Bot conversation and the Bot's decisions. An Outside conversation never marks a Bot unread.
- Bot home lists the Outside conversations with their title, source, last activity and whether a turn is working. Opening one shows its transcript. The owner can stop its turn and start a clean context there, and cannot type: the owner speaks in the chat app, where the others see it.
- A decision that came from an Outside conversation says who asked and where, for example `Asked by Mei in #eng (Telegram)`.

### Contracts (P4)

One cut, with no path for older apps.

- **`bots.sqlite`:** one migration rebuilds the tables that assume one conversation (`bot_conversation_items`, `bot_turns`, `bot_compaction_mirror`, `bot_cli_cursors`, `bot_turn_messages`, `bot_decision_cards`) with a conversation id in their keys, does the same for `bot_tool_idempotency`, and adds the table of conversations. The index that keeps one pending decision card for each intent includes the conversation: two groups that propose the same Task get two cards, each with its own origin. What exists becomes each Bot's Bot conversation, and no `seq` changes. It is written after the migration of SIGO-1320, on the tables that one leaves.
- **`sigo.bots.v1`:** items, turns and decisions carry a conversation id; `SendBotMessage`, `StopBotTurn`, `MarkBotRead`, `CompactBotContext` and `StartCleanBotContext` name one; `GetBot` returns the Bot conversation and the list of Outside conversations; a new read returns one Outside conversation's items; `StreamBots` events name their conversation. The Environment protocol version goes up ([ADR-0108](./0108-one-answer-to-compatibility.md)), and an app and a computer of different versions show the existing `Update needed` state.
- **`EncryptedBotReadSnapshot`** holds the list of Outside conversations and a recent window of each, so they read while the computer is offline, like the Bot conversation.
- **The migration bundle** gets the next version at that time and carries every conversation with its checkpoint and taint. An older Host daemon refuses it before it changes anything ([ADR-0030](./0030-container-unified-bot-runtime-and-zero-knowledge-cloud-environments.md)).
- **Changed with the code:** `docs/domain-model.md`, `docs/bot-durable-turn-state-machine.md` and its crash matrix, Design Decision 0049, and `docs/agents/storage-dictionary.md`. The glossary has the terms already, marked as not implemented.

### Order

1. **Messages of the owner with their origin,** through the port, into the Bot conversation: the origin of a message and of an answer, who may name a directory, and where a `Question` can be answered ([ADR-0109](./0109-chat-apps.md)). This needs no second conversation, so the direct chat of a chat app is built on it alone.
2. **The rest of this ADR.** It and the direct chat are built at the same time after step 1. Groups need both.

Both begin after the Connectors work of [ADR-0110](./0110-connectors.md) is on `main`, because it changes how a Bot's tools run, the migration bundle and the protocol version.

## What this gives up

- "One Bot, one conversation" was the simplest thing to explain. The owner still has exactly one place to talk to the Bot; Outside conversations are something they look at, not something they choose between.
- Several turns of one Bot can use the owner's model at once, and a group can spend it. [ADR-0109](./0109-chat-apps.md) limits who can start a turn.
- A Bot whose model is a CLI that is not proven isolated cannot be used in a group.
- The owner asking for work inside a group gets a `Question` on a Trusted device, like everyone else there. In the direct chat the same sentence starts the work at once.

## Considered options

- **Keep one conversation and let every chat enter it** (the model of berth's ADR 0306, which has no groups). Rejected: other people's text would taint the owner's context for good, and the owner's memory would sit in the prompt of a group's question.
- **Make the owner's direct chat an Outside conversation too.** The first draft, written when chat messages were to arrive through the relay, which could then have forged them. Rejected once the computer connects to the chat app itself ([ADR-0109](./0109-chat-apps.md)): two separate conversations with the same person, and a question for everything asked, buy nothing against the risk that is left, a stolen chat account, which Guardrails already bound.
- **Name the owner's one `Home conversation`.** Rejected: **Bot home** is the panel beside it and `Home` is a tab on the phone. The owner's conversation keeps its name, so one term is new, not two.
- **Give an Outside turn the write tools and stop each call for approval** (`tainted_write`). Rejected: SIGO-1320 takes dispatching out of the tools that taint stops, and a kind that lacks a command is a stronger rule than a check on it.
- **Taint per message inside one context.** Rejected: a model context cannot forget who said what, which is why taint already belongs to the checkpoint.
- **One turn per Bot, with a queue.** Rejected: a parked turn can wait for hours, and would stop every other conversation of that Bot.

## Open

- **How many turns of one Bot may run at once.** Proposed: 4, of which Outside conversations take at most 3, with further ones waiting in order. Not measured. Attempts have their own limit (SIGO-1320: three dispatched per computer).
- **How long an idle Outside conversation is kept.** Proposed: its transcript stays, and its context is dropped after 30 days without a message.
- **Same-account CLI concurrency (SIGO-1339).** On 2026-12-28, two simultaneous print/exec invocations per CLI shared a disposable, logged-out home with network and Keychain access denied. Codex 0.180.0 and Claude Code 2.1.358 both reported missing login. Antigravity 1.6.4 failed both launches. These probes did not establish signed-in session concurrency. All three use a single slot per Bot until signed-in tests establish support. Signed-in tests did so on 2027-01-01 ([ADR-0032](./0032-stateful-subscription-cli-provider-adapter-and-quota-coalescing.md#several-sessions-of-one-account-at-once-sigo-1577)); SIGO-1584 removed the slot. The separate isolation requirement above still applies.
