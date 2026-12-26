---
id: 0203
title: "Chat composer: `/` and `$` list what the agent itself reports, the project first, each row with its source"
group: Chat view (decided 2026-12-24)
date: 2026-12-24
---

# 0203 Chat composer: `/` and `$` list what the agent itself reports, the project first, each row with its source

> 2026-12-24, decided by the owner in the SIGO-1301 spec after comparing Chat with T3 Code, where `/` finds the skills of the project at once. This page records those decisions and the drawing that follows from them. How the list is read is [ADR-0099](../../adr/0099-agent-command-lists-from-short-lived-processes.md).
>
> 2026-12-25, SIGO-1304: pictures no longer close the menu, and the words for a Remote machine are gone.
>
> 2026-12-25, brought in line with [ADR-0102](../../adr/0102-one-chat-state-computed-by-the-host.md) and the look of [0198](./0198-everything-an-agent-asks-is-answered-in-chat.md) and [0199](./0199-one-card-at-the-bottom-of-a-chat.md): every command works in Chat, so no row has a terminal mark and nothing switches to Terminal; a row says where it comes from right beside its name; loading is words with a light, without a spinner.
>
> 2026-12-25, SIGO-1318: decided by the owner, Web has this whole menu too.
>
> 2026-12-25, SIGO-1301: another name of a command (`/cost` of `/usage`) finds it, and a row that only its description brought there is not highlighted by itself. Before, `/cost` and `⏎` ran the first command whose description has the word.
>
> 2026-12-25, decided by the owner after the review: a built-in command whose words are optional runs at once.

## Background

- **The project's skills were there and could not be found.** On the phone, Claude Code's `/` listed its built-in commands first and showed six rows ([0099](./0099-chat-composer-commands-and-long-pastes.md), [0109](./0109-chat-agent-settings-and-commands.md)), so `/` alone showed `/clear` and `/compact` and never a skill.
- **Codex's `/` had only built-in commands** ([0119](./0119-chat-composer-row-menus-live-row-and-edit-diffs.md) §2), and Antigravity's `/` had nothing. The Chat of ADR-0102 adds the person's own Codex skills and six Antigravity commands, but no Antigravity skill.
- **Plugin skills were in no list**, and nothing said where a row came from: two skills with similar names could not be told apart.
- **The menu had one look for everything it could not show.** An empty list stands for loading, for no match, for a failed read and for a Remote machine.
- **It did not open** for the full-width `／` of a Chinese keyboard, with a picture in the draft, or before the conversation had started.

Boards: [ChatComposer](../ChatComposer.dc.html) on Desktop and in the browser, [IOSChat](../IOSChat.dc.html) on the phone.

## Decision

**Web has the same menu as Desktop**: what this page says of Desktop holds in the browser, down to the keys.

### 1. What is listed

- The menu lists what **the agent in this terminal** reports for **this folder**: its built-in commands, the user's own commands, and every Agent skill of the project, of the user and of the agent's plugins. What is in the menu can be used.
- It is the same list, with the same order and the same rows, for Claude Code, Codex and Antigravity, on the phone, on Desktop and in the browser.
- The glossary calls a skill that an agent owns an **Agent skill**, to keep it apart from a Bot's **Skill**. The app says `Skill` and `Skills`.

### 2. When it opens

- **`/` opens it while it is the first character of the message**, up to the caret. The full-width `／` does the same. A `/` anywhere else is plain text.
- **Codex also opens it with `$`**, at the start of the message or after a space, as in its terminal. `$` opens the menu for an agent whose skills are written with `$`, which the list itself says; for Claude Code and Antigravity `$` is plain text.
- It opens with pictures in the draft, and before the conversation has started. An agent reads a command only at the start of a message, so the Host daemon writes a message that starts with `/` or `$` before its pictures, and any other after them.
- While an input method composes a word, Return belongs to the input method: it takes no row and sends nothing. On the phone the menu follows the letters meanwhile: the thin space that the Pinyin keyboard of iOS puts between syllables does not end the word.

### 3. `/` alone shows groups, typed text shows one ranked list

