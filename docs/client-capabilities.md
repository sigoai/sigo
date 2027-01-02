# Client Capabilities

What each Sigo client must do under [ADR-0098](./adr/0098-web-workbench-through-the-relay.md). Core capabilities are required on all three clients. The rest may differ, and this list records the reason.

`Present` means that an implementation exists and that `tooling/check/core-capabilities.mjs` names tests that prove it. `pnpm check` fails when such a test is gone or skipped, but does not run the real-core and Desktop ones.

## Core

| Capability                                 | Web     | Mobile  | Desktop |
| ------------------------------------------ | ------- | ------- | ------- |
| Inbox: see and answer what needs you       | Present | Present | Present |
| View a live terminal                       | Present | Present | Present |
| Take control and type, including CJK input | Present | Present | Present |
| Chat: read a conversation and reply        | Present | Present | Present |
| Review code changes                        | Present | Present | Present |
| Recover from network loss, sleep, restart  | Present | Present | Present |

Chat includes the `/` menu with the commands and skills that Claude Code, Codex, Antigravity, OpenCode, or Pi has in the terminal's folder, and Codex's `$` menu with its skills. Both are the same on all three clients ([decision 0204](./design/decisions/0204-chat-commands-and-skills-from-the-agent.md)). A terminal on a Remote machine has no Chat yet, so it has no menu either.

## Allowed differences

| Capability                           | Web              | Mobile            | Desktop           | Reason                                                                                                                                                                                                         |
| ------------------------------------ | ---------------- | ----------------- | ----------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Spaces, tabs, and splits editing     | Yes, wide window | No split editing  | Yes               | A phone shows one terminal at a time.                                                                                                                                                                          |
| Files rail and file Peek             | Yes              | Not required      | Yes               | These are large-screen tools.                                                                                                                                                                                  |
| Scratch, terminal Peek               | Yes              | Not required      | Yes               | These are large-screen tools.                                                                                                                                                                                  |
| Several accounts that stay signed in | No               | Yes, one in use   | No                | A phone goes between home and work ([decision 0243](./design/decisions/0243-the-phones-side-menu-and-several-accounts.md)).                                                                                    |
| Local use without an account         | No               | No                | Yes               | Only Desktop runs beside the local Host daemon.                                                                                                                                                                |
| Push notifications                   | Not planned      | Yes               | Local notices     | Mobile owns push delivery.                                                                                                                                                                                     |
| Shortcuts such as Command-W          | Other keys       | Hardware keyboard | Yes               | A page cannot safely claim keys the browser reserves.                                                                                                                                                          |
| Workspace Tasks and their comments   | Yes              | Not yet           | Yes, the Web page | Mobile has no page for a Workspace Task ([ADR-0112](./adr/0112-task-comments-threads-and-per-person-updates.md)).                                                                                              |
| Find in view in a list of Tasks      | Yes              | Not yet           | Yes, the Web page | It belongs to the List and the Kanban of a Workspace, which Mobile does not have. The page of a Project shows Outcomes and has no list to look in ([decision 0281](./design/decisions/0281-find-in-view.md)).  |
| Mentions in a Task: red dot and card | Yes              | Not yet           | Yes               | A mention marks `Tasks` in the sidebar. The card and `Updates` belong to the Workspace pages, which Desktop shows from the Web and Mobile does not have.                                                       |
| `https://` links to an Explainer     | Yes              | Opens the browser | Opens the browser | Mobile opens an Explainer link that it receives, such as `sigo://workbench/edgex/explainers/<id>`. The phone gives only the decisions of a Bot to the app ([ADR-0136](./adr/0136-the-path-names-the-page.md)). |

## The window on Web and Desktop

Web and Desktop share the signed-in window layout, sidebar, tabs, menus and agent groups ([decision 0272](./design/decisions/0272-the-browser-has-the-desktop-window.md)). Web opens the last location, then a Space on the most recently online trusted computer, then Workspace Tasks, then first use, taking the first available destination. A trusted computer that is offline keeps its last known Spaces visible. The browser asks for approval only when a person chooses a computer. Settings holds the computer list, quota and account actions. The following differences are intentional.

