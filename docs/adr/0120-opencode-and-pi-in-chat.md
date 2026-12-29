---
status: proposed
---

# OpenCode and Pi in Chat

Date: 2026-12-28. Asked for by the owner. Adds two agents to [ADR-0102](./0102-one-chat-state-computed-by-the-host.md) and one entry to the rules of [ADR-0107](./0107-rust-crate-dag-v2-and-typed-boundaries.md) section 8.

## Context

Chat needs three things from an agent: which conversation a terminal shows, what is in it, and what the screen asks. Claude Code, Codex and Antigravity write a transcript line by line. OpenCode and Pi are different, each in its own way. Both are MIT-licensed, and Sigo runs them as they are.

Measured with OpenCode 2.5.1 and Pi 1.5.2, with a local model that only pretends, in an isolated core.

## Decision

### Which conversation

- **OpenCode** keeps every session of the computer in one SQLite database. Its terminal title is the session's title, cut after 37 characters, and core knows the session's id while it works. A session of the terminal's folder with that title is the one. When two have it and none works, Chat says so and names `/rename`: a guess could show the wrong conversation.
- **Pi** names nothing outside. Sigo starts it with one small extension (`pi -e <file>`) that writes the session, its file, the models and the commands to a report in Sigo's state folder. The person's Pi settings are not touched. The report holds the process id, so a second Pi in the same terminal is not taken for the first. The `+` menu, the New terminal dialog and the Web menu all start it this way: a command that is only the name of an agent is that agent ([decision 0229](../design/decisions/0229-every-agent-in-new-terminal.md)). A Pi that somebody started by hand in a shell has no Chat, and Chat says why.

### What is in it

- **Sigo opens `opencode.db` read-only.** It is another program's database, so it is not opened with `sigo_store::open_query_only_existing`: that connection may move OpenCode's log into the file when it closes. `cargo xtask invariants` lists the one function that opens it. Sigo reads sessions, messages and their parts, and never the tables with accounts and credentials.
- **A record changes until it is complete**, so the newest 2 MiB are read again when the database changes. `PRAGMA data_version` says whether it did.
- An unknown form of the tables, or a version outside the verified range, is "newer than known", as for every agent.

### What the screen asks

- **OpenCode draws no marks, only colors.** Its field and dialogs stand behind a bar (`┃`), and only the ground of a choice says where the cursor is. It has a reader of its own (`opencode/screen.rs`).
- **`Always allow` is not on the card.** OpenCode says only on the next page which commands it would allow from then on, and a permission is a card only when the card shows all that `Yes` allows (ADR-0102). It stays on OpenCode's own screen.
- **The command or the change comes from the database**, from the one open call that the screen shows. When none or several fit, the request is a panel.
- **Pi has no permissions of its own.** What its extensions ask is a plain list or a panel.

### Settings and limits

|                | OpenCode                                                        | Pi                                             |
| -------------- | --------------------------------------------------------------- | ---------------------------------------------- |
| Model          | Opens its own list, because it has no command that takes a name | `/model <provider>/<model>`, this session only |
| Thinking level | Not offered in Chat                                             | `/thinking <level>`, this session only         |
| Limits         | None to read                                                    | None to read                                   |
| Stop           | `Esc` twice                                                     | Core's interrupt, as for Codex                 |

## Considered options

- **OpenCode's own server.** Rejected: it asks for a password that OpenCode keeps, and Sigo reads no credentials of an agent.
- **A plugin for OpenCode, like Pi's extension.** Not needed: the title and the database say enough, and an OpenCode that somebody started by hand works too.
- **Pi's newest session file in the folder.** Rejected: two Pi in one folder would show each other's conversation.

## Consequences

- An answer of OpenCode appears when it is complete, not word by word, because the database has it only then.
- What a subagent of OpenCode does and asks stays on OpenCode's own screen. Chat shows that it runs and that it is done.
- A session of OpenCode without a title yet, opened again without a message, looks like one that has not started.
- With terminal titles switched off in OpenCode, Chat cannot tell the session and says so.
- Commands from `opencode.json`, from folders inside a command folder, and skills are not in the `/` list. They work when they are typed.
- Pi asks whether to trust a folder with a `.pi` of its own before it loads any extension. That question is answered in the terminal, and Chat is there after it.
- **Not tried yet:** a real provider, a paid account, compaction, `/tree` of Pi, and OpenCode in a narrow terminal.
