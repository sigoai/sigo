---
id: 0050
title: "Bot chat: body text plus one kind of decision card"
group: Bots (decided 2026-12-03)
date: 2026-12-03
---

# 0050 Bot chat: body text plus one kind of decision card

> Amended by [0236](./0236-a-bot-has-more-conversations-with-its-owner.md) (2026-12-29): "the Bot session" is each Bot conversation. A card stands in the conversation where it was asked, and the list of conversations shows the red dot on that one.

> Amended by [0225](./0225-a-calm-bot-chat-and-two-pages.md) (2026-12-28): questions, guardrails and errors stand in the one card at the bottom of the conversation, and `Decline with note…` is gone: the message field takes the words.

> Amended by [0208](./0208-one-review-card-and-the-failed-question.md) (2026-12-26): a delivery is the Review card, and an error is a Question in the error style.

> **Amended 2026-12-26 by [ADR-0104](../../adr/0104-bot-as-foreman-attempts-on-the-computer.md).** A decision is one of three kinds: `Question`, `Guardrail`, `Review`. A failure is a `Question` shown in the error style, not a fourth kind.

> Amended by [0174](./0174-options-are-equal-and-answered-where-they-are-read.md) (2026-12-23): a delivery on Home only leads to its card.

> Amended by [0173](./0173-answers-that-cannot-go-wrong.md) (2026-12-23): `⌘⏎` answers only the card that has the keyboard focus, and only that card shows it.

## Background

The Bot's reports, questions, guardrail approvals, and delivery acceptance all happen inside the Bot session ([0049](./0049-bot-model.md); amended by [0236](./0236-a-bot-has-more-conversations-with-its-owner.md): inside each Bot conversation, the Main one and every Side conversation alike). The PRD's original plan added a "Decisions / Evidence" segment to the card header of a Run. To keep the interface simple, this decision moves that content into cards within the session.

## Decision

- Day to day, users see only two things: **Bot body text** and **decision cards**.
- The following three kinds of content are folded into a single collapsed line, such as "Worked for 6m ›". Expanding it shows:
  - activity lines, for example "started `safari-pay-click`" or "linked PR";
  - delegated-answer records, with a "Correct" entry point;
  - memory receipts.
- **The decision card is one component with four variants.** The same card appears in three places: the Bot session (amended by [0236](./0236-a-bot-has-more-conversations-with-its-owner.md): the Bot conversation it was asked in), the stack on Home ([0169](./0169-one-main-line-and-home.md); on mobile, queue mode, [0037](./0037-queue-mode.md)), and the phone's full-screen card page.
  - **Question**: quick options 1–3, plus free-text reply. Follows the option pattern of [0031](./0031-chat-request-card.md).
  - **Guardrail**: amber outline ([0024](./0024-pane-needs-attention-ring.md)), stating the rule that triggered it and the action to be executed as written. Buttons are "Open terminal", "Reject and explain", and "Approve". Approval requires an explicit click: on desktop it is `⌘⏎`, and a bare `⏎` does not approve. On the phone, approval cannot be done by swiping ([0014](./0014-swipe-harmless-actions-only.md)).
  - **Delivery (pending acceptance)**:
    - Header: task number, title, elapsed time, `+N −M`, and "Open terminal";
    - Body: 3–5 summary items, acceptance criteria checked one by one, tests and CI, QA screenshots or recordings, live preview, and the change list;
    - The live preview has three states: ready, not previewable (with the reason stated), and hibernated (the button becomes "Wake and preview");
    - Opening an item in the change list shows the read-only diff from [0038](./0038-changes-view.md);
    - Buttons (superseded by [0067](./0067-delivery-and-review.md): "Request changes…" and "Accept", shown only to the named reviewer; merge stays on GitHub): "Request changes…" and "Approve merge".
  - **Error**: state the failure reason, what the Bot has already tried, and where the logs are. Buttons are "Open terminal", "Try another direction…", and "Cancel task".
- **Settings card**: used for connecting services, binding repos, creating automations, and migrating environments. Configuration mainly happens through it: the user says one sentence, and the Bot replies with the matching settings card.
- **Card lifecycle:**
  - Once handled, the card collapses into one line, for example "You approved the merge · 2 min ago";
  - When it is handled on another device or in the Inbox, the original card changes to "Approved on iPhone";
  - When the premise of a card no longer holds, the card turns gray, is labeled "Expired", and its buttons are disabled;
  - Every card can be replied to directly, and the reply carries a quote and is sent to the Run for that task.
- **Local offline** shows as a strip above the input box: "MacBook offline · 2 events queued · Move to cloud environment". No card is inserted into the message stream.
- The live preview opens inside the app and injects trusted-device credentials: the desktop opens a separate window, the Web opens a new tab with one-time credentials, and the phone uses an in-app WebView.

## Rationale

- Delivery content lives on the card, so one implementation can be reused in three places. The pane card header does not need a new segment, and pure-terminal users are completely unaffected.
- Card types are consolidated into one component, and process records are collapsed by default. This makes the session read like chatting with a colleague, not like reading logs.
- High-risk actions require an explicit click. As with [0014](./0014-swipe-harmless-actions-only.md), it is better to require one more tap than to approve by mistake.

## Superseded old decisions

In the SIGO-309 PRD, the card header segment of a Bot Run, `Decisions / Evidence | Changes | Chat | Terminal`, is removed. Run details keep the existing pane card's `Terminal | Chat | Changes`.

## Corresponding check rules

Pending check: none yet; relies on design review. Boards: [`BotDecisionCard`](../BotDecisionCard.dc.html), [`DeskBotChat`](../DeskBotChat.dc.html), and [`IOSBotChat`](../IOSBotChat.dc.html) (including the full-screen decision card page `page=card`).

## Revision

- 2026-12-06: SIGO-391 Workspace collaboration. The Delivery variant is reused in Task detail and Inbox, its buttons become "Request changes…" and "Accept" for the named reviewer only, and superseded revisions turn gray like expired cards ([0067](./0067-delivery-and-review.md)).
