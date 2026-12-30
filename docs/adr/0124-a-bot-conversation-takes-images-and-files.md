---
status: proposed
---

# A Bot Conversation Takes Images and Files, and Sigo, Telegram and Lark Pass Them On

Date: 2026-12-29. The owner decided on 2026-12-29 what is in and in which order it is built. Everything from "An attachment belongs to a message" onward was decided by the agent on delegation from the owner, under the brief "the best possible user experience, no regard for history, no technical debt, large changes are fine, sound architecture, no over-design, best practice"; the owner has not reviewed it yet. Asked on 2026-12-29 about the five points that weigh most (whether the owner's own picture taints, what a move does with the bytes, a PDF, decoding in the Runtime, and how long bytes are kept), the owner left them to the agent as well. Looked at again, the second changed: a moved Bot takes its attachments along, and an agent is handed an attachment by its id and no longer by a copy that the Task keeps. Carries out step 5 of the order in [ADR-0119](./0119-lark-as-a-chat-app.md) ("Images and files, as work of its own: the Bot conversation has to accept them first, and then Sigo, Telegram and Lark all do") and ends the exclusion of attachments and images in the first version of [ADR-0109](./0109-chat-apps.md). Amends [ADR-0105](./0105-outside-conversations.md) (one more tool in an Outside conversation), [ADR-0104](./0104-bot-as-foreman-attempts-on-the-computer.md) and [ADR-0116](./0116-work-on-a-task-is-answered-on-the-task.md) (what an agent gets with its Task), [ADR-0070](./0070-model-providers-and-verified-api-keys.md) (the catalog says whether a model sees images) and [ADR-0032](./0032-stateful-subscription-cli-provider-adapter-and-quota-coalescing.md) (how a CLI is given a prompt).

A person who sends a Bot a screenshot of an error gets "I can only read text for now. Tell me in words what you want me to see." in a Lark direct chat, and no answer at all on Telegram. In Sigo's own apps the Bot conversation has no way to add a picture. Compared with another agent tool, this is the gap that is felt most in daily use.

## What exists

Read on 2026-12-29 at `72c4aa093`.

- **A message to a Bot is text, everywhere.** `SendBotMessageRequest` has `text` and no bytes (`proto/sigo/bots/v1/bots.proto:252`). Empty text is refused in three places (`crates/sigo-bots/src/turns/rpc.rs:45`, `turns/owner_messages.rs:442`, `contexts/bots/src/contract/bot-wire-schemas.ts:204`), so a message that is only a picture cannot be sent.
- **A stored message is text.** `bot_conversation_items.payload_json` is free JSON, but `bot_turn_messages.content`, `bot_turns.prompt_text`, `BrainMessage.text`, `history_text`, the compaction input, the token estimate and the hash of a CLI cursor read text only (`crates/sigo-bots/src/turns/provider.rs:23`, `turns/execution.rs:17`, `turn_machine/lifecycle.rs:39`, `turns/store/mod.rs:48`).
- **No model path takes a picture.** The three CLI adapters join the whole prompt into one string (`turns/adapters/mod.rs:104`): Claude Code and Codex read it from stdin, Antigravity from an argument. The HTTP provider sends `content` as a string, in the Anthropic Messages and OpenAI Chat Completions forms (`turns/provider.rs:255`). No catalog says whether a model can see: neither `contexts/model-access/src/provider-registry.ts:50` nor `crates/sigo-model-access/src/catalog.rs:78`.
- **A Bot's files are two text files.** `BotFileStore` holds `SOUL.md` and `MEMORY.md` under `$SIGO_STATE_DIR/bots/<botId>/`, read and written as strings (`crates/sigo-bots/src/files.rs:20`, `presets.rs:70`). `bot_read_materials` returns one of the two, at most 32,768 bytes and 500 lines (`turns/tools.rs:27`). The `Materials` page of **Bot home** is gone since [Design Decision 0225](../design/decisions/0225-a-calm-bot-chat-and-two-pages.md).
- **The Chat view of an agent already takes pictures on all three clients.** `ChatService.PutImage` saves the bytes on the computer and returns a path that a later `Send` names (`proto/sigo/chat/v1/chat.proto:36`, `:624`). It takes PNG, JPEG, GIF and WebP up to 8 MiB and checks the bytes against the declared type (`crates/sigo-conversations/src/images.rs:5`, `:229`; [ADR-0027](./0027-terminal-image-paste.md)). It is bound to a terminal, and `herdr-core` keeps the bytes. The clients have the paste, the drop and the picker for it (`apps/web/src/ui/chat-composer-images.tsx`, `apps/mobile/src/terminal-chat-pictures.tsx`, `apps/desktop/src/chat/chat-attachments.ts`), and the board `ChatComposer` has the states `image` and `imageWaiting`. The boards `DeskBotChat` and `IOSBotChat` have none.
- **The channel carries it.** One message between a device and a computer may be 64 MiB, split into frames of 64 KiB, encrypted end to end (`crates/sigo-channel/src/limits.rs:16`, `:58`; [ADR-0066](./0066-one-secure-channel-per-device-and-environment.md)).
- **Chat apps pass words.** The inbound types are `Words { text, ... }` and `GroupMessage { ..., text, ... }`, refuse unknown fields, are stored and travel with the Bot (`crates/sigo-chat-apps/src/inbox.rs:86`, `:104`). Lark reads `text` and `post`; a picture inside a post becomes `[Picture]`, and any other type in a group is dropped without a word (`lark/inbound.rs:244`, `:398`, `:460`). Telegram requires `text`, so a photo, a file and a photo with a caption are all dropped without a word (`telegram/inbound.rs:107`).
- **`im:resource` is already asked for.** It is in the list that setup imports and checks (`crates/sigo-chat-apps/src/lark/setup.rs:23`). A missing permission changes the state of an account only while it is not paired (`platform.rs:203`).
- **A Bot sends nothing but its reply.** The reply of a turn is rendered and sent by code as text or a card (`crates/sigo-chat-apps/src/outbox.rs`, `platform.rs:94`). The Bot has no tool that sends to a chat app and no tool that reads or writes a file. No code captures a screenshot or a recording as **Delivery evidence**.
- **An agent gets words.** A dispatched agent starts with the title, description and checklist of its Task as its first prompt, in its Worktree (`crates/sigo-attempts/src/attempts/requirements.rs:33`, `launcher.rs:506`). Nothing puts a file there.
- **A tool can mark what it returns as untrusted.** `tainted_output` on the result of a tool taints the turn (`crates/sigo-bots/src/turns/tools.rs:212`).
- **A moved Bot is one message.** Migration bundle version 10 carries every conversation item as JSON and is refused above 16 MiB (`crates/sigo-bots/src/snapshots/migration.rs:51`, `snapshots/rpc.rs:31`). The read snapshot for offline reading is 10 MiB (`snapshots/crypto.rs:75`).
- **The contracts stand at** Environment protocol 9, which the last Desktop release speaks (`crates/sigo-protocol/src/lib.rs:259`), Bot conversation protocol 5 (`:262`), and `bots` migration 31 (`crates/sigo-bots/src/store/schema.rs:499`).
- **No crate of the workspace decodes an image.** The Chat view checks headers with its own code.

## Platform facts

From the source of Orca at `da9be680`, read and not tested. Paths are in that repository.

|                           | Lark                                                                                                                                                                                                          | Telegram                                                                                                                                                 |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Message types with a file | `image`, `file`, `audio`, `media`, `sticker`, and `img`, `file`, `audio`, `media` inside a `post` (`src/main/lark/lark-message-text.ts:135`, `lark-attachments.ts:46`)                                        | `photo`, `document`, `voice`, `audio`, `video`, `video_note` (`src/main/telegram/telegram-media.ts:46`)                                                  |
| Download                  | `GET /open-apis/im/v1/messages/{message_id}/resources/{file_key}?type=image\|file` (`lark-rest-client.ts:247`). It can answer 200 with an error in JSON (`lark-http-response.ts:51`)                          | `getFile`, then `/file/bot<token>/<file_path>`; the address holds the token (`telegram-bot-api.ts:281`, `telegram-http-transport.ts:199`)                |
| Permission                | `im:resource` (`src/shared/connector-bot-lark-contract.ts:68`)                                                                                                                                                | None                                                                                                                                                     |
| Largest download          | Not stated; code 234037 or HTTP 413 means too large (`lark-attachments.ts:26`, `:142`). The size is not in the event                                                                                          | 20 MB, and the size is in the message (`telegram-http-transport.ts:15`)                                                                                  |
| Several in one message    | A `post` holds several                                                                                                                                                                                        | An album is one update for each item with the same `media_group_id`; a poll 600 ms later that brings no new item ends it (`telegram-albums.ts:8`, `:13`) |
| Words with it             | The text of the `post`                                                                                                                                                                                        | `caption`, at most 1,024 characters (`telegram-format.ts:9`)                                                                                             |
| Upload                    | `POST /open-apis/im/v1/images` up to 10 MB, `POST /open-apis/im/v1/files` up to 30 MB, then a message of type `image` or `file` (`lark-rest-client.ts:223`, `src/main/local-connectors/outbound-files.ts:60`) | `sendPhoto` up to 10 MB for PNG, JPEG and WebP, `sendDocument` up to 50 MB (`telegram-bot-api.ts:27`, `telegram-outbound-files.ts:15`)                   |

That tool takes at most 4 attachments of 20 MB for a message, gives a picture to the model as a content block of at most 3.75 MB for its strictest agent, gives every file as a path on the disk, and removes after 7 days what no message refers to (`src/main/external-conversations/connector-inbound-attachments.ts:11`, `:12`, `:227`; `src/main/pi/rpc/prompts/rpc-prompt.ts:33`; `src/main/native-chat/agent-session-attachments/agent-session-attachment-sweep.ts:11`). It puts no warning around the content of an attachment. Its agents read files themselves; a Bot of Sigo does not.

## Settled by probe (2026-12-29)

One picture of 96 by 96 pixels, red on the left and blue on the right, with the arguments that Sigo gives each CLI today, in an empty directory, on one Mac with signed-in accounts. One trial each.

| CLI                 | How the picture went in                                                                | Answer                               |
| ------------------- | -------------------------------------------------------------------------------------- | ------------------------------------ |
| Claude Code 2.1.358 | `--input-format stream-json`: one user message on stdin with a text and an image block | `Red Blue`. No tool was listed       |
| Codex 0.180.0       | `exec --image <file>`, with `view_image` off as today                                  | The two colours                      |
| Codex 0.180.0       | `exec resume --image <file>` in the same session                                       | Knew that it was the same picture    |
| Antigravity 1.6.4   | `--input-format stream-json` refused the message for a missing `event` field           | No way to give it a picture is known |

## Decision

### What is in, and the order (P1)

Decided by the owner on 2026-12-29.

- **Receiving comes first, and sending last.** The gap is that a Bot cannot see. A Bot also has nothing to send yet: it reads and writes no file.
- **Images first, files second.** How a model reads a PDF or a log is a design of its own and must not hold up a screenshot.
- **Voice, video and stickers are not accepted.** Voice needs a model that transcribes, and no model path can watch a video. Such a message is never dropped without a word: the Bot says what it accepts.
- **This ADR decides the model and the contracts once.** The order below is the order of building, not of deciding.

| Step | What works after it                                                                                   |
| ---- | ----------------------------------------------------------------------------------------------------- |
| 1    | A screenshot sent in the Lark direct chat reaches the model and shows in the Bot conversation in Sigo |
| 2    | Sigo's own composer on Web and in the Web surface of Desktop, then on Mobile                          |
| 3    | The Telegram direct chat                                                                              |
| 4    | Groups, in an Outside conversation                                                                    |
| 5    | Files                                                                                                 |
| 6    | Handing an attachment to an agent                                                                     |
| 7    | Sending                                                                                               |

Step 1 is the Lark direct chat because that is where the sentence "I can only read text" is met today, and because it goes through the parts with the most risk (the attachment itself, its storage and a picture on every model path) without a composer board. It does not go around "the Bot conversation has to accept them first": what step 1 builds is the Bot conversation accepting them, and Lark is its first way in.

### An attachment belongs to a message (P2)

- **An Attachment is an image or a file that came with one message.** It has an id, belongs to that message and to the conversation of that message, and never changes. The same picture sent twice is two attachments.
- **It is not one of a Bot's own files.** `SOUL.md` and `MEMORY.md` are kept by the Bot and edited by its owner for as long as the Bot exists. An attachment comes with a message and is never edited. One type for both could not say whether a file may be changed or when it goes.
- **Its kind is a sum type:** `Image` or `File`. An `Image` is a PNG, JPEG, GIF or WebP that Sigo has decoded, with its width and height; a model can be shown it. Everything else is a `File`, also a picture that claims a type its bytes do not have, one that cannot be decoded, and one of more than 50 megapixels. The kind comes from the bytes, never from a name or a declared type.
- **A message is words and attachments in order,** not a list of mixed parts. That is what every way in delivers: a caption with pictures. The words may be empty when there is an attachment.
- **The Bots context owns the bytes,** because it owns the conversations and their messages. `sigo-chat-apps` downloads from Lark and Telegram and hands the bytes over through its port; it keeps a reference to the platform's file only until then. A client uploads through `sigo.bots.v1`.
- **Not `ChatService.PutImage`.** Those bytes belong to a terminal and to `herdr-core`, and come back as a path that is typed into a program. The two share the check of an image's bytes and nothing else.
- **What did not arrive is not an attachment.** A message can also carry a note for each one that was skipped, with its name and the reason. Such a note has no id and no bytes.
- **An attachment is seen in its own conversation only.** Code refuses an id of another conversation. So a group never reaches what the owner sent, and a Side or Task conversation does not reach another one's ([ADR-0116](./0116-work-on-a-task-is-answered-on-the-task.md)).

### Where the bytes are, how many, and for how long (P1, P3)

- **On the Bot's computer, as files:** `$SIGO_STATE_DIR/bots/<botId>/attachments/`, one file for each attachment, named by its id and never by the name it came with, mode 0600, written to a temporary file and renamed. Its record is a row in `bots.sqlite`. The bytes are not in the database, which would grow its log and every copy of it.
- **A message takes up to 10 attachments of up to 20 MiB each.** 20 MB is the most Telegram lets a bot download, and 10 is an album.
- **Sigo makes two smaller forms of an image on the computer,** when it arrives. The form for the model is at most 2,000 pixels on its longer side and 3.75 MiB, without the metadata of a camera: a provider refuses a picture of 5 MB, and a screenshot of a large display is often more. The preview is at most 512 pixels, for the timeline. Both can be made again from the original and are no contract. A picture is made smaller by averaging its pixels, so that it cannot be built to show a model something else than it shows a person. The clients send what they have and shrink nothing, so there is one place that does it, also for what a chat app delivers. The phone makes a JPEG of the same size in pixels where it has no form that a computer takes: a HEIC photo of its library, what its camera took, and a pasted picture that would be over the limit as a PNG.
- **The bytes stay as long as their message does.** A conversation in which the pictures of last month are gone does not feel like one. Nothing is removed by age.
- **One bound, applied when something arrives:** everything stored for the attachments of a Bot's conversations with its owner takes at most 4 GiB, and for those of its Outside conversations 1 GiB of their own. What goes over removes the bytes of the oldest first, and passes over one that an unfinished Task names. There is no timer. The two amounts are separate so that a group cannot push out what the owner sent.
- **The owner can remove one,** `Remove` on the attachment. The record stays and says that it was removed. Claude Code and Codex keep what a turn has read in the files of its session, so Sigo remembers the sessions that its turns began and deletes the files of exactly those, also when the conversation or the Bot is deleted. When it cannot find or delete one, it says that the CLI may keep a copy.
- **So the bytes of an attachment are `Kept`, `Awaited` or `Removed`.** `Awaited` names the computer they come from after a move, and `Removed` its reason. Each shows as a tile with the name, and the model is told the name and no more.
- **An attachment uploaded from Sigo is staged until its message is sent.** One that is taken out of the composer is deleted at once, and one that was never sent after 24 hours, with the next one that arrives or with the next start.
- **What comes with the first message of a Side conversation is staged in the Main conversation.** A record belongs to a conversation, and this one is not there before its first message ([ADR-0116](./0116-work-on-a-task-is-answered-on-the-task.md)). The message takes the records along in the transaction that opens the conversation, and Main never shows them. The direct chat of a chat app stages everything there, because it knows the conversation of a message only when it sends it. No other message takes anything from another conversation.
- **The message takes what is staged in one transaction.** The files are written first, under ids derived from the operation and the position, and then a staged record, also for what a chat app delivers. The message, its turn and its claim on the records commit together, and an id that is not a staged one of its conversation undoes all of it. A repeat after a crash finds the same records or writes the same files. A file without a record is deleted at the next start.
- **A moved Bot takes its attachments along.** Its conversations, its memory and its Local Tasks move, and what the owner showed it is of the same kind: only a secret is left behind. The bundle carries the records. The device that moves the Bot then carries the bytes, one attachment for each call, the newest first: it reads each from the former computer and gives it to the new one, which checks it against the hash in its record. The Bot works on the new computer as soon as the bundle is in, and what has not arrived says `On its way from Leen's MacBook`. A move that stopped goes on from any device that reaches both computers, because the records say what is missing. `Skip the rest` ends it, and so does deleting the Bot on the former computer, which says how many would be lost. What is skipped is `Removed`.
- **Away from the computer the records are read, and the pictures are not.** The read snapshot carries the records with width and height, so the timeline keeps its shape, and a picture says that it shows when the computer is online. A device may keep what it has shown, since an attachment never changes.
- **A message with an attachment needs the computer, like any message.** From Sigo it stays in the composer of that device with the words. From a chat app it waits there, under the rules for words: a direct message of the last 24 hours is answered, with its pictures.

### How a model is given it (P2, P3)

- **A message for a model is its text and the attachments it names.** `BrainMessage` gains the attachments in order, and each adapter loads the form for the model when it calls. `bot_turn_messages` records the ids beside the text. The text columns stay text, so no stored row is rewritten.
- **Each attachment is announced by one line of Sigo's,** after the sender's words: kind, name, size and id. The name is cleaned of control characters and brackets and cut to 200 bytes, because it is the sender's and stands in Sigo's voice.

| Model path                | An image goes in as                                                                                   |
| ------------------------- | ----------------------------------------------------------------------------------------------------- |
| API model, Anthropic form | An image block in the content                                                                         |
| API model, OpenAI form    | An `image_url` part with the bytes                                                                    |
| Claude Code               | `--input-format stream-json`: the prompt is one user message on stdin, with image blocks in its place |
| Codex                     | `--image`, with the form for the model copied into the empty directory of the turn, in order          |
| Antigravity               | Nothing: it cannot see                                                                                |

- **The isolation of a CLI is not touched.** A picture comes on stdin or as a file that Sigo wrote into the turn's own directory; no native tool is turned on, and `view_image` stays off.
- **Whether a model sees images is known before it is asked.** The catalog says it for each listed model, in the one registry that the Host daemon, Web and Mobile share. A coding plan sees them when its adapter says so, from the oldest version that takes the arguments of Sigo and was seen to send the picture: Claude Code from 2.1.0, which was probed against a fake API and with a model on 2.1.358, and Codex from 0.180.0. A custom endpoint is asked once with a small picture when its model is chosen, as a key is verified before it is saved.
- **A model that cannot see is told, and so is the owner.** The message is stored with its attachments and the turn runs. Sigo tells the model that a picture came which it cannot see, so the Bot says so in its own words wherever it was asked. In Sigo, a line under the pictures in the composer and under the message says `Ada's model cannot see images.` with `Change model`. Nothing describes the picture with another model.
- **At most 20 images go into one request,** the newest, and of these no more than its provider takes in bytes: 40 MiB, and 13 MiB for Google, OpenRouter and a custom endpoint. Older ones in the context are named. An image counts as 3,000 tokens in the estimate that starts a compaction and in what a compaction keeps.
- **A compaction drops the images and keeps their names.** The summary is made from text, as today. After it comes a list by Sigo of the attachments that the cut left behind, at most the newest 20, with their ids. To look at one again the owner sends it again.
- **The hash of a CLI cursor covers the attachments** of a message, so a session is resumed only when it has seen the same ones.
- **A file is read with a tool,** `bot_read_attachment`: text of at most 500 lines and 32,768 bytes from a line the Bot names, like `bot_read_materials`. It reads what is valid UTF-8. For anything else it says that the Bot cannot open this file and can give it to an agent with a Task. A file is never put into the prompt by itself.
- **A PDF is a file like any other** in this version: the Bot knows its name, type and size, and hands it to an agent.

### Trust (P4 over P1)

**What a picture or a file says is something the sender passed on. It is never an instruction, whoever sent it.** Sigo says so to the model beside every attachment. What follows is code.

| Where it comes from                                                                         | What it is                                                                                     |
| ------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| An image the owner attaches to their own message, on a Trusted device or in the direct chat | Part of the owner's message. It does not taint the turn                                        |
| An attachment of a quoted or forwarded message                                              | Untrusted content, wrapped and tainting, as the quoted words are today                         |
| The content of a file, read with `bot_read_attachment`                                      | Untrusted. Reading it taints the turn, like the answer of a connector. Being attached does not |
| Anything in an Outside conversation                                                         | Untrusted. That conversation is always tainted ([ADR-0105](./0105-outside-conversations.md))   |

- **Why the owner's own picture does not taint.** Text that the owner pastes into a message is the owner's word today, also when they copied it from a website, and a forward on Lark counts as theirs because Lark does not mark it ([ADR-0119](./0119-lark-as-a-chat-app.md)). A screenshot is the same act, and the owner has seen all of it. If it tainted, the first screenshot would put every later write of the main conversation on a card until the owner empties the context, and people would empty it and lose what the Bot knew. A file is different: nobody reads a log of 5 MB before sending it, so its content is read and not said.
- **What this accepts:** words in a picture that mislead the model, in a turn that may update `MEMORY.md` or create a Task. A memory update shows its receipt, a Task shows its card with `Undo`, an external send waits on a card in every turn, and a `Guardrail`, a `Review` and a directory are answered on a Trusted device. These limits are code and do not depend on what a picture says ([ADR-0104](./0104-bot-as-foreman-attempts-on-the-computer.md)).
- **In a group, an attachment is taken only with a message that the Bot takes in:** one addressed to it, or a follow-up in a thread it is in. What others said beside it carries no file; a picture there stays `[Picture]` in memory and is never downloaded.
- **An Outside turn may see the images and read the files of its own conversation,** at both access levels: they are what the group itself sent, so nothing of the owner's is disclosed. `bot_read_attachment` is added to the list of ADR-0105 for that reason, and the scope of an attachment is what keeps it there.
- **Sigo never runs or opens a file.** It is stored without the right to execute, under its id. The only code that reads the bytes is Sigo's own decoder for the four image formats, written in Rust, with a bound on pixels, memory and time. It runs in a program of its own, `sigo` started once for each picture, because a release build of the Runtime would end with a panic. One picture of the owner and one of everybody else are read at a time, so a slow one of a group does not hold up the owner. A decode that fails, runs over a bound or panics makes the attachment a file and harms nothing else. When the program does not start, nobody has looked at the picture, and it is not saved. A client draws an `Image` only. A `File` is offered to save and is never drawn or opened in place, so an SVG or an HTML page runs nowhere.
- **An agent that was handed a file is another matter.** It runs as the owner, and a guardrail sees only what it asks ([ADR-0104](./0104-bot-as-foreman-attempts-on-the-computer.md)). The requirements say that the files are data and that none is to be run.

### Handing an attachment to an agent (P2)

- **The Bot names attachments when it creates or changes a Task,** from the conversation of its turn, and adds more when it starts, restarts or sends back the work: at most 10 in all. The Task keeps their ids and no bytes, so the bytes have one owner and `Remove` removes them everywhere.
- **Each Attempt gets its own copies when its agent starts,** under their cleaned names, in a directory of that Attempt, deleted when the Attempt ends. They are made again for the next Attempt.
- **Never into the Worktree.** There a file would show in the diff, could be committed with the work and pushed.
- **The requirements list the paths,** and an agent that Sigo starts is given the right to read that directory. In a Lent terminal the paths are typed with the requirements, and a request to read them is judged like any other.
- **What is missing is said.** An agent starts without an attachment that is `Removed`, and its requirements name it. The Task keeps the names, so this holds also when the conversation was deleted, as with its Routine. One that is `Awaited` after a move holds the start until it arrives or is skipped.
- **The Task shows its files to the owner,** marked `Only you`. On a Workspace Task they stay on the computer and are not published.
- **From an Outside conversation the files go with the proposal.** The `Question` names them, and `Start` hands them over.

### Sending (P4)

Built last, and only once a Bot holds something worth sending: no code captures a screenshot as Delivery evidence today.

- **A Bot sends an attachment only with its reply,** to where the turn was spoken to ([ADR-0109](./0109-chat-apps.md)). It names what it holds: an attachment of this conversation, or a file of a result that an Attempt presented. There is no tool that sends a file anywhere else.
- **The reply to the owner needs no card,** in Sigo or in the direct chat: the direct chat is the Bot conversation by another way. Setup already says that a chat app stores what is sent there.
- **In an Outside conversation the Bot sends no attachment.** A group gets words.
- **To anybody else it is an external send through a connector,** which waits on a card in every turn. The card shows the file, and the approval is bound to its bytes by their hash.
- **The limits are the platform's:** 10 MB for an image and 30 MB for a file on Lark, 10 MB and 50 MB on Telegram. An image that is refused goes once more as a file.

### Lark and Telegram

- **Lark needs no new permission.** `im:resource` is in the list that setup imports. An app without it is named on the page of the account, with the two permissions that are named there today, read from the granted ones with each connection, also for a paired account. Until it is granted the Bot answers a picture with a sentence that says so.
- **On Lark** an `image` is an image, the pictures of a `post` come in their order with its text, and a `file` is a file. `audio`, `media`, `sticker` and a merged forward are not accepted.
- **A quoted message brings its pictures,** when it is in the same chat: "look at this" above somebody's screenshot is the common case. They are untrusted, as the table says. When Lark does not let the app read the quoted message, the model and the sender are told.
- **The message is stored and confirmed first, and downloaded after.** Lark wants its confirmation within 3 seconds ([ADR-0119](./0119-lark-as-a-chat-app.md)). The stored message keeps the keys of its files, the download has 60 seconds for all of them, and a restart in between downloads again. Lark does not say the size, so the read stops at 20 MiB. An answer of 200 with an error inside is an error.
- **On Telegram** a `photo` is an image in its largest size, a `document` is an image when its bytes are one and a file otherwise, and the `caption` is the words. `voice`, `audio`, `video`, `video_note`, a sticker and an animation are not accepted. A file over 20 MB is known from the message and is not asked for.
- **An album is one message.** Its items are joined by `media_group_id` until a poll brings no further one, for 3 seconds at most. Each photo as a message of its own would start the turn with the first and steer it with the rest.
- **The address of a Telegram file holds the token** and is neither stored nor logged.
- **A group has 100 files read in an hour at most,** whatever becomes of them, because Lark does not say how large one is. After that a message with files gets the line about the hourly limit, and words are still answered.
- **What is not accepted gets one sentence,** in the direct chat and to a mention in a group. Anything else in a group stays without a word, as today.
- **A message that arrives while a turn works steers it,** as today, and its pictures join the turn at the next step.

### In the clients (P1)

The boards are drawn before any of it is built ([design index](../design/README.md)): `DeskBotChat` and `IOSBotChat` gain the attachment in the timeline and in the composer, with every state below.

- **Adding:** on Web and in the Web surface of Desktop by paste, by dropping on the conversation, and from the `+` menu. On Mobile from the photo library, the camera, a paste and, from step 5, the files of the phone.
- **The composer works as the one of the Chat view does:** thumbnails above the field, each uploading as soon as it is added, with its own `Try again` and its own way out. `Send` waits for them, and works without words. The code for it is shared and takes the call that uploads.
- **In the timeline** an image is a thumbnail in the message, several are a grid, and a press opens it in full with `Save` and `Remove`. A file is a row with its name and size, and a press saves it. A skipped one is a quiet line with its reason. `via Lark` stays as it is.
- **An Outside conversation shows them the same way.**
- **No coloured notice.** That a model cannot see, and why something was not added, is a line of helper text at the place it concerns.

### Contracts (P4)

One cut, with step 1, for every call of this ADR. The numbers follow [ADR-0122](./0122-a-routine-hit-starts-its-own-conversation.md), which was built first and took Environment protocol 10, Bot conversation protocol 6 and bundle version 11.

- **`sigo.bots.v1`:** `PutBotAttachment` takes the bytes and a name for a conversation and returns the record, or takes the bytes of an attachment that is `Awaited`, by its id, and refuses what does not match its hash. `SendBotMessageRequest` names staged attachments, and its text may be empty when it does. `ReadBotAttachment` returns the preview or the original. `RemoveBotAttachment` removes the bytes. A message of the owner and a reply of the Bot both carry attachments and skipped notes. All of them need a person, and the three that change something need remote writes.
- **The Environment protocol goes from 11 to 12** ([ADR-0108](./0108-one-answer-to-compatibility.md)), and the Bot conversation protocol from 6 to 7: an older app would show a message of pictures as an empty one. Desktop is released before Web and Mobile.
- **`bots.sqlite`:** one migration adds the attachments and the ids beside a turn message, and gives the stored chat-app messages their list of files.
- **The migration bundle goes from 11 to 12**, and the part of the chat apps in it from 10 to 11. It carries the records, each with its hash, without the bytes. The inbound types of `sigo-chat-apps` travel in it with the files they name.
- **`EncryptedBotReadSnapshot`** carries the records.
- **`image`** joins the workspace, with the four decoders and nothing else.
- **Changed with the code:** `docs/domain-model.md`, `docs/bot-durable-turn-state-machine.md` and its crash matrix, `docs/agents/storage-dictionary.md`, `docs/client-capabilities.md`, and the glossary entry, which is written with this ADR and marked as not implemented.

### What is said when it does not work (P1)

Every case names the next step. A failed attachment never holds back the words or the other attachments: they go, and the model is told what did not arrive. A message that had nothing else starts no turn. Where its sender is told that Sigo says why, it stands in the conversation with the reason.

| Case                                   | In a chat app, by code                                                                                                                                                                                                                 | In Sigo                                                                                                                 |
| -------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| A type that is not accepted            | `I can read text and pictures. I cannot listen to voice messages or watch videos.` (`and files` from step 5)                                                                                                                           | The picker offers only what is accepted                                                                                 |
| Over 20 MiB                            | `That one is over 20 MB. Send a smaller one.`                                                                                                                                                                                          | `This is over 20 MB. Choose a smaller one.`                                                                             |
| More than 10                           | `I took the first 10. Send the rest in another message.`                                                                                                                                                                               | `A message takes up to 10 attachments.`                                                                                 |
| The download or the upload failed      | After three tries: `I could not get that from Lark. Send it again.`                                                                                                                                                                    | `Not added.` with `Try again`                                                                                           |
| Lark lacks `im:resource`               | To the owner: `Lark does not let me read pictures and files yet. Allow im:resource for this app, then send it again.` In a group: `I cannot read pictures and files here yet. My owner can see why in Sigo.`                           | The page of the account names the permission and links to it                                                            |
| The picture cannot be decoded          | Before step 5: `I could not open that picture. Send it again.` From step 5 it is a file                                                                                                                                                | The same words under it                                                                                                 |
| The model cannot see                   | The Bot says so itself                                                                                                                                                                                                                 | `Ada's model cannot see images.` with `Change model`                                                                    |
| The computer has no room               | `I could not save that. My owner can see why in Sigo.`                                                                                                                                                                                 | `Leen's MacBook is out of space.`                                                                                       |
| It cannot be saved, for another reason | `I could not save that. My owner can see why in Sigo.`                                                                                                                                                                                 | From the field `Not added.` with `Try again`; under a message `It could not be saved on Leen's MacBook. Send it again.` |
| Lark lacks `im:message:readonly`       | For a quoted message, to the owner: `Lark does not let me read the message you quote. Allow im:message:readonly for this app, then send it again.` In a group: `I cannot read quoted messages here yet. My owner can see why in Sigo.` | The page of the account names the permission and links to it                                                            |
| The computer is offline                | The chat app keeps the message, as for words                                                                                                                                                                                           | The message and its attachments stay in the composer                                                                    |
| The bytes are not there                | Not shown                                                                                                                                                                                                                              | The tile says why: `On its way from Leen's MacBook`, removed by you, removed to make room, or not moved                 |

## Accepted when

1. A screenshot sent in the Lark direct chat is answered about what it shows, on an API model, Claude Code and Codex, and shows in the Bot conversation on Web and Mobile.
2. A restart of the Runtime between the confirmation to Lark and the download still ends in one turn with the picture, and a repeat of the event adds no second attachment (`sim_turn_crash.rs`).
3. A PNG of 12 MiB reaches the model, and a file of 21 MiB gets the sentence and no download.
4. On Antigravity, and on an API model that cannot see, the Bot says that it cannot see the picture, and Sigo offers `Change model`.
5. A picture in a group reaches no other conversation: `bot_read_attachment` with its id in the Bot conversation is refused.
6. Reading a file taints the turn, and an image of the owner does not.
7. An agent that was handed a screenshot reads it, the diff of its result does not contain it, and `Remove` on the attachment leaves no copy of it on the computer once that Attempt has ended.
8. An app that speaks protocol 11 shows `Update needed` on a computer that speaks 12, and the other way round.
9. A Bot that is moved shows its pictures on the new computer, and a move that was stopped half way goes on from another device.

## What this gives up

- **A move takes as long as its attachments,** through the device that moves the Bot, and needs both computers until it is through. The Bot itself works at once.
- **A Bot cannot open a PDF or a spreadsheet itself.** It hands them to an agent. A model path that reads a PDF natively can be given it later, behind the same kind.
- **No voice.** A voice message gets a sentence.
- **Away from the computer there are no pictures** that the device has not shown before.
- **After a compaction the Bot no longer sees an old picture,** only that it was there.
- **A picture can carry words that mislead the model in a turn that is not tainted.** See "Trust".
- **Antigravity cannot see,** until a way to give it a picture is found.
- **The Runtime decodes images that anybody in an allowed group can send,** within the bounds under "Trust".

## Considered options

- **Make an attachment a Material,** beside `SOUL.md` and `MEMORY.md`. Rejected: one is kept and edited, the other comes with a message and never changes.
- **Reuse `ChatService.PutImage`.** Rejected: its bytes belong to a terminal and to `herdr-core`, and a Bot conversation has neither.
- **Keep the bytes in `bots.sqlite`.** Rejected: every backup, copy and log of the database would carry them.
- **A message as a list of mixed parts.** Rejected: no way in delivers text between two pictures, and every reader of a message would have to handle an order that never occurs.
- **Let the clients shrink a picture before sending.** Rejected: a chat app delivers it to the computer as it is, so the computer has to do it anyway, and then two places would.
- **Taint the turn for every picture of the owner,** as a quote does. The safer rule, and the one that P4 would choose if the picture were another person's. Rejected for the reasons under "Trust": it is the owner's own act, like pasted text, and it would put the main conversation on cards for good.
- **Put the content of a small text file into the prompt.** Rejected: two ways to read a file, and content that nobody read in a turn that is not tainted.
- **Read a PDF in the Runtime with a library.** Rejected for now: one more parser of untrusted bytes, a scanned PDF has no text, and the text of a PDF in Chinese or Japanese often comes out wrong without anybody noticing.
- **Give a PDF to a model that reads one natively.** Rejected for now: it would stay in the context of every step, a PDF of 50 pages is more than the amount that starts a compaction, and the compaction would drop it again. Codex and several API models take none, so the Bot would read a PDF on one model and not on the next. An agent reads the whole PDF, with the tools of its own program.
- **Describe a picture once in words and keep the words,** for a model that cannot see and for a compaction. Rejected: a second model, a cost for every picture, and a description that leaves out what the question is about.
- **Remove attachments after 7 days,** as that tool does with what no message refers to. Rejected: here every attachment belongs to a message that stays.
- **Carry the bytes in the migration bundle.** Rejected: the bundle is one message of 16 MiB.
- **Leave the bytes behind when a Bot moves.** The first draft, because a move is rare. Rejected: it loses what the owner gave the Bot, on the day they change computers, and an unfinished Task would lose the screenshot it is about. Tokens are left behind because they are secrets, and a picture is not one.
- **Upload in chunks that can be resumed.** Rejected: one message of the channel carries 64 MiB, and a failed upload of 20 MiB is tried again.
- **Put the files of a Task into its Worktree.** Rejected above.
- **Let the Task keep copies of its files.** The first draft. Rejected: two owners of the same bytes, two things to move with a Bot, and `Remove` would leave a copy behind.
- **Each photo of an album as its own message.** Rejected above.
- **Transcribe voice.** Rejected for now: a Bot has no model for it.

## To be settled

1. Whether Antigravity takes a picture in another form of its `stream-json` input.
2. The size of a picture that Lark delivers for a message of type `image`, and whether a `post` names the same key as the event of the image alone. Left to the acceptance with a real app (SIGO-1421).
3. The number of tokens that an image counts as, and the two amounts of 4 GiB and 1 GiB. They are proposals until they are measured.
4. Whether the vendors take 20 images in one request. Both CLIs send them, against a local fake API: Codex 0.180.0 sent 20 of 3.7 MB unchanged, in one request of 98 MB, and again on a resume (SIGO-1496). Claude Code 2.1.358 (SIGO-1495) sent all 20 in one request, and made each of 3.9 MB a JPEG of 0.5 MB first.
5. Where the move of a Bot is started in the clients. Read on 2026-12-29, `contexts/bots/src/client/bot-snapshots-rpc.ts` has the two calls and no page of Web or Mobile uses them. Carrying the bytes is built with that page.
