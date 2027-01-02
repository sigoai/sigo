---
id: 0277
title: "Every message to a Bot has an outcome: nothing is said while all goes well, and one line under the message says what it waits for"
group: Bots (decided 2027-01-01)
date: 2027-01-01
---

# 0277 Every message to a Bot has an outcome: nothing is said while all goes well, and one line under the message says what it waits for

> 2027-01-01, for step 1 of [ADR-0133](../../adr/0133-a-bot-is-a-personal-agent-with-hands.md). The owner delegated these choices on 2027-01-01 and has not seen the pictures. All of it is built on Web, Desktop, iOS and Android (SIGO-1569), but for what `Not covered` names. Boards: [`BotMessage`](../BotMessage.dc.html), [`BotReply`](../BotReply.dc.html), [`DeskBotChat`](../DeskBotChat.dc.html) (Web and Desktop), [`IOSBotChat`](../IOSBotChat.dc.html) (iOS and Android). Amends [0225](./0225-a-calm-bot-chat-and-two-pages.md) (what stands in the card at the bottom), [0238](./0238-a-bot-has-more-conversations-with-its-owner.md) (the words of a message that waits), [0249](./0249-chat-on-the-phone-has-room-and-a-bot-talks-in-bubbles.md) (when `Seen` stands) and [0255](./0255-a-bot-says-who-it-is.md) (what is said about Memory).

## Background

- **A message disappeared when it was sent** and came back once the computer had it. At a usage limit, signed out or offline it was not taken at all.
- **The same fact stood in two places.** A limit was a card with a black button, although it ends by itself, and the message above it said nothing.
- **Nothing showed what Iris was doing** except `Thinking` or the internal name of a tool, and a written answer could be thrown away.

## Decision

### A message

