---
id: 0245
title: "New Bot offers the model and how long it thinks, already answered"
group: Bots (decided 2026-12-30)
date: 2026-12-30
---

# 0245 New Bot offers the model and how long it thinks, already answered

> 2026-12-30, decided by the owner after seeing the boards. Changes the `Model` row of New Bot in [0225](./0225-a-calm-bot-chat-and-two-pages.md). Boards: [`DeskBotNew`](../DeskBotNew.dc.html), [`IOSBotNew`](../IOSBotNew.dc.html) (new) and the Model page of [`IOSBotChat`](../IOSBotChat.dc.html).

## Background

- **New Bot on Desktop and Web offered only whose plan or key answers**, such as `Codex`. Which model, and how long it thinks, could be chosen only afterwards, behind `Another model…`.
- **New Bot on the phone had no model at all**, and always used the first computer that was online.
- **On the phone a Bot on a plan had no model and no level**, not even in its Settings.
- The computer already lists the models and the levels of each plan, and stores both for each Bot.

## Decision

- **New Bot has three rows that are already answered: `Computer`, `Model` and `Thinking`.** Whoever wants none of it types a name and creates the Bot.
- **On Desktop and Web `Model` is one list.** Each plan and key that is ready is a heading with its models under it, so one press says whose it is and which model. A plan that needs a sign-in is one row at the end; it can be chosen, and the new Bot asks for the sign-in.
- **The answer is `Default` until somebody chooses**: what the agent itself is set to. The row then says whose default it is, `Codex · Default`; any other model is just its name.
- **`Thinking` has the levels of the chosen model.** Another model of the same plan keeps the level if it has it, else it goes back to `Default`. An API key has no levels, so there is no row.
- **On the phone there are four rows, `Computer`, `Provider`, `Model` and `Thinking`, and each opens a menu of the system where it stands** (changed on the same day, after the owner had used the list on an iPhone). First whose model it is, then which of its models, then how long it thinks. No page changes and the sheet does not move. Only what can be chosen is in a menu; a plan that needs a sign-in says so in its name, and the Cloud computer names the plan it needs.
- **The Model page of a Bot on the phone has the same rows.** Below them stands what cannot answer, with its reason and its fix.
- **The phone never waits in silence.** While the computer has not answered, the rows stand with bars in place of the answers, and New Bot says which computer it asks. If it does not answer, New Bot says so, offers `Try again`, and can still create the Bot. A new answer shows at once with a spinner beside it while the computer saves it, and goes back if that fails.
- **What is ready on the Cloud computer is not known before the Bot is there**, so neither row is shown for it.
- **If the model does not reach the computer, the Bot stays** and a message says so.

## Rationale

- P1: which model works for somebody is a choice they make on purpose, and at the start is where they look for it.
- P3: nothing new has to be decided. The two rows are answers, not questions.
- With a pointer, one list instead of a provider and then a model saves a step.
- On the phone that list was a page of its own with two kinds of things in it, and the sheet changed its height each time. A short menu for each question is easier to read, and choosing the provider chooses its default, so no pair can be wrong.

## Rejected alternatives

- **A row each for provider, model and level on Desktop too.** There the list opens beside the row and shows everything at once.
- **On the phone, a list in the place of the form.** It was built first and felt slow and odd.
- **The level inside the list of models.** Each model would stand there five times.

## Not covered

- Antigravity lists no models, so it has `Default` only.
- A menu of the system has no place for what a level is good for, so the phone shows only its name. A computer that is offline is not in the menu.
- The price and the size of the context of a key's model are no longer on the phone's Model page.

## Superseded old decisions

- [0225](./0225-a-calm-bot-chat-and-two-pages.md): `Model` of New Bot as a list of plans and keys, and the phone's Model page with the models of a key only.

## Corresponding check rules

- [Rules: phone and tablet](../rules/phone.md): T24. `design:check` covers the boards, their tokens and the sample data.
