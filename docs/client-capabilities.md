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

| Capability                           | Web              | Mobile            | Desktop           | Reason                                                                                                                                                        |
| ------------------------------------ | ---------------- | ----------------- | ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Spaces, tabs, and splits editing     | Yes, wide window | No split editing  | Yes               | A phone shows one terminal at a time.                                                                                                                         |
| Files rail and file Peek             | Yes              | Not required      | Yes               | These are large-screen tools.                                                                                                                                 |
| Scratch, terminal Peek               | Yes              | Not required      | Yes               | These are large-screen tools.                                                                                                                                 |
| Local use without an account         | No               | No                | Yes               | Only Desktop runs beside the local Host daemon.                                                                                                               |
| Push notifications                   | Not planned      | Yes               | Local notices     | Mobile owns push delivery.                                                                                                                                    |
| Shortcuts such as Command-W          | Other keys       | Hardware keyboard | Yes               | A page cannot safely claim keys the browser reserves.                                                                                                         |
| Workspace Tasks and their comments   | Yes              | Not yet           | Yes, the Web page | Mobile has no page for a Workspace Task ([ADR-0112](./adr/0112-task-comments-threads-and-per-person-updates.md)).                                             |
| Mentions in a Task: red dot and card | Yes              | Not yet           | Yes               | A mention lights `Workspaces` on every page. The card and `Updates` belong to the Workspace pages, which Desktop shows from the Web and Mobile does not have. |

## Bots

A Bot's Tasks are Local Tasks, kept on one computer. Web and Mobile read them through the relay. A `Review` card and a failed `Question` have the same content and actions on every client, and an answer on one settles them on the others ([decision 0208](./design/decisions/0208-one-review-card-and-the-failed-question.md)). A question or a Guardrail of an agent that works for a Bot is answered in the Bot conversation on every client, and what the Bot answered itself can be corrected there. On `Home`, Mobile answers a question on its card and opens the conversation for a Guardrail. Of a computer that this client has not read since it started, Web and Mobile show no Local Tasks at all.

| Where it is shown          | Web                                       | Mobile        | Desktop                                   |
| -------------------------- | ----------------------------------------- | ------------- | ----------------------------------------- |
| In the Bot conversation    | Yes                                       | Yes           | Yes, the Web page                         |
| Away from the conversation | Over the page, from `Next that needs you` | On `Home`     | Over the page, from `Next that needs you` |
| From a notification        | No push                                   | Opens it only | Opens it only                             |

While the computer cannot be reached, all three say `Computer offline` and take no answer. Nothing is kept to be sent later.

### The first Bot

The computer says whether it has no Bot yet, and names the one that the first message makes; clients invent nothing ([ADR-0118](./adr/0118-a-bot-from-the-first-use-and-trust-in-steps.md)). Opening its page makes no Bot and starts no Bot work.

| Capability                        | Web                                     | Mobile  | Desktop                                                           |
| --------------------------------- | --------------------------------------- | ------- | ----------------------------------------------------------------- |
| Write to it, and choose its model | From its row in Bots, which opens first | Not yet | From its row in Bots, which opens first; its page is the Web page |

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
