---
id: 0205
title: "A Bot is one calm conversation: one card, two pages beside it, and only its name to fill in"
group: Bots (decided 2026-12-26)
date: 2026-12-26
---

# 0205 A Bot is one calm conversation: one card, two pages beside it, and only its name to fill in

> 2026-12-26, accepted by the owner. The owner asked for boards that are light, easy to read at a glance and refined, with little to do for the person, in the chat and in the settings too. The technical side is [ADR-0103](../../adr/0103-a-bot-is-a-real-agent-session.md). Nothing is built yet: until its step 1 is merged, the app shows the old Bot.
>
> Boards: [`DeskBotChat`](../DeskBotChat.dc.html), [`DeskBotMaterials`](../DeskBotMaterials.dc.html), [`DeskBotNew`](../DeskBotNew.dc.html), [`IOSBotChat`](../IOSBotChat.dc.html), [`BotDecisionCard`](../BotDecisionCard.dc.html), [`ModelNeededCard`](../ModelNeededCard.dc.html).

## Background

- **A Bot had cards of its own.** A question, a guardrail, an error and a setting each looked different, and none looked like the request card of Chat. A person who can answer an agent had to learn a second way for a Bot.
- **Bot home had three pages.** What was done stood on two of them, and Settings had 13 rows, five of them about services and models.
- **Making a Bot asked three questions**, one of them which model it thinks with, and one answer was to paste a key.
- With ADR-0103 a Bot is a real agent session. It brings its sign-in, its model, its tools and its own questions.

## Decision

**A Bot looks and answers like any agent. What is different about it is said once, in words, where it matters.**

### The conversation

- **One card at the bottom**, as in Chat ([0199](./0199-one-card-at-the-bottom-of-a-chat.md)): what is asked, what stops the Bot, the agents it started, and the message field. A question and a permission request are the request card with the agent's own options. `Guardrail`, `Approve` and `Decline with note…` are gone. What protected the guardrail stays ([0173](./0173-answers-that-cannot-go-wrong.md)): the command is shown word for word, and **a permission has no number keys**. It takes a click, or the arrow keys and `⏎`, because a Bot works while nobody watches.
- **An agent that the Bot started asks in the same card.** One line above the question says who and on what: `Claude Code · Make the checkout page open faster`.
- **Only a result is a card in the text**, because it is something to look at. It is the delivery of [0067](./0067-delivery-and-review.md), unchanged.
- **What started a turn stands in the line with the time**: `Today, 9:00 Check Sentry for new errors`. A press opens the Routine or the Task. There is no bubble for words nobody wrote.
- **Agents it started are one line each**, with their mark, their Task and how long. A press opens that agent.
- **No settings row under the field.** Model and effort are the agent's own; whoever wants them opens its terminal or types `/model`.
- **Something that goes on by itself has no filled button**: a used-up plan, an installation, a computer that is offline.

### Bot home

- **Two pages: `Tasks` and `Settings`.** Materials is gone: results are the `Done` of Tasks, and what the Bot knows is part of how it is set up.
- **Settings is ten rows, and every one has an answer already.** Works with, Works on; its Routines; Rules, Memory, Skills; the Workspaces it takes Tasks from; and whether it answers the questions of agents it started, which is off. `Permissions always come to you` stands right there.
- **No list of permissions to set up.** The agent asks the first time, and its own `do not ask again` remembers.
- **A Routine is a text and a time.** Its page shows what came of it lately; one that started late says why. The first way to make one is to tell the Bot.
- **A skill has a name, when to use it and its steps.** Versions, files and the import form are gone: a skill is a folder that is added from a file, read once, and allowed.

### A new Bot

- **One thing to type: the name.** `Works on` and `Works with` are two rows with an answer, and one sentence below says what they mean: `Works while this Mac is awake, on your ChatGPT plan.`
- No key, no provider, no model. An agent that is not signed in says `Sign in…` in the menu.
- The agent's own question about the new folder comes first in the conversation, as a request card. Sigo does not answer it.

### On the phone

The same card, words and order. `Works with` is in the menu. Routines are changed by telling the Bot; a page for them on the phone can come later.

### Settings of the app

`Models` and `Add provider` have no use left: nothing but Bots used them. Their boards (`DeskModels`, `IOSModels`, `DeskAddProvider`, `IOSAddProvider`) and their row in Settings go together with their code, in the first step of ADR-0103, so that until then a board still shows what runs.

### Reuse before drawing

The owner asked to reuse what can be reused, and the boards add no picture and no icon. A Bot has the message list, request card and message field of Chat, the rows and switches of Settings, the marks that Bots and agents already have, and the delivery card with its pictures. The code follows: a Bot gets no component of its own where Chat or Settings has one.

## Rationale

A Bot is only worth having when it takes work away. Every question it asks before the first task, every second place for the same thing and every card with a look of its own gives some of that back.

## Rejected alternatives

- **Keep the guardrail card and fill it from the agent.** It says `Approve` where the agent offers three answers, so one of them, the one that saves the next question, would be lost.
- **A bubble for what a Routine asks.** It looks as if the person had written it.
- **Show the agent's model in Settings.** It would be a second place for the agent's own setting, and the two would drift.
- **Hide Works on and Works with behind `Advanced`.** Where a Bot works decides whether it stops at night. That has to be seen before it is made.

## Not covered

Webhooks, which are step 3 of ADR-0103; a page for Routines on the phone; the row of a Task that a Bot works on, which stays as in `DeskTaskDetail`.

## Superseded old decisions

- [0049](./0049-bot-model.md): the Bot's own tasks and Runs. Its Tasks are those of the Workspaces.
- [0051](./0051-bot-home-and-sidebar.md): the content of Bot home.
- [0050](./0050-bot-chat-and-cards.md): every kind of decision card but the delivery.
- [0052](./0052-bot-create.md): the three questions, and connecting services in the first conversation.
- [0122](./0122-bot-model-readiness-and-fixes.md) and [0132](./0132-add-provider-flow-and-models-page.md): keys, credit, the Error card for a model, and the Models page.
- [0135](./0135-bot-settings-one-section-pattern.md), [0137](./0137-bot-home-card-and-settings-forms.md) and [0142](./0142-bot-materials-rules-memory-skills-and-form-rule.md): the Model, Working alone and Connected sections, the Materials page, versions and the import form.
- [0125](./0125-bot-chat-streaming-reply.md): the reply of a Bot turn. A Bot's conversation is Chat.
- [0203](./0203-bot-page-owns-its-two-cards.md): only the names in the title row of Bot home, which are now two.

## Corresponding check rules

None new. `answer-guardrail` looks for the word Guardrail, which no board has any more, so until the Bot's card exists in code, rule A8 is checked by eye. `answer-one-shortcut`, `answer-whole-option` and `component-specs` cover the rest.
