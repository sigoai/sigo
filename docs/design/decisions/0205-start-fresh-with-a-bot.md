---
id: 0205
title: "A Bot starts fresh from its settings, and the card that asks for approval says so"
group: Answers (decided 2026-12-25)
date: 2026-12-25
---

# 0205 A Bot starts fresh from its settings, and the card that asks for approval says so

> Amended by [0225](./0225-a-calm-bot-chat-and-two-pages.md) (2026-12-28): `Start fresh…` is in the `⋯` menu of Bot home, and a guardrail caused by text from outside no longer leads to settings.

> 2026-12-25, for SIGO-1314. It adds to A8 of the [answering rules](../rules/answering.md).

## Background

After a Bot reads text from outside, such as a reply of a connected service, each of its changes needs an approval. This holds until its model context is empty. The chat had no way to empty it, and the card named an internal rule.

## Decision

- **The action is `Start fresh…`, in Bot settings, under Working alone.** It is next to the guardrails because it ends one cause of approvals.
- **It asks first, in one sentence**: the Bot forgets this conversation for good; the messages stay on screen; `SOUL.md`, `MEMORY.md`, skills and tasks stay as they are.
- **While the Bot answers, waits for a decision or is not connected, the button waits.** One line says for what. When that is over the button works, without another press to check.
- **After a failure the same place says what to do, and `Try again` works.** A Sigo that is too old on that computer is named as the reason. A second fresh start does no harm.
- **The card says the cause in plain words**, "received text from outside", and has `Open Bot settings`. The words are written by the client, so they are the same with an older Host daemon.
- **Desktop shows the Web chat**, so it has no drawing or code of its own.

## Rationale

P1: the person meets the problem on the card, so the card says how to end it. P4 over P1: forgetting cannot be undone, so it takes a second press.

## Rejected alternatives

- **`Start fresh` on the card.** The card is an open request, and the Host daemon refuses a fresh start until it is answered. The button could never work there.
- **Start fresh by itself after an approval.** The person would lose the conversation without asking for it.
- **Hide the row until it is needed.** The Bot home does not know if text from outside is still held, and a fresh start is also useful without it.

## Not covered

A mark in the chat at the place where the Bot forgot what is above it. The title of a card is still written by the Host daemon.

## Corresponding check rules

None. `freshStartWait`, `freshStartNotice` and `approvalCause` in `@sigo/bots` hold the states and words for Web, Desktop and the phone.
