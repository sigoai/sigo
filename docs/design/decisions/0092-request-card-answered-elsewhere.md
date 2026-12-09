---
id: 0092
title: "Request card answered elsewhere: turns neutral, says who answered and what, then leaves"
group: Chat view (decided 2026-12-09)
date: 2026-12-09
---

# 0092 Request card answered elsewhere: turns neutral, says who answered and what, then leaves

## Background

[ADR-0012](../../adr/0012-chat-view-from-agent-transcripts.md) lets any device answer a request; the first answer wins and settles it everywhere. Without a settled state, the [request card](../RequestCard.dc.html) on the other devices vanishes as the user reaches for an option, and they cannot tell whether their tap went through.

## Decision

- When a request is answered somewhere else (another device, or keys typed in the terminal), the card stays in place for a moment, settled:
  - the attention tint and ring become `fill-faint` and `line-hair`;
  - the header reads `Answered on <device> · just now` (or `Answered in the terminal`) with a `status-done` check;
  - the question dims to `fg-subtle`, and the chosen option shows under it with its key.
- Header and question keep their size and type, so it reads as the same card; the options collapse to the one chosen answer. The card then leaves with the standard exit motion ([0020](./0020-motion-by-tokens.md)).
- A tap that arrives after the request settled is dropped; the settled card is the feedback.

## Rationale

The first-answer-wins rule is invisible unless the losing device shows the winner. Keeping the header and question in place and only swapping the tint makes the change readable without a toast.

## Superseded old decisions

None.

## Corresponding check rules

Pending check: no automated check yet; relies on design review.
