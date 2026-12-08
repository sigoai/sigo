---
id: 0047
title: Interrupted terminals and resume
group: Pane card (decided 2026-12-03)
date: 2026-12-03
---

# 0047 Interrupted terminals and resume

## Background

After a computer restart or loss of the host process, core records why the terminal was lost (`stopped_by_restart`, `holder_lost`). `keep` only replaces the lost program with a shell and does not re-run the original command. Users need to pick up the original Agent conversation (SIGO-279 candidate, depends on SIGO-255).

## Decision

- The pane does not disappear. Its picture keeps the last frame and is dimmed, and at the bottom an "Interrupted" card shows the reason, the time, and the original directory.
- The primary button "Resume Claude conversation" opens a new terminal in the original directory and original pane position, running this agent's resume command. The session id comes from the transcript that the chat view already reads. The secondary button is "Open shell in original directory".
- The first version supports Claude Code and Codex. When the agent cannot be recognized or no session can be obtained, only "Open shell in original directory" is offered, with the note "No resumable conversation found".
- The same item is also listed under "Needs you" in the Inbox, with the same action. On the phone's terminal page, the input bar is replaced by the same card.

## Rationale

Resume is the core of Sigo's "continue the work". Putting the reason and the action where the user was already looking means no separate entry point is needed.

## Superseded old decisions

None.

## Corresponding check rules

Pending check: none yet. Boards: MainInterrupted, IOSTerminal.
