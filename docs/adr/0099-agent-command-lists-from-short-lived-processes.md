---
status: accepted
---

# A Short-Lived Agent Process May Read an Agent's Commands and Skills

Date: 2026-12-24. Decided by the owner in the SIGO-1301 spec. Brought in line on 2026-12-25 with [ADR-0102](./0102-one-chat-state-computed-by-the-host.md), which rebuilt Chat. Amends [ADR-0086](./0086-chat-view-over-the-agents-own-program.md); the design of the menu is [decision 0203](../design/decisions/0203-chat-commands-and-skills-from-the-agent.md).

## Context

In a **Chat view**, `/` should list what the agent in this terminal can run in this folder: its built-in commands, the user's own commands, and every **Agent skill** from the project, the user's home and the agent's plugins. The Host daemon builds that list itself, also after ADR-0102 (`crates/sigo-conversations/src/commands.rs`):

- **Claude Code and Codex**: a table of built-in commands that Sigo keeps, and a scan of command and skill directories. Plugin skills are outside the scan, and a skill the agent would not load is still listed.
- **Antigravity**: a table of six commands, and no skill.

Only the agent knows what it accepts: which plugins are installed, which skills are enabled, and which of two skills with one name wins. A list Sigo builds on its own drifts from the agent with every agent release.

[ADR-0086](./0086-chat-view-over-the-agents-own-program.md) says "Sigo never starts a second agent process for a **Conversation**", and it rejected keeping "a protocol process per conversation (ACP, `codex app-server`, Claude stream-json)", because the agent's own interface and a protocol process cannot write one conversation at once. Read broadly, both forbid starting any agent process besides the one in the terminal, including one that only answers "what can you run here".

## Decision

**The Host daemon may start a short-lived agent process whose only purpose is to read the agent's list of commands and Agent skills.** Such a process does not open, resume or write any **Conversation**, so the rule of ADR-0086 stands unchanged: one **Conversation** has one agent process, the interactive program in its terminal.

This amends ADR-0086's rejection of protocol processes for this one case and no other: a query that is short-lived, belongs to no **Conversation** and only reads a list. A protocol process that carries a conversation, stays alive beside the agent, or sends it anything stays rejected, for the reason ADR-0086 gives.

A list query, for every agent, keeps these rules:

- **No Conversation.** It saves no session and writes no **Transcript**. Nothing appears in the agent's history.
- **No side effects.** It runs none of the user's hooks, connects to no MCP server and calls no model, so it costs nothing and changes nothing. Hooks and MCP are turned off for this one process; the user's own agent configuration is never edited, as in ADR-0086.
- **The agent of the terminal.** The working directory is the one of the terminal's foreground program. The executable is the file that the terminal's foreground process runs, or its script when that process is an interpreter (`node /path/bin/claude`), also seen through Sigo's own launch wrapper. When that is not the agent's, it is the first one on the Host daemon's `PATH`, then on the `PATH` of the user's login shell ([ADR-0057](./0057-bots-answer-only-with-a-real-model.md)), then of a login shell that is also interactive, because a `PATH` from `.zshrc` is only in that one. The configuration directory is the one the adapter already reads the agent's files from.
- **Bounded.** It has a timeout and leaves no process behind, whether it ends, fails or times out. It is asked to end first and killed only when it does not, because Claude Code removes the session record of its own process (`sessions/<pid>.json`) only when it ends by itself.
- **It never touches the terminal.** It types nothing into the agent's own program and reads nothing from its screen ("Never type blind" in ADR-0086 is not involved).

Each agent's adapter reads the list its own way, behind one interface (P3):

| Agent       | How the list is read                                                                                                                                                         | Built-in commands                                     |
| ----------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------- |
| Claude Code | A short-lived process answers the `initialize` control request with its commands. Hooks and MCP are off and the session is not saved.                                        | In the same answer, and a small table Sigo keeps      |
| Codex       | `skills/list` of `codex app-server`, asked for the terminal's working directory. Entries carry `scope` (`repo`, `user`, `system`), `enabled`, and `pluginId` for a plugin's. | A small table Sigo keeps (decision 0119), not in list |
| Antigravity | No process. The adapter reads the skill directories that agy 1.6.1 was seen to read (below).                                                                                 | A small table Sigo keeps                              |

- **Antigravity reads directories because asking it writes history.** Its ACP `session/new` returns the commands (123 in the measurement), but every call leaves an empty conversation in the user's history. That breaks "No Conversation", so the adapter reads the directories instead. `agy -p /skills --output-format json` leaves no conversation, runs no hook and starts no MCP server, but it signs in over the network first: it took 6 to 11 seconds on 1.6.1, longer than a list query may take, and has no answer offline (P1). It is the way to check the rules below against a new release.
- **Antigravity's directories**, the winner of two skills with one name first (measured with agy 1.6.1, SIGO-1302 and SIGO-1307):
  1. In the workspace, at every level from the working directory up to the repository root: `.agent/skills`, `.agents/skills`, `_agent/skills`, `_agents/skills`. The level nearest the root wins.
     Without a repository, every level above the working directory counts.
  2. The directories that a `skills.json` beside those declares. In a repository, neither these nor the first ones may lead outside it, also not through a symbolic link.
  3. `~/.gemini/antigravity-cli/skills`, then `~/.gemini/config/skills`, `~/.gemini/skills`, the directories that `~/.gemini/config/skills.json` declares, and `~/.agents/skills`.
  4. The skills agy ships with. Only some of them are mounted, so they come from Sigo's table and not from their directory.
