---
id: 0255
title: "A Bot says who it is: its name opens Conversations, Tasks, About and Settings, and About has its rules, memory, skills and routines"
group: Bots (decided 2026-12-29)
date: 2026-12-29
---

# 0255 A Bot says who it is: its name opens Conversations, Tasks, About and Settings, and About has its rules, memory, skills and routines

> Amended by [0272](./0272-every-message-to-a-bot-has-an-outcome.md) (2027-01-01): besides `Remembered:` there are `Corrected:` and `Forgot:`, each with `Undo`.

> **Amended 2026-12-31 by [0258](./0258-a-project-is-a-page-that-moves-forward.md), proposed and not built.** `Tasks` begins with the Projects that the Bot moves forward, while there is one. The four tabs stay.

> 2026-12-29. The owner looked for the rules, the memory and the skills of a Bot, did not find them, and took them for lost in an update. The owner agreed to the direction and approved the boards the same day. Amends [0225](./0225-a-calm-bot-chat-and-two-pages.md) (two pages, their names in the title row, and `Knowledge` as one row) and [0219](./0219-outside-conversations-are-read-in-bot-home.md) (where the list of Outside conversations is). Boards: [`DeskBotMaterials`](../DeskBotMaterials.dc.html), [`DeskBotChat`](../DeskBotChat.dc.html), [`DeskBotChatApps`](../DeskBotChatApps.dc.html), [`IOSBotChat`](../IOSBotChat.dc.html).

## Background

- **Rules, Memory and Skills were three presses away**, behind `Settings` and `Knowledge`, a word that does not say that a person can tell the Bot there how to work.
- **`Knowledge` also held Outside conversations**, which are talk and nothing the Bot knows.
- **Nothing beside the conversation said who the Bot is.** Its settings began with a computer and a model.
- **Other products, read on 2026-12-29.** Orca has Soul and Memory as a named group on the first page of a Bot's settings, and Skills on the same page. The desktop app of Grok Bot has no editor for instructions and, by its documentation, no memory screen; people in its forum ask for the instructions back.

## Decision

- **Four tabs at the top of the panel: `Conversations`, `Tasks`, `About`, `Settings`.** Where it talks with its owner ([0238](./0238-a-bot-has-more-conversations-with-its-owner.md)), what it does, who it is, and how it is set up. They stand in what they change, as on the phone. A page inside a tab has Back and its own title in their place.
- **The name of the Bot opens and closes the panel.** It is a capsule with the mark that floats in the middle of the top, and the conversation scrolls under it. The owner chose this place on 2026-12-29, as Grok Bot has it. It opens on the tab that was open last, and on `About` the first time. In a Routine conversation the capsule has the name of the Routine and opens its page. In a Side conversation the capsule stays, and the name of the conversation stands beside it with its own menu.
- **`About` begins with the picture, the name and one sentence**, then `Rules`, `Memory`, `Skills` and `Routines`, each with a line that says what it is.
- **The sentence is the first line of its Rules**, not a field of its own, so what a Bot is for is written in one place. Without one it says `Say what Iris is for`. The `Default Guardrails` that every new Bot gets do not count. A press opens Rules.
- **The capsule has the name alone, and what keeps the Bot from working**, such as `offline`. The computer is a row of Settings.
- **A press on the picture or the name in `About` changes it.** On the phone both are only shown.
- **`Knowledge` is gone.** Outside conversations are a row of `Chat apps`, and stay there after an app was removed, as long as there are any.
- **`Settings` is five rows**: `Computer`, `Model`, `Asks you`, `Connectors`, `Chat apps`. Then `Pause`, `Start fresh...` and `Delete...`.
- **What the Bot writes into Memory stands in the conversation**, where it happened: `Remembered: Use pnpm, never npm`, with `Undo`. A press on the words opens Memory. `Undo` is there as long as the line is in Memory unchanged.
- **The phone shows Skills**, to read. Adding and changing one needs the computer, and the page says so.
- **No file names.** `SOUL.md` and `MEMORY.md` stay behind the `...` of their pages.

### With the conversations of 0238 (2026-12-31)

The owner approved this decision with three tabs, before 0238 was on `main`. The two were joined by an agent when they met in a merge; **the owner has not reviewed this part yet**.

- **`Conversations` is the first tab, not a word in the title row.** The words of the title row are gone, and the list keeps everything else that 0238 says about it.
- **The green dot of `Done` stands on the name of the Bot and on the tab.** The name is what is in sight while the panel is closed. Its label says how many were not read.
- **`New conversation` is the first line of the list**, because the tabs have taken the heading that it stood beside.
- **A Side conversation that an address opens shows `Conversations` beside it**, until another tab is chosen. Otherwise the tab that was open last is shown.
- **The place of the Bot is not in the title row of a Side conversation either.** It is a row of Settings.
- **The phone keeps the page of 0238** and its button in the bar. The sheet behind `...` has `Tasks`, `About` and `Settings`.

## Rationale

P1: something a person cannot find is not there. Rules and Memory are how somebody makes a Bot their own, and a computer or a model is chosen once. P2: the sentence has one owner, the Rules.

## Rejected alternatives

- **The three words in the title row of the conversation,** as 0225 had two of them and the first draw of this decision had three. They stand on one card and change another, and the panel then says the same word again as its title. The owner asked why they are not in the panel.
- **The capsule at the left, where every other card has its name.** It was drawn first and looked like a title, not like something to press. The conversation with a Bot is the one exception to rule M2.
- **The three as rows of Settings.** One press less than before, but Settings grows to ten rows and still begins with a computer.
- **The picture and the name above all three pages.** They take 130px from the Tasks, which are what is looked at most.
- **No page, everything by chat, as Grok Bot has it.** Quick to change, but nobody can see what holds.
- **A field for what the Bot is for.** `responsibility` exists in the contract and nothing in the app writes it. A second text beside the Rules can say something else than they do.

## Not covered

- **`responsibility`** is still in the contract and can be removed.
- **The last words of a Bot in its sidebar row**, as Grok Bot shows them, are a decision about the whole sidebar.

## Corresponding check rules

None of its own.