- **It stands in the text the moment it is sent, and nothing is said about it.** There is no `Sending`, `Sent` or `Delivered`. Most messages never have a line.
- **A filled bubble is with the Bot. An outlined one is not yet**, so it can still be changed or canceled. The line under it says the same in words, so nothing rests on the look alone.
- **Three seconds without an answer from the computer, and the message waits.** It is outlined and says where it is kept. So a slow computer needs no state of its own, and the same message is sent again with the same number.
- **One line under it says what it waits for**, then the way around the wait when there is one, then `Edit` and `Cancel`. The words are in the [rules](../rules/words-and-marks.md#messages-to-a-bot).
- **Several that wait have one line, under the newest.** The others have `Edit` and `Cancel` beside them under the pointer or with the focus; on the phone a tap on any of them opens `Edit`, `Copy` and `Cancel message`.
- **`Edit` puts the words in the message field**, under `Editing your message` with a cross. The message does not go while it is edited, also when the wait ends. Send puts the new words in its old place.
- **`Cancel` acts at once and leaves `Canceled` with `Undo`** until the next message is sent or the conversation is left. Nobody is asked first, because nothing is lost.
- **`Seen` means one thing: Iris has taken this into the work it is at.** It stands only under a message that was sent while Iris works, when the program of the model has confirmed it, and goes with the next word. Under the first message of a turn the line about now says the same already. When the outcome is not known, nothing is said and nothing is sent twice.
- **What was read never moves.** A message that joins stays below the text that stood before it, also once it is `Seen` and when the conversation is opened again. What Iris writes after it stands below it, so one turn can leave its answer in parts, with the messages between them.
- **A message sent while an answer is being written says `Iris answers this next`.** The answer goes on and stays whole.

### What is a line and what is a card

- **What ends by itself is a line, what needs the person is the card at the bottom.** A limit, a computer that is offline, no connection and a turn in another conversation are lines. Signing in, a missing model, a pause, used up time of the Cloud computer and a full conversation keep their card; the message above it says in a few words that it waits for that.
- **A fact is said once.** While nothing waits, a limit or an offline computer is one quiet line above the message field, `What you send waits`. Once a message waits, the line stands under that message and is gone from there.
- **The message field always takes words.** Only pictures and files need the computer, and the line says so.
- **A failure is a line too**: `Not sent.` or `No answer.` in `danger`, the reason in gray, and `Try again`. `No answer.` counts as `Needs you` in the lists, because it does not go on by itself; what was not sent is known only to the device that wrote it, and no list shows it. A turn that a restart cut off keeps its card, because part of the work may be done and trying again is a decision.

### After six hours

- **The question is asked when the message could go on, not when the six hours are over.** Before that there is nothing to decide.
- **It is the card at the bottom**: `Do you still need this answered?`, how long it waited and for what, `Cancel message` and `Answer it`. Words in the field take the place of the old message. Several are one question: `Do you still need these 3 answered?`, `Cancel all`, `Answer them`.
- **Nothing is answered without a press**, and nothing is deleted without one.

### An answer

- **What Iris does now is one line of plain words** that changes in place, with the light of [0199](./0199-one-card-at-the-bottom-of-a-chat.md). It never names a tool. The time stands beside it from the fifth second. When a step is over, the line says the next one or `Thinking`; no list of steps is left behind. While the model cannot be reached the line says so and that it is tried again, not `Thinking`. After about three minutes the turn ends with `Try again` (SIGO-1589).
- **Text stands as it arrives.** The newest words come out of the gray; no cursor blinks. With reduced motion they stand in full color at once. Stop is in the message field all the time.
- **A stopped answer keeps its words** and has `Stopped` under it. The next message goes on from there.
- **A withdrawn answer stays where it was, struck through**, and the line under it says why it does not count, with `Try again`. On the phone it loses its ground. It is never swapped or folded, because the person has read it.

### Memory

- **`Remembered:`, `Corrected:` and `Forgot:`** each with the words themselves and `Undo`. A correction shows the old words struck through before the new ones. They come from what changed in the file, not from what the Bot says it did.
- **After `Undo` the line says `Undone:`** and has no button. `Undo` goes when the line in Memory was changed again.
- **More than three changes in one turn are one line**, `Remembered 5 things` with `Show`, which opens Memory.

### When the older messages cannot be summed up

- **After the second failure one line says it and what it means**: `Iris could not sum up the older messages. Nothing is lost, but its answers are slower until it can.` with `Try again`. It goes when a later try works. While the summary is made in the background, nothing is said.
- **When there is no room for the next message**, that message waits and the card says so, with `Try again` and `Start fresh…`. Nothing is dropped in silence.

### Kept on the device (SIGO-1583, 2027-01-02)

- **A kept message goes only while Sigo is open, and the line says so**: `Kept on this iPhone and sent while Sigo is open.` It has to wait for another computer to come back, and no system wakes an app or a page for that. iOS chooses [when a background task runs](https://developer.apple.com/documentation/backgroundtasks/bgtaskrequest/earliestbegindate) and may not run it; Android runs [repeated work](https://developer.android.com/develop/background-work/background-tasks/persistent/getting-started/define-work) at most every 15 minutes and later to save power; [Background Sync](https://developer.mozilla.org/en-US/docs/Web/API/Background_Synchronization_API) is missing in some widely used browsers and waits for the network of the device, not for a computer. Desktop shows a Bot in a Web page, and that page also sends behind the terminals. It is opened there at the start when messages are kept.
- **Every client sends from every page**, to each computer that is online and that something waits for. They do not wake a Cloud computer that sleeps.
- **A message whose try got no answer has no `Edit` and no `Cancel`** until its conversation was read, because it may have arrived. It goes again only when it is not there, under the same number.
- **The age counts from when its owner last wrote, changed or confirmed it.** A clock that jumped back by more than five minutes says nothing about the age, so that asks too.
- **Words go back to the field of Main** when another device deleted the conversation that they waited for, and a line above the field says so. Who deletes the conversation here takes them back with it.
- **Words go with a Bot that moved.** They are forgotten once every other computer said that it does not have the Bot.

## Rationale

P1 decides most of it: what goes well needs no words, and what does not says what happens next, in the place where the eye already is. P2: whether a message is with the Bot is one fact with one look, and every other word is the reason. P3: no new card, no icon and no toast; the line, the card, the note above the field and `Undo` all existed. P4: an old message is not acted on without a press, and a withdrawn answer cannot be mistaken for a good one.

## Rejected alternatives

- **Ticks or `Delivered` under every message.** They ask to be read each time and say nothing on most days.
- **A list of waiting messages above the field.** They would leave the place where they were said, and the order with the answers would be lost.
- **Keeping the card for a limit.** A black button makes a wait look like an alarm.
- **Only an icon for a message that waits.** A clock does not say for what, or that the message is kept on this phone.
- **Folding a withdrawn answer.** It looks as if something was hidden.
- **A question at six hours sharp**, also while the computer is still away. The answer would change nothing.
- **A notice at the edge of the window for what was remembered.** It is gone before it is read.

## Not covered

- **Signing out while messages are kept on the device** deletes them. The question before signing out then has one more sentence: `2 messages that wait on this iPhone are deleted.` It is not drawn. A browser asks only then, and a phone asks the same before it switches to another account. Desktop asks in its menu and in Settings, only then too, and also before a page was open.
- **Pictures and files offline** are not kept; the message field keeps them until the computer is back (`awayPictures`).
- **The notification of a long answer** has the form of every notification (rule T21) and no board of its own.
- **The time beside the line about now** is counted from a time of the computer with the clock of this device. It is wrong by as much as the two differ.
- **A wait for one conversation** (`BotMessage` `turn`, `turnWaits` in the chats) does not happen. It was drawn for a CLI that answers in one conversation at a time, and each of them may answer in several ([SIGO-1577](../../adr/0032-stateful-subscription-cli-provider-adapter-and-quota-coalescing.md#several-sessions-of-one-account-at-once-sigo-1577)). A message waits for its turn only while three other conversations are answered (`turns`, `sideWaits`), and the line replaces the one of 0238.