| What                                                 | Web                                       | Desktop                        | Reason                                        |
| ---------------------------------------------------- | ----------------------------------------- | ------------------------------ | --------------------------------------------- |
| Where the filter by computer starts                  | All computers                             | The computer that it runs on   | A browser sits at none of the computers.      |
| Names of computers                                   | Always the real name                      | `This computer` for its own    | The same.                                     |
| `General` in Settings                                | No                                        | Yes                            | It sets up the computer that Desktop runs on. |
| Devices in Settings                                  | A page for each computer                  | The computer that it runs on   | Access belongs to one computer.               |
| The dialog for a device that waits                   | Names the computer that is asked          | Is for the computer it runs on | A browser sits at none of the computers.      |
| `Add phone…` in the menu of the person               | No                                        | Yes                            | A computer makes the code.                    |
| Window controls, menu bar, app updates, native menus | No; the same menu entries are in the page | Yes                            | A page has none of them.                      |

A local owner can list and restore revoked devices with `sigo device list` and `sigo device restore` on the computer. A trusted browser sees current devices and requests.

Desktop keeps a Space icon on the Mac where it was chosen. Web assigns a mark locally. [ADR-0134](./adr/0134-the-computer-owns-the-space-icon.md) moves that choice to the computer in SIGO-1605.

## Bots

A Bot's Tasks are Local Tasks, kept on one computer. Web and Mobile read them through the relay. A `Review` card and a failed `Question` have the same content and actions on every client, and an answer on one settles them on the others ([decision 0208](./design/decisions/0208-one-review-card-and-the-failed-question.md)). A question or a Guardrail of an agent that works for a Bot is answered in the Bot conversation on every client, and what the Bot answered itself can be corrected there. Mobile has no card for it elsewhere: `Bots` marks the Bot in red, and after an answer the row `Next` leads to a Bot that waits, once no agent does. Of a computer that this client has not read since it started, Web and Mobile show no Local Tasks at all.

| Where it is shown          | Web                          | Mobile        | Desktop                      |
| -------------------------- | ---------------------------- | ------------- | ---------------------------- |
| In the Bot conversation    | Yes                          | Yes           | Yes, the Web page            |
| Away from the conversation | Over the page, from `Agents` | No            | Over the page, from `Agents` |
| From a notification        | No push                      | Opens it only | Opens it only                |

While the computer cannot be reached, all three say `Computer offline` and take no answer. An answer is never kept to be sent later; a message to the Bot is.

### A Bot's conversations

A Bot has its Main conversation and any number of Side conversations with its owner, each with its own content ([ADR-0116](./adr/0116-work-on-a-task-is-answered-on-the-task.md), [decision 0238](./design/decisions/0238-a-bot-has-more-conversations-with-its-owner.md)). The computer keeps them, so a conversation begun on one client is in the list of the others.

| What                                                 | Web                                   | Mobile                                   | Desktop                            |
| ---------------------------------------------------- | ------------------------------------- | ---------------------------------------- | ---------------------------------- |
| The list, `New conversation`, a Side conversation    | Yes, `Conversations` in Bot home      | Yes, a page for each                     | Yes, the Web page                  |
| An address for each conversation                     | `?conversation=<id>`, reload and Back | A page of the app, Back; a push opens it | Kept in the route of the Bot's tab |
| A draft for each conversation                        | Yes, on this device                   | Yes, until the app is closed             | Yes, on this device                |
| Not read, for each conversation and on the Bot's row | Yes                                   | Yes                                      | Yes                                |
| Rename, archive and delete a Side conversation       | From its row and from its name        | Yes                                      | Yes, the Web page                  |

The sidebar keeps one row for each Bot on every client. A link to a decision opens the conversation that its card is in. A link to one message, as a Bot writes it for what it found, opens the conversation there on every client, lights the message for a moment, and says so when it is gone. In the chat of the same Bot it opens in place; elsewhere it opens in the browser. On Desktop such a card has no place of its own outside of the conversation: the row of the Bot is bold, and the row of the conversation in `Conversations` has the red dot and opens it. A push about a card in a Side conversation names that conversation, and pushes stay grouped by Bot. An address that names a conversation the Bot does not have leads to the Main conversation and says so. The Main conversation, a Routine conversation and an Outside conversation cannot be renamed, archived or deleted, and the computer refuses it from any client. A conversation that is archived or deleted on one client is so on all of them; the next message brings an archived one back. While the computer is offline, none of the three is offered.

