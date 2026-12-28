---
id: 0218
title: "Connectors: one row for each sign-in, turned on in a Bot, ended in Settings"
group: Bots (decided 2026-12-26)
date: 2026-12-26
---

# 0218 Connectors: one row for each sign-in, turned on in a Bot, ended in Settings

> Amended by [0220](./0220-a-calm-bot-chat-and-two-pages.md) (2026-12-28): Connectors of a Bot are a page of their own, behind one row in `Settings`.

> 2026-12-26, drawn after the owner accepted [ADR-0110](../../adr/0110-connectors.md). Boards: [`DeskBotConnectors`](../DeskBotConnectors.dc.html), [`DeskAddConnector`](../DeskAddConnector.dc.html), [`DeskConnectors`](../DeskConnectors.dc.html), [`DeskBotMaterials`](../DeskBotMaterials.dc.html) (`view=connectors*`), [`BotDecisionCard`](../BotDecisionCard.dc.html) (`kind=reconnect | connect | turnOn`), [`DeskBotChat`](../DeskBotChat.dc.html), [`ConnectorMark`](../ConnectorMark.dc.html).

## Background

- `Connected` in Bot settings named an account and a chevron. It did not say what the Bot may do there, or that a sign-in had stopped working.
- A sign-in now belongs to the computer, and each Bot is allowed to use it by itself (ADR-0110). Both facts need a place, and `Turn off` must not look like `Disconnect`.

## Decision

### The word

The label is **`Connectors`** everywhere: the section in Bot settings, the page in Settings, `Add a connector`. Not `Connected services`, not `app`.

### Which computer

A connection is kept on an ordinary computer. Connections on a Cloud computer are not part of this decision, so the boards show Iris on MacBook Pro wherever a service is listed or asked for.

### In a Bot (P1)

- **One row for each connection**: the mark and name of the service, under it the account and the state, at the right what the Bot may do: `Read and write` or `Read only`.
- **The state is always written**, `Connected` too, in quiet text. This is an exception to rule W3: people come here to ask whether it works.
- **The button that fixes a row is on the row**: `Sign-in expired` has `Reconnect`, `Changed` has `Review`. Only `Sign-in expired` is in `danger`. `Computer offline` has one note above the list with `Try again`, because the rows share one cause; the rows are quiet and cannot be pressed.
- **The level is a menu**: `Read and write`, `Read only`, `Use another account…`, `Turn off`, each level with one line that says what it means. GitHub also has `Choose repositories…`, which opens the page of Sigo's app there.
- **A server added by URL has no `Read only`.** Each of its tools asks every time, so nothing would be left to use.
- **What the computer is signed in to and this Bot does not use** is one folded row, `Off`, with its count. Opened, each has `Turn on`.
- **`Turn on` gives `Read and write`**, like connecting does, without a question. If the Bot used another account of that service, that one goes off, and the row says so.
- **A change happens at once and its row offers `Undo`** until the page is left. There is no toast: it would cover the conversation or the next control.

### Add (P1, P3)

- **One dialog, 640px wide.** First what the computer is signed in to and this Bot does not use, with `Turn on` and `Connect another account`; then the services; `Add by URL` always at the bottom. A search field has the focus, and four kinds shorten the list: `All`, `Code`, `Planning`, `Operations`.
- **A service stands in one place.** One that is in the first group is not repeated in the second. If its sign-in expired, its button is `Reconnect`.
- **Two sign-ins of one account** are told apart by what was chosen: `zio-314, only acme-app`. Where the service does not tell, by the day it was connected: `zio-314, since Dec 23`.
- **Nothing is asked in Sigo before the browser opens.** The dialog says where to go on and waits; when the sign-in ends well it closes by itself and the new row is lit for a moment. Nobody presses `Done`.
- **The dots between the service and the computer** show which way the sign-in goes. They run while Sigo waits, are full while it is saved, and stop short when it did not arrive. With reduced motion they stand still.
- **It did not work** has one title, `Linear is not connected`, says `Nothing was changed`, and has `Try again`: cancelled, failed (with the words of the service), or the computer went away.
- **GitHub** shows its code large, and one button copies it and opens GitHub. The address is written out, because it can be entered on any device. A code that ran out has `Get a new code`. Signing in does not share repositories: GitHub asks for them when Sigo's app is installed. If it is installed nowhere, the next step is `Choose repositories`. The connection works already, so its way out is `Not now` and not `Cancel`. `Use a token instead` stays at the left.

