---
id: 0225
title: "A Bot chats like any agent, and shows its Tasks and the other Bots: one plain sentence for each, one card at the bottom, and Tasks and Settings beside it"
group: Bots (decided 2026-12-28)
date: 2026-12-28
---

# 0225 A Bot chats like any agent, and shows its Tasks and the other Bots: one plain sentence for each, one card at the bottom, and Tasks and Settings beside it

> Amended by [0277](./0277-every-message-to-a-bot-has-an-outcome.md) (2027-01-01): what ends by itself, such as a limit or an offline computer, and a failed answer are a line under the message, not the card at the bottom.

> Amended by [0238](./0238-a-bot-has-more-conversations-with-its-owner.md) (2026-12-29): the title row has three words, `Conversations`, `Tasks` and `Settings`, and on the phone the bar of the Main conversation has a second button, for the conversations.

> 2026-12-28, asked for by the owner: "light, little to decide and little to press". The look was approved on 2026-12-26 for the Bot of that time; this decision draws it again for the Bot of [ADR-0104](../../adr/0104-bot-as-foreman-attempts-on-the-computer.md) and [ADR-0110](../../adr/0110-connectors.md). The look, the places and some words change. What a Bot has and no other chat (below) was added the same day, when the owner saw that the first draw had made a Bot too much like a plain session. The third draw, also the same day, answers "not intuitive enough, less to do and less to understand, and more refined": what is below is that one. The owner said yes to it the same day, and it is in the code of Web, Desktop (which shows the same pages) and the phone, without the parts that have nothing behind them yet ("Not covered"). Boards: [`DeskBotChat`](../DeskBotChat.dc.html), [`DeskBotMaterials`](../DeskBotMaterials.dc.html), [`DeskBotNew`](../DeskBotNew.dc.html), [`IOSBotChat`](../IOSBotChat.dc.html), [`BotBlocks`](../BotBlocks.dc.html), [`BotDecisionCard`](../BotDecisionCard.dc.html), [`ReviewCard`](../ReviewCard.dc.html), [`BotLendCard`](../BotLendCard.dc.html), [`ModelNeededCard`](../ModelNeededCard.dc.html).

> Amended by [0233](./0233-a-routine-has-a-page-and-each-time-a-conversation.md) (2026-12-29): a Routine no longer begins a turn in this conversation. It leaves one line here, which opens a conversation of its own, not the Routine. On the phone, Settings has a row `Routines`.

> Amended by [0255](./0255-a-bot-says-who-it-is.md) (2026-12-29): `Tasks`, `About` and `Settings` are tabs in the panel, which the name of the Bot opens. `About` holds Rules, Memory, Skills and Routines. `Knowledge` is gone, and Outside conversations are in `Chat apps`.

## Background

- **A Bot is the only chat with a card in the text for everything.** A question, an approval, a failure, a sign-in and a result look alike and scroll away, while the chat with an agent has one card at the bottom ([0199](./0199-one-card-at-the-bottom-of-a-chat.md)).
- **A Bot asks more than before**: its own questions, those of its agents, failures of a Task, connectors, terminals to look after, Tasks that others propose. Each came with its own buttons, headings and labels.
- **A Bot does more than an agent in a Space.** It gives work to other agents, its work has Tasks with pages of their own, and it can begin a turn nobody typed. Said only in sentences, none of that can be opened or followed.
- **Settings are a form.** Three tabs, sections with headings, levels to read, for things most people never change.

## Decision

### Three rules for every word and part

- **One thing is asked at a time, in one plain sentence** that can be answered without knowing how agents work. `Add Playwright to the project?`, not `Do you want to proceed?`.
- **Whoever works for the owner looks the same everywhere**: a mark, a name, one sentence about now, and the sign the sidebar uses (red dot, working mark, empty ring, tick). In the conversation, in Tasks and on the phone. The same state has the same words: `Needs your answer`, `Claude Code is …`, `Starts next`.
- **What can be seen is not told.** A result begins with its pictures, another Bot shows its recording, a service is its mark. Times, revisions, numbers of Tasks, and how many files were read are not in the conversation. What is kept of them is on the page of the Task.