- **`/` alone**: four groups under their names, in this order: `Project`, `Commands`, `Personal`, `Plugins`. Inside a group the rows are in the order of their names. A group with nothing in it is not shown.

  | Group      | Holds                                                                                 |
  | ---------- | ------------------------------------------------------------------------------------- |
  | `Project`  | Commands and skills of the terminal's folder                                          |
  | `Commands` | The agent's built-in commands                                                         |
  | `Personal` | Commands and skills of the user, and those the agent ships with (the `system` source) |
  | `Plugins`  | Commands and skills of the agent's plugins                                            |

- **Typed text**: one list without group names. A row whose name is the text comes first, then one that has it as another name. Then names that start with the text, names that contain it, rows with another name that contains it, and rows whose description contains it. Inside each of these the order is that of the groups, so the project comes first, then by name.
- **Another name of a command** (`/cost` of `/usage`, `/settings` of `/config`) finds its row and is no row of its own. The row shows the command's own name, and that is what is taken.
- **Codex's `$`** lists skills only: the same groups without `Commands`, and the same ranked list.
- **The list has no limit and scrolls.** On Desktop the menu is as wide as the composer and at most 280px high (ten rows). On the phone it is a card above the message field, at most 320pt high (about five rows).

### 4. A row

- **The name is the text that goes into the message**, in mono: `/design-review`, `/caveman:caveman`. The list carries it with its mark. Codex writes a skill as `$name`, so a skill reads `$design-review` in Codex's `/` menu too, and its commands read `/model`. Sigo does not put a `/` or a `$` in front by itself.
- **What it takes** follows the name where the agent gives it: `/compact [instructions]`.
- **What it does** is one line in the agent's or the author's own words, cut at the end of the row. On Desktop it is on the same line; on the phone it is the line under the name.
- **Where it comes from** is a word right beside the name, not at the far end of the row ([0199](./0199-one-card-at-the-bottom-of-a-chat.md)): `Project`, `Built-in`, `Personal`, `System` or `Plugin`. It is there in both lists, so a row looks the same wherever it stands.
- **No row says that a command opens a dialog.** All of them work in Chat ([0198](./0198-everything-an-agent-asks-is-answered-in-chat.md)).
- **Desktop**: the 28px menu row (rule [M11](../rules/main-window.md)). The name is 12px mono in a column of at least 196px, then the source in a column of 56px, then the description. Both are 12px `fg-subtle`, and all are `fg-muted` on the highlighted row (rule M13). The first row is highlighted when the menu opens, unless only its description fits what was typed (section 5).
- **Phone**: a 56pt row of two lines. The name is 15/21 mono with the source (13/18 `fg-muted`) beside it, the description is 13/18 `fg-muted` (rule [T13](../rules/phone.md)). A group name is 13/18 `fg-muted` in the platform's strong weight.
- **Read out**: the name, the source, then the description. The list is a list box, a group is named, and the words of section 6 are a status.

### 5. Taking a row

- **A skill, and a command that needs words, goes into the draft**: its name and one space take the place of what was typed since `/` or `$`, the caret stands after it, and nothing is sent. What it needs can follow.
- **A built-in command that needs no words runs at once**, also one that can take some, such as `/model` and `/compact`: they are mostly used alone. What it can do without stands in brackets in its hint (`[model]`), what it needs does not (`<name>`). On Desktop and in the browser `⇥` puts it into the draft, so words can follow; on the phone the person writes it. This is as before ([0099](./0099-chat-composer-commands-and-long-pastes.md)). It goes alone: pictures in the draft stay for the message they belong to. With other words in the draft it goes into the draft.
- **A built-in entry that is a prompt for the model counts as a skill**, such as `/dataviz` of Claude Code: its source is `Built-in`, and it goes into the draft.
- **A command that opens a dialog runs like any other.** Its dialog is a request or the agent's own screen in Chat ([0198](./0198-everything-an-agent-asks-is-answered-in-chat.md)); the pane does not switch to Terminal.
- **Desktop**: the arrow keys move, `⏎` takes the highlighted row as above, `⇥` puts any row into the draft without running it, and `esc` closes the menu and keeps the text.
- **Without a highlighted row** `⏎` sends what is written and `⇥` does nothing, until an arrow key chooses a row. That is so when no name fits and the rows are there for their descriptions: they help to find a command, but `⏎` must not run one that the person did not write. The same holds when a newer list has the chosen row no longer and only such a row stands in its place.
- **Phone**: a tap takes the row as `⏎` does.

