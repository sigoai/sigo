---
id: 0109
title: "Chat agent settings and commands: the agent's own settings as selectors in the web composer, and its / commands on web and the phone"
group: Chat view (decided 2026-12-10)
date: 2026-12-10
---

# 0109 Chat agent settings and commands: the agent's own settings as selectors in the web composer, and its / commands on web and the phone

> Partly superseded by [ADR-0086](../../adr/0086-chat-view-over-the-agents-own-program.md) (2026-12-17): the Chat bridge is removed, so no agent reports settings or commands through ACP. Settings follow [0114](./0114-chat-agent-settings-and-text-size.md); the `/` menu and the phone command picker still apply to the commands each adapter knows.

> "Commands" partly superseded by [0204](./0204-chat-commands-and-skills-from-the-agent.md) (2026-12-24): the phone shows every row and scrolls, not six at a time, and a tap puts a skill into the draft.

## Background

An agent driven by a Chat bridge reports what it offers beyond messages through ACP: its settings (`configOptions`: agy 1.5.27 reports model, thinking level and mode) and its slash commands (`available_commands_update`: agy reports 112, one name twice). Sigo should not hard-code any of them, since each agent and version offers different ones. No board draws settings, or a `/` menu on the phone. Boards [ChatComposer](../ChatComposer.dc.html), [IOSChat](../IOSChat.dc.html).

## Decision

- **Settings, web**: one selector per setting the agent reports, in the toolbar after `+`. Each shows the current choice and a chevron (caption text, `fg-muted`, hover `fill-hover`, at most 160px, truncated) and opens a radio menu titled with the setting's name, with each choice's description under its name. While the agent takes a choice the selector is disabled; the new choice shows once the agent answers with its settings. A refused choice says so in a toast.
- **Phone composer**: follows the IOSChat board and omits agent settings selectors.
- **Names**: the agent's own. A setting's `category` is not used to decide anything. With no settings reported, no selector shows.
- **Per conversation**: a choice made in Chat is recorded with the bridge's conversation and set again when a rerun reopens it, since the agent starts a reopened conversation from its defaults. Other terminals' conversations keep theirs.
- **Commands**: the agent's commands fill the same `/` menu as Claude Code's, once per name. A command's input hint shows after its name, and on web Enter completes such a command so the input can follow. On the phone, `/` at the start of the draft opens the commands above the composer in the `@` picker's shell, at most 6 at a time; a tap puts the command in the draft, or runs one that opens a dialog and switches to the terminal. A command is sent as message text and shows as a command row. Its turn may end without a reply, which is not an error.

## Rationale

The agent knows its settings and commands, and ACP tells clients to show what the agent reports instead of modes, which are going away. The toolbar already holds the composer's secondary controls, so the selectors need no new row on web. On the phone the existing picker also serves slash commands.

## Superseded old decisions

None. Complements [0090](./0090-chat-composer-files-and-images.md), [0097](./0097-chat-composer-card-corners.md) and [0108](./0108-chat-stop.md).

## Corresponding check rules

Pending check: no automated check yet; relies on design review.
