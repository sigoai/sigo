---
id: 0009
title: Unread is shown by bold title, not a colored dot
group: Information structure
date: 2026-11
---

# 0009 Unread shown by bold title, not a colored dot

> Amended by [0238](./0238-a-bot-has-more-conversations-with-its-owner.md) (2026-12-29): in the list of a Bot's conversations, what was answered and not opened has the green dot of `Done` beside the bold name. That dot is a state mark, not a new color for unread. Everywhere else this decision holds.

## Context

Inbox needs to distinguish unread from read without being confused with status colors.

## Decision

Unread is shown by a bold title, and read uses a secondary color; a colored dot is not used to indicate unread (amended by [0238](./0238-a-bot-has-more-conversations-with-its-owner.md): the list of a Bot's conversations adds the state mark of `Done`).

## Rationale

A colored dot would conflict with the status color semantics (see "Agent status color semantics"); the original README gave no separate rationale.

## Superseded decisions

None.

## Corresponding check rules

oxlint rule `sigo/no-unread-dot` (SIGO-147), implemented in `tooling/design-decision-rules.mjs`, set to `error` in `.oxlintrc.json`, and run with the lint step of `pnpm check`; unit tests for bad inputs and exemptions are in `tooling/tests/design-decision-rules.test.mjs`. Checks "unread does not use a colored dot": colored small dots (`rounded-full` + fill color + ≤12px), or `*Dot` / `*Badge` components, controlled by an unread condition (`unread*`, `!x.read`), raise an error. Scope is the web / mobile / desktop render-layer source (including the component library `ui/`), excluding tests and generated artifacts.