### Messages while the computer is offline

Every client takes words while the computer of the Bot, the Cloud computer or its own connection is away, and keeps them on the device ([decision 0277](./design/decisions/0277-every-message-to-a-bot-has-an-outcome.md)). They go in their order once the computer answers, each once. After six hours the owner is asked first. Images, files and answers to a card need the computer.

| What                                           | Web                               | Mobile                                   | Desktop                                   |
| ---------------------------------------------- | --------------------------------- | ---------------------------------------- | ----------------------------------------- |
| Kept until the computer has it, over a restart | Yes, in this browser              | Yes, on this phone                       | Yes, on this Mac, for a Bot elsewhere too |
| `Edit`, `Cancel`, `Undo`                       | Yes                               | Yes, also in the menu of the message     | Yes, the Web page                         |
| Sent without opening the Bot                   | Yes, while a page of Sigo is open | Yes, while the app is open               | Yes, while the window of Sigo is open     |
| Sent while closed or in the background         | No                                | No                                       | No                                        |
| Says before sign-out how many are deleted      | Yes                               | Yes, also before another account is used | Yes, in the menu and in Settings          |

None of them wakes a Cloud computer that sleeps. Revoking a device deletes what it keeps for that computer.

### What becomes of a message that the computer has

The computer decides it, and all three clients show the same words: Web, Mobile, and the Web page in Desktop ([decision 0277](./design/decisions/0277-every-message-to-a-bot-has-an-outcome.md)).

- A message that meets a limit, a sign-out, a missing model or a paused Bot waits and goes on by itself. Until then it has `Edit` and `Cancel`, also from a client that did not write it.
- A message that is sent while the Bot works reaches the work after the tool that runs. One that is sent while an answer is written is answered next.
- The answer of an API model, Claude Code and Codex shows as it is written. Antigravity does not say whether it ran a tool of its own, so its answer shows when it is complete.
- One line says in plain words what the Bot does now.
- An answer that nobody has read ten seconds after it ended sends a push to the phone. Web has no push, and Desktop marks the row of the Bot.

### What a Bot remembers

The computer keeps what a Bot changed in Memory and what can be undone, so Web, Mobile and the Web page in Desktop show the same lines under a turn: `Remembered:`, `Corrected:` or `Forgot:` with `Undo`, and `Undone:` after it ([decision 0277](./design/decisions/0277-every-message-to-a-bot-has-an-outcome.md)). `Undo` goes on every client when the note was changed again. While the computer is offline, nothing can be undone.

### Images and files in a Bot conversation

The computer takes images and files for a message of the owner, with or without words, and keeps them with the message ([ADR-0124](./adr/0124-a-bot-conversation-takes-images-and-files.md)). A PNG, JPEG, GIF or WebP that it can decode is an image; anything else is a file, whatever it is called. The Bot reads a text file with a tool, in parts, and cannot open any other. Web and Desktop show them with their message, also in an Outside conversation: a picture opens in full and can be saved, and a file is only saved, never opened. On Web, Desktop and Mobile the owner can remove a picture or a file for good, and with it the session files of Claude Code and Codex that may hold it; when Sigo cannot do that, a line says that the CLI may keep a copy. The place then says why it is empty, also when the computer removed an old one to make room (4 GiB for the owner and 1 GiB for the Outside conversations of a Bot). They send images and any other file with their messages: pasted, dropped on the conversation or chosen from `+`, up to 10 of 20 MB each, but no folder. They wait in the field on that device while the computer is offline, and are gone when the app is reloaded. Mobile shows them the same way, and sends up to as many from the photo library, the camera, the clipboard or the files of the phone, each as it is there; only a photo of the library in a form that no computer takes, such as HEIC, becomes a JPEG of the same size. A picture that the computer cannot read stands in the field as a file. Whether the Bot sees an image depends on its model: an API model that takes images does, Claude Code does from 2.1.0 and Codex from 0.180.0, and Antigravity does not. A Bot that cannot see is told that an image came, and says so; the owner reads it above the message field and under the last message with a picture, with `Change model`. In the Lark and Telegram direct chats the pictures and files of a message and of the message that it quotes arrive the same way, and what is not taken is answered with one sentence. When that sentence points to Sigo and nothing else came with the message, the message stands in the conversation with the reason, and the Bot is not asked. A Bot can hand what came to its conversation to a coding agent with a Task: the agent reads copies outside its Worktree, also of what is added when the Bot starts, restarts or sends back the work, which go when its Attempt ends. The page of the Task on Web, Desktop and Mobile lists them for the owner only, with the ones that are not there and why, and saves one. A Task that is proposed in an Outside conversation names its files on the card, and the agent can get them only after `Start`. It needs Environment protocol 11, so an older client or computer shows `Update needed`.

