---
id: 0253
title: "New terminal on the phone chooses model and effort inside the agent picker, and both agent views show them under More"
group: Mobile (decided 2026-12-30)
date: 2026-12-30
---

# 0253 New terminal on the phone chooses model and effort inside the agent picker, and both agent views show them under More

> 2026-12-30, decided by the owner after reviewing the two-row draft in Preview. Extends New on the phone ([0234](./0234-the-phone-starts-with-terminals.md)), New terminal agent tiles ([0229](./0229-every-agent-in-new-terminal.md)) and Chat settings ([0114](./0114-chat-agent-settings-and-text-size.md)). Boards: [`IOSCompose`](../IOSCompose.dc.html), [`IOSChat`](../IOSChat.dc.html), [`IOSTerminal`](../IOSTerminal.dc.html).

## Background

- **Starting a new terminal on the phone (`IOSCompose`) offered only the agent and the Space.** Someone starting Claude Code or Codex could not pick a specific model or reasoning effort until after the terminal started.
- **Adding separate Model and Effort chips to `IOSCompose` required a second toolbar row,** which made the floating composer taller and busier than a quick one-sentence sheet should be.
- **Inside an open agent, `Model and limits` lived in `…` of Chat view (`IOSChat`), but not in Terminal view (`IOSTerminal`),** and the menu row did not show the current model and effort at a glance. `IOSChat` also had no dedicated `Effort` picker state on the board.

## Decision

- **`IOSCompose` keeps its single bottom row** (`[Agent ▾]` `[Space ▾]` `[photo]` `[mic]` `[↑]`):
  - When a specific model is chosen, the agent chip shows that model's name beside the agent's mark (for example `Opus 5.6`); while on `Default`, it shows the agent's short name (`Claude`).
  - **Tapping the agent chip opens one integrated popover (`Who does it`)** holding:
    - **The six agent choices three in a row** (`Claude Code`, `Codex`, `OpenCode`, `Antigravity`, `Pi`, `No agent`, matching [0229](./0229-every-agent-in-new-terminal.md)).
    - **`Model` and `Effort` rows directly beneath them** (hidden for `No agent` or an offline computer), both set to `Default` until chosen. Each row opens a native radio menu in place (`Default` first, then the agent's models or effort levels). Switching the agent resets `Model` and `Effort` to `Default` (P2). While the computer has not answered with the agent's models, skeleton bars stand inside the two rows while typing and sending remain unblocked.
- **Keep `Effort` as the term across terminal compose and conversation settings** (matching Desktop `ChatComposer`, [0114](./0114-chat-agent-settings-and-text-size.md)).
- **Inside an agent conversation, keep `Model and limits` in the top-right `…` menu and make it visible in both views:**
  - Show the current model and effort on a muted second line under `Model and limits` (e.g. `Opus 5.6 · High`) in both `IOSChat` and `IOSTerminal`.
  - Add `Model and limits` to `IOSTerminal`'s `…` menu for agent terminals (omitted for plain shells), opening the same `Model and limits` sheet as Chat view.
  - Add the `settingsEffort` state to `IOSChat`, using the same radio list and descriptions as Desktop `ChatComposer`.

## Rationale

- P1: the compose sheet stays compact and single-row above the keyboard, while picking an agent naturally offers its model and effort (including `Default`) right in the same place.
- P2: resetting model and effort to `Default` when switching agents prevents invalid agent/model combinations.
- P3: reusing the 3-in-a-row agent tiles from `DeskNewTerminal`, the inline `Model` / `Effort` menu rows from `IOSBotNew`, and `Effort` / `Model and limits` from `ChatComposer` and `IOSChat` keeps one consistent visual language across platforms.

## Rejected alternatives

- **Two toolbar rows in `IOSCompose` (`[Agent]` `[Model]` `[Effort]` over `[Space]` + actions).** Drawn first and rejected after review: added vertical bulk to the quick compose sheet.
- **Turning `IOSCompose` into a full grouped form sheet like `IOSBotNew`.** Breaks the fast one-sentence-over-the-keyboard flow of rule T2.
- **Splitting `Model` and `Effort` into separate submenus inside the `…` menu.** Fragments the `Model and limits` sheet and pushes limits into its own row.

## Not covered

- Desktop `DeskNewTerminal` model and effort selection is unchanged by this decision.
- Agents that report no model list (such as Antigravity) omit the model/effort rows when unsupported.

## Superseded old decisions

None. Extends [0234](./0234-the-phone-starts-with-terminals.md) and [0114](./0114-chat-agent-settings-and-text-size.md).

## Corresponding check rules

- [Rules: phone and tablet](../rules/phone.md): T2. `design:check` covers the boards, their tokens, and the sample data.
