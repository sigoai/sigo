---
status: accepted
---

# Chat Apps: Reaching a Bot from Telegram, Lark and Slack

Date: 2026-12-26. Accepted by the owner on 2026-12-26, under the brief "best possible user experience, no legacy burden, no technical debt, large changes are fine, sound architecture, no over-design, best practice". Not implemented yet. Builds on [ADR-0105](./0105-outside-conversations.md). Amends [ADR-0031](./0031-bot-agent-layering-capability-contexts-and-pi-engine-quarantine.md) (one more capability context), [ADR-0072](./0072-rust-host-daemon-and-sigo-cli.md) (when the Runtime process stays up), and [ADR-0104](./0104-bot-as-foreman-attempts-on-the-computer.md) (when the owner has named a directory). Revised on 2026-12-27 against the code after SIGO-1320 and the Bot API reference. Amended by [ADR-0119](./0119-lark-as-a-chat-app.md) for the setup of Lark, follow-ups in a thread, what is shown while a turn works, and when a message is confirmed, and by [ADR-0116](./0116-work-on-a-task-is-answered-on-the-task.md) for a topic of the owner's direct chat, which is a conversation of its own (SIGO-1481 on Lark, SIGO-1483 on Telegram).

A Bot can be reached only from Sigo's own apps. People want to message it where they already talk, and a team wants to ask it in a group. Two products were read for this, not tested: another agent tool (Telegram, Lark and iMessage held by its desktop process, Slack through its cloud) and berth (one shared Telegram bot, private chats only, ADR 0306). The platform rules below are from the official documentation of Telegram, Slack and Lark, read on 2026-12-26.

## Words

| Term              | Meaning                                                                                                                             |
| ----------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| **Chat app**      | A messaging product a Bot can be reached from: Telegram, Lark, Slack. UI: `Chat apps`                                               |
| **Chat account**  | A Bot's own account on a chat app: a Telegram bot, a Lark app, a Slack app. The owner creates it, and it belongs to exactly one Bot |
| **Direct chat**   | The private chat between a chat account and the one person paired with it as its owner                                              |
| **Allowed group** | A group of a chat app in which the owner lets the Bot answer, with an access level: `Answer only` or `Can read`                     |

- **Not `Channel`.** The glossary has **Secure channel**, the billing channel and notification channels.
- **Not a Connector.** A **Connector** is what a Bot can use; a chat app is where a Bot can be reached. Putting both under "Connectors" makes settings hard to follow. The two share no code and no screen.

## Decision

### Who owns what (P2)

- A new context `chat-apps`: the crate `sigo-chat-apps` in Layer 3 of [ADR-0107](./0107-rust-crate-dag-v2-and-typed-boundaries.md), tables with the prefix `chatapp_` in `bots.sqlite` (not `chat_`: **Chat view** and **Chat state** of [ADR-0102](./0102-one-chat-state-computed-by-the-host.md) have that word), and a TypeScript context with contract, client and headless entries, as ADR-0031 lays out.
- It owns chat accounts and their credentials, the pairing with the owner, allowed groups, which outside thread is which **Outside conversation**, who is admitted, and the messages still to be sent.
- `sigo-bots` owns the conversations and the turns. `sigo-chat-apps` reaches them through ports wired in `sigo-runtime`: open an Outside conversation, start a turn in a conversation with the speaker's name, and learn when a turn ends or a decision is raised.
- **A Bot has at most one chat account on each chat app,** and a chat account belongs to exactly one Bot. There is no sharing of one account between Bots and no grant.
- **The owner brings the account.** Its credentials are saved on the Bot's Environment and never leave it, like an **API key**. A bot that Sigo runs for everyone, as berth does, would put every conversation through Sigo's servers.

### The computer connects to the chat app itself (P1, P3)

| Chat app | Connection, opened from the computer | The owner supplies                                                  |
| -------- | ------------------------------------ | ------------------------------------------------------------------- |
| Telegram | Long polling (`getUpdates`)          | The bot token from BotFather                                        |
| Lark     | Long connection (WebSocket)          | An App ID and App Secret ([ADR-0119](./0119-lark-as-a-chat-app.md)) |
| Slack    | Socket Mode                          | A bot token and an app-level token                                  |