- **Antigravity's plugins** are the directories with a `plugin.json` in `plugins` beside the `skills` directories above (not in `~/.agents`), and those that a `plugins.json` declares. Their skills are named `<plugin directory>:<skill>`; a declared plugin's have the bare name and win over every other skill. The first plugin directory with a name hides the others, and `~/.gemini/config/config.json` says which are turned off.
- **A name that Antigravity's menu gives to a built-in command**, or to another name of one (`/new`), is not listed as a skill. A skill with `disable-slash-command` is not listed either.
- **Claude Code leaves commands out of its answer that exist only in its interface**, such as `/resume`, `/status` and `/permissions`. Sigo's table adds these and hides entries that make no sense in Chat. What Claude Code reports wins over the table. Other names of a command (`aliases`) are not entries; they come with the entry, so that they find it.
- **Codex's list query starts no thread**, and only a thread runs hooks and MCP servers. Codex also updates the user's plugin marketplaces with git whenever it starts; the query turns git's network off for its process, because ending it in the middle of an update leaves half a copy in the user's Codex folder.
- **Only the list is read from an answer.** Claude Code's answer also carries account data; it is neither logged nor passed on.
- **No entry says that it opens a dialog.** Every command works in Chat ([ADR-0102](./0102-one-chat-state-computed-by-the-host.md)).
- **The Host daemon caches the list** per agent, working directory and configuration directory. It reads the list ahead when a Chat view opens and when a turn begins or ends in one, and runs one query per key at a time (P1: the menu has content at once). It answers from the cache while the files a list comes from are unchanged (each adapter names its own, by the rules it reads them with), and after ten minutes also reads a new one behind that answer. When a file changed, the answer waits for the new list, and the client shows the one it has meanwhile. A read that fails leaves the kept list. The files are compared when the list is read and not watched, so an open Chat view with an idle agent stays without wakeups ([ADR-0102](./0102-one-chat-state-computed-by-the-host.md)).
- **The answer is a contract (P4).** It tells success, failure with a reason, and unsupported apart; an empty list no longer stands for all three. Each entry carries its name with its mark (`/model`, `$design`), description, hint, other names, kind (command or skill) and source (`project`, `builtin`, `personal`, `plugin`, `system`). What goes into the draft is the name and one space, so there is no separate text for it.
- **The contract grows by adding fields.** The list is the answer of `ChatService.ReadCommands` (`sigo.chat.v1`), held by `buf breaking` with `FILE` rules (`pnpm proto:breaking`). This feature adds fields to `ChatServiceReadCommandsResponse` and `ChatCommand`. Since ADR-0102, a newer app with an older Host daemon, and the reverse, are normal cases (P1) and are tested: an entry without kind or source still lists and still inserts.
- **A Remote machine answers unsupported.** Its files are not on this computer, as in ADR-0102.

Measured on macOS on 2026-12-24: Claude Code 2.1.358 returned 184 entries (built-in commands, project skills with `source: project`, plugin skills) in about 1.4 s; with hooks on, the same query took about 5 s and ran the user's `SessionStart` hooks, which is why hooks are off. Codex 0.179.0 returned 138 skills for this repository. Antigravity's directory rules were measured with marker skills on 1.6.1; the names Sigo lists equal those of `agy -p /skills` for this repository (111) and for a project with every rule above (146), on 1.6.1 and on 1.6.4.

## Considered Options

- **Keep scanning directories for every agent.** Rejected: Sigo would copy each agent's rules for plugins, enabled skills and precedence, and would be wrong without noticing. The menu would offer entries the agent refuses.
- **Ask the agent's own program in the terminal** (type `/` and read the screen). Rejected: it types into the user's input and reads a popup that changes between versions, against "Never type blind" and "Never drop the user's typing".
- **Antigravity through ACP `session/new`.** Rejected: one empty conversation in the user's history per query.
- **Antigravity through `agy -p /skills`.** Rejected for now: 6 to 11 seconds per query, and nothing offline.
- **A long-lived helper process per terminal.** Rejected: it holds memory for every terminal to save about a second that the cache already saves, and a standing protocol process beside the agent is what ADR-0086 removed.

## Consequences

- **The queries rest on surfaces the agents may change**: Claude Code's `initialize` answer, Codex's `skills/list`, Antigravity's directory layout. Recorded, scrubbed samples of all three guard the formats in CI. A query that fails shows the reason and a way to try again; typing and sending never depend on it.
- **Antigravity's list can differ from what agy accepts**, because Sigo reads directories instead of asking. Antigravity also does not watch its files, so the menu can list a new skill before the running agent has loaded it.
- **The tables that Sigo keeps need a look at each agent release**, like the version ranges of ADR-0086.
- **Release evidence adds**: a list query leaves no new conversation, runs no hook and leaves no process, compared before and after.
- **The configuration directory is the Host daemon's, not the terminal's.** herdr-core reports a terminal's program, arguments and working directory but not its environment, so an agent started with its own configuration directory in one terminal is listed from the default one. The SIGO-1301 spec asked for the terminal's own; this is the known gap, and reading another process's environment to close it is ruled out.
- **Not governed by [ADR-0090](./0090-versioned-workspace-sync-contract.md).** The SIGO-1301 spec named it, but it is the Workspace sync contract; the rule for `ChatService` is the additive one above.
- **Terminology**: `GLOSSARY.md` gains **Agent skill** and **Agent command**: what the agent owns and Sigo only lists. They are not a Bot's **Skill** and not Sigo's own **Command**. UI copy says `Skill` and `Command`.
- **Amends** [ADR-0086](./0086-chat-view-over-the-agents-own-program.md): "never starts a second agent process for a Conversation" keeps its meaning, and its rejection of protocol processes gains one exception, the list query. Nothing else in ADR-0086 changes.
