---
board: ChatAgentSettings
---

# ChatAgentSettings (Pending Implementation)

The settings Claude Code and Codex supply, in the [ChatComposer](./ChatComposer.spec.md) toolbar (decision 0114): model, effort and permissions, with choices and current values read from each agent's own files and record. Board [ChatAgentSettings](../../design/ChatAgentSettings.dc.html). Bridge agents keep the selectors of decision 0109, drawn the same way.

## Structure

- Placement: in the toolbar after `+`, 2px apart, before the status text and Send. Claude Code: Model, Effort. Codex: Model, Effort, Permissions. Only settings the agent takes by command appear.
- Selector: 28px capsule, padding 0 / 8, 12 / 16 `fg-muted`, at most 160px with the value truncated, a 12px chevron 4px after it. Hover and open take `fill-hover` and `fg`.
- Menu: opens above the composer at its selector, 320px on `surface-popover` with `elevation-overlay`, a 0.5px `line-overlay` ring and `radius-card`, padding 4. A list taller than the space above the composer scrolls inside the menu (the board shows six of the eight models Codex lists).
  - Title: the setting's name, 11 / 16 weight 500 `fg-subtle`.
  - Choices: `menuitemradio` rows with `radius-row`, padding 6 / 8, the name at 13 / 18 and the agent's own description under it at 12 / 16 `fg-subtle`. The current choice takes `fill-selected` and a 14px check.
  - Claude Code's Model: after a rule, `More models in terminal` with an arrow up-right.
  - Codex's Full Access: last, after a rule, its name in `danger`.
  - Note: after a rule, 11 / 16 `fg-subtle`. Claude Code's Model: `Claude Code also keeps this as its default for new sessions`. Effort, and Codex's Model: `For this session only`.
- Tooltip (while the agent works): 11 / 16 on `surface-popover`, `radius-inner`, padding 4 / 8.

## Variants

- Claude Code: Model, Effort.
- Codex: Model, Effort, Permissions.

## States

- `state`: claude / modelMenu / effortMenu / working / codex / codexModelMenu / codexEffortMenu / permissionsMenu

`claude` shows `Opus 5.5` and `High` read from Claude Code's record. `modelMenu` lists Claude Code's model names plus Fable, which Claude Code lists for this account. `effortMenu` shows its five levels. `working` opens the Model menu while the agent works: Sonnet, just chosen, shows in the selector at once, the menu says `Switches when Claude Code is idle` above its note and leaves out More models, and Stop holds the Send slot (decisions 0108, 0120). `codex` shows `GPT-6.1 Terra`, `xhigh` and `Default` read from Codex's record. `codexModelMenu` lists the models in Codex's catalog, `codexEffortMenu` the levels the current model supports, and `permissionsMenu` Codex's three profiles, all in Codex's own words.

## Props mapping

| Board   | Code                     | Notes                                                                              |
| ------- | ------------------------ | ---------------------------------------------------------------------------------- |
| `state` | agent, menu, agent state | `working` while the agent's turn runs; the menus are the selectors' own open state |

Each setting comes as a name, choices (name and description), the current choice, and the agent command that applies a choice: `/model opus` and `/effort high` for Claude Code; `/model <model> --reasoning=<level>` and `/permissions <profile>` for Codex.

## Tokens

- `surface-card`: board background
- `surface-float`: composer box
- `surface-popover`: menu, tooltip
- `elevation-rest`: composer box
- `elevation-overlay`: menu, tooltip
- `line-hair`: box ring, menu rules
- `line-overlay`: menu and tooltip rings
- `fill-hover`: hovered or open selector
- `fill-selected`: current choice
- `fill-regular`: empty Send
- `fill-primary`: Stop
- `fg-on-primary`: Stop square
- `fg-on-popover`: menu text
- `fg`: open selector text
- `fg-muted`: selectors, `+`
- `fg-subtle`: descriptions, menu title and note
- `fg-disabled`: disabled selectors
- `danger`: Full Access
- `radius-capsule`: selectors, Send, Stop
- `radius-card`: box, menu
- `radius-row`: menu rows
- `radius-inner`: tooltip

## Accessibility

- The selectors sit in a group named `<agent> settings`.
- A selector is a button with `aria-haspopup="menu"`, `aria-expanded`, and the accessible name `<setting>: <current choice>`, such as `Model: Opus 5.5`.
- Menu choices are `menuitemradio` with `aria-checked`. Arrow keys move, `⏎` picks, `esc` closes and returns focus to the selector.
- While the agent works the selectors are `aria-disabled` and keep their tooltip reachable by focus.

## Do not

- Do not keep lists of choices in Sigo; read them from the agent.
- Do not read values from the terminal screen.
- Do not show a setting the agent cannot take by command, and do not press keys in an agent's picker or mode cycle.
- Do not show a Claude Code choice as applied before its record confirms it.
- Do not write literal color values.

## Deviations

None.
