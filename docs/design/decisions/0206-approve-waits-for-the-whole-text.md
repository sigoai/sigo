---
id: 0206
title: "Approve waits until the whole text of a request was shown"
group: Answers (decided 2026-12-25)
date: 2026-12-25
---

# 0206 Approve waits until the whole text of a request was shown

> 2026-12-25, for SIGO-1266. It makes A8 of the [answering rules](../rules/answering.md) exact.

> 2026-12-31: on the cards of a Bot and its agents, a long text is no longer cut. It scrolls inside the card, and `Approve` waits for its end ([0265](./0265-a-long-request-scrolls-inside-its-card.md)). The cut and `Show full text` stay for the job of a proposed Bot and the tools of a connector.

## Background

A guardrail card showed the first 400 characters of a tool call as one line of JSON, without a mark. A long value in front could push the command out of the text that the user approved.

## Decision

- **Each value has a name and its own block**: the command, the destination URL, the MEMORY.md entry. The one that decides what happens is first.
- **A value over 12 lines or 600 characters is cut, with a mark** that says how much is missing. One button, `Show full text`, opens all values of the card.
- **Until then `Approve` and its key do nothing**, and a line above the buttons says why. Declining never waits.
- **Characters that draw nothing or change the direction of text are shown as code points**, as in `\u{202e}`.
- **A device that cannot show the whole text cannot approve.** The Host daemon refuses the answer of an older client whose text was cut, and a newer client does not offer `Approve` for text that an older Host daemon may have cut.
- **The card of a coding agent shows the tool call, not only the agent's words for it** (SIGO-1230): the command, the patch or every value of the call, then the agent's description, named as such. The rules read the command too. A card about the time limit also shows the request that waits in the terminal, because `Approve` answers it. If nothing waits there, `Approve` types nothing.
- **A request of a coding agent that Sigo cannot read has no `Approve`**, and the Bot does not answer it by itself. It can be declined, or read in the terminal.
- **The same holds for the tools of a remote MCP server**, at the first review and after a change. After a change the review shows the approved text and the text now.

## Rationale

P4 over P1: one more press on a rare long request costs less than an approval of something that was not on the screen.

## Rejected alternatives

- **A box that scrolls inside the card.** Text below its edge looks the same as text that is not there.
- **Always show everything.** A skill can be thousands of lines, and `Approve` would be far from the question.

## Not covered

The confirmation cards of Routines.

## Corresponding check rules

None. `reviewApproval` in `@sigo/bots/contract` decides it for Web, Desktop and the phone.
