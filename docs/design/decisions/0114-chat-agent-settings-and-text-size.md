---
id: 0114
title: "Chat settings for Claude Code and Codex from each agent's own options (model, effort, permissions), and Chat text that follows the pane's Font size"
group: Chat view (proposed 2026-12-10, in review)
date: 2026-12-10
---

# 0114 Chat settings for Claude Code and Codex from each agent's own options (model, effort, permissions), and Chat text that follows the pane's Font size

> Text size amended by [0116](./0116-chat-quiet-by-default.md) (2026-12-11): Chat body text is the pane's Font size (14px at the default), secondary text body − 2px, captions body − 3px.

> "Only while idle" superseded by [0120](./0120-chat-working-text-only-and-settings-after-the-turn.md) (2026-12-11): the selectors take a choice while the agent works, and Sigo applies it once the agent is idle.

## Background

[0109](./0109-chat-agent-settings-and-commands.md) shows an agent's settings as selectors in the composer when a Chat bridge reports them (agy). Claude Code and Codex Chat read the agent's own record and type into its terminal ([ADR-0012](../../adr/0012-chat-view-from-agent-transcripts.md)). Neither reports its settings, so their Chat can neither show nor change the model, the effort or the permissions.

Each agent keeps its choices and current values on disk, and has its own commands to change them in a running session (checked on Claude Code 2.1.341 and Codex 0.175.0; the Codex commands were tried in a live session):

|                | Claude Code                                                                                                                                                                                               | Codex                                                                                                                                   |
| -------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| Current values | Its record: the model and effort of each reply                                                                                                                                                            | Its record: the model, effort and permission profile of each turn                                                                       |
| Model          | The names `/model` takes (Default, Opus, Sonnet, Haiku), plus the extra models Claude Code lists for the account in its settings cache (`additionalModelOptionsCache` in `~/.claude.json`, such as Fable) | Its model catalog (`~/.codex/models_cache.json`, models marked to list): name, description, default effort                              |
| Effort         | The levels `/effort` takes, with its own descriptions                                                                                                                                                     | The levels each model supports, with descriptions, from the catalog                                                                     |
| Permissions    | Modes change only with ⇧Tab, which cycles through the modes the session allows. No command takes a mode                                                                                                   | Profiles Read Only, Default and Full Access, plus profiles defined in Codex's config                                                    |
| Commands       | `/model <name>` (also saved as the default for new sessions) and `/effort <level>` (this session only), both confirmed in its record at once                                                              | `/model <model> --reasoning=<level>` and `/permissions <profile>`, both for this session only. Its record notes them with the next turn |

Separately, the pane menu's Font size changes only the terminal. In Chat view the item is still there and changes nothing visible. Boards: [ChatAgentSettings](../ChatAgentSettings.dc.html), [ChatTextSize](../ChatTextSize.dc.html).

## Decision

### Each agent supplies its own settings

- **Chat draws the settings an agent supplies**, the same way for every agent. Each setting has a name, its choices (name and one-line description, in the agent's own words), the current choice, and the agent command that applies a choice. Bridge agents already supply this (0109).
- **For Claude Code and Codex the settings are read from what the agent keeps** (table above), again each time a conversation opens, so a new agent version brings its own choices. Sigo keeps no list of choices in its UI. When a source is missing or its shape is unknown, a setting falls back to what its command documents (Claude Code's model names), or is not shown.
- **Only settings the agent takes by command are shown.** Claude Code's permission mode has no command, so Chat does not show it; it stays in the terminal (⇧Tab). Chat never presses keys in an agent's picker or mode cycle.
- **Current values come from the agent's record**, never from the screen. Until the record names one, a value is the default the agent saved for new sessions: Claude Code's `settings.json` (the model `/model` saved, else Default, and the effort saved for that model in `modelSettings`) and Codex's `config.toml` (`model`, `model_reasoning_effort`, else the model's default effort, and `default_permissions` or `sandbox_mode`, else the Default profile). So the selectors show with a choice checked as soon as Chat opens, before the first message.

### Settings per agent

- **Claude Code**: Model and Effort, also before the first message.
  - Model sends `/model opus`. Its menu ends with More models in terminal (runs `/model` in the terminal, for full model IDs) and the note "Claude Code also keeps this as its default for new sessions".
  - Effort sends `/effort high`, with the note "For this session only".
- **Codex**: Model, Effort and Permissions.
  - Before the first message, Chat offers the listed models, the effort levels common to those models, and the built-in permission profiles, with Codex's configured defaults checked. A selector whose current value is still unknown shows its name. An effort choice without a known model sends `/model --reasoning=<level>` to keep the session's model. Once Codex records its settings, Chat follows that record.
  - Model and Effort both send `/model <model> --reasoning=<level>`. Effort lists the levels of the current model. A new model keeps the current effort when it supports it, otherwise it takes the model's default. Both menus note "For this session only".
  - Permissions sends `/permissions <profile>`. Full Access comes last, after a rule, with its name in `danger`.

### Applying a choice

- The command shows as a command row (decision 0089). The selector is disabled while the agent takes it.
- Claude Code confirms in its record at once; the selector shows the new choice then. A refused choice keeps the old one, and the row shows the agent's reason.
- Codex notes the change in its record only with the next turn. The selector shows the sent choice, and follows the record if the next turn says otherwise, with the row noting that it did not take.

### Look and behavior

- **Placement**: in the toolbar after `+`, drawn like 0109's selectors: the current choice and a chevron (caption text, `fg-muted`, hover `fill-hover`, at most 160px, truncated).
- **Menus**: a radio menu titled with the setting's name, each choice's description under its name, and the setting's note last.
- **Only while idle**: while the agent works, the selectors are disabled with the tooltip "Available when <agent> is idle". Stop keeps the Send slot (0108).
- **Phone composer**: follows the IOSChat board and omits agent settings selectors, per [0109](./0109-chat-agent-settings-and-commands.md).

### Chat text and the composer

- **Text size follows the pane's Font size in both views.** In Chat, body text is the pane font size: 14px at the default, with a 22px line height ([0116](./0116-chat-quiet-by-default.md)). Secondary text is body − 2px and captions body − 3px (12px and 11px at the default), line heights keep their ratio, and no Chat text goes below 10px. The composer's text follows too.
- **Chrome stays fixed**: toolbar, selectors, buttons, icons, Send or Stop, and the pane's title row keep their sizes.
- **The whole composer box takes focus**: pressing anywhere in the box that is not a control (its padding, the space around the toolbar, the status text) puts the caret in the text. Controls keep their own press.
- **Font size item and shortcuts**: the pane menu item stays Font size. Its radio group and its Increase and Decrease items drop "terminal" from their names. The font shortcuts (⌘+, ⌘−, ⌘0) change the pane font size while focus is in its Chat, as they do in its terminal.

## Rationale

- Choices read from each agent follow its updates and the account's plan without a Sigo release.
- Values from the agent's own record keep Chat truthful without reading the screen.
- The agent's own commands keep the agent in charge and leave the same history as typing them in the terminal.
- Keys pressed into a picker or a mode cycle cannot be confirmed and can land on the wrong choice, for permissions a dangerous one. A setting without a command stays in the agent's terminal.
- A pane control is expected to apply to the pane, whichever view is shown. Keeping the chrome fixed stops the toolbar from jumping and keeps hit targets the same size.

## Superseded old decisions

None. Extends [0109](./0109-chat-agent-settings-and-commands.md) to agents that report no settings, and the configured font size of [0040](./0040-terminal-card-viewport.md) to Chat view.

## Corresponding check rules

Pending check: no automated check yet; relies on design review.
