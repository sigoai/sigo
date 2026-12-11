---
id: 0121
title: "Background work in Chat runs until its notice: a background command or monitor stays running after its call returns, the agent's own stop ends it, and the fold line counts what still runs"
group: Chat view (decided 2026-12-11)
date: 2026-12-11
---

# 0121 Background work in Chat runs until its notice: a background command or monitor stays running after its call returns, the agent's own stop ends it, and the fold line counts what still runs

> 2026-12-11, asked for by the owner: background tasks, commands and subagents "are not handled well in Chat". A survey of the local Claude Code transcripts found 149 background commands, 138 background subagents, 9 monitors and 12 `TaskStop` calls; Claude Code now sends most subagents to the background on its own.

## Background

- **A background command read as finished at once.** Claude Code answers a background `Bash` call immediately ("Command running in background with ID: …"), and its result records the task id (`backgroundTaskId`). Chat took that answer as the command's output: the row said `Exit 0` and showed Claude Code's instructions to itself, while the command was still running. The finish came later as a separate notice that the row did not know about, so a failed run kept `Exit 0` on its row.
- **Monitors were noise.** A `Monitor` call's row named the first line of its script, read `done` at once, and each event the monitor reported became a `stopped` notice that dropped the event itself.
- **The agent's own stop left no trace.** `TaskStop` ends a background task without a finish notice, so the call it stopped would never end.
- **Background work vanished behind the fold.** When the turn ended, the running subagents and commands folded into `Worked for 12s` with nothing saying they still ran ([0102](./0102-chat-finished-turns-fold-their-work.md)).

Boards: [ChatThread](../ChatThread.dc.html), [ChatToolRow](../ChatToolRow.dc.html).

## Decision

- **A background command or monitor stays running until its finish.** Its row keeps the running dot and reads `Running in the background`; its body footer says the same. The finish notice that names the call ends it: `Finished in the background`, or the notice's own words when it failed. Claude Code's answer to the call is not shown as output.
- **The agent's own stop ends it.** A `TaskStop` naming the task's id marks the call (a command, a monitor or a background subagent) `Stopped`, as a stop by the user does.
- **A monitor's row names its description**, and each event it reports keeps the event as the notice's two-line preview. An event finishes nothing; only the monitor's own end does.
- **The fold line counts what still runs.** A finished turn whose background work is still running reads `Worked for 12s · 2 running in the background`; the count drops as notices arrive.
- **Notices stay where they arrived** ([0089](./0089-chat-message-blocks.md)), including mid-turn while the turn's calls are behind the live row ([0120](./0120-chat-working-text-only-and-settings-after-the-turn.md)): the notice is what the agent was told, so it is part of the turn's text.

## Rationale

- A row should say what is true now. A command that is still running must not read `Exit 0`, and the evidence (the task id, the notice that names the call, the stop that names the task) is all in the transcript.
- The fold line is the only thing left of a finished turn; it is the one place that can say work is still going on without adding a row.

## Not decided here

- Reading a background command's output file. Chat shows its finish but not its output; the output stays in the terminal.
- Hiding `TaskStop`, `TaskOutput` and `SendMessage` rows, or naming them by the task they act on; they still show as other tools.
- Following a background subagent continued with `SendMessage`: its second finish names only its task id and shows as an unlinked notice.
- Codex background terminals: Codex records a command only when it completes.

## Superseded old decisions

- [0102](./0102-chat-finished-turns-fold-their-work.md): the fold line adds `· N running in the background` while background work of the turn still runs.

## Corresponding check rules

Pending check: no automated check yet; relies on design review. Unit tests in `contexts/conversations` cover the parsing and the linking.
