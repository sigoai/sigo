---
id: 0237
title: "Images and files stand with their message, and what went wrong is said in their place"
group: Bots (decided 2026-12-29)
date: 2026-12-29
---

# 0237 Images and files stand with their message, and what went wrong is said in their place

> 2026-12-29, SIGO-1487. Decided by the agent on delegation; the owner has not reviewed it yet. [ADR-0124](../../adr/0124-a-bot-conversation-takes-images-and-files.md) says what an attachment is and the words when something fails; this decision says how it looks. Boards: [`BotAttachments`](../BotAttachments.dc.html), mounted by [`DeskBotChat`](../DeskBotChat.dc.html), [`IOSBotChat`](../IOSBotChat.dc.html) and [`OutsideConversation`](../OutsideConversation.dc.html).

## Background

- **A Bot conversation has only words.** The message field of an agent already shows pictures above the text (`image` and `imageWaiting` of [`ChatComposer`](../ChatComposer.dc.html), `image` and `attach` of [`IOSChat`](../IOSChat.dc.html)), but nothing says how a failed one looks, and there is no picture that can be opened from the text.
- **There are many ways for a picture not to be there**: it did not upload, it was skipped in a chat app, it is still on another computer, it was removed, the computer is offline. If each had its own notice, a conversation would be full of notices.

## Decision

### In the text

- **Pictures, then files, then the words**, at the side of whoever wrote. The words keep their bubble, and a message without words has none. Under it, each as one quiet line: `via Lark`, what was not added, and what the model cannot do.
- **One picture keeps its shape**, at most 320 wide on the desk and 272 on the phone. Several are squares, three in a row (132, phone 94), cut from the top because a screenshot begins there. The place is known from the record before the picture is, so nothing moves.
- **A file is a row**: its name, its size and the sign for saving. A press saves it, on the iPhone with the sheet of the system, and on Android into a folder that the person chooses, because the sheet there offers only other apps (amended 2026-12-30, SIGO-1475). It is never opened in Sigo.
- **A file has a cross that removes it** (amended 2026-12-30, SIGO-1475), as each one has above the message field, and it asks the same question as `Remove…` of a picture: `Remove this file?` On the desk it is there under the pointer and with the focus. A file has no view of its own to put it in, and a log with a password in it has to go as a picture does. The rows on a Task have none: a file is removed where it was sent.
- **A picture whose bytes are not there keeps its place**, with its name and why: `On its way from MacBook Pro`, `Removed by you`, `Removed to make room`, `Not moved`, and while the computer is offline `Shows when Mac mini is online`. What this device has shown before still shows. In the row of a file the reason stands in the place of the size.
- **What did not arrive is a line, not a tile**, because nothing is kept of it: `<name> was not added.` and the reason. `It is over 20 MB.`, `Iris does not take videos.`, `Lark did not send it.`, `It could not be saved on Mac mini. Send it again.`, `Mac mini is out of space.`, and for those after the tenth, once: `3 more were not added. A message takes up to 10 attachments.`
- **`Iris’s model cannot see images.` stands under the message, with `Change model`.** Only the last message of the owner with a picture has it, because it is about the model of now, and it goes when the model changes. Also above the message field, before anything is sent.
- **An Outside conversation has the same parts**, at the left under the name, above the words.

### A picture in full

- **On the desk it opens over the window, dimmed behind it** (rule M19), with one title row: its name, size, the place in its message, `Save`, `Remove…` and close. The arrow keys go to the others of the same message. It is fitted and never made larger than it is.
- **On the phone it is the whole screen**, with `Save` and `Remove…` in reach of the thumb. A swipe goes to the others.
- **`Remove…` asks once** (rule D10), because the bytes are gone for good. The message stays, with the tile `Removed by you`.
- **When a copy may be left, that is said under the tile** (amended 2026-12-30, SIGO-1475), as one gray line of helper text: `Claude Code may keep a copy in its history.`, or `Claude Code and Codex may keep a copy in their history.` It stands on the device that removed it, for as long as the conversation is open.

### Above the message field

- **Each one uploads at once and has its own cross.** While it does, it is faint with a turning ring. `Send` can be pressed meanwhile, and then waits: `Uploading 1 image. It is sent when that is done.` It works without words.
- **One in trouble gets wider and says why in its own place**: `Not added.` with `Try again`, `This is over 20 MB. Choose a smaller one.`, `MacBook Pro is out of space.` with `Try again`. So it is plain which one is meant, and the others go on. It never holds back `Send` when there is something else to send.
- **What is true of all of them is one line under them**: `A message takes up to 10 attachments.`
- **Ten fit in one row on the desk.** On the phone the row moves sideways, and comes to rest on the one in trouble.
- **While the computer is offline they stay in the field with the words**, and `Send` waits.

### Adding

- **Desktop and Web**: paste, drop, and `+` with `Add image…` and `Add file…`. The whole conversation takes what is dropped, not only the field, and says so while something is held over it. `Add file…` has no `@`, because `@` names a Bot or a Task here ([0225](./0225-a-calm-bot-chat-and-two-pages.md)).
- **Phone**: `+` with `Photo library`, `Take a photo` and `Paste picture`, as in the chat of an agent, and `Choose a file`.
- **Files came later than pictures** (step 5 of the ADR, SIGO-1508). What a file is, the computer says once it has read the bytes: something that is only called a picture becomes a file in the field too.

### On a Task (amended 2026-12-30, SIGO-1509)

- **The page of a Task lists what its agents are handed**, under `Done when`: a file and a picture are the same row here, in the order the agent has them, and a press saves one. The picture in full is in the conversation it came with.
- **`Only you` stands beside `Files`.** The bytes and the names stay on the computer, also when others can see the Task.
- **Where the bytes are not there, the row says why** in the place of the size, in the words above.
- **A Task that has not started because one is on its way says so** in place of `Starts next`: `Waits for receipts.csv`, or `Waits for 2 files`. The row says from where.
- **A proposed Task names its files** under `It is done when`, as `Files for the agent`: the whole name, because it is decided on it, and the size. They are words and not rows to press; `Asked by Mei in #eng` leads to the conversation that shows them. A settled proposal shows them again when it is opened.
- **Boards:** [`DeskBotMaterials`](../DeskBotMaterials.dc.html) and [`IOSBotChat`](../IOSBotChat.dc.html) `taskFiles`, `taskFilesAwaited`, `taskFilesGone`; [`BotDecisionCard`](../BotDecisionCard.dc.html) `proposal` with `files`. `DeskTaskDetail` is the page of a Workspace Task, which no Bot can give files today, so nothing is drawn there.

## Rationale

P1 decides: someone who sees a picture missing wants to know whether to wait, to send it again or to give up, and the answer is where the picture would be. P3 decides for one component: the text, an Outside conversation and the field have the same tiles, so there is one thing to build and to learn.

## Rejected alternatives

- **The picture inside the bubble.** A screenshot in a colored frame gets smaller and loses its edge; the chat of an agent has it above the words too.
- **A line under the field for each failure.** With several pictures it would have to name them, and a pasted one has no name a person knows.
- **`Remove` at once, with `Undo`.** Somebody removes a picture because it should not be there, such as one with a password. It has to be gone when Sigo says so.
- **A colored notice for a model that cannot see.** Nothing is broken: the message was sent and is answered.
- **Two in a row for four pictures.** One more rule for a difference nobody misses.