- **Nothing passes through the relay,** not even sealed. Sigo's servers learn neither that a Bot has a chat account nor when it is used. It works with the relay down, and without an account service.
- **The Runtime process holds the connections.** It keeps a lease while a Bot on the computer has a connected chat account, so it stays up there and still exits when idle everywhere else. Credentials and chat-app code stay out of the Host daemon.
- **A computer that is off or asleep is not reachable.** When it is back, a direct message of the last 24 hours is answered, and a group message older than 30 minutes is dropped without a word, because an answer that late confuses a group. Telegram keeps updates for 24 hours; Lark sends an event again after 15 seconds, 5 minutes, 1 hour and 6 hours.
- **A message that arrives starts exactly one turn.** An update is confirmed to the chat app only after its turn is stored, and its id is recorded with the turn, so a restart neither loses nor repeats it. The id serves only to recognize a repeat, never to order: Telegram may continue from a random number after a week without updates.
- **The types are shared, the interface is not yet.** Telegram is written against one normalized inbound message and one outbound message. The per-app interface is cut when Lark is added and two real uses show its shape.

### Setting up Telegram

1. `Add chat app`, then `Telegram`. Sigo links to BotFather and says what to type.
2. The owner pastes the token. Sigo checks it with Telegram and shows the bot's name. A token another program is using says so.
3. Sigo shows `Open in Telegram`, and a code to scan for another device. The link carries a one-time value that is valid for 10 minutes.
4. The owner presses `Start` in Telegram. The account that sent it, in a private chat and not forwarded, becomes the paired owner.

Until step 4 the chat account answers nobody. For group mentions, setup asks the owner to turn off privacy mode in BotFather and explains that Telegram then sends the computer every group message. The computer discards what neither addresses the Bot nor is in a topic that it is in before storing it or passing it to a model ([ADR-0119](./0119-lark-as-a-chat-app.md) says what happens in such a topic).

