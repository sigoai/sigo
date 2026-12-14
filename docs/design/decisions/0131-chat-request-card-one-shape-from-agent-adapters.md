---
id: 0131
title: "The request card reads one shape that each agent's adapter fills; Codex's approvals come from a PermissionRequest hook, with only the choices it keys the same every time"
group: Chat view (decided 2026-12-13)
date: 2026-12-13
---

# 0131 The request card reads one shape that each agent's adapter fills; Codex's approvals come from a PermissionRequest hook, with only the choices it keys the same every time

> 2026-12-13, owner: a Codex approval in Chat showed only `1 2 3 ⏎ esc` with no options to read. "Research the common agents and what they output, write an adapter for each that outputs one structure, and have the UI recognize only that structure; every difference lives in the adapters."

## Background

What each agent says, and through what, when it stops to ask (checked 2026-12-13 against Claude Code 2.1.346 and Codex 0.177.4 as installed, Codex's source at `rust-v0.177.4`, and the vendors' docs):

| Agent                                                                       | Where a request can be read                                                                                                                                           | What it gives                                                                                                                                       | Its own choices and keys                                                                                                                                                 |
| --------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Claude Code                                                                 | Transcript: `AskUserQuestion` calls (done, 0119 §6). Hooks `PermissionRequest` and `PreToolUse` through `--settings`                                                  | Questions with header, options and descriptions; a permission's `tool_name`, `tool_input` and suggested rules                                       | Question: digits, then `Other`. Permission: `Yes` / `Yes, and don't ask again …` (sometimes) / `No`; the docs say the suggestions are not the options shown              |
| Codex                                                                       | Not the rollout: approvals are never recorded there. Hook `PermissionRequest` (exec, network, patches, MCP). Rollout `function_call` `request_user_input` (Plan mode) | `tool_name` (`Bash`, `apply_patch`, `mcp__…`), `tool_input` (`command`, the agent's reason as `description`; `network-access <target>` for network) | Exec: `1. Yes, proceed` / `Yes, and don't ask again for commands that start with …` only when Codex proposes one / `No, and tell Codex …` (esc). Digits pick by position |
| Antigravity, and any ACP agent (Gemini CLI, opencode, Copilot CLI, Kimi, …) | The Chat bridge's ACP `session/request_permission` (done, 0106)                                                                                                       | Tool call and every option, named                                                                                                                   | One key per option, in the protocol's order                                                                                                                              |

So every agent can say what it asks, in its own vocabulary, through a channel its vendor supports. They differ in what they leave out: Codex's hook names no choices, and Claude Code's suggestions do not match its dialog.

Before this, Web and iOS each read the bridge's `permission` entry and Claude Code's `ask` themselves, and knew which agent made which.

Boards: [RequestCard](../RequestCard.dc.html), [ChatComposer](../ChatComposer.dc.html).

## Decision

