---
status: accepted
---

# Lark as a Chat App, and One Core for Every Chat App

Date: 2026-12-28. The owner chose the reply display, the limits on approval and the order of work, asked for thread follow-ups without a new mention, and left the remaining decisions to the agent, under the brief "best possible user experience, no legacy burden, no technical debt, large changes are fine, sound architecture, no over-design, best practice". Accepted by the owner on 2026-12-28. The shared core, its data migration and the new protocol are built, with Telegram on them (SIGO-1411), and so are [Receiving](#receiving-p1-p4) for every chat app (SIGO-1412), [going on in a thread without a mention](#a-thread-the-bot-is-in-needs-no-second-mention-p1) (SIGO-1415), the connection to Lark and the setup up to the pairing (SIGO-1413), the pairing and the direct chat (SIGO-1414), [Decisions](#decisions-p4) there (SIGO-1417), the working card with `Stop` (SIGO-1416), and [what happens after an interruption](#interruptions-and-account-states-in-practice-sigo-1418) (SIGO-1418), [groups](#groups-in-practice-sigo-1420) (SIGO-1420), and [topics of the direct chat](#topics-of-the-direct-chat-in-practice-sigo-1481) (SIGO-1481). Images and files, Feishu and the acceptance with a real app are not. Amends [ADR-0109](./0109-chat-apps.md): how Lark is set up, when a message in a thread is addressed to the Bot, what is shown while a turn works, and when a message is confirmed to the chat app.

ADR-0109 expected Lark to need nothing from the owner but scanning a code. On Lark international that fails today: `larksuite/cli` issues [2873](https://github.com/larksuite/cli/issues/2873) and [2949](https://github.com/larksuite/cli/issues/2949) are open without a maintainer's answer. Telegram is also written into the tables, the protocol and the clients: a Bot can have one chat account in all, and every id is an integer.

Platform facts are from the official Lark and Feishu documentation, read on 2026-12-28. Comparisons with another agent tool are from reading its source. A real app on Lark international was tried on 2026-12-28; see [Verified with a real app](#verified-with-a-real-app).

## Decision

### One chat app, two regions (P2)

- **Lark and Feishu are one Chat app,** `Lark`. The region (`lark` or `feishu`) is a property of the **Chat account**, stored from the first version, and selects the API and console addresses.
- A Bot has at most one account on Telegram and one on Lark, and can have both.
- **Lark international comes first.** Feishu, with its scan-to-create, follows. Scan-to-create is offered on Lark when it works there.

### Setup is one dialog that checks itself (P1)

1. **Create the app.** `Open Lark Developer Console`, and one button that copies the permissions to import.
2. **Connect.** The owner pastes the App ID and App Secret. Sigo checks them and opens the long connection at once. This comes before the next step because the console saves long-connection mode only while a client is connected.
3. **Finish in Lark.** Subscribe to the events, choose the long connection for events and card callbacks, and publish a version. Each step links to its page in the console. Sigo ticks what the API lets it read without another permission (the permissions that are granted), and does not claim to have checked the rest.
4. **Pair.** The dialog shows a code and `Open in Lark`, a link and QR code that open the chat with the Bot. The owner sends the code there.

- **The first person to send the valid code in a direct chat becomes the owner.** A code lasts 10 minutes, a new one replaces it while the dialog is open, and wrong guesses are limited per sender and per code. The API also names the app's creator, but that need not be the Bot's owner. The code proves in one message that receiving works, and the answer to it proves that sending does.
- **No check locks the way.** Reading the app's version, events and callbacks needs `application:application:self_manage`, which the list below leaves out. The owner can always go on, and the code is the proof.
- **An app that an administrator turned off or removed is a state of its own,** `Turned off in Lark`, whose next step is to have it turned on there. `Connecting` and `App Secret rejected` would both send the owner the wrong way.
- **Setup can be left and resumed.** The account's row in Settings names the step that is missing, including a version that waits for an administrator.
- **One app serves one Bot on one computer.** Lark gives each event to one random client of the app, so a second program with the same app takes some of the messages. Sigo cannot detect that, and setup says so. Moving a Bot leaves the App Secret behind, as ADR-0109 has it for every credential.

**The permissions to import** are the ones another agent tool imports for the same purpose, by the owner's decision of 2026-12-28:

| Permission                         | For                                                              |
| ---------------------------------- | ---------------------------------------------------------------- |
| `im:message.p2p_msg:readonly`      | Receive the direct chat                                          |
| `im:message.group_at_msg:readonly` | Receive mentions in groups                                       |
| `im:message.group_msg`             | Follow-ups without a mention, and what others said in the thread |
| `im:message:readonly`              | Read a quoted message, and the direct chat after an interruption |
| `im:message:send_as_bot`           | Send and reply                                                   |
| `im:message:update`                | Change the working card                                          |
| `im:message.reactions:write_only`  | The reaction                                                     |
| `im:resource`                      | Images and files in a message, once the Bot accepts them         |
| `im:chat:read`                     | The name of a group                                              |
| `im:chat.members:read`             | Who is in a group                                                |
| `im:chat.members:bot_access`       | The events of being added to and removed from a group            |

That tool also imports `im:message.group_at_msg.include_bot:readonly`, for mentions written by another bot. Sigo does not answer other bots, so it is left out.

The events are `im.message.receive_v1`, `im.chat.member.bot.added_v1` and `im.chat.member.bot.deleted_v1`, and the callback is `card.action.trigger`.

### A thread the Bot is in needs no second mention (P1)

- **In a group, the first message mentions the Bot.** It answers in a thread under that message.
- **Whoever mentioned the Bot in a thread can go on there without a mention.** Someone else mentions it once first. A message that mentions somebody else and not the Bot is not for the Bot.
- **The Bot may stay silent on a message without a mention.** Such a turn ends in a reply or in no reply, as a type and not as a magic text. Until it is known to reply, nothing shows in the group. A turn started by a mention always replies.
- **It knows what others said in that thread.** The last 20 lines written there since its last turn go with the next turn, with names, as untrusted content. They are held in memory only and are lost on a restart.
- **Everything else is discarded** before it is stored or reaches a model. This needs the permission `im:message.group_msg`, with which Lark sends the computer every message of the Bot's groups. Setup says so.
- **Without that permission the Bot works, and every message needs a mention.** Settings shows what is missing. Many organizations make an administrator approve it.
- **The rule is the same on Telegram** in forum topics. A chain of replies outside a topic still needs a reply to the Bot, because Telegram has no thread there. So does the General topic, which is the main chat of a forum. A reply to one of the Bot's messages counts as a mention.
- **The model says whether it answers before it does anything else,** with a tool that takes `reply` or `no_reply`. Until then no other tool runs. So Sigo knows early that a turn will reply, and can show that it works. A turn that ends without that choice ends in silence, and what the model wrote is thrown away. A model that cannot call tools is therefore silent on a message without a mention.
- **A mention is never left without a word.** When its turn ends without a reply, the Bot says `I could not finish this. My owner can see why in Sigo.` Notices, such as that of the hourly limit, go to a mention only.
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
- **After an interruption, Sigo reads what it missed in the direct chat** of the last 24 hours from Lark. Lark documents that it sends an unconfirmed event again after 15 seconds, 5 minutes, 1 hour and 6 hours. A message sent while no client was connected did not arrive on reconnecting: it came with the 5-minute repeat, so without reading back, a one-minute interruption delays a message by up to five minutes. Groups are not read back: a group message older than 30 minutes is dropped, as before.
- **A reply is sent with a key derived from the saved message,** so a repeat within an hour is not shown twice. After an hour the rule of ADR-0109 applies: at least once.

### Architecture (P2, P3)

- **One crate, one core.** `sigo-chat-apps` keeps accounts, pairing, admission, groups, threads, the inbox and the outbox once. The modules `telegram` and `lark` have the connection, the API calls, the parsing and the formatting.
- **The chat apps are an `enum`,** matched exhaustively. There is no trait object and no way to load one from outside: the set is closed, and code that holds a chat account's credentials can speak as the owner.
- **Ids are opaque strings with a type each** (chat, thread, message, person), parsed at the edge of a platform module. The core never does arithmetic on one or reads a meaning out of it. That a Telegram group has a negative id is known in `telegram` only.
- **What only one platform has stays in its module and its own type:** the webhook conflict and the group upgrade of Telegram, the region and the missing permissions of Lark. The core sees the account's state and the next action.
- **The long connection is written here** on `tokio-tungstenite` and `prost`, which the workspace has already. It is one small frame format. An existing MIT-licensed client is the reference for its tests. No Lark SDK is added.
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

### The long connection in practice (SIGO-1413)

- **`Connect` asks for an access token first**, because the endpoint of the long connection answers an unknown App ID with its code for a busy server. Code 10014 has three meanings, so a credential is called refused only when Lark's words say so.
- **The connection that `Connect` opened is the one that is used**, so the account exists only once a client is online.
- **An unpaired Lark account keeps its connection, and with it the Runtime,** until it is removed.
- **The waits between attempts are Sigo's own**, from a second to a minute with a random share. The server's times are meant for a fleet, and are taken as the longest ones and after it said it is busy.
- **What the setup check found is held in memory** and read again with each connection, so it needs no table.

### Pairing and the direct chat in practice (SIGO-1414)

- **The code has six digits,** because a person types it, and Lark has no link that writes it into the chat. A person can be wrong five times and everybody together fifty times before the code is worth nothing, so a guess succeeds at most once in 20,000 codes. A new code starts the count again. Nobody is told about a wrong code.
- **Only while nobody is paired are six digits a code.** After that they are words for the Bot.
- **The Bot answers the right code with one line,** `Paired. You can talk to me here.`, which shows that sending works.
- **The key of a send comes from the turn and the part, or from the event it answers,** and not from the words. A card that is refused goes once more as text, and words that are refused become one line that says to read them in Sigo. Each of these forms has a key of its own. Only what the chat itself refuses stays in the queue.
- **An answer is read and written again before it is sent.** Outside code nothing is left that Lark could take for a tag, so a model cannot mention anybody, and a picture becomes a link. Code, tables and quotes in a list stand between its items, because Lark knows them only at the beginning of a line. A code block is cut only when it does not fit in a card alone, at the end of a line.
- **The reaction is sent beside the work** and is not tried again.
- **Lark does not say that a message was forwarded,** so forwarded text counts as the owner's own words. What needs a **Trusted device** still needs one.

### Interruptions and account states in practice (SIGO-1418)

- **Each new connection reads the direct chat back,** from the last 24 hours and not from before the pairing, page by page. A message has the same key there as in its event, so whichever comes first is answered. A page that fails is asked for again as long as the connection lives.
- **What was missed goes first.** New messages wait for it for two seconds at most, because Lark wants its confirmation within three.
- **Paired means from the code on.** `paired_at_ms` is the time of the message with the code, by the clock of the chat app. The Bot answers no direct message from before it, however late it arrives.
- **Replies in threads of the direct chat are read back** when the thread began in the same 24 hours, since Lark lists a chat without them. A reply in an older thread comes with Lark's own repeats only. Each reply goes to the conversation of its topic, as its event would ([topics](#topics-of-the-direct-chat-in-practice-sigo-1481)).
- **Without `im:message:readonly` nothing is read back** and the account stays `Connected`. Lark's repeats bring what was missed, and the page of the account says so.
- **Sleep is noticed within five seconds of waking,** by comparing the clock on the wall with the time awake, and so is a change of the computer's network addresses. Sigo then sends one ping and gives the connection five seconds to answer. One that lives is kept, and the direct chat is read back. The same signal ends a wait before the next attempt. Both looks are local.
- **Only words of Lark that name the App Secret make it `App Secret rejected`.** The endpoint of the long connection never decides it: its refusal makes Sigo ask for a new access token, whose refusal has a reason. A code or a text that is not known is `Connecting` or `Turned off in Lark`.
- **`Turned off in Lark`** is code 10014 without words that name the App Secret, the codes 99991662 and 99991673, `activate_status` 1 of `bot/v3/info`, which is asked before each connection, or an App ID that Lark no longer knows. Sigo looks again every two minutes and goes on by itself. All but the last are from the documentation: no app was turned off to try it. Whether Lark closes an open connection then is not known either; if it does not, the state changes with the next connection.
- **The credential of another app is refused before Lark is asked,** because a second connection would take messages from whoever uses that app. When only the App Secret is of another app, Lark says no more than that it is wrong.

### Decisions in practice (SIGO-1417)

- **A press names a choice by its place, and nothing else.** Who pressed comes from Lark, which Question it is comes from the saved id of the message, and what the choice says comes from Bots. So a changed button can at most pick another choice of the same open Question, and only for the paired owner.
- **Bots decides what typing can answer,** in one rule that both a quoted reply and a press go through. The card never has to be trusted for that.
- **The answer to a press is the changed card.** The same card is also sent as a change, because the Question can be answered anywhere, and a confirmation can be lost. A message whose Question is still open is marked in the database until its card is changed, so a restart goes on with it. That happens for a muted Bot as well: it tells nobody anything.
- **What the Bot says to an answer goes to the chat that gave it,** after a press and after a quoted reply, on every chat app. A turn answers in the direct chat when any of its messages came from there ([ADR-0109](./0109-chat-apps.md)), and an answer is such a message. A crash between the answer and its record leaves the reply in Sigo only.
- **A Question is answered by a reply to its message.** Words that quote nothing are for the Bot, as ADR-0109 has it, and the notice says so on every chat app.
- **A quote of a notice whose message was never saved,** as after a crash, waits up to a minute. The notice is sent again with its key, which tells its message. After that the Bot points to Sigo. It starts no turn, unless Lark says that somebody else wrote the quoted message.
- **A card that Lark does not change holds up no other one.** Lark also refuses a change while somebody presses a button, so it is tried four times as it is, twice more without the owner's words, and then left alone. Its buttons settle nothing any more.
- **A Question that ends without an answer loses its buttons too,** and says `This question is no longer open.`
- **The chat used last is saved with the account:** the time of the owner's last message or press there. An account that needs somebody to act, such as an app that was turned off, is passed over while another one works. A decision is told once, unless the chat that has it was removed.
- **Only a Question is changed when it is over.** A `Guardrail`, a `Review` or an error keeps its link, which then shows how it ended. So does what an agent asks about a Task, which has no decision card.

### The working card in practice (SIGO-1416)

- **The card and the answer do not know each other.** Both follow the saved turn, each on its own. A card that Lark refuses, limits or never answers for holds up nothing, and an answer never waits for its card.
- **The card is saved before it is sent and forgotten once it is settled.** After a restart every saved card is brought up to the state of its turn. One whose message id was lost is sent again with the same key, which gives the id back within the hour.
- **A step is the last tool that the turn called,** in fixed words. No argument, file or connection is named. Steps on one card are at least three seconds apart, and one in between is dropped. The last change waits for nothing but a limit that Lark names.
- **The group form is a value without room for a step,** and the core learns no step of a turn in a group. A turn that may still stay silent shows nothing.
- **`Stop` is decided by who pressed it,** as Lark names them, against the owner and the people whose messages the turn answers. The button says only which turn. The press is saved, answered with a toast, and carried out beside that, also after a crash.
- **What a stopped turn had written is no answer,** on Telegram too. Until now the unfinished text was sent.
- **The name of who stopped comes from the members of the chat,** because no event has it. Without it the line says `you`, `my owner` or `the person who asked`, and `Stopped in Sigo` when nobody pressed the button. Quitting Sigo during a turn that cannot be repeated counts as that.
- **In the direct chat a failure is one message,** with a reason in Sigo's words. On Lark the notice of the same failure is left out.
- **Removing the account settles its cards first,** for two seconds at most, because nobody can change a card without the credential. A turn of the direct chat goes on in Sigo, and its card says `Not finished`.
- **A card that Lark does not change any more,** after 14 days or because it is gone, is not tried again.

### Groups in practice (SIGO-1420)

- **A thread is known by the message that it is under,** on Lark its `root_id`. That is known when the first mention arrives, while Lark's own `thread_id` exists only after the first answer. So a follow-up, a restart before the answer and a mention inside a thread of people all find their conversation, and nothing has to be bound afterwards.
- **A quoted message outside of a thread is no thread.** The answer goes under the message with the mention, and that is a conversation of its own.
- **The message that a new conversation answers goes with its first turn,** read by its id. For a mention in a thread of people that is the message at its top. It is read once, only from the same group, and the turn begins without it when Lark does not give it.
- **Whom a message is for is read from its mentions,** by the `open_id` of the Bot and never by a name. A mention of everyone is a mention of nobody. What anything but a person wrote is dropped first.
- **Names are asked for, because no event has them:** the group's and those of its members, up to 500, kept for ten minutes in memory. Without `im:chat.members:read` a speaker is `Lark member`.
- **A group that nobody announced asks the owner with its first mention,** on every chat app. The event that the Bot was added can be missing from the version, or come before the pairing, and the Bot would otherwise point to an owner who has nothing to answer. If the owner turns out to be who added the Bot, the Question is taken back.
- **A group without threads gets a plain reply** to the message that asked (codes 230071 and 230072). Every message there needs a mention, and each is a conversation of its own. No other refusal takes an answer out of its thread.
- **When the message that asked is gone, the answer goes to the top of its thread.**
- **Each group has its own pause after a failure,** so one that Lark fails to deliver to holds up neither the others nor the direct chat. A direct chat that takes nothing, because the owner blocked the Bot there, holds up no group either. A limit or a lost network counts for the whole account.
- **Why a group gets no answer is stored until it was said,** such as that the owner has to allow it or that the hour is full, so a limit or a crash does not lose the line. It holds up no other message, and is left out if it is no longer true.
- **A group made of topics** (`topic_group`) is a group like any other. A kind of chat that is not known is logged by its name and dropped.
- **What a group can read** is the Bot's answers, `Working` and how it ended, and fixed sentences. Words that Lark refuses become `Lark did not take this message. My owner can read it in Sigo.`
- **A missing permission is read from the granted ones** with each connection, and every 30 seconds while the owner has the page open. So it goes away by itself once it is allowed. The page names two: `im:message.group_msg` above the groups, and `im:message:readonly`, without which nothing is read back after an interruption, at the account.
- **To verify with a real app:** the `root_id` in a thread that was opened under a message which itself quotes another one. If Lark names the quoted message there, a follow-up needs one more mention.

### Topics of the direct chat in practice (SIGO-1481)

A topic of the owner's direct chat is a Side conversation ([ADR-0116](./0116-work-on-a-task-is-answered-on-the-task.md)). The facts about Lark are read from the source of Orca at `da9be680` and are not tried with a real app.

- **A topic is a message that carries a `thread_id`.** Lark gives it with `root_id` and `parent_id` on the event (Orca, `src/main/lark/lark-ws-events.ts:97-99` and `133-135`). As in a group, the topic is known by the message at its top, its `root_id`. A direct message without a `thread_id` is in no topic, also when it quotes another one.
- **Inside a topic only the message at its top is quoted.** Every message of a thread has a `parent_id`, so Lark does not tell a quote there from a message that only goes on, and Orca reads no quote from a message with a `thread_id` (`src/main/lark/lark-quoted-message.ts:80`). The `parent_id` of a message in a topic is therefore not read. What the topic is under decides: each message in it counts as a quote of the message at its top.
- **A topic under a message of the Bot belongs to the conversation of that message.** Its messages go where that message came from: Main, a Side conversation or a Routine conversation. Under the notice of a Question they answer the Question as a quote of the notice does, and once it is answered they are turned away as such a quote is. No Side conversation is opened and no topic is saved. The answer is still a reply in the topic.
- **A topic under a message of the owner is a Side conversation.** So is a topic under a message of the Bot whose conversation is gone, as a quote of such a message outside of a topic is an ordinary message.
- **Outside of a topic a quote of a message of the Bot goes where that message came from.** Every part of a reply that Lark confirmed is kept with its conversation, as the parts of a Routine report were. A quote of anything else, or of a message whose conversation is gone, is an ordinary message.
- **The answer is a reply in the topic,** to the message that asked, with `reply_in_thread` (Orca, `src/main/lark/lark-rest-client.ts:138-142`). The card of a turn at work is there too. When the message that asked is gone, the answer goes to the top of the topic. A line that turns a message away, such as that the Bot is paused, is said in the topic as well.
- **A topic that takes nothing more loses the answer in Lark only.** It stays in Sigo, is not tried again, and holds up neither the direct chat nor another topic.
- **The first message of a topic makes one conversation, however often it arrives.** Its ID comes from the message, and Bots finds the conversation again by the operation ID of that message. The topic is saved with the receipt of the message.
- **A deleted conversation does not come back.** The next message in its topic opens a new one. An archived one comes back with the next message.
- **The message at the top of a topic is not given to the new conversation.** It is a message of the direct chat and already in the Main conversation, or it is a message of the Bot whose conversation is gone. Orca reads it for the first turn of a topic (`src/main/lark/lark-quoted-message.ts:82-86`).
- **A list of a thread includes the message at its top** (Orca, `src/main/lark/lark-topic-history.ts:117-134`). When the direct chat is read back, that message stays a message of the chat. A thread is found by the `thread_id` on its top message in the list of the chat, whoever wrote that message, so what was missed in a thread under a message of the Bot goes where its event would have.
- **To verify with a real app:** that a direct chat lets the owner open a thread at all in the tenant in use, the `thread_id` and `root_id` of the first message in one, whether the chat list shows the `thread_id` on the top message, also on one that the Bot sent, and that a reply with `reply_in_thread` to a message of a direct chat lands in the thread.

### Topics of the private chat on Telegram in practice (SIGO-1483)

A topic of the owner's private chat on Telegram is a Side conversation, by the same routing as on Lark ([ADR-0116](./0116-work-on-a-task-is-answered-on-the-task.md)). The facts about Telegram are read, on 2026-12-30, from the Bot API reference, its changelog and the page on bot features, and from the source and the documents of Orca at `da9be680`. None is tried with a real bot.

- **The owner switches topics on for the bot, in BotFather.** "Private-chat topics need to be enabled for the bot via @BotFather" (Bot features, `Topics in Private Chats`). The Bot API calls it forum topic mode, and `getMe` says whether it is on (`has_topics_enabled`, Bot API 9.3 of 2025-12-31). A second setting in the BotFather Mini App decides whether people may make and delete topics (`allows_users_to_create_topics`, Bot API 9.4 of 2026-02-09). The owner needs both, because the Bot makes no topic. What the two switches are called in BotFather is in none of these documents.
- **Sigo switches nothing on.** Since Bot API 10.5 of 2026-11-22 a bot can set both itself with `setMySettings`, and Orca does so for a bot that is new to it (`src/main/telegram/telegram-group-privacy.ts:11-16` and `47-48`, `docs/connectors/telegram.md:17`). Topics change how the chat with the bot looks for everybody who writes to it, so the owner decides. Setup says where.
- **A topic is a message with `is_topic_message` and a `message_thread_id` other than 1.** Telegram gives both for a private chat only while forum topic mode is on (Bot API 9.3), and the id 1 is the chat itself (Orca, `src/main/telegram/telegram-router.ts:137-138`). A `message_thread_id` alone is no topic: a reply has one in a group that is no forum, as [ADR-0109](./0109-chat-apps.md) observed. Without topics the private chat is the Main conversation as before, and nothing asks the owner to switch them on.
- **The message at the top of a topic is the one that says that the topic was made** (`forum_topic_created`), and its id is the `message_thread_id`. It is no answer of the Bot, so the rule of the top message gives one result on Telegram: every topic is a Side conversation. This also holds for a topic that a program made for the bot with `createForumTopic`.
- **Inside a topic Telegram tells a reply from a message that only goes on,** which Lark does not. `reply_to_message` names the message that is answered. When it names the message at the top, it is no quote (Orca, `src/main/telegram/telegram-addressing.ts:163-173`). A reply to a message of the Bot goes where that message came from, by the first rule. Telegram gives `reply_to_message` only for a reply in the same message thread (Bot API reference, `Message`), so in a topic that is the conversation of the topic, or one that the owner deleted, and then the topic decides. A reply to a message of another topic comes as `external_reply`, which is not read: it is a message of the place that it is written in.
- **The answer is a message in the topic, without a quote.** `message_thread_id` alone puts it there (Bot API 9.3), and the private chat shows no quote on an answer outside of a topic either (Orca, `src/main/telegram/telegram-http-transport.ts:26-46`). So the answer does not depend on the message that asked still being there. The typing indicator is shown in the topic too (`sendChatAction` with `message_thread_id`, Bot API 9.3). A line that turns a message away is said in the topic.
- **A forwarded message stays in its topic.** Telegram marks it, and the Bot reads its words as a quote that the owner passed on, in a Side conversation as in Main. It opens the conversation of a topic that it is the first message of.
- **The message after a new topic can be its first.** Orca gives a message without a `message_thread_id` to a topic that was made in the ten seconds before it, and names the reason after Telegram for Android (`src/main/telegram/telegram-router.ts:36` and `133-144`). Sigo does the same with the dates that Telegram gives, for the next message of that chat only: a message that names its topic ends the wait. The wait is kept in memory and is lost with the connection, and then that message goes to Main.
- **A topic that takes nothing more loses the answer on Telegram only.** Every refusal of a message for a topic, such as for one that the owner deleted, leaves the answer in Sigo and holds up nothing, as on Lark. The words of that refusal are not in the documents, and the fake answers `Bad Request: message thread not found`.
- **Archive and delete are those of Lark:** a message in the topic of an archived conversation brings it back, and one in the topic of a deleted conversation opens a new one.
- **Groups do not change.** A forum topic of a group is still the thread of an Outside conversation.
- **To verify with a real bot:** what the two switches are called and where they are in BotFather, the fields of a message in a topic and outside of one while topics are on, whether a message in a topic names the message at its top in `reply_to_message`, what Telegram for Android sends for the first message of a new topic, that `sendMessage` and `sendChatAction` with `message_thread_id` reach the topic, and what Telegram answers for a topic that was deleted.

### What changed on Telegram

The shared core changed Telegram on purpose in these points, beside the thread follow-ups and the hourly limit above:

- **A stopped turn sends nothing.** Until now what the model had written by then was sent.
- **A turn in a group that failed says so:** `I could not finish this. My owner can see why in Sigo.` Until now the group got no word.
- **A group that nobody announced asks the owner** with its first mention, and not only when the event of being added arrives.
- **The line for a group that is not allowed** is `My owner has to allow this group in Sigo before I can answer here.`
- **A delivery that keeps failing is tried less often,** from half a second up to a minute. Something new to send or a new connection ends the wait, and each group and the direct chat wait for themselves.
- **A line that explains why there is no answer is sent until it is out,** where it was tried once.
- **The notice of a Question says how to answer it:** `Reply to this message with your answer.` What the Bot then says goes there too.

## What this gives up

- Setting up Lark takes several steps in its console, and publishing may wait for an administrator.
- Setup cannot read whether a version is published, or which events and callbacks it has. It reads the granted permissions, and the pairing code proves the rest.
- In its groups the computer receives messages that are not for the Bot, and a follow-up costs a model turn even when the Bot stays silent.
- The core is rebuilt shortly after Telegram was finished.

## Considered options

- **Every message needs a mention** (ADR-0109). Replaced: it is tiresome in a thread one has with the Bot, and with Telegram's privacy mode off the computer already receives and discards a group's messages.
- **A list of invited people who may go on without a mention**. Rejected: having mentioned the Bot in the thread says the same without a list to keep.
- **Answer other bots that mention it**. Rejected: two bots can keep each other busy.
- **Stream the answer into a card.** Rejected above. Lark supports it if this turns out wrong.
- **A second set of tables and calls for Lark.** Rejected: pairing, admission and delivery would exist twice, and they are the parts that must not differ.
- **A trait per platform, or plugins.** Rejected: three known platforms, all written here.
- **Take the app's creator as the owner without a code.** Rejected above.

## Verified with a real app

Tried on 2026-12-28 on Lark international, with a one-off script and no product code (SIGO-1410). The app was the owner's existing custom app, which another agent tool had connected: 185 permissions, without `im:message.group_msg`. That tool was closed for the run. The owner's messages were sent with the owner's own token.

**Receiving**

- An event that a connected client does not confirm comes again with the same event id about 20 seconds and 5 minutes 24 seconds after the message. The repeats after 1 hour and 6 hours were not waited for.
- A message sent while no client was connected, for 80 seconds, did not arrive on reconnecting. It arrived 5 minutes 16 seconds after it was sent, as a first delivery.
- The direct chat can be read back at once with `GET /im/v1/messages?container_id_type=chat`. The app had both `im:message` and `im:message:readonly`, so which of the two allows it was not separated.
- Away for one hour and for eight hours: not measured. The decision to read back does not depend on it, and the documented repeats end after 6 hours, so nothing is expected after eight.

**Groups, without `im:message.group_msg`**

- A message or a thread reply that does not mention the Bot raises no event. One that mentions it does.
- A quoted message can be read by its id with `GET /im/v1/messages/:message_id`, and so can a thread reply that raised no event. Feishu's documentation says otherwise. The Bot answers with the quote.
- Listing a group or a thread is refused with code 230027, which names `im:message.group_msg`.

**Cards**

- `PATCH /im/v1/messages/:message_id` changes a card (`im:message:update`). The Bot gets no event for its own edit.
- Whether an edited card notifies anybody: not observed. The answer is a message of its own either way.
- A press arrives on the long connection as an ordinary event frame of type `card.action.trigger`, not as a card frame. A reply that carries a toast is accepted; whether the toast showed was not reported.
- Whether a button that only opens a link needs the callback subscription: not verified. Nobody pressed one with the subscription off, and the app's subscription was not changed.

**The application API**

- `GET /application/v6/applications/:app_id` returns the callback mode and the callbacks (`callback_info`), a field that neither site documents, and `status`. It returns nothing about the event mode. `GET .../app_versions` returns the events of each version. Both need `application:application:self_manage`.
- `GET /application/v6/scopes` lists the granted permissions and needs no permission.
- No call that sets the event mode or the callbacks, or publishes a version, was found in the documentation of either site, in `larksuite/cli` or in the source of that tool. None was tried. Step 3 of setup stays as it is.

**Permissions**

- The list is the one of the agent tool that runs on the same app. Sending, replying in a thread, changing a card, reacting, reading the direct chat and reading a quoted message all worked. That each permission is needed could not be shown on an app with 185 of them.

**The console**

- The addresses are `https://open.larksuite.com/app` for the Developer Console and `https://www.larksuite.com/admin` for the administrator. The setup of that tool names the pages `Create Custom App`, `Add Features`, `Permissions & Scopes` and `Credentials & Basic Info`. They were not compared with the console itself, and no address of a single page was recorded. The links of the setup (SIGO-1413) use addresses that no real app has confirmed yet, which is left to the acceptance (SIGO-1421).

**Errors**

- A wrong App Secret: `tenant_access_token` answers code 10014, "app secret invalid", and the long connection endpoint code 1000040345.
- An App ID that does not exist: code 10014, "app id not exists", and the endpoint code 1000040343, which is also its code for a failure worth retrying.
- An app turned off by an administrator: not tried, because the app is in use. The app's `status` is 1 while it is on, and the documentation gives 0 for turned off. SIGO-1418 built the state from the documentation, and trying it is left to the acceptance (SIGO-1421).
