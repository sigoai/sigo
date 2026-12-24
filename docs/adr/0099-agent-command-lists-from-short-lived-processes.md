---
status: accepted
---

# A Short-Lived Agent Process May Read an Agent's Commands and Skills

Date: 2026-12-24. Decided by the owner in the SIGO-1301 spec. Amends [ADR-0086](./0086-chat-view-over-the-agents-own-program.md); the design of the menu is [decision 0187](../design/decisions/0187-chat-commands-and-skills-from-the-agent.md).

## Context

In a **Chat view**, `/` should list what the agent in this terminal can run in this folder: its built-in commands, the user's own commands, and every **Agent skill** from the project, the user's home and the agent's plugins. Before this decision the Host daemon built that list itself:

- **Claude Code**: it scanned the command and skill directories. Plugin skills were outside the scan, and a skill the agent would not load was still listed.
- **Codex and Antigravity**: it returned an empty list, so `/` did nothing in their Chat.

Only the agent knows what it accepts: which plugins are installed, which skills are enabled, and which of two skills with one name wins. A list Sigo builds on its own drifts from the agent with every agent release.

[ADR-0086](./0086-chat-view-over-the-agents-own-program.md) says "Sigo never starts a second agent process for a **Conversation**", and it rejected keeping "a protocol process per conversation (ACP, `codex app-server`, Claude stream-json)", because the agent's own interface and a protocol process cannot write one conversation at once. Read broadly, both forbid starting any agent process besides the one in the terminal, including one that only answers "what can you run here".

## Decision

**The Host daemon may start a short-lived agent process whose only purpose is to read the agent's list of commands and Agent skills.** Such a process does not open, resume or write any **Conversation**, so the rule of ADR-0086 stands unchanged: one **Conversation** has one agent process, the interactive program in its terminal.

This amends ADR-0086's rejection of protocol processes for this one case and no other: a query that is short-lived, belongs to no **Conversation** and only reads a list. A protocol process that carries a conversation, stays alive beside the agent, or sends it anything stays rejected, for the reason ADR-0086 gives.

A list query, for every agent, keeps these rules:

- **No Conversation.** It saves no session and writes no **Transcript**. Nothing appears in the agent's history.
- **No side effects.** It runs none of the user's hooks, connects to no MCP server and calls no model, so it costs nothing and changes nothing. Hooks and MCP are turned off for this one process; the user's own agent configuration is never edited, as in ADR-0086.
- **The agent of the terminal.** The working directory is the one of the terminal's foreground program. The executable is that program when it is the agent, seen through Sigo's own launch wrapper, and otherwise the one the adapter already resolves. The configuration directory is the one the adapter already reads the agent's files from.
- **Bounded.** It has a timeout and leaves no process behind, whether it ends, fails or times out.
- **It never touches the terminal.** It types nothing into the agent's own program and reads nothing from its screen ("Never type blind" in ADR-0086 is not involved).

Each agent's adapter reads the list its own way, behind one interface (P3):

| Agent       | How the list is read                                                                                                                                                             | Built-in commands                                     |
| ----------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------- |
| Claude Code | A short-lived process answers the `initialize` control request with its commands. Hooks and MCP are off and the session is not saved.                                            | In the same answer                                    |
| Codex       | `skills/list` of `codex app-server`, asked for the terminal's working directory. Entries carry `scope` (`repo`, `user`, `system`) and `enabled`.                                 | A small table Sigo keeps (decision 0119), not in list |
| Antigravity | No process. The adapter reads the skill directories its documentation names: `.agents/skills` in the workspace, `~/.agents/skills`, and the skill directories under `~/.gemini`. | A small table Sigo keeps                              |