- **One shape, read once.** Headless `chatPrompt(entries, inbox)` turns what an adapter reported into the card's content: the question, its header, the options (each a key and its words), the tool it asks about, or that the options are only in the terminal. Web and iOS draw only that; neither knows which agent asked. With nothing reported, it is the Inbox's words, and the card offers bare keys over the terminal's last lines, as before.
- **Adapters report in the conversation.** A permission request is a `permission` entry, whichever agent made it; a question is the question tool's call, or a message that carries one: Codex 0.177's `request_user_input_async` records its question as an `AgentMessage` with `questions`, and does not wait on it (see the 2026-12-14 revision for when its card shows and how it is answered). Each adapter turns its agent's vocabulary into those, and keeps any difference to itself.
- **Codex reports through a hook.** Sigo launches Codex with a `PermissionRequest` hook beside its `SessionStart` one, passed and trusted the same way (`-c`; the user's config is never written). It writes Codex's input to a file beside the conversation report and prints nothing, so Codex decides exactly as without it. Codex's Chat feed makes each report a `permission` entry: the agent's reason as the question, the command as a row with every line of it open, and the choices.
- **Only the choices Codex keys the same every time.** `1` approves once (`Yes, proceed`, or `Yes, just this once` for network access) and `esc` declines (`No, and tell Codex what to do differently`) in every exec approval. The `don't ask again` choices between them come and go with what Codex proposes, which the hook does not say, so the card does not offer them; they stay in the terminal. The card shows the command Codex would run, not only the agent's own description of it.
- **A hook's request needs no message from core.** A bridge reports its question to core, so the two match. A hook cannot, so its request counts while nothing in the conversation is dated after it and it was asked within 30 seconds of core seeing the agent blocked.
- **The adapter names the keys that pick an option.** An option may carry `keys`, the named keys that answer it, in order (at most 4). Without them, a question's options are `1..n`, as Claude Code keys them. Clients send what the option says and never ask which agent asked.
- **Esc is the answer's key, not a new key.** A `permission` entry may say what Esc answers (`escape`) and what command it would run (`command`). Both are optional fields, which older clients drop; a new option key would make them refuse the whole message. Digits on the card pick the option with that key.

## Rationale

- One reading means a new agent, or a change in one, touches its adapter only, and Web and iOS stay the same.
- Offering a choice whose key may mean something else is worse than offering fewer: pressing `2` for `Yes, and don't ask again` would decline whenever Codex proposes no rule, and the other way round would grant more than asked.
- A hook is the channel Codex documents for this, needs no screen reading, and changes nothing about how Codex decides.

## Not decided here

- Claude Code's permission prompts. Its `PermissionRequest` hook would need Sigo to launch Claude Code with `--settings`, which it does not yet do. Its choices also differ by tool, and its docs say the suggestions do not list them.
- Codex patch and MCP approvals, which keep bare keys until each has its own mapping and test, and Codex's Plan-mode `request_user_input` questions, which no local rollout has recorded yet.
- Codex's several-question asks: the card names only the first question and sends the user to the terminal.
- Keys mode showed no terminal lines for the reported Codex approval, though the screen held the whole prompt; not reproduced after it was answered. Likely cause (2026-12-14, from the code, not reproduced live): Codex blinks `[ ! ]`/`[ . ]` before `Action Required` in its window title every second, the card's headline fell back to that title, and each change remounted the card and restarted the read. `shownTitle` now drops the blinking mark.

## Revision

- 2026-12-14: Codex 0.177's async question is answered from the card. Checked against Codex's source and an isolated core with a mock model:
  - Codex never reports blocked for it. The question waits in a collapsed panel while the turn that asked it runs, and Codex drops it when that turn ends. Its 30-second countdown only changes what the panel shows; nothing is decided when it runs out.
  - So the card shows from the conversation, not from Inbox: while core says the agent is working and nobody has written since the asking message.
  - `Shift+Left` opens the panel and a digit then picks by position, so the Codex adapter gives each option `["shift+left", "<n>"]`. Codex ignores a digit that arrives in the same write as `Shift+Left`, so the keys go in one at a time, 250 ms apart. Other reply opens the terminal, as for Claude Code.
  - The keys go through the conversation's `answer` request, not Quick reply, which needs an Inbox request. Host daemon takes only Quick reply's named keys and `shift+left`. Before each key, it checks that the question is still the open one, the agent is still working, and nothing has been typed into the terminal through Sigo since the question was asked. That last check also refuses a second answer while Codex still holds the first.
  - Codex sends the answer as a user message wrapped in `<send_user_message_question_reply>`. Chat shows only the answers in it. A message that is not that envelope, or not valid JSON inside it, is shown as written.

## Corresponding check rules

Pending check: no automated check yet; relies on design review. Unit tests cover `chatPrompt`, `chatAsked`, the answer request's key allowlist and staleness checks, and the Codex adapter in `contexts/conversations`, sending keys one at a time in `contexts/terminals`, the hook's trust hashes (run against Codex 0.177.4 with no review prompt), and the card's keys in `apps/web`.
