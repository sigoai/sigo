---
id: 0013
title: Quick reply
group: Reply and take-control
date: 2026-11
---

# 0013 Quick reply

## Context

On a phone, users must be able to reply to an agent's request without entering the terminal.

## Decision

Quick reply: long-press in Inbox or a lock-screen notification expands it, showing the last few lines of the terminal and letting you send keys or text directly. Keys do not highlight any option; no TUI option semantics are inferred.

## Rationale

The original README did not list a rationale separately.

## Follow-up revisions

[0036](./0036-mobile-inbox-summary-cards.md): In Inbox, the summary cards for Needs you items carry the keys directly; long-press is used only to view the end of the terminal. Lock-screen notifications are unchanged.

## Superseded decisions

None.

## Corresponding check rules

Pending checks: no automated check yet; relies on design review.