### Add by URL

- The address, then how to sign in: `Find out for me` (chosen already), `Paste a token`, `No sign-in`. If the server does not say how, the choice changes to `Paste a token` by itself and says why.
- An error is under the address and says what to do. A command such as `npx …` is told apart from a wrong address.
- **The review shows every tool whole, in the words of the server**, and says that these are not the words of Sigo. A text that is too long has `Show full text`, and `Allow` waits for it (rule A8). `Cancel` in the first review adds nothing.
- **`Changed`** shows only what differs: changed with before and now, new, removed. `Turn off for Iris` is the way out.
- At the limit of the plan the dialog says so before anything is typed.

### In Settings

- **`Connectors` is a page of Settings**, after Models, with one group for each computer, as in Models. "Computer settings" of ADR-0110 is this page: one place shows every computer, on Web too.
- Under each connection stand the Bots that use it with their level, or `No Bot uses it`. A Bot's name opens its settings.
- Nothing is added here. The empty page asks which Bot needs one first and leads there.
- **`Disconnect…` is behind the dots.** Its question names the service, the account, the computer and every Bot that loses it with its level. The button is `danger`, and there is no `Undo` (rule D10).
- If the service does not confirm, the sign-in is gone from the computer all the same, and a note says how to end it at the service.
- `Reconnect` and `Review` open the same dialogs as in a Bot.

### In the conversation

- **Three cards**, in the shape of every card of a Bot: `Linear needs you to sign in again` with `Reconnect`, `Connect Notion for Iris?` with `Connect`, and `Turn on Notion for Iris?` with `Turn on`, when the computer is signed in already. The head shows the mark and the name of the service.
- The card stays while the browser is open, and settles into one line by itself. The Bot goes on.
- **`Not now`** lets the Bot go on without the service. A card without a way out would hold the turn.
- `⌘⏎` does not press these cards: they open another program or widen what a Bot may do.

## Rationale

- One question for each place: may this Bot use it, in the Bot; does this computer hold it, in Settings. `Turn off` can be undone and never signs anyone out, so it is close; `Disconnect` cannot, so it is far.
- The level is the only setting, so it stands on the row and not on a page of its own.

## Rejected alternatives

- **A page for each connection in a Bot.** One more step to three facts that fit on the row.
- **Ask for the level when connecting.** ADR-0110 decides it; a choice before the first use is a guess.
- **A green dot for `Connected`.** Green is an agent that is done (rule A15 and the state marks).
- **A card with a colored edge for a broken sign-in.** The words and the button are enough.
- **List every connection as a row with `Off`.** A new Bot would open with a list of things it does not use.

## Superseded old decisions

- [0051](./0051-bot-home-and-sidebar.md): `connected services` among the sections of Bot settings.
- [0135](./0135-bot-settings-one-section-pattern.md): the row of a connected service (a green dot, the account, a chevron), `Connect` on rows that are not connected, and `Remote MCP servers` under Advanced.
- [0137](./0137-bot-home-card-and-settings-forms.md): `No access`, `Read`, `Read and write` as a segmented control, the switch `Auto-approve own writes`, and the client form behind `Use an API token instead`.

## Corresponding check rules

- `design:check` draws every state of these boards; `plain-words`, `sample-data` and `answer-one-shortcut` read them.
- The marks of Notion, Vercel and Cloudflare are the paths of the vendors' own files (2026-12-26). Pending check: the same for GitHub, Linear and Sentry.
- Cloudflare asks for written permission to use its logos. Until the owner has it, its entry in the catalog has the plug (`"mark": "plug"`), and the boards keep the mark (SIGO-1366).
- Pending check before release: Vercel asks to keep the colors of its files (black or white), and Notion allows its one-color mark, in pure black or white, only where color is limited.
