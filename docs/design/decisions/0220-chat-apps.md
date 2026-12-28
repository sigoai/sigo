---
id: 0220
title: "Chat apps: pair in private, choose what each group can read"
group: Bots (decided 2026-12-28)
date: 2026-12-28
---

# 0220 Chat apps: pair in private, choose what each group can read

> SIGO-1343, under [ADR-0109](../../adr/0109-chat-apps.md) and [ADR-0105](../../adr/0105-outside-conversations.md). Boards: [Desktop](../DeskBotChatApps.dc.html), [Web](../WebBotChatApps.dc.html), [phone](../IOSBotChatApps.dc.html). SIGO-1345 implements setup and account states. SIGO-1349 implements groups.

> Amended by [0225](./0225-a-calm-bot-chat-and-two-pages.md) (2026-12-28): Chat apps is a row of Settings that says `Telegram` or `None` and opens a page of its own, on every device. The section between Connectors and Computer and the More menu of the phone are gone; the steps, the states and the words below stay.

> Extended by [0226](./0226-lark-as-a-chat-app.md) (2026-12-28): Lark is the second choice of Add chat app, a Bot can have both, and each account has its own `Remove Telegram...` or `Remove Lark...` at the end of its block.

## Where it lives

People reach Iris in Telegram. The owner needs to know which account answers, who can speak as them and what a group can see. The account belongs to Iris and its token stays on the computer where Iris works.

- **One section per Bot** ([0135](./0135-bot-settings-one-section-pattern.md), P2, P3). In Settings, Chat apps follows Connectors and precedes Computer. The phone opens it from the Bot's More menu, beside Connectors. It has the same actions in a sheet on iOS and Android. Telegram is the only choice today. The empty row offers Add chat app. Once Telegram is present, its row takes that place.
- **One row per chat app** (P1). It shows the app, the account and its state, including Connected. The next step is on the row or immediately below it. A short line under a field explains a risk or a failure. The account's groups follow the row. Remove is last.
- **One flow** (P1, P4). A dialog on Desktop and Web, a sheet on the phone. The next step replaces the current one. Cancel returns to the section. No automatic action can grant access, remove a webhook or remove an account.

## Pairing

1. **Choose**. Add chat app opens the choice of Telegram. The owner sees which Bot they are setting up.
2. **Token**. Open BotFather leads to Telegram. The instructions say to send `/newbot`. The token field masks the value. Check token waits for a value, keeps it while checking, and leaves it in place on failure. Under the field, the owner sees where the token stays, what Telegram keeps and who could speak as them. The disclosure comes before the first submission (P4).
3. **Pair**. Show the Telegram bot's name and username from the check. Open in Telegram and the QR code use the same one-time link. The owner presses Start in the private chat. The sheet waits for Telegram, then closes by itself. A link lasts 10 minutes. Once it expires, Get a new link replaces it. A new link invalidates the old one. The board uses a sample code and no credentials.
4. **Paired**. The row reads Connected and the section says "Paired. Send Iris a message in Telegram." The account supplies the bot's name, so the confirmation needs no name for the person who pressed Start. The pairing also reaches Trusted devices. The owner's messages carry `via Telegram` in the conversation ([0219](./0219-outside-conversations-are-read-in-bot-home.md)).

## What the owner can do

| State            | View             | Next step                                                                                                                  |
| ---------------- | ---------------- | -------------------------------------------------------------------------------------------------------------------------- |
| Connected        | connected        | Send a message in Telegram.                                                                                                |
| Connecting       | connecting, slow | Sigo retries. If it takes time, check the computer's connection.                                                           |
| Not paired yet   | unpaired         | Open in Telegram resumes pairing.                                                                                          |
| Token needed     | needed           | Enter token on the new computer. The pairing, groups and conversations moved with Iris.                                    |
| Token rejected   | rejected         | Get a new token from BotFather and choose Enter token.                                                                     |
| Used elsewhere   | webhook          | Use here asks before removing the webhook. The other app stops receiving messages.                                         |
| Used elsewhere   | polling          | Stop the other program and Sigo reconnects. To replace the token, get one from BotFather and choose Enter token.           |
| Computer offline | offline          | Wake the computer or turn it on, then try again. The last known group settings are visible. Changes wait until it returns. |

The two causes of Used elsewhere need different actions (P2, P4). A second program can still fetch messages after a webhook is removed. A token replacement uses the existing account's name and username. It keeps the pairing and groups. If the computer goes offline while the owner is typing, the masked field stays in place for the retry.

## Allowed groups

- **Answer only** is the default. Iris answers what people address to it. Work requested in a group becomes a proposed Task that only the owner starts in Sigo.
- **Can read** grants the read tools and every read permission Iris has for the group. Its memory stays private. Everyone in the group can see what Iris shares. Selecting a level opens the two choices with their consequences. The owner explicitly chooses Allow reads to grant this access (P4). Moving back to Answer only takes effect immediately.
- **Change model** is on the affected group if the model cannot answer there. The private chat still works. Group names wrap, and a long list scrolls inside the section.
- **Remove** asks once, names the account and says what will stay. Iris stops answering at once. Its Outside conversations end and remain readable in Bot home. Telegram keeps the messages. Cancel is available, and a bare Return cannot remove the account.

## Verification

Compare the four platforms in both themes. Check the token disclosure, the two distinct recovery paths, the access choices and the removal question against the boards. The group states depend on SIGO-1349 and isolation on SIGO-1387. The boards leave Telegram's group delivery behavior to the real test in SIGO-1342.