### The chat

- **What is asked, or what stops the Bot, stands in the card at the bottom**, above the message field and a hairline: what the Bot or one of its agents asks, else what keeps the Bot from working or the model it needs. How its Tasks stand is not said there a second time. The one that waits longest comes first, and what the Bot only offers, such as its services, after everything that holds up work.
- **Only a result is a card with buttons in the text**, because it is something to look at: a Review, what is left in the Worktree after `Accept`, and the Task drafted for a lent terminal. A settled card stays as one line: a tick, the name, and `Accepted`.
- **What is written in the field belongs to what is asked.** On a question it is the answer, on a guardrail it declines and says what to do instead, on a failure it is what to try next, and after `Request changes…` it is the changes. The field says which. So the card has no button for words.
- **A permission of an agent and a guardrail are the same card**: a question, one sentence with why it is asked and what is known, the command word for word, `Approve` and `Decline`. The Bot writes the question and the sentence; the command is never the Bot's words, so what is approved can always be read. `Always approve pnpm add` is plain text, because it reaches further than this one time.
- **A failure says what is in the way**, not that something failed, and what the Bot can do about it is there to press as rows. The words of the program are on the page of the Task. `Cancel Task…` is plain text.
- **Options are rows**, with the number before the words. A terminal to lend is a row too, without a number key: lending gives an agent to the Bot. That question stands in the bottom card after everything that needs an answer, and `None of these` puts it away.
- **One filled button at most, at the right end on the desk.** `Open terminal` is on the page of the Task, and in the card only when the answer has to be given there.
- **A Review** begins with the pictures. Then the name of the Task with `2 of 3 checked`, and one line for each item. What is not met or not checked comes first, says so in words, and has `Try it`; what is met is a tick, and what proves it is one press away. `6 files changed` opens the whole diff. What the agent claims is said by the Bot in the text above, not in the card.
- **Away from the conversation the cards keep their frame**: on the phone's Home and over the page from `Needs you`, there is no message field and no sentence of the Bot, so the buttons for words and what the agent says stay.

### What only a Bot's conversation has

It is the chat with any agent, with the same text, field and card at the bottom. These come on top, and all of them stand in the text where they happened (`BotBlocks`):

- **One card for the work it gave out**, with a row for each Task. The rows change in place, so the card is still right an hour later. A row opens the Task. While the card is out of sight, one line in the card at the bottom stands in for it: `2 agents working`.
- **The page of a Task, beside the conversation** (a sheet on the phone): what it is, when it is done, and one line of time from now back to the start, with the mark of every agent, Bot and person that had a part. Now is on top with the way to the terminal. A Task of a Workspace has a last row that opens its page there; that page has `Open chat`, so the way goes both ways.
- **Another Bot speaks under its own mark and name**, in a row like that of an agent, with its own words and what it recorded. Never in a bubble, because a bubble is what the owner wrote, and never retold by the Bot that asked. The name opens its conversation, where the same request stands with the mark of the Bot that asked.
- **`@` names a Bot or a Task** in the message field.
- **What began a turn stands on the line of the time** when nobody typed: a Routine, by its name. A press opens it.
- **A Bot that has just been made asks one thing**: `What should Iris do?`, with three answers to press. A press writes the words in the field.
- **No line of what the Bot read or ran.** It runs no command and writes no file itself; its agents do, and their rows say what they are at.

How Bots work together, as far as the boards need it:

- **Only Bots of the same owner**, and nothing has to be set up. The Bot asks by itself when it helps, or because the owner names one.
- **A Bot asks, it does not hand over.** The Task stays with the Bot that has it, and that Bot tells the owner the result. So there is one place to look and one Review.
- **One step.** A Bot that was asked answers by itself and does not ask a third one for it. Nothing goes round in circles, and the cost can be foreseen.
- **No Bot says yes for another.** A guardrail, a question for the owner and a Review come to the owner, as always, and the first line says for whom the Bot was working.
- **Waiting never holds the owner up.** When the other Bot cannot be reached, its row says why and has `Go on without it`.

### Tasks and Settings

- **Two words at the right of the title row, `Tasks` and `Settings`** (amended by [0238](./0238-a-bot-has-more-conversations-with-its-owner.md): three words, with `Conversations` first). Each opens beside the conversation and closes with a second press. No icon for a panel, no tabs and no `⋯` menu.
- **Tasks** has the rows of the Task card: what goes on now, `Not started`, and `Done` with ticks.
- **Settings is seven rows, and three things to do with the Bot.** Every row shows its answer, so nothing has to be opened to know it.
  1. `Computer`, `Model`
  2. `Asks you`, `Connectors` with the marks of the services, `Chat apps`, `Routines` with the next time, `Knowledge`
  3. `Pause`, `Start fresh…`, `Delete…`
- **`Computer` and `Model` are menus and count at once.** `Model` lists the plans and keys that are ready, each with the model it used last. When the model cannot answer, the row says why and has the button that fixes it.
- **`Asks you` is one page for one question, when it asks**: `When unsure` or `Every time`, what it asks about in any case, and under them the sentence of ADR-0104 about access. What Sigo makes sure of, and what it cannot, is one press further. It has no switches on any device.
- **`Chat apps`** says `Telegram` or `None`, with the red dot when the account needs its owner. Its page has the account, the groups that may use the Bot and `Remove...`; what it asks and says is [0220](./0220-chat-apps.md).
- **`Knowledge`** holds Rules, Memory, Skills and Outside conversations, each with a line that says what it is.
- **A conversation with other people** ([0219](./0219-outside-conversations-are-read-in-bot-home.md)) opens in the same place on the desk and as a page of its own on the phone. The line `Asked by Mei in #eng (Telegram)` on a card leads there.

### New Bot

- **A name, `Computer` and `Model`, and one sentence** that says what this means. Each has an answer already. Without a model the Bot can still be made.

### The phone

- **The same cards and rows, with the phone's sizes.** `Approve` and `Decline` share a row.
- **The bar has the name with its computer under it, and one button** (rule T7; amended by [0238](./0238-a-bot-has-more-conversations-with-its-owner.md): the Main conversation has one button more, before it, for the conversations). It opens one sheet with `Tasks` and `Settings` side by side; there is no menu in between.
- **Settings has what the phone can change**, in the order of the desk. One line says what is set on the computer.

## Rationale

P1 and P2: the next step is always at the same place, and there is one of it. The owner reads one sentence for each piece of work, and the sign at its end says whether it is their turn. A setting that shows its answer needs no press at all, which is what most people want from settings.

## Rejected alternatives

- **Keep a card in the text for every question.** It scrolls away, and two places ask for an answer.
- **A Review in the bottom card.** It is longer than the screen can spare, and it is read next to what was asked for.
- **Show all open questions in the bottom card.** A list to work through is a burden, and `⌘⏎` belongs to one card (A7).
- **Rules, Memory and Skills as rows of Settings.** Three words that say little to somebody new, with numbers that say nothing. One row, and a page where each says what it is.
- **The number, the time and the revision in the conversation.** They made every row two or three things to read, and none of them changes what the owner does next.
- **`Works on` and `Works with`.** Two rows that differ in one short word.
- **Switches for what always needs approval.** They ask the person to decide about safety before they have met a case.
- **Another Bot's answer as a sentence of the Bot that asked.** The owner could not tell who had looked and who only passed it on.
- **A room where all Bots talk.** The owner would have to read along. What matters is said where the Task is.
- **A setting for who may ask whom.** It is one more thing to decide before there is a reason to.

