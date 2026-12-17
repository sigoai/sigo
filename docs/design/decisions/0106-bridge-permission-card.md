---
id: 0106
title: "Chat bridge permission requests: the request card shows the tool row with its change, and options come from the protocol"
group: Chat view (decided 2026-12-10)
date: 2026-12-10
---

# 0106 Chat bridge permission requests: the request card shows the tool row with its change, and options come from the protocol

> Superseded by [ADR-0086](../../adr/0086-chat-view-over-the-agents-own-program.md) (2026-12-17): the Chat bridge is removed. agy permission requests are read from its screen and answered with its own keys, like every other agent.

## Background

A Chat bridge ([ADR-0012](../../adr/0012-chat-view-from-agent-transcripts.md)) receives the agent's permission requests as structured data (ACP `session/request_permission`): the tool call, its target path and change, and the options to offer. A transcript terminal's request card ([0031](./0031-chat-request-card.md), [0092](./0092-request-card-answered-elsewhere.md)) only has the Inbox question, so it shows keys or "Handle in terminal". Boards [RequestCard](../RequestCard.dc.html), [ChatToolRow](../ChatToolRow.dc.html).

## Decision

- **Options mode with the protocol's options.** The card lists the request's options in the protocol's order, keyed `1`, `2`, …, with the protocol's own names (`Allow`, `Deny`). Nothing is renamed, merged or highlighted.
- **The tool row inside the card.** Between the question and the options, the card shows the tool call's Chat row (icon, label, path, `+N −N`), already open to its change for an edit. It is the same row the thread shows, so nothing new needs reading. It has no status mark, since the card itself is the status, and no `Open diff`, since the file does not have the change yet.
- **Answers go through the terminal.** Each option sends its key through Quick reply. The bridge's terminal reads that key, and the keyboard can answer the same way. Inbox's request identity settles the card on every device: the first answer wins, and a later answer from another device finds the request handled and sends nothing.
- The row in the thread above the card keeps its running state until the tool ends.

## Rationale

The question alone ("Allow Write hello.txt?") does not say what will change, and deciding without the diff is the exact case the card exists to prevent. Reusing the tool row keeps one visual language for tools. Reusing Quick reply keeps one path for answers, with its currency check and record of who answered, so the bridge needs no second way to settle requests.
