---
board: DeskNewTerminal
component: apps/desktop/src/workbench/new-terminal/DeskNewTerminalDialog.tsx#DeskNewTerminalDialog
ticket: SIGO-1111
---

# DeskNewTerminalDialog

Starts an agent or a shell in a Space ([DeskNewTerminal.dc.html](../../../../../docs/design/DeskNewTerminal.dc.html), decision [0178](../../../../../docs/design/decisions/0178-one-dialog-and-plain-words.md), `DU-012`).

## Structure

- `Dialog` of 480px with `DialogBody`: the title, the fields, one line above the buttons when it did not start, then `Cancel` and the filled button, `Start` and the name of the agent.
- **Start**: Claude Code, Codex, OpenCode, Antigravity, Pi and No agent, three in a row (decision [0228](../../../../../docs/design/decisions/0228-every-agent-in-new-terminal.md)). What was used last is chosen already. One that is not installed cannot be chosen, and one line under them says which.
- **Where**: a native menu of computers and Spaces, and last `New worktree of <Space>…`.
- **Options**, closed at first: a name, a command, and where the terminal goes.

## Variants

- `Command` runs what is typed instead of the agent that is chosen. The plain name of an agent starts it with its Chat.
- `Split right` and `Split down` need the Space that is in front; with another one the terminal opens on its own.

## States

- `state`: ready / where / options / notInstalled / starting / failed

`where` is a native menu, and `starting` shows at once.

## Props mapping

| Board   | Code                                                  | Notes                                              |
| ------- | ----------------------------------------------------- | -------------------------------------------------- |
| `state` | `open`, `sidebarSpaces`, `availability`, `onDispatch` | What is installed is asked again for each computer |

## Tokens

- `surface-float`, `fill-scrim`, `line`, `radius-panel`: the dialog
- `fill-regular`, `fill-hover`, `fill-selected`, `radius-row`: choices and menu fields
- `fill-faint`, `line-well`, `line-focus`: text fields
- `fill-primary`, `fg-on-primary`, `fg-disabled`: the filled button
- `fg`, `fg-muted`, `fg-subtle`, `danger`: text

## Accessibility

- The dialog is named `New terminal`. `Escape` and a press beside it close it.
- Program and place are radio groups with arrow keys. `⌘⏎` presses the filled button.

## Do not

- Do not ask for what Sigo can find out or choose.
- Do not draw it in the page: panes keep their size while it is open.