## Not covered

- **Bots cannot ask each other yet.** Nothing in the code does it, and [ADR-0104](../../adr/0104-bot-as-foreman-attempts-on-the-computer.md) does not speak of it. The rules above are a proposal: they need an ADR, which also says how a request reaches a Bot on another computer and who pays for the answer.
- **A Task of a Workspace cannot be given to a Bot yet** ([ADR-0103](../../adr/0103-one-task-kept-on-a-computer-or-a-workspace.md) builds that after the Local Task). Until then no Task of a Bot has the row that opens its page in the Workspace.
- **The sentences about now need new data.** A Task has its name, description, checklist and attempts with their times today. That a message began this Task, and a sentence such as `Claude Code is writing the tests`, are not stored; only the name of the tool in use is known. Until then a row says `Claude Code is working on it`.
- **The question on a permission** is written by the Bot. Without it the card says `Run this command?` above the command.
- **A Bot has one kind of agent**, chosen when it is made. The samples show Claude Code and Codex under one Bot, which is not possible today.
- **`@` offers nothing yet**, and pictures and recordings of a result have no way into the card yet.
- **`Always approve …`** reaches the agent's own setting only where the agent offers it.
- **Routines run without a model today**, so nothing is done when one fires. The board draws them as they are meant to be. The row is in the app because the page was there before, and a Routine that exists must stay reachable to be switched off.
- **No app can switch a guardrail off any more.** One that an older phone app switched off stands under `Does not ask you about` on the phone, with `Ask me` to switch it on again; Web only says so. Whether the setting itself goes is a decision about the product.
- Changing the live database is not one of the two rules that exist, on the card and on the page `Asks you`. The sample stays until there is a better one for a guardrail with a long command.

## Where the code differs from the boards

Left out until something is behind it: the blocks of another Bot and of a Routine, `@`, a Task of a Workspace, two kinds of agents under one Bot, pictures in a result, `Always approve …`, and what a Bot proposes after a failure. Besides that:

- **The Task card stands at the end of the text** and changes there, so it is in sight wherever the newest message is. The line `2 agents working` in the bottom card is therefore not built.
- **The page of a Task** has `Tell Iris what to do…` as a button when nobody works on it. `Edit…` and `Cancel Task…` are behind `⋯` on the desk and rows at the end on the phone. `Show in chat` is there when the panel covers the conversation, and on the phone when the Task needs the owner.
- **Rules and Memory save by themselves** when the field or the page is left, and say `Rules saved` with `Undo`. When the text was changed elsewhere meanwhile, the page asks which one counts: `Mine` or `The newer one`.
- **Done** shows three Tasks, then `Show all 12`. The marks of `Connectors` stop at four, then `+3`, with a red dot when one of them has to be signed in again.
- **The avatar can still be changed** when a Bot is made. On the phone, `Computer` there keeps its two cards.
- **The number of an option is at 55% while it does not work**, that is while the focus is not on the card, as in every chat ([0224](./0224-the-numbers-of-options-always-show-on-desktop.md)).
- **A link to a decision** ([0219](./0219-outside-conversations-are-read-in-bot-home.md)) puts it first in the card at the bottom, or shows its result in the text with a frame around it. When there is nothing left to decide, one line above the message field says so.
- **The setup of a chat app on the phone** takes the place of the page `Chat apps` until it is done or canceled.
- **On the phone** the ground of a command has radius 16, the mark of an agent is 24, the mark of a new Bot is 52, and the sheet has the app's own title bar. On its Model page a press on a plan that cannot answer does what makes it answer.
- **Every page scrolls with the app's one thin scrollbar**, in the conversation, the bottom card, Tasks and Settings.

## Corresponding check rules

`answer-guardrail`, `answer-one-shortcut` and `answer-whole-option` on `DeskBotChat`, `DeskLend` and `IOSBotChat`.
