---
id: 0233
title: "A Routine has a page, and each time it starts it has a conversation of its own"
group: Bots (decided 2026-12-29)
date: 2026-12-29
---

# 0233 A Routine has a page, and each time it starts it has a conversation of its own

> 2026-12-29, for SIGO-1458, from the spec in SIGO-1445. Decided by an agent; the owner has not reviewed it yet. Amends [0225](./0225-a-calm-bot-chat-and-two-pages.md) (what the line of a Routine in the conversation opens) and [0137](./0137-bot-home-card-and-settings-forms.md) (what the row of a Routine in Settings opens). Boards: [`DeskBotRoutine`](../DeskBotRoutine.dc.html), [`IOSBotRoutine`](../IOSBotRoutine.dc.html), [`BotBlocks`](../BotBlocks.dc.html), [`DeskBotChat`](../DeskBotChat.dc.html), [`IOSBotChat`](../IOSBotChat.dc.html), [`DeskBotMaterials`](../DeskBotMaterials.dc.html).

## Background

- **Nothing showed what a Routine had done.** Its row opened a form, so the only thing to see was how it was set.
- **0225 drew a Routine as the beginning of a turn in the one conversation of the Bot.** A Routine that starts every day would fill that conversation, and a message of the owner could end up in the middle of its work.
- **There was no `Start now`**, and the phone could do nothing with a Routine.

## Decision

### Where things open

- **The row of a Routine opens its page.** The form is one press further, behind `Edit…`. This replaces 0137, where the row opened the form.
- **In the Main conversation a Routine leaves one line on the line of the time**: the time, its name, and how its report begins. The whole line opens the conversation of that one time. This replaces 0225, where the name opened the Routine and the report stood in the Main conversation. What had nothing to report leaves no line.
- **A Routine conversation stands in the place of the Main conversation**, with the look of any Bot conversation. Its title is the name of the Routine, an arrow leads back, and the field says `Reply to Iris about this`, so nobody takes it for the Main one. An Outside conversation opens beside instead ([0219](./0219-outside-conversations-are-read-in-bot-home.md)), because it is only read.
- **It begins with one line: when, which Routine, and what started it**: `Weekdays at 9:00`, `Was due at 9:00`, `CI failed in acme-app`, `Called by another service`, `Called without a signature`, `Started by you`. The name opens the page of the Routine.
- **On the desk the page stays beside the conversation**, and the line that is open is marked in it. On the phone the page and the conversation are pages of their own.

### The page

- **In this order**: the name with its switch, what starts it, the instructions, `Start now` and `Edit…`, and `What happened`. That is the heading a Task has for the same thing.
- **One line for each time, the newest first**: what was reported, or in words what became of it, and under it when. The words are in the [rules](../rules/words-and-marks.md#routines).
- **What is wrong says what to do, where it is.** A failure has the button that fixes it. A wait says that it ends by itself, and has a button only when the owner can end it. Only the newest line has a next step; older failures say what failed.
- **When Sigo turned it off**, the reason and its button are under the switch, as plain text. No box and no colored edge.
- **`Start now` leaves the owner on the page.** The new line is on top at once and says `Iris is working on it`. It cannot be pressed while one is at work or waits, or while the model or the computer cannot be used: only the newest waiting one is kept, so a press would change nothing. The reason is under it (above it on the phone), never in a tooltip. A webhook uses its last call and says which one; without a call it cannot be pressed.

### The form

- **The signature fields are always in sight**, and the text under them says what they decide: `Without a signature, Iris only proposes a Task and you start it, because anyone who has the address can call it.` 0137 had them folded, when they decided nothing.
- **An interval under five minutes is refused under its field**: `Five minutes is the shortest. Write 5 or more.`

### The phone

- **It reads, answers, switches and starts, and does not edit.** `To change it, tell Iris.` stands under the instructions. Where the desk opens the form to fix something, the phone has `Write to Iris`, which opens the Main conversation with the words in the field. There is no `Delete…` either.
- **`Start now` is at the bottom**, in reach of the thumb.

## Rationale

P1 decides: the result is what one comes for, so it is one press away and can be answered where it is read. P2: a time that a Routine started ends in exactly one way, and the page has one form for each. P3: the conversation, the card at the bottom and the heading `What happened` are parts that already exist.

## Rejected alternatives

- **The Routine conversation in the panel beside the Main one.** Two fields to write in, side by side, and the words land in the wrong one.
- **The whole report in the Main conversation.** A Routine that starts every hour would push away what the owner and the Bot were talking about.
- **A mark or an icon for each outcome.** Eight of them would have to be learned; the words need no key.
- **Hiding the times with nothing to report.** Then nobody could tell a quiet Routine from a broken one.
- **The word `Hits` or `History` as the heading.** The first is a word of the code. The second says less than `What happened`.
- **`Start now` opens the new conversation.** It would take away the page while somebody tries out new instructions.

## Not covered

- **The card for a Task proposed by a webhook without a signature.** `BotDecisionCard` has `proposal`, with the words of an Outside conversation; its source line needs words for a Routine (SIGO-1466).
- **`Condition` in the form** keeps the fields it has today. `Choose repository…` leads there.
- **Menus on the desk**: `More` on the page holds `Delete…`, which asks first as in 0137.
- **While the computer is offline, the device has to work out by itself that a time has passed**, from the schedule it knows. For a condition or a webhook it cannot know, and shows only that the computer is offline.
- **The report in a chat app** (SIGO-1470).

## Superseded old decisions

- [0225](./0225-a-calm-bot-chat-and-two-pages.md): "What began a turn stands on the line of the time: a Routine, by its name. A press opens it." It now opens the conversation of that time. Also the sentence on the phone that Routines are set on the computer.
- [0137](./0137-bot-home-card-and-settings-forms.md): "A routine row opens its editor", and the closed "Verify signatures (optional)".

## Corresponding check rules

- Rule [T18](../rules/phone.md) and the table [Routines](../rules/words-and-marks.md#routines). `design:check` covers the boards, their tokens and the sample data.
