---
id: 0038
title: 'Changes view: add "Changes" to the card body'
group: AI workbench experience (decided 2026-11-27)
date: 2026-11-27
---

# 0038 Changes view: add "Changes" to the card body

> Partly superseded by [0095](./0095-ios-view-switch-in-title-menu.md) (2026-12-09): on the phone, `Terminal | Chat | Changes` moved from a segmented control into the title menu. Desktop is unchanged. Since [0139](./0139-ios-view-switch-in-more-menu.md) (2026-12-15), the phone opens `Changes` from `More`.

## Background

What users ultimately care about is what the agent changed. The card body currently has only `Terminal | Chat` ([0025](./0025-pane-card-header.md)). The repository projection ([ADR-0009](../../adr/0009-repository-projection.md)) does not run `git status` or read diffs, for performance and safety reasons.

## Decision

- The card header segmented control expands to `Terminal | Chat | Changes`. The changes view shows uncommitted changes in that worktree relative to HEAD.
- **Read-only**: view diffs and jump to files. No staging, discarding, committing, or reverting.
- After launch, summary cards and the card header show `+N −M` persistently, next to elapsed time.
- **Phone**: first list the changed files and each file's `+N −M`. Tapping into one shows that file's unified diff. No side-by-side view.
- States: no changes; not in a repository; binary or oversized files are not previewed (the list marks them "binary" or "oversized"; oversized files keep their line counts, while binary files show no count if git provides none); read timeout (retryable, does not interrupt the terminal). Board MainChanges has the `changes` axis, and IOSChanges has the `changes` axis (added 2026-12-03).
- Data prerequisite: revise ADR-0009 first. Compute only for visible cards, on demand, with `--no-ext-diff --no-textconv`, keeping ADR-0009's safety arguments and timeouts. On failure the changes are empty and the UI is not interrupted.

## Rationale

Sigo is positioned as a way to watch over agents and pick up work, not as an IDE. Read-only avoids a heavier UI and accidental operations; code changes are left to the agent or the terminal.

## Superseded old decisions

None.

## Corresponding check rules

Pending check: no automated check yet; relies on design review.
