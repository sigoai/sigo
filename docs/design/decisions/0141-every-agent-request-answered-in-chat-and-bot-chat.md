---
id: 0141
title: "Every agent request a card can name is answered from Chat and Bot chat: Claude Code's permissions through a hook, several questions one after another, Codex's patch, network, MCP and Plan questions, and Bot runs answered with the agent's own keys"
group: Chat view (decided 2026-12-15)
date: 2026-12-15
---

# 0141 Every agent request a card can name is answered from Chat and Bot chat

> **Amended 2026-12-26 by [ADR-0104](../../adr/0104-bot-as-foreman-attempts-on-the-computer.md).** A delegated answer is the Bot's judgement among the options shown, never the first option by default and never an option that allows something from now on.

> 2026-12-15, owner: a Claude Code question with two parts showed only "The options are in the terminal". Asked which requests of which agents the card handles, then: "From a user's point of view they should all be supported, in Chat and in Bot chat."

## Background

What the card could answer before this, by agent and request (after 0131 and its 2026-12-14 revision):

| Request                                              | Chat                                | Bot chat                                                      |
| ---------------------------------------------------- | ----------------------------------- | ------------------------------------------------------------- |
| Claude Code: one single-choice question              | Options                             | Text guessed from the terminal, typed with Enter              |
| Claude Code: several questions, or a multiple choice | Only "in the terminal"              | Same guess                                                    |
| Claude Code: permission prompts                      | Bare keys over the terminal's lines | Invented options (`Proceed with recommended option`, `Pause`) |
| Codex: exec approval                                 | `Yes` / `No` (0131)                 | Same guess                                                    |
| Codex: patch, network, MCP approvals                 | Bare keys (network: `Yes` / `No`)   | Same guess                                                    |
| Codex: Plan-mode `request_user_input`                | Bare keys                           | Same guess                                                    |
| ACP agents through the Chat bridge                   | Options (0106)                      | Not launched with the bridge                                  |

Checked on 2026-12-15 against Claude Code 2.1.347 (live, in a scratch folder with its own pty) and Codex 0.177.4 (source at `rust-v0.177.4`):

- **Claude Code, several questions.** One tab per question. A digit picks a single choice and moves to the next tab. On a multiple choice, a digit ticks its box and Tab moves on. After the last question comes a review, where `1` submits. A multiple choice asked alone has a `Submit` row instead, which Tab reaches and Enter presses. `Other` is the row after the options. Each key must arrive in its own write.
- **Claude Code, permissions.** A `PermissionRequest` hook passed with `--settings` runs for every prompt, the question tool's included, and leaves the dialog as it was. It gets `tool_name`, `tool_input`, `cwd` and the session, but no tool use id. `1. Yes` is always first. Esc answers `No`. The options between them vary by tool.
- **Codex.** Patch approval's options never vary: `1` proceeds, `2` stops asking for these files, `3` (and Esc) declines. Network approval's never vary either: `1` once, `2` for this conversation, `3` always, `4` (and Esc) declines. An MCP approval reliably has only `1` (`Allow`) and Esc (`Cancel`). Its hook names a patch by its raw `*** Begin Patch` text, and an MCP tool as `mcp__<server>__<tool>`. Plan mode's `request_user_input` is a `function_call` record with its questions, answered by its `function_call_output`. A digit picks and moves on, and the last digit submits. `None of the above` follows the options.
- **Bot runs** launched `claude '<title>'` and `codex '<title>'` with no hook. Their cards came from core's status line or the terminal's last three lines, and answers were typed as text plus Enter.

Boards: [RequestCard](../RequestCard.dc.html), [BotDecisionCard](../BotDecisionCard.dc.html).

## Decision

- **Claude Code reports permission requests through a hook.** Sigo launches Claude Code with a `PermissionRequest` hook, joined to the `--settings` it already passes for the status line (ADR-0053). The hook copies its input to a file and prints nothing, so Claude Code decides exactly as it would without it. The terminal is labelled with the token that file is named after. The Claude Chat feed turns each report into a `permission` entry. It does so only while nothing newer is in the transcript, and never for the question tool or plan approval, which the transcript already shows. The card offers `1. Yes` and Esc for `No`, the two that never change. It shows the command, or the edit's lines under the file's name.
- **Several questions go one after another on the card, and are answered at once.** The adapter names the keys around the picks: `start`, `next` after a multiple choice, and `submit` after the last. Claude Code's are `next: tab`, and `submit: 1`, or `enter` for a lone multiple choice. A single choice moves on when picked. A multiple choice ticks boxes and moves on with `Next`, or `Send` on the last question. `Back` keeps earlier picks. Nothing reaches the terminal until the last answer. Then every key goes in one request, pressed one at a time, 250 ms apart. Quick reply gains a `keys` input for this, at most 48 keys from its own allowlist plus `tab`.
- **Codex's other approvals name what never varies.** A patch gets its three options and the files it touches, each file's lines under its name. A network request gets all four options. An MCP request gets `Allow` and `Cancel`, without the tool's arguments. Plan-mode questions come from their rollout record, with `None of the above` as the card's `Other reply…`.
- **Bot runs launch and answer like Chat.** Claude Code and Codex runs launch with the same hooks and labels. When a run blocks, Host daemon reads its conversation once, as Chat would, and the card carries the agent's own options and the keys that pick them:
  - Answering an option presses its keys.
  - A typed reply first presses the agent's `Other`, or Esc when there is none, so it goes where the agent takes a reply. A reply quoted from an open question card in Bot chat answers that card the same way. Before, it only typed the text and left the card open.
  - Several questions are picked in turn, as on the request card.
  - A delegated answer presses the agent's first option. Several questions are never delegated.
  - A guardrail card's `Approve` presses `1` and its `Decline` presses Esc, then types the note.
  - With no options to read, the card offers only a typed reply; it no longer invents choices.

## Rationale

- A hook is the channel Claude Code documents for this, needs no screen reading, and does not change what Claude Code decides.
- Answering several questions in one request means a card left half-answered never leaves the terminal halfway through the agent's tabs.
- Bot chat and Chat answer the same agents. One reading in `contexts/conversations` and one key path keeps them from drifting.
- An invented option has no meaning to the agent. A typed reply always reaches it.

## Not decided here

- Codex's async question (`request_user_input_async`, off by default) with several questions keeps "in the terminal": its answer path checks each key against the open question, and allows at most 4 keys. Codex drops async options longer than 512 bytes, which would shift the positions the card's keys assume.
- Options past the ninth open the terminal: Quick reply has no key for them.
- An MCP approval's arguments are not shown.
- Bot runs of opencode, and Bot runs started before this change, still type text.
- A key sequence answered from another device reads as "Answered in the terminal" on this one (0092): the handler record keeps no input for a sequence.

## Corresponding check rules

Pending check: no automated check yet; relies on design review. Unit tests cover the Claude permission hook and its settings, Codex's patch, network, MCP and Plan question mapping, `chatPrompt` and `chatAnswerKeys`, paced key sequences in `contexts/terminals`, the request card's steps on Web and iOS, the Bot card's steps and `Other`, `evaluateRunInterruption` with the agent's options, `answerToRun`, and `runAsked` / `pressRunKeys` in Host daemon.
