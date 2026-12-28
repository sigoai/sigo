---
status: accepted
---

# Lark as a Chat App, and One Core for Every Chat App

Date: 2026-12-28. The owner chose the reply display, the limits on approval and the order of work, asked for thread follow-ups as Orca has them, and left the remaining decisions to the agent, under the brief "best possible user experience, no legacy burden, no technical debt, large changes are fine, sound architecture, no over-design, best practice". Accepted by the owner on 2026-12-28. Not implemented yet. Amends [ADR-0109](./0109-chat-apps.md): how Lark is set up, when a message in a thread is addressed to the Bot, what is shown while a turn works, and when a message is confirmed to the chat app.

ADR-0109 expected Lark to need nothing from the owner but scanning a code. On Lark international that fails today: `larksuite/cli` issues [2873](https://github.com/larksuite/cli/issues/2873) and [2949](https://github.com/larksuite/cli/issues/2949) are open without a maintainer's answer, and Orca has turned it off there. Telegram is also written into the tables, the protocol and the clients: a Bot can have one chat account in all, and every id is an integer.

Platform facts are from the official Lark and Feishu documentation, read on 2026-12-28. What was compared with Orca was read in its source at `da9be680`. Nothing was tried against a real tenant; see [To verify](#to-verify-with-a-real-app).

## Decision

### One chat app, two regions (P2)

- **Lark and Feishu are one Chat app,** `Lark`. The region (`lark` or `feishu`) is a property of the **Chat account**, stored from the first version, and selects the API and console addresses.
- A Bot has at most one account on Telegram and one on Lark, and can have both.
- **Lark international comes first.** Feishu, with its scan-to-create, follows. Scan-to-create is offered on Lark when it works there.

### Setup is one dialog that checks itself (P1)

1. **Create the app.** `Open Lark Developer Console`, and one button that copies the permissions to import.
2. **Connect.** The owner pastes the App ID and App Secret. Sigo checks them and opens the long connection at once. This comes before the next step because the console saves long-connection mode only while a client is connected.
3. **Finish in Lark.** Subscribe to the events, choose the long connection for events and card callbacks, and publish a version. Each step links to its page in the console. Sigo ticks what the API lets it read (the published version and its events), and does not claim to have checked the rest.
4. **Pair.** The dialog shows a code and `Open in Lark`, a link and QR code that open the chat with the Bot. The owner sends the code there.

- **The first person to send the valid code in a direct chat becomes the owner.** A code lasts 10 minutes, a new one replaces it while the dialog is open, and wrong guesses are limited per sender and per code. The API also names the app's creator, but that need not be the Bot's owner. The code proves in one message that receiving works, and the answer to it proves that sending does.
- **No check locks the way.** Reading the app needs a permission that counts only after publishing and may be refused. The owner can always go on, and the code is the proof.
- **An app that an administrator turned off or removed is a state of its own,** `Turned off in Lark`, whose next step is to have it turned on there. `Connecting` and `App Secret rejected` would both send the owner the wrong way.
- **Setup can be left and resumed.** The account's row in Settings names the step that is missing, including a version that waits for an administrator.
- **One app serves one Bot on one computer.** Lark gives each event to one random client of the app, so a second program with the same app takes some of the messages. Sigo cannot detect that, and setup says so. Moving a Bot leaves the App Secret behind, as ADR-0109 has it for every credential.

**The permissions to import,** and nothing more:

| Permission                            | For                                                                        |
| ------------------------------------- | -------------------------------------------------------------------------- |
| `im:message.p2p_msg:readonly`         | Receive the direct chat                                                    |
| `im:message.group_at_msg:readonly`    | Receive mentions in groups                                                 |
| `im:message.group_msg`                | Follow-ups without a mention, and what others said in the thread           |
| `im:message:readonly`                 | Read a quoted message, and the direct chat after an interruption           |
| `im:message:send_as_bot`              | Send and reply                                                             |
| `im:message:update`                   | Change the working card. From Orca's list, to be tried                     |
| `im:message.reactions:write_only`     | The reaction                                                               |
| `im:chat:readonly`                    | The name of a group, and the events of being added to and removed from one |
| `application:application:self_manage` | Read whether a version is published, and with which events                 |

The events are `im.message.receive_v1`, `im.chat.member.bot.added_v1` and `im.chat.member.bot.deleted_v1`, and the callback is `card.action.trigger`.

### A thread the Bot is in needs no second mention (P1)

- **In a group, the first message mentions the Bot.** It answers in a thread under that message.
- **Whoever mentioned the Bot in a thread can go on there without a mention.** Someone else mentions it once first. A message that mentions somebody else and not the Bot is not for the Bot.
- **The Bot may stay silent on a message without a mention.** Such a turn ends in a reply or in no reply, as a type and not as a magic text. Until it is known to reply, nothing shows in the group. A turn started by a mention always replies.
- **It knows what others said in that thread.** The last 20 lines written there since its last turn go with the next turn, with names, as untrusted content. They are held in memory only and are lost on a restart.
- **Everything else is discarded** before it is stored or reaches a model. This needs the permission `im:message.group_msg`, with which Lark sends the computer every message of the Bot's groups. Setup says so.
- **Without that permission the Bot works, and every message needs a mention.** Settings shows what is missing. Many organizations make an administrator approve it.
- **The rule is the same on Telegram** in forum topics. A chain of replies outside a topic still needs a reply to the Bot, because Telegram has no thread there.
- The hourly limit of a group counts turns that end in silence too, and rises from 20 to 60 turns. The number is a proposal until it is measured.

### What is shown while the Bot works (P1)

| Moment                     | Direct chat                              | Group                              |
| -------------------------- | ---------------------------------------- | ---------------------------------- |
| The message arrives        | A reaction on it                         | A reaction, if it mentions the Bot |
| The turn ends in 3 seconds | The answer, and no card                  | The same                           |
| The turn takes longer      | A card with the current step and `Stop`  | A card with `Working` and `Stop`   |
| The turn ends              | The card shrinks to a line               | The same                           |
| The answer                 | A new message, so that the owner sees it | A new message in the thread        |

- **The answer is a message of its own,** not an edit of the card, so that it can notify a person who stopped looking. For the same reason it is not streamed: most of the wait is spent in tools, and a streamed card would be announced when it starts and not when it is done.
- **A group sees no steps,** because a step can name a file, a tool or a connection.
- **`Stop` is for the owner and for the person who asked.** It only makes the Bot do less, so it is no decision in the sense of ADR-0109.
- After a restart, a card that still says `Working` is brought up to date.
- An answer is a card with Markdown. It is split below Lark's 30 KB for a card, never inside a code block, and holds at most three tables per card, the number Lark's own plugin found to work.
- On Telegram the typing indicator stays as it is.

### Decisions (P4)

ADR-0109 stands: a `Guardrail`, a `Review` and a proposed Task are answered on a **Trusted device**. A notice has one button, `Open in Sigo`. In the direct chat, a `Question` that can be answered by typing also shows its choices as buttons; a press is that typed answer, accepted from the paired owner only.

### Receiving (P1, P4)

- **An admitted message is stored, then confirmed to the chat app, then given to the Bot.** Lark wants the confirmation within 3 seconds, and starting a turn can take longer. A stored message that has no turn yet starts one after a restart. This replaces "confirmed only after its turn is stored" for both chat apps.
- **A repeat is recognized by the message id on Lark** and by the update id on Telegram.
- **After an interruption, Sigo reads what it missed in the direct chat** of the last 24 hours from Lark. Lark sends an unconfirmed event again after 15 seconds, 5 minutes, 1 hour and 6 hours, and does not say what happens when no client is connected. Groups are not read back: a group message older than 30 minutes is dropped, as before.
- **A reply is sent with a key derived from the saved message,** so a repeat within an hour is not shown twice. After an hour the rule of ADR-0109 applies: at least once.

### Architecture (P2, P3)

- **One crate, one core.** `sigo-chat-apps` keeps accounts, pairing, admission, groups, threads, the inbox and the outbox once. The modules `telegram` and `lark` have the connection, the API calls, the parsing and the formatting.
- **The chat apps are an `enum`,** matched exhaustively. There is no trait object and no way to load one from outside: the set is closed, and code that holds a chat account's credentials can speak as the owner.
- **Ids are opaque strings with a type each** (chat, thread, message, person), parsed at the edge of a platform module. The core never does arithmetic on one or reads a meaning out of it. That a Telegram group has a negative id is known in `telegram` only.
- **What only one platform has stays in its module and its own type:** the webhook conflict and the group upgrade of Telegram, the region and the missing permissions of Lark. The core sees the account's state and the next action.
- **The long connection is written here** on `tokio-tungstenite` and `prost`, which the workspace has already. It is one small frame format. Orca's client (MIT) is the reference for its tests. No Lark SDK is added.
- **Setup lives in the shared headless code of the `chat-apps` context,** as a state machine with one variant per step. Web and Mobile draw it. No Desktop-native code is planned, since the Chat apps section is not drawn in NSH.

### Contracts (P4)

- **`bots.sqlite`:** one migration rebuilds the `chatapp_` tables with string ids and `UNIQUE (bot_id, app)`. Paired Telegram accounts, their groups, threads and unsent messages are carried over, and nobody pairs again.
- **`sigo.chat_apps.v1`:** the credential is a `oneof` per chat app, and the calls that name Telegram are replaced. The Environment protocol version goes up, without a path for older apps ([ADR-0108](./0108-one-answer-to-compatibility.md)).
- **The migration bundle** gets its next version and carries accounts of any chat app without credentials.

### A group works with a coding plan, if it is proven safe

Today only an API model can answer in a group, because no CLI is proven isolated ([ADR-0105](./0105-outside-conversations.md)). Many people have a coding plan and no API key. Before Lark groups are released, Claude Code is probed with a signed-in account, being the one whose native tools can be turned off by its arguments. If the probe fails, groups are released with API models only. The requirement is not lowered.

## Order

1. The boards for setup, account states and group access, and the look of the cards.
2. The core, with the data migration and the new protocol. Telegram behaves as before.
3. Lark: setup, pairing, the direct chat. Released on its own.
4. Lark groups, thread follow-ups on both chat apps, and the Claude Code probe.
5. Images and files, as work of its own: the Bot conversation has to accept them first, and then Sigo, Telegram and Lark all do. Until then the Bot answers that it can only read text.
6. Feishu with scan-to-create.

## What this gives up

- Setting up Lark takes several steps in its console, and publishing may wait for an administrator.
- In its groups the computer receives messages that are not for the Bot, and a follow-up costs a model turn even when the Bot stays silent.
- The core is rebuilt shortly after Telegram was finished.

## Considered options

- **Every message needs a mention** (ADR-0109). Replaced: it is tiresome in a thread one has with the Bot, and with Telegram's privacy mode off the computer already receives and discards a group's messages.
- **A list of invited people who may go on without a mention** (Orca). Rejected: having mentioned the Bot in the thread says the same without a list to keep.
- **Answer other bots that mention it** (Orca, when invited). Rejected: two bots can keep each other busy.
- **Stream the answer into a card.** Rejected above. Lark supports it if this turns out wrong.
- **A second set of tables and calls for Lark.** Rejected: pairing, admission and delivery would exist twice, and they are the parts that must not differ.
- **A trait per platform, or plugins.** Rejected: three known platforms, all written here.
- **Take the app's creator as the owner without a code.** Rejected above.

## To verify with a real app

These are not documented, or the sources disagree. Each is tried on Lark international before the step that needs it.

- What Lark sends again after the client was away for a minute, an hour and eight hours, and whether the direct chat can be read back with `im:message:readonly`.
- Whether an edited card notifies anybody.
- Whether a quoted group message can be read without `im:message.group_msg`. Feishu's documentation says no. If it fails, the Bot answers without the quote.
- Whether the application API returns the event mode and the callbacks, and whether the call that sets them, documented for Feishu, exists on Lark. If it does, step 3 of setup shrinks to publishing.
- Whether a button that only opens a link needs the callback subscription.
- That the permissions above are enough, and that the names and addresses of the console pages are right. The boards take the names from Orca's source.
- How an app that was turned off shows itself to the client.
