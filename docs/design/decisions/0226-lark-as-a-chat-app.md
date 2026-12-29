---
id: 0226
title: "Lark as a chat app: four steps in one dialog that never locks, and cards that say little"
group: Bots (decided 2026-12-28)
date: 2026-12-28
---

# 0226 Lark as a chat app: four steps in one dialog that never locks, and cards that say little

> Under [ADR-0119](../../adr/0119-lark-as-a-chat-app.md). Extends [0220](./0220-chat-apps.md), whose states, group access and removal stay. Boards: [Desktop](../DeskBotChatApps.dc.html), [Web](../WebBotChatApps.dc.html), [phone](../IOSBotChatApps.dc.html) (views that begin with `lark`), and [what a Bot sends in Lark](../BotLarkCards.dc.html). The choice, the first three steps and the rows of the account are built for Web and Desktop (SIGO-1413), and so are the pairing and what the direct chat holds (SIGO-1414), with the working card and its group form (SIGO-1416), its decisions and Questions (SIGO-1417), and groups with the missing permissions (SIGO-1420). The phone has the choice, the four steps and the rows of the account as well (SIGO-1419). When each state of the account is reached is in ADR-0119 (SIGO-1418).

## Background

Telegram needs one token. Lark needs an app made in its console, two values, settings on three pages, a published version and sometimes an administrator. The work happens in another window, takes long and is often interrupted. Sigo can check only a part of it.

## Decision

### Choosing

- **`Add chat app` shows Telegram and Lark as two rows**, each with what it asks of the owner. A press goes on; there is no button to confirm it. The row of Lark says before the start that an administrator may have to approve, and that Feishu is not supported yet.
- **The mark of Lark is the file of its Developer Console**, its three shapes in one color as decision 0134 has it for every mark.
- **With one account the page offers the other by name**, `Add Lark` or `Add Telegram`. With both it offers nothing.

### Setup

- **One dialog with four steps that are always in sight**: `Create the app`, `Connect`, `Finish in Lark`, `Pair`. A finished step is one line, a later one is its name.
- **The first two steps are open together.** The owner goes to the console once, copies the permissions there and comes back with both values. The fields have only what helps to fill them. What the owner accepts stands under the steps, before the first press of `Connect`: one app for one Bot, what Lark keeps, and who can speak as the owner. That Lark sends all messages of a group stands at the permissions that cause it.
- **`Finish in Lark` is a list with three marks.** A green tick is what Sigo has read. An empty ring is what it can read and has not found. A dashed ring is what it cannot read, and the words say so, with what shows it instead or what fails without it. Each row opens its page, and names to search for are copied with a press.
- **`Import the permissions` is the first row**, because it is the one thing Sigo can always read, once a version is published. With the imported permissions alone Sigo can read neither the version nor its events, so this is the usual view (`larkPermissions`): one row can be ticked, the others have a dashed ring, and one sentence says that this is fine. The other ticks appear where an organization lets the app read its own versions.
- **`Continue` is never locked.** Reading the app needs a permission that counts only after publishing and may be refused, so a check that fails must not hold the owner. The ticks help; the code is the proof. When Sigo cannot read the app at all, one sentence says that this is fine.
- **A step that was passed and not wholly checked has a dashed ring around its tick**, `not all checked` and `Show`, which goes back to it. That is where to look when the code gets no answer.
- **A missing event is named alone**, with one line: publish a new version.
- **Pairing shows the code, `Open in Lark` and a QR code.** `Open in Lark` copies the code as well. The QR code only opens the chat, on the phone that scans it. A new code replaces an old one in place, so there is no expired state. When the code arrives the dialog closes by itself.
- **`Cancel` until the app is connected, `Finish later` from then on**, because nothing is lost any more. While a version waits for an administrator `Finish later` is the filled button and `Continue` the plain one.
- **On the phone it is the same sheet**, with the buttons fixed at the bottom from the third step on. In the first two, `Connect` comes after what the owner accepts, so that nobody presses it without passing those words, and an error is beside the button. One sentence says that the console is easier on a computer. The sheet opens to its full height for the setup, and a code stays the same over a short loss of connection, because the owner may be pasting it in Lark just then.

### States of the account

