---
id: 0035
title: "Summary card: when a card is too small, swap the TUI for a summary"
group: AI workbench experience (decided 2026-11-27)
date: 2026-11-27
---

# 0035 Summary card: when a card is too small, swap the TUI for a summary

## Background

When several agents run at the same time, having more than 4 panes is the norm. [0022](./0022-pane-card-geometry.md) only narrowed the card gap from 6 to 4, and once the terminal font shrinks it is effectively unreadable. Existing terminals and agent tools only shrink the picture; Sigo has to do better here.

## Decision

- **Automatic switch**: when a card is narrower than 60 columns or shorter than 8 rows, the card body swaps from TUI to summary; growing back above the threshold returns to TUI. The header, status, and amber outline do not change (same as [0028](./0028-chat-shell-unchanged.md)).
- **Manual overview** (superseded by [0266](./0266-every-pane-of-a-space-is-two-keys-away.md)): ⌘- enters overview, which switches all cards to summary so every agent can be scanned at a glance. Press ⌘- or esc again to exit.
- **Summary content**: status, title, last line (replaced by the question text `status.msg` when in Needs you state), elapsed time, and worktree. Once the changes view ships, `+N −M` is added next to elapsed time (see [0038](./0038-changes-view.md)); before that it is not shown and leaves no placeholder.
- **Source of the last line**: agents with a chat record take the assistant's last paragraph ([ADR-0012](../../adr/0012-chat-view-from-agent-transcripts.md)); plain shells take the last non-empty line of terminal output.
- iPad two-column layout follows the same rule.

## Rationale

A shrunken TUI keeps only its shape, not its information. A summary card compresses each agent into "what it is doing, and does it need me", so the text stays readable even with many panes. Above the threshold it is still the original TUI, so terminal columns are not sacrificed.

## Superseded old decisions

None. The spacing rule in 0022 is kept.

## Corresponding check rules

Pending check: no automated check yet; relies on design review.