### 6. When there is no list

One line of words in the menu's own surface, in `fg-muted`, without an icon tile, a color or a bar at its side:

| When                        | Words                                                                                 | Board state                         |
| --------------------------- | ------------------------------------------------------------------------------------- | ----------------------------------- |
| The first read is under way | `Loading commands and skills`, with the light of 0199 going through the words         | `commandLoading`, `commandsLoading` |
| Nothing fits the typed text | `No command or skill matches /dpl.` For `$`: `No skill matches $dpl.`                 | `commandNone`, `commandsNone`       |
| The read failed             | `Commands and skills did not load.`, then the reason in one sentence, and `Try again` | `commandFailed`, `commandsFailed`   |

- **The message field works as if there were no menu.** Typing goes on, and Send and `⏎` send what is written. A command the list does not know can still be typed.
- **`Try again` is a button**, not the highlighted row, so `⏎` never asks again by accident. A read that takes too long ends as a failed one, with its reason.
- **A terminal without a list has no menu.** On a Remote machine Chat shows the terminal's own screen and types into it, so the menu cannot open and there are no words for it.
- **A list that is already there is shown at once.** It is read again behind it: rows change in place, and a read that fails then leaves the list as it is.

## Rationale

- **The project first (P1).** A person in a project looks for what belongs to it. Built-in commands are few and known by name; skills are many and are found by reading. Six rows of built-ins in front of them made the feature look absent.
- **The agent's own list (P1, P4).** Only the agent knows its plugins, what is enabled, and which of two names wins. A list Sigo makes itself offers rows the agent then refuses.
- **The name is what is sent (P1, P3).** The row, the draft and what the agent receives are one text. T3 Code writes every skill as `$name` and translates it for each agent; here nothing is translated, so nothing can be translated wrongly.
- **Groups for looking, a ranked list for typing (P1).** With nothing typed the person reads down, and groups say where they are. With text typed they want the best row first, and group names would stand between the first and the second match.
- **The source on every row (P3).** One row for both lists. In the ranked list it is the only thing that says where a row comes from, and under `Personal` it tells `System` from `Personal`.
- **Filling the draft for skills (P1).** A skill almost always takes a sentence after it. Running it on `⏎`, as 0099 did for every command, sent it without one.
- **A line of words instead of an empty menu (P1, P4).** Each says what is the case and what to do next, and none of them stands in the way of typing.

## Not covered

- Boards of their own for Web: it is drawn as on Desktop ([ChatComposer](../ChatComposer.dc.html)).
- A Bot conversation's `/`, and managing a Bot's **Skill**.
- Creating, editing, installing or turning off an Agent skill from Sigo.
- Showing a skill's name as a chip in a sent message.
- The message field of the terminal view.
- A board state of its own for Antigravity: its menu is the one drawn for Claude Code, with Antigravity's entries.

## Superseded old decisions

- [0099](./0099-chat-composer-commands-and-long-pastes.md) "`/` menu": built-in commands no longer come first, and `⏎` no longer runs a skill or a command that needs words. The full-width `／` also opens the menu. The terminal mark went with ADR-0102. Long pastes and `@` stay.
- [0109](./0109-chat-agent-settings-and-commands.md) "Commands": the phone shows every row and scrolls, not six at a time.
- [0119](./0119-chat-composer-row-menus-live-row-and-edit-diffs.md) §2: Codex's `/` lists its skills as well as its built-in commands, `$` lists what Codex itself reports, and Claude Code's built-in commands come from Claude Code. Sigo adds only those that Claude Code leaves out of its own list (ADR-0099).

## Corresponding check rules

Pending check: no automated check yet; relies on design review. Checked by eye on [ChatComposer](../ChatComposer.dc.html) (`command`, `commandMore`, `commandFilter`, `commandLoading`, `commandNone`, `commandFailed`, and for Codex `skill`, `skillFilter`) and [IOSChat](../IOSChat.dc.html) (`commands`, `commandsMore`, `commandsFilter`, `commandsLoading`, `commandsNone`, `commandsFailed`, `codexCommands`, `codexSkills`).