| State                | View                     | Next step                                                                           |
| -------------------- | ------------------------ | ----------------------------------------------------------------------------------- |
| Connected            | lark, larkPaired         | Send a message in Lark. To use it in a group, add it there                          |
| Not finished         | larkUnfinished           | Names the next step. `Continue setup`                                               |
| Waiting for approval | larkWaiting              | An administrator approves the version. `Show in Lark`                               |
| Not paired yet       | larkUnpaired             | `Show code`                                                                         |
| Connecting           | larkConnecting, larkSlow | Sigo retries. Later: check the computer's connection                                |
| App Secret needed    | larkNeeded               | `Enter App Secret`. The pairing and groups are kept                                 |
| App Secret rejected  | larkRejected             | `Enter App Secret`                                                                  |
| Turned off in Lark   | larkDisabled             | `Show in Lark`. An administrator turns it on again. The pairing and groups are kept |
| Computer offline     | larkOffline              | Wake the computer. Said once when both apps are there                               |

- **An App Secret that Lark refuses is asked for by the name of its app**: `Lark refused it. Copy the App Secret of Iris for Payments, not of another app.` Lark does not say whether it is old or of another app.
- **Another app than the connected one is refused**: `Iris is connected to another app already. Remove Lark first to use this one.`
- **Each account is a block**: its row, its groups, and `Remove Lark...` at its end. A line stands between two blocks. This replaces the single `Remove...` of 0220.
- **A missing group permission is no error.** The account is `Connected`. Above its groups stand what is different, every message needs a mention, and `Allow in Lark`, which opens the page with that permission looked up. Without `im:message:readonly` the account says in the same way that Iris may answer late what was written during an interruption, and without `im:resource` that Iris does not get the pictures you send.
- **Group access** is the same as in 0220.

### In Lark

The board sketches Lark's own chat in gray. Lark draws the frame, the buttons and the colors, and the board does not settle them. It settles what each message holds and names its card JSON 2.0 elements.

- **A reaction at once** (`OnIt`), then nothing for 3 seconds.
- **The working card is one line and `Stop`.** In the direct chat the line is the current step, in a group it is `Working`.
- **It shrinks to one line**: `Done in 42 seconds`, `Stopped by zio-314` or `Not finished`. When Lark does not tell the name it is `Stopped by you`, in a group `Stopped by my owner` or `Stopped by the person who asked`, and `Stopped in Sigo` when it was stopped there. The answer, or why there is none, is a new message. After `Stop` none follows.
- **A failure says what to do.** In a group it says only `I could not finish this. My owner can see why in Sigo.`
- **A decision has a title, one line and `Open in Sigo`,** and says that it can be answered only there. A `Question` has a button for each choice and `Or reply to this message with your answer.` Once answered the buttons are gone, wherever it was answered, and the last line is `You answered: The last 30 days`. A card that cannot be changed in full says `This question is no longer open.` in the place of the answer. The title names the Bot: `Iris has a question`, `Iris needs your approval` (also for a proposed Task), `Iris needs your review`, or `Iris needs you` when something failed. Without choices the last line is `Reply to this message with your answer.`, which Telegram's notice of such a Question says too: words that quote nothing are for the Bot and settle no Question. A Question that ended without an answer says `This question is no longer open.`
- **Lines written by code are plain text**, without a card: `Paired. You can talk to me here.` as the answer to the code, `This Bot is private.`, the group that is not allowed, `I can read text, pictures and files. I cannot listen to voice messages or watch videos.`, and `Lark did not take this message. Read it in Sigo.` in the place of words that Lark refuses. In a group that is `Lark did not take this message. My owner can read it in Sigo.`
- **No header color, no logo and no footer.** The app has its name and picture from Lark already.

## Rationale

P1: the owner sees how long the way is, can leave it at any point, and nothing Sigo fails to read stops them. P4: what is accepted is said before the credentials are sent, and a tick is never shown for something that was not read.

## Rejected alternatives

- **One screen for each step.** The two values are fetched on the same visit to the console, and screens hide how much is left.
- **Lock `Continue` until all is ticked.** It traps an owner whose organization refuses the permission.
- **Let the owner tick what Sigo cannot read.** It looks like a check and proves nothing.
- **A choice between Lark and Feishu now.** Only one of them works. It comes into the first step with Feishu.
- **A colored card header for each state.** It makes every answer look like an alert.

## Not covered

- The addresses of the pages of one app are documented nowhere and have not been tried with a real app: `/auth`, `/event`, `/version` and `/baseinfo` under `/app/<App ID>`. Only the console's first page is documented.
- A version that an administrator refused has words in the product, and no view on the boards.

## Corresponding check rules

None of its own. `sample-data` covers the names.
