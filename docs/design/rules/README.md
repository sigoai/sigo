# Design rules by topic

A rules page says what holds **now** for one topic, on one page. A [decision](../decisions/README.md) says why something was chosen and what it replaced, and is never needed to draw a screen of a topic that has a page here.

| Topic                                       | Covers                                                                                                                      |
| ------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| [Answering and approving](./answering.md)   | Answers to agents, Bots and people                                                                                          |
| [Main window](./main-window.md)             | The frame of every Desktop and Web page: sidebar, cards, title rows, notices, menus, empty and loading pages                |
| [Dialogs, forms and settings](./dialogs.md) | Everything that asks for something in a window over the page, and both settings windows                                     |
| [Projects](./projects.md)                   | The page of a Project that a Bot moves forward: its parts, who sees what, narrow windows, the keyboard. Proposed, not built |
| [Phone and tablet](./phone.md)              | iOS, iPadOS and Android: places, the list of agents, rows, cards, buttons, sheets, notifications                            |
| [Words and marks](./words-and-marks.md)     | Copy, numbers, times and state marks on every platform                                                                      |
| [Text sizes](./text.md)                     | The size of text in the Web app and on the Desktop and Web boards, by role                                                  |
| [Sample data](./sample-data.md)             | The people, computers, questions and numbers all boards share                                                               |

A topic without a page still lives in the decisions: the conversation view, Tasks, Documents and Explainers have none yet.

## Keeping a page true

- A decision that changes a topic with a page **changes the page in the same commit**. If the two disagree, that is a bug: the newer decision holds until it is fixed.
- A page holds only what is true now. No history, no "used to", no struck-out rules.
- A rule is one or two sentences someone can check by looking at a board. If it needs a paragraph, the rest belongs in the decision.
- Rules keep their number. A removed number is not used again, so a review can cite `A8`.
- A rule that a machine can check gets a check in [`tooling/design/src/check`](../../../tooling/design/src/check), named in the page.
- What is not settled is listed at the end of the page, not decided quietly.
