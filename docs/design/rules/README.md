# Design rules by topic

A rules page says what holds **now** for one topic, on one page. A [decision](../decisions/README.md) says why something was chosen and what it replaced, and is never needed to draw a screen of a topic that has a page here.

| Topic                                     | Covers                                                                                                                                                                             |
| ----------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [Answering and approving](./answering.md) | Answers to agents, Bots and people. Reads together 0008, 0013, 0014, 0031, 0050, 0053, 0057, 0092, 0116, 0117, 0131, 0141, 0169, 0173 and 0174, as far as they are about answering |

A topic without a page still lives in the decisions. This is the first page, made as a sample; the others follow if it works.

## Keeping a page true

- A decision that changes a topic with a page **changes the page in the same commit**. If the two disagree, that is a bug: the newer decision holds until it is fixed.
- A page holds only what is true now. No history, no "used to", no struck-out rules.
- A rule is one or two sentences someone can check by looking at a board. If it needs a paragraph, the rest belongs in the decision.
- Rules keep their number. A removed number is not used again, so a review can cite `A8`.
- A rule that a machine can check gets a check in [`tooling/design/src/check`](../../../tooling/design/src/check), named in the page.
- What is not settled is listed at the end of the page, not decided quietly.
