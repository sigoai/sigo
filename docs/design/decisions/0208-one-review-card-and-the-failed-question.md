---
id: 0208
title: "One Review card in three places, and a failure is a Question"
group: Bots (decided 2026-12-26)
date: 2026-12-26
---

# 0208 One Review card in three places, and a failure is a Question

> Amended by [0273](./0273-the-task-page-answers-each-item-once.md) (2027-01-01): on the page of a Workspace Task the verdicts stand in the description, in the order the person wrote. The Review card of a Local Task is unchanged.

> Amended by [0225](./0225-a-calm-bot-chat-and-two-pages.md) (2026-12-28): what is not met or not verified is counted once, above the buttons; the Question of a failure stands in the one card at the bottom; `Tell Iris what to do…` is the message field there.

> Amended by [0235](./0235-wide-screens-put-the-list-beside-what-is-open.md) (2026-12-29): the iPad has no Home any more; a Review is in the Bot chat there, as on the phone.

> 2026-12-26, for SIGO-1328, under [ADR-0103](../../adr/0103-one-task-kept-on-a-computer-or-a-workspace.md) and [ADR-0104](../../adr/0104-bot-as-foreman-attempts-on-the-computer.md). Decided by the agent on delegation; the owner has not looked at the boards yet. Code follows.

## Background

A Bot now presents a numbered revision that it checked against the checklist, and passes on a failure only after it tried once more. The boards still showed a delivery without results that failed, without a number and without a way to say that nothing was captured. An error was a card of its own kind. Home and `Agents` only led to the conversation, so a decision took two steps and, on the desktop, the place in the terminal.

## Decision

### The Review card

- **The same card in three places**: in the Bot conversation, from its row under `Needs you` in `Agents`, and on the phone's Home. Content, order, words and `Accept` and `Request changes…` are the same. Only the first line and the plain text buttons differ, because a chat already says who asks (rule A1).
- **On Desktop and Web the row opens the card over the page.** The sidebar is too narrow for something a person has to read. The terminal in front stays where it is, `Esc` or a press beside the card closes it, and `Open chat` leads to the conversation. A guardrail and any other question still open the conversation, because what was said before is part of the answer.
- **On Home the card is whole.** An answer there can be taken back for five seconds, like every answer on Home (rule A12). Nothing is accepted on the computer before that.
- **Each checklist item says `Met`, `Not met` or `Not verified`, and what shows it.** What is not met or not verified comes first and is never folded. A capsule under the title counts it, and the line above the buttons says that `Accept` includes it. The marks are neutral and differ in shape; red stays for needs you, errors and destroying (rule A15).
- **`Accept` stays the filled button when something is not verified.** The Bot has sent such work back twice already, and the person decides now. The words say what is accepted.
- **The whole diff is one press away**: committed, not committed and new files in one list. A long file and a picture say so in their place. Without a repository the card says `No repository: changes not captured`.
- **A newer revision** turns an open card gray where it stands: `Superseded by r2`, no answer, and `Show r2`. The card does not change under the finger. In the conversation r1 is then one line. The word is the one of the glossary.
- **`Computer offline`** is a block on the card. `Accept` and `Request changes…` do not work, and nothing is kept to be sent later, because the computer that keeps a Local Task decides about it. On Home such a card gives the first place to anything that can be answered.
- **The title is the name of the Task, not a claim that it is done.** The summary stands under `What the agent says`, because a report is a claim. A Local Task has no number, so the header is `Review r1`.

### After Accept

- When the Worktree holds more than the accepted revision, one notice in the conversation lists the files, with `Open follow-up Task` and `Discard changes…`. Discarding asks once. Without such changes nothing is shown.
- The settled line says where the result is: `The result is on branch <name>`, with `Copy name`, once Sigo put it on a branch.
- When the Worktree holds exactly the accepted revision and no branch has it, that is no notice: the settled line says `The result is in <folder>`, with `Copy path`, until the folder is gone. Nothing is left to decide, but the result must be findable (P1).

### A failure is a Question

- It has the header `Failed` in `danger`, asks how to go on, and says what was tried and what was not touched. Under it are the words of Git, the agent or the model as they are. Then come the next steps, which are Sigo's own, so the first one is filled.
- **`Cancel Task…` asks once**, in the card.
- A failed answer of the Bot itself has the same look, and keeps `Retry`, `Use another model` and `Dismiss` ([0122](./0122-bot-model-readiness-and-fixes.md)).
- A failed Question of a Task opens over the page from `Agents`, and is a whole card on Home, like a Review.
- A setting card stays. It changes a Bot, not a Task.

