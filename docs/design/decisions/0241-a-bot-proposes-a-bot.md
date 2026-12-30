---
id: 0241
title: "A Bot proposes another Bot, and one card creates it ready to work"
group: Bots (decided 2026-12-30)
date: 2026-12-30
---

# 0241 A Bot proposes another Bot, and one card creates it ready to work

> The owner decided on 2026-12-30: ask only what is missing, any Bot can do it, the new Bot gets what its job needs but no memory, and `Model` can be chosen on the card while `Computer` is only shown. Everything else was decided by the agent on delegation from the owner, under the brief "the best possible user experience, no regard for history, no technical debt, no over-design, large changes are fine, best practice". Adds a way in to [0052](./0052-bot-create.md) and leaves New Bot as it is. Amends [ADR-0110](../../adr/0110-connectors.md) (the first grants of a Bot).

## Background

A new Bot starts from a name and learns its job afterwards. Somebody who already talks to a Bot has to leave the conversation, open New Bot, and say there what they just said here. Then they set up a Routine and turn on each connector by hand, and until they do, the Bot does nothing.

## Decision

### Asking for it

- **Any Bot can propose one**, in its Main conversation, and in a Side conversation once those exist. There is no special Bot for it. An Outside, Routine or Task conversation cannot.
- **It asks only what is missing** and what would be costly to guess: one question at a time, with options to press, at most three. A clear request goes straight to the card. "Every morning at 9, read new Sentry errors, report only" needs no question.
- **A question is the ordinary `Question` card**, so it can also be answered by typing and from a chat app.

### The card

- **It stands in the card at the bottom** ([0225](./0225-a-calm-bot-chat-and-two-pages.md)), after everything that holds up work, and it holds up no turn itself.
- **It shows everything that `Create` does**, and a row with nothing to say is not there:

  | Part       | Example                                                           |
  | ---------- | ----------------------------------------------------------------- |
  | Title      | avatar, `Create Nova?`                                            |
  | Summary    | `Tells you which pull requests wait for you.`                     |
  | `Starts`   | `Weekdays at 9:00`, `Now`, or `When you message it`; always there |
  | `Uses`     | `GitHub Read only`, or with `Sign in after creating`              |
  | `Skills`   | names of Skills that exist already                                |
  | `Model`    | a menu of the models that are ready on this computer              |
  | `Computer` | the name, not a control                                           |
  | `Its job`  | the whole responsibility, last because it is the one long part    |

- **A job that does not fit is cut with a mark**, and `Create` waits for `Show full text`, as for every approval (rule A8).
- **`Create` and `Not now`.** Words typed in the message field are changes: they create nothing, and the Bot proposes again. A new proposal replaces the open one of that conversation.
- **When the Bot had read text from outside**, one line says so. There is no second approval: this card is the approval, and it hides nothing.
- **It is answered on a trusted device**: Web, Desktop or the phone. A chat app says that it waits in Sigo.

### What the new Bot gets

- **The responsibility in its `SOUL.md`**, with whatever it has to know from this conversation. It is on the card, so the owner reads what is passed on.
- **At most one Routine**, on a `Schedule` or a `Condition`, when the owner named a time or an event. A `Webhook` has an address that is shown once and has to be entered elsewhere, so the new Bot proposes it in its own conversation.
- **Grants for the connections its job needs**, at the lowest level that does the job. `Create` is the owner's consent to exactly the levels shown. A service that is not signed in gets its level when the owner signs in.
- **Skills that exist already.** None is written for it.
- **The best ready coding plan as its model**, unless the owner named another one or picks one on the card.
- **The default guardrails and Autonomy level.**
- **No memory, conversation or chat account**, and no grant that the card does not show.

### After `Create`

- **The owner stays where they are.** The card becomes one line, `Created Nova` with when it starts. A press opens the new Bot. The Bot that proposed adds nothing, so no turn is spent on a confirmation.
- **The first message of the new Bot is the summary and when it starts.** It does not ask `What should Nova do?`.
- **It starts when the card said.** `Now` begins its first turn at once. Nothing else does, because each turn uses the model.
- **A missing sign-in is asked for at once**, in the new Bot's conversation. It is `Needs you` in the list, and the line here says `Needs you to sign in to GitHub`.

### What cannot go wrong

- **All or nothing.** The Bot, its Routine, grants and Skills are written in one transaction of the Bots database. When it fails, nothing exists, and the card stays open and says why.
- **One card makes at most one Bot.** Its ID is fixed when the card opens, so two devices or a restart do not make a second one.
- **Never more than the card showed.** What disappeared meanwhile, such as a sign-in, a Skill or a ready model, does not stop `Create`: the Bot starts without it and says what it needs.
- **A proposal with a name that is taken is refused**, and the Bot picks another name before the owner sees a card.

## Contract

- **A decision kind of its own, `new_bot`, with a typed payload and answer.** In the product it is a Settings card, as `connector` is. The payload is not put in the untyped `details` of `setting`, and not in `question` (P2).
- **The Environment protocol version goes up** ([ADR-0108](../../adr/0108-one-answer-to-compatibility.md)), so an older app shows `Update needed` instead of failing on the conversation. Release Desktop first, then Web and Mobile.
- **Two tools**: one asks the owner a question with options, which no tool does today, and one proposes a Bot.

## Rationale

- P1: the owner asks for a report at 9, not for a Bot that still has to be set up. One press gives the first.
- P1 before P3: the card is larger than a plain Question, because consent needs to see what it is for.
- P2: grants, Routines and Skills stay with their contexts, which write their part in the transaction they are handed.

## Rejected alternatives

- **An interview every time.** It asks for what the owner already said. The card shows the result, and one sentence changes it.
- **A Bot for making Bots.** The owner would repeat what this conversation knows, and the list would hold a Bot that is idle.
- **Only a name and a responsibility.** At 9 nothing would happen.
- **Copy the Bot that proposed.** The new one would get access and memories that its job does not need.
- **Reuse the Question card.** It needs no new version, and cannot show rows or choose a model.
- **Choose the computer on the card.** Sign-ins, Skills and models belong to a computer, so every row would change with it.
- **Open the new conversation after `Create`.** It takes the owner out of the one they are in.

## Not covered

Reviewing or changing an existing Bot, creating on another computer, several Bots from one card, templates, and Bots that message each other.

## Corresponding check rules

Rule [A8](../rules/answering.md) applies to the full text. The [component specification](../../design-system/components/BotProposalCard.spec.md) links the implementations. Boards: [`BotProposalCard`](../BotProposalCard.dc.html), and the states `newBot`, `newBotMade` and `newBotOpened` of [`DeskBotChat`](../DeskBotChat.dc.html) and [`IOSBotChat`](../IOSBotChat.dc.html).