- **Antigravity reads directories because asking it writes history.** Its ACP `session/new` returns the commands (123 in the measurement), but every call leaves an empty conversation in the user's history. That breaks "No Conversation", so the adapter reads the directories instead.
- **Which commands open a dialog in the terminal is Sigo's own table.** No agent reports it.
- **The Host daemon caches the list** per agent, working directory and configuration directory. It reads the list ahead when a Chat view opens, answers from the cache and refreshes behind it, drops an entry when a skill directory it came from changes, and runs one query per key at a time (P1: the menu has content at once).
- **The answer is a contract (P4).** It tells success, failure with a reason, and unsupported apart; an empty list no longer stands for all three. Each entry carries its name, description, argument hint, kind (command or skill), source (`project`, `builtin`, `personal`, `plugin`, `system`), whether it opens a dialog in the terminal, and the text to put into the draft.
- **The contract grows by adding fields.** The list travels on `sigo.conversations.v1`, which has no version number and is held by `buf breaking` with `FILE` rules (`pnpm proto:breaking`). This feature adds fields to the existing `ListCommands`, `ConversationCommand` and `CommandsEvent` and adds no request kind: a Host daemon that meets a request it does not know ends the whole channel, so a new request would cost an older computer its Chat, not only its menu. A newer app with an older Host daemon, and the reverse, are normal cases (P1) and are tested: entries without kind, source or draft text still list and still insert.
- **A Remote machine answers unsupported.** Its terminals wait for herdr-core, as in ADR-0086.

Measured on macOS on 2026-12-24: Claude Code 2.1.358 returned 184 entries (built-in commands, project skills with `source: project`, plugin skills) in about 1.4 s; with hooks on, the same query took about 5 s and ran the user's `SessionStart` hooks, which is why hooks are off. Codex 0.179.0 returned 138 skills for this repository. Antigravity's directory rules come from the documentation inside its 1.6.1 package.

## Considered Options

- **Keep scanning directories for every agent.** Rejected: Sigo would copy each agent's rules for plugins, enabled skills and precedence, and would be wrong without noticing. The menu would offer entries the agent refuses.
- **Ask the agent's own program in the terminal** (type `/` and read the screen). Rejected: it types into the user's input and reads a popup that changes between versions, against "Never type blind" and "Never drop the user's typing".
- **Antigravity through ACP `session/new`.** Rejected: one empty conversation in the user's history per query.
- **A long-lived helper process per terminal.** Rejected: it holds memory for every terminal to save about a second that the cache already saves, and a standing protocol process beside the agent is what ADR-0086 removed.

## Consequences

- **The queries rest on surfaces the agents may change**: Claude Code's `initialize` answer, Codex's `skills/list`, Antigravity's directory layout. Recorded, scrubbed samples of all three guard the formats in CI. A query that fails shows the reason and a way to try again; typing and sending never depend on it.
- **Antigravity's list can differ from what agy accepts**, because Sigo reads directories instead of asking. Its directory rules and the precedence between two skills with one name are verified in SIGO-1302 before the adapter ships.
- **The built-in tables for Codex and Antigravity, and the terminal marks, need a look at each agent release**, like the version ranges of ADR-0086.
- **Release evidence adds**: a list query leaves no new conversation, runs no hook and leaves no process, compared before and after.
- **The configuration directory is the Host daemon's, not the terminal's.** herdr-core reports a terminal's program, arguments and working directory but not its environment, so an agent started with its own configuration directory in one terminal is listed from the default one. The SIGO-1301 spec asked for the terminal's own; this is the known gap, and reading another process's environment to close it is ruled out.
- **Not governed by [ADR-0090](./0090-versioned-workspace-sync-contract.md).** The SIGO-1301 spec named it, but it is the Workspace sync contract; the rule for this channel is the additive one above.
- **Terminology**: `GLOSSARY.md` gains **Agent skill** and **Agent command**: what the agent owns and Sigo only lists. They are not a Bot's **Skill** and not Sigo's own **Command**. UI copy says `Skill` and `Command`.
- **Amends** [ADR-0086](./0086-chat-view-over-the-agents-own-program.md): "never starts a second agent process for a Conversation" keeps its meaning, and its rejection of protocol processes gains one exception, the list query. Nothing else in ADR-0086 changes.