For topics in the private chat, setup tells the owner to turn on topics for private chats in BotFather, and to let people make topics there. Each topic is then a Side conversation with the Bot, and what is written outside of a topic stays in the Main conversation ([ADR-0116](./0116-work-on-a-task-is-answered-on-the-task.md)). Sigo does not turn them on itself, and asks for nothing when they are off: the private chat is then one conversation, as before. [ADR-0119](./0119-lark-as-a-chat-app.md#topics-of-the-private-chat-on-telegram-in-practice-sigo-1483) has the facts about Telegram, with what was read and what was tried.

### Who is answered

| Who writes            | Where         | What happens                                                                           |
| --------------------- | ------------- | -------------------------------------------------------------------------------------- |
| The paired owner      | Direct chat   | A turn in the **Bot conversation**: Main, or the Side conversation of the topic        |
| Anyone, the owner too | Allowed group | A turn in that thread's Outside conversation, when the message is addressed to the Bot |
| Anyone                | Another group | Nothing. Once, the Bot says there that its owner has to allow it, and asks the owner   |
| Anyone else           | Direct chat   | At most once an hour: `This Bot is private.`                                           |
| Another bot           | Anywhere      | Nothing, ever                                                                          |

- **Addressed means** a mention of the Bot, a reply to one of its messages, or a command naming it. In a thread of the chat app, whoever addressed the Bot once can go on without a mention ([ADR-0119](./0119-lark-as-a-chat-app.md)). Nothing else from a group is saved.
- **What the Bot knows of a group** is the message addressed to it, the message that one replies to, and the Outside conversation's own earlier turns. It reads no group history. In a thread it is in, the last 20 lines that were not for it go with the next turn and are held in memory only (ADR-0119).
- **One Outside conversation per thread:** a forum topic, or else the chain of replies that starts at the first message the Bot answered. The Bot always answers as a reply, so a follow-up is a reply to it.
- **A group becomes allowed** at once when the owner adds the Bot to it. When someone else does, the owner gets a `Question`, `Allow Ada in Payments?`
- **A paused Bot** says so at most once an hour per chat, to people it would have answered.
- **Each group has a limit** of turns an hour, so a group cannot use up the owner's model.

### What a turn may do

|             | Direct chat (Bot conversation) | Allowed group, `Answer only`                  | Allowed group, `Can read`                     |
| ----------- | ------------------------------ | --------------------------------------------- | --------------------------------------------- |
| `MEMORY.md` | Yes                            | No                                            | No                                            |
| Reads       | Yes                            | No                                            | The reads ADR-0105 lists                      |
| Acting      | As in Sigo                     | Only proposing a Task, which the owner starts | Only proposing a Task, which the owner starts |

- **A new group is `Answer only`.** The Bot talks, and what someone asks it to do becomes a proposed Task for the owner ([ADR-0105](./0105-outside-conversations.md)). `Can read` is a choice per group, because a read answered in a group is a disclosure to everyone in it.
- **`Can read` is all or nothing:** the read tools that [ADR-0105](./0105-outside-conversations.md) lists and every connection granted to the Bot for reading. `MEMORY.md` is not among them. A group that should see less gets a Bot that can read less.
- **In the direct chat, asking for work starts it,** as in Sigo: the Bot drafts the Task and dispatches it.

### Decisions stay on Trusted devices (P4)

**What can be answered by typing can be answered in a chat app. A `Guardrail`, a `Review` and a proposed Task are answered on a Trusted device.**

- **The direct chat is one more way a push arrives.** It gets the alerts that the Runtime already computes for the phone, and a Bot whose notifications are muted sends none here either. There is no switch for each category, on the phone or here. A notice has the kind of decision, one line, and a link that opens it in Sigo. The link holds IDs only, and is left out when the computer is linked to no account service. With several chat accounts, the notice goes to the direct chat the owner used last. A chat app shows no button that settles a decision.
- **Typing `yes` under a notice of a decision for a Trusted device settles nothing.** The Bot answers with the link. A reply to the notice of a `Question` that can be typed is its answer.
- A group gets plain lines written by code: that the owner was asked, that the Task started, and how it ended. The text of a decision never goes to a group.
- **Only a Trusted device names a directory.** ADR-0104 lets an agent work right in a directory whose full path the owner wrote to the Bot. A path from a chat account does not count, in a message or in an answer. The Bot then asks a `Question` that is answered on a Trusted device. Work in a new Worktree needs no such path and starts from the direct chat. The rule reads the recorded origin of each message, not how its text begins, so a path inside a quoted part does not count either.
- **Where a `Question` can be answered is part of its type:** by typing anywhere the owner speaks, or on a Trusted device only. A proposed Task, a directory, and `Allow Ada in Payments?` are of the second kind.
- **The risk this accepts:** whoever takes over the owner's chat account can speak to the Bot as the owner. They can read what the Bot can read and have it start work in a new Worktree, within what its agents are allowed there. They cannot pass a Guardrail or accept a delivery. Sigo marks every such message `via Telegram`, sends a push of its own kind to the Trusted devices when a chat account is paired, also for a muted Bot, and `Remove` ends it at once.
- Messages in a chat app are stored by that app, are not end-to-end encrypted, and stay there after the chat account is removed. Setup says so.

### Sending

- **The reply is sent when the turn ends.** While it works, the chat app shows its own typing indicator. There is no streaming and no message that is edited.
- **The reply goes where the turn was spoken to.** A turn in the Bot conversation answers in the direct chat when any of its messages came from there, and always shows in Sigo. A turn that was spoken to in a topic of the direct chat answers in that topic (ADR-0116).
- Markdown becomes the chat app's own formatting, and a long reply is split at the app's limit (4,096 characters on Telegram) without breaking formatting.
- **The target is the one saved** at pairing or with the Outside conversation, never one named in the text of a message. One thing changes it: Telegram gives a group a new chat id when it becomes a supergroup, and reports it as `migrate_to_chat_id`. The allowed group, its threads and its unsent messages move to the new id in one transaction.
- **A message is sent at least once.** It is saved first, and each part of a split reply is marked when Telegram confirms it. Telegram's `sendMessage` takes no key that makes a repeat harmless (Bot API reference, read on 2026-12-27). When the answer to a request is lost, by a crash or by the network, nobody can tell whether it was sent, and Sigo sends it again: a reply that appears twice costs less than one that never comes. A request Telegram refused is known not to be sent. A rate limit is waited out as the platform says.
- The typing indicator lasts at most 5 seconds on Telegram, so it is sent again while the turn works. For a turn that was spoken to in a topic of the private chat it is shown in that topic.

### States of a chat account

Each names what to do next (P1).

| State              | Shown when                                         | Action             |
| ------------------ | -------------------------------------------------- | ------------------ |
| `Connected`        | The connection is up                               |                    |
| `Connecting`       | The computer is reconnecting                       |                    |
| `Not paired yet`   | The token is saved and nobody pressed `Start`      | `Open in Telegram` |
| `Token needed`     | The Bot moved to this computer without its token   | `Enter token`      |
| `Token rejected`   | The chat app refused the token                     | `Enter token`      |
| `Used elsewhere`   | A webhook or another program receives the messages | See below          |
| `Computer offline` | Seen from another device                           |                    |

- **`Used elsewhere` has two causes.** A webhook can be removed, so the action is `Use here`, which deletes it. Another program that polls cannot be shut out: Telegram documents no call for that. Sigo then says to stop that program, or to make a new token in BotFather and `Enter token`. It keeps trying at growing intervals and is `Connected` when the other program is gone.
- **A moved Bot leaves its tokens behind,** like its webhook secret ([ADR-0030](./0030-container-unified-bot-runtime-and-zero-knowledge-cloud-environments.md)). Its chat accounts, pairings, allowed groups and conversations move, and each account waits in `Token needed` until the owner enters the token on the new computer.
- **Removing a chat account** ends its Outside conversations. Their transcripts stay in Bot home.

### In Sigo

- Bot settings get a section `Chat apps`, beside `Connectors` ([ADR-0110](./0110-connectors.md)), in the one-section pattern of [Design Decision 0135](../design/decisions/0135-bot-settings-one-section-pattern.md): one row per chat app with the account's state, its allowed groups with their access level under it, and `Add chat app`.
- Bot home lists the Outside conversations (ADR-0105).
- Desktop, Web and Mobile show the same. Setup needs the computer online, and can be done from any of them.
- The boards are drawn before any UI is built ([design index](../design/README.md)).

### Contracts (P4)

- **The Environment protocol version goes up,** also for a service that is only added: it is the one answer to compatibility ([ADR-0108](./0108-one-answer-to-compatibility.md)). A Desktop that speaks it is released before the phone app and Web.
- **The migration bundle gets the next version at that time.** It carries the chat accounts without their tokens.
- **A link to one decision** is `/computers/<environment>/bots/<bot>` on the Web origin, with the id of the decision. It opens the phone app where that is installed. Today the route takes no decision and no phone opens it.

### First version

**Telegram only:** the direct chat and groups, text, mentions and replies, proposed Tasks, notices with links.

- **Not in it:** attachments, images and voice; streaming; buttons; inviting single people; direct chats with anyone but the owner; reading group history; messages the Bot starts on its own, other than notices to its owner and the lines about a proposed Task.
- **Then Lark, then Slack.** The Lark integration of the other agent tool alone is more than 80 files, most of them cards and attachments.
- **It is built after SIGO-1320,** whose Task and Attempt model and three kinds of decision it uses. The direct chat comes first: it needs only the first step of ADR-0105. Groups need all of ADR-0105.
- **Groups need an isolated model** (ADR-0105). Without one the group is told once, in a line written by code, that the Bot cannot answer there, and the owner sees `Change model` at the allowed group.

## What this gives up

- **No answer while the computer is off.** A VPS or a computer that stays on is the way to a Bot that always answers.
- Outside a thread of the chat app, every message to the Bot needs a mention or a reply.
- Work asked for in a group takes one step by the owner, in Sigo.
- A computer with a chat account keeps its Runtime process running.

## Considered options

- **Receive through the sealed webhook ingress of the relay.** The first draft, chosen because a hibernated Cloud computer cannot hold a connection. Cloud computers are not planned ([ADR-0098](./0098-web-workbench-through-the-relay.md)), and a VPS is a computer like any other. Without them it only costs: the relay would have to answer Slack's and Lark's address checks, Lark's is encrypted once an Encrypt Key is set, Lark's scan-to-create cannot fill in the address, and Telegram's webhook secret is a fixed header the relay sees, so the relay could forge the owner's messages. A webhook source can be added behind the same inbound type if Cloud computers return.
- **One bot run by Sigo for all users** (berth). Rejected above.
- **Several chat accounts of one app per Bot**. Rejected: a Bot is one identity, and a second Telegram bot for it has no use that a second Bot does not serve better.
- **Follow a thread without a mention, and buffer 20 lines of what others said**. Rejected here, and adopted in a narrower form by [ADR-0119](./0119-lark-as-a-chat-app.md): it needs every message of the group, which is Telegram with privacy mode off and a sensitive permission on Lark, and it keeps what people did not say to the Bot.
- **Fetch recent history from the platform on a mention.** Rejected for now: Telegram has no such call, Lark needs the same sensitive permission, and Slack allows one request a minute outside its Marketplace.
- **Settle a decision with a button in the chat app** (berth, for single writes). Rejected: an approval would be worth as much as the chat account's password.
- **A list of invited people per Bot**. Rejected for the first version: in a group nobody can start work without the owner anyway, and the group is the unit the owner thinks in.
- **Choose per group what `Can read` covers.** Rejected: a matrix of groups and connections is a second permission system beside connection grants.
- **A notification setting of its own for chat apps.** Rejected: it is the same decision about the same events as push.

## Open

**Telegram observations (SIGO-1342).** One private group, one owner and one bot. `getMe.can_read_all_group_messages` was false and `my_chat_member.new_chat_member.status` was `member` before and after the upgrade. Each row is a separate `getUpdates` poll after the client confirmed sending. Delivered updates had `update_id` and `message` with `chat`, `date`, `from`, `message_id` and `text`.

| Message                                     | Extra fields or result                                                                           |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| Plain group text                            | No update                                                                                        |
| Plain group @mention                        | No update                                                                                        |
| Reply to the bot                            | `reply_to_message.message_id` matched the bot's message, and `reply_to_message.from` was the bot |
| Command naming the bot                      | `entities` contained `bot_command`                                                               |
| Plain @mention in the forum's General topic | No update. A named command in the same topic arrived with `bot_command`                          |

- **Privacy.** To receive plain mentions, turn off privacy mode and filter locally as described in setup. A bot command or a direct reply alone would leave the first mention unanswered (P1, P4).
- **Polling.** With no webhook, the first of two overlapping `getUpdates` calls returned HTTP 409, "Conflict: terminated by other getUpdates request; make sure that only one bot instance is running". The second succeeded. With a webhook, the response was HTTP 409, "Conflict: can't use getUpdates method while webhook is active; use deleteWebhook to delete the webhook first". Neither error carried parameters. `getWebhookInfo.url` was populated only in the second case and empty after `deleteWebhook` with `drop_pending_updates=false`.
- **Group upgrade.** The new supergroup's service message had `migrate_from_chat_id` and `sender_chat`. The old group's service message had `migrate_to_chat_id`. Both carried `chat`, `date`, `from` and `message_id`. Sending to the old group returned HTTP 400, "Bad Request: group chat was upgraded to a supergroup chat", with `parameters.migrate_to_chat_id`. Replying in the new group with the old message id returned HTTP 400, "Bad Request: message to be replied not found". Telegram for macOS offered no reply to the old message, so there was no such update to inspect. The first new bot message reused the old numeric id. A reply to that new message carried both `reply_to_message.message_id` and `message_thread_id` with that number, even before topics were enabled. Keep the group settings and queued deliveries, start a new conversation when a chain cannot continue, and scope message ids to their original chat. Use the forum flag to distinguish topics from ordinary reply chains (P4).

- **Runtime memory (SIGO-1350).** On macOS, the standalone debug Runtime at `abb90f719` held one connected Telegram account with no active turn. Two `ps` samples at 39 and 51 seconds after startup showed 39,104 and 39,072 KiB of resident memory (38.19 and 38.16 MiB). The isolated run used the migrated account and the Runtime's own process, with the model fixture stopped. These are total process measurements.
- **Group limit.** The limit is 60 turns per group per hour, raised from 20 by ADR-0119. Turns that end in silence count. The first excess turn gets a notice. Later excess messages are silent until the window advances.
- **Not confirmed in the documentation:** whether Slack sends again what it could not deliver while no Socket Mode connection was open, and whether Lark outside China offers the long connection.
- **Later:** answering a `Question` with one choice in the direct chat, which is typing by another means.
- **Plan limits** on chat accounts, if any ([ADR-0046](./0046-feature-plans-own-models-and-one-billing-channel.md)).