### What an agent asks

An agent that works for a Bot can ask something that the Bot does not answer: the Bot passes it on, `Ask me everything` is chosen, or a Guardrail stopped it.

- **It is the same card as a question of the Bot**, with the name of the Task in the first line. The options are rows with all their words, as in the agent's own Chat. On Desktop and Web each row has a light fill (`fill-faint`), like the options in [0148](./0148-chat-quality-pass-light-composer-and-copy-check.md): bare words with a gap before them do not look like something to press (P1). They all have the same fill, so none stands out (rule A5). The number has its place inside the row and shows while the card has the focus. Several questions are asked one by one and answered together (rule A19).
- **What a Guardrail stopped is allowed once or declined.** The options of the agent are not offered, because one of them can allow more than this one time. `Decline` takes no note, because the call that decides a Guardrail takes none.
- **What Sigo cannot show or press whole is answered in the terminal.** The card says so and has no answers. This is also so when a part was left out because it is too long: nobody approves what is not on the screen (rule A8).
- **It opens in the conversation from `Agents`.** On Home a question is answered on its card, and a Guardrail has only `Review`, which leads to the conversation.
- **A push opens the Bot.** It has no answers on the lock screen, and names the question or the Guardrail, never the command.
- **What the Bot answered for the owner is a line, not a card**: `Iris answered: Yes`, what was asked, and `Correct…` while the agent works. The last answer is shown and the earlier ones open. After a correction the line says so, and whether the agent has it yet.
- A question that ends without an answer from this device says `Answered elsewhere, or the agent went on`. Sigo does not record which.

### Bot settings

- `When an agent asks` has two levels, `Answer for me` and `Ask me everything`. The sentence of ADR-0104 stands above it, not behind a link: `Iris answers your agents for you. The agent keeps your access; Sigo does not sandbox it.`
- `What Sigo guarantees` lists what holds at both levels, and what Sigo cannot make sure.

### Words that are not shown

`Attempt` and `Dispatch` do not appear on the screen. The person sees the Task, its revision and what the agent did.

## Rationale

P1: the thing that waits is decided where it is seen, without losing the terminal. P4 over P1 for the offline card: an `Accept` that is kept and sent later could accept something the person did not see. P2: a failure is a decision for a person like any other question, so it needs no fourth kind.

## Rejected alternatives

- **The card inside the sidebar.** At 264px the checklist would be cut, and nothing a person decides on may be.
- **A short card on Home that leads to the whole one.** Then the summary decides what a person looks at, and what is not verified is one step away.
- **An unfilled `Accept` while something is not verified.** The button would look off, and people learn to press it anyway. A sentence says more than a color.
- **Amber or red marks for results.** Amber means at work, and red means needs you.

## Not covered

- A Workspace Task: who reviews it, and accepting while the computer is offline ([0067](./0067-delivery-and-review.md)).
- The settled looks on a tablet, and the card on the lock screen, which only opens it (rule A10).
- Lending a terminal, and its card with candidates ([ADR-0104](../../adr/0104-bot-as-foreman-attempts-on-the-computer.md)).

## Superseded old decisions

- [0050](./0050-bot-chat-and-cards.md): the variants Delivery and Error, and Open terminal, Try another direction and Cancel task as the buttons of an error.
- [0174](./0174-options-are-equal-and-answered-where-they-are-read.md): a delivery on Home only leads to its card. A guardrail still does.
- [0067](./0067-delivery-and-review.md): for a Local Task, the commit and branch in the header.

## Corresponding check rules

- Rules [A5, A10, A11 and A20 to A23](../rules/answering.md). `answer-equal-options` and `answer-one-shortcut` read the new boards too; the rest is checked by eye.
- Boards: [ReviewCard](../ReviewCard.dc.html), [BotDecisionCard](../BotDecisionCard.dc.html), [DeskNeedsYou](../DeskNeedsYou.dc.html), [DeskBotChat](../DeskBotChat.dc.html), [DeskBotMaterials](../DeskBotMaterials.dc.html), [IOSBotChat](../IOSBotChat.dc.html), `PhoneHome`.