### Lending a terminal to a Bot

The computer decides whether a terminal can be lent and holds the loan; every client asks it and shows the same words ([decision 0209](./design/decisions/0209-lent-terminals-stay-with-agents.md), [ADR-0104](./adr/0104-bot-as-foreman-attempts-on-the-computer.md)).

| Capability                             | Web                               | Mobile                                     | Desktop                                               |
| -------------------------------------- | --------------------------------- | ------------------------------------------ | ----------------------------------------------------- |
| Lend a terminal                        | From an `Agents` row and the pane | From the row's sheet and the terminal menu | From an `Agents` row, the tab menu and the pane title |
| Take back                              | The same places                   | The same places                            | The same places                                       |
| Pick a terminal that a Bot proposes    | In the Bot conversation           | In the Bot conversation                    | In the Bot conversation, the Web page                 |
| Read and edit the Task the Bot drafted | In the Bot conversation           | In the Bot conversation                    | In the Bot conversation, the Web page                 |

Known limits, the same on all three:

- The computer has to be reachable. Web and Mobile show `Computer offline` and can neither lend nor take back until it is. The loan goes on meanwhile.
- A Bot looks after terminals on its own computer only, and not on a Remote machine.
- Sigo has to be able to tell which conversation is open. It cannot for a Codex that was not started from Sigo, or for an agent version it does not know.
- Whether an agent skips permission prompts is known from its last turn, for Claude Code and Codex. Otherwise the client says that the agent may act without asking.

### Routines

Open a Routine in Bot settings to see what starts it, its instructions and what happened, newest first. A hit that is still waiting has no conversation yet. Once it starts, it has its own private conversation. The computer keeps the report, a quiet outcome, a failure with a next step, or the reason it is waiting or was superseded ([decision 0233](./design/decisions/0233-a-routine-has-a-page-and-each-time-a-conversation.md)).

| Capability                           | Web                                 | Mobile                                    | Desktop       |
| ------------------------------------ | ----------------------------------- | ----------------------------------------- | ------------- |
| Read history and open a conversation | Yes, including replies and cards    | Yes                                       | Same Web page |
| Open a report from Main              | Yes, one line per report            | Yes                                       | Same Web page |
| Reply, steer or stop                 | Yes, in the original conversation   | Yes                                       | Same Web page |
| Start now and switch on or off       | Yes, when the computer is available | Yes, online only                          | Same Web page |
| Create, edit or delete               | Yes                                 | Ask the Bot and confirm its Settings card | Same Web page |

On a phone, open the Bot's Settings and choose Routines. A report notification opens the conversation for that start. A phone has no Routine editor. While the computer is offline, switching, starting and replying are unavailable. Nothing is queued.

In a paired Telegram or Lark direct chat, quote the report to reply in its Routine conversation. On Lark a thread under the report does the same, and the answer is in that thread. A message that quotes no message of the Bot goes to Main, or to the Side conversation of its topic: on Lark a topic under a message of the owner, on Telegram any topic of the private chat, which the owner turns on for the bot in BotFather. A quiet hit stays in the history and sends no notification.

Opening the conversation marks its report as read. A report link in Main stays out of the Bot's model context. A reply keeps the original permissions, so a Webhook without a verified signature can still only propose a Task. Conversations with an owner reply stay available beyond the latest 100 starts until the Routine is deleted.

When the computer goes offline, a page already open keeps its last results. Start now is unavailable and nothing is queued on the device. A Webhook requires a call that the computer can reuse.
