---
board: DeskNewTerminal
component: apps/desktop/src/workbench/new-terminal/DeskNewTerminalDialog.tsx#DeskNewTerminalDialog
ticket: SIGO-1111
---

# DeskNewTerminalDialog

Starts an agent or a shell in a Space ([DeskNewTerminal.dc.html](../../../../../docs/design/DeskNewTerminal.dc.html), decision [0178](../../../../../docs/design/decisions/0178-one-dialog-and-plain-words.md), `DU-012`).

## Structure

- `Dialog` of 480px with `DialogBody`: the title, the fields, one line above the buttons when it did not start, then `Cancel` and `Create`.
- **Program**: Claude Code, Codex, Antigravity and Shell side by side. What was used last is chosen already. One that is not installed cannot be chosen, and one line under them says how to get it.
- **Where**: a native menu of computers and Spaces, and last `New worktree of <Space>…`.
- **Options**, closed at first: a name, a command, and where the terminal goes.

## Variants

- `Command` runs what is typed instead of the program that is chosen.
- `Split right` and `Split below` need the Space that is in front; with another one the terminal opens on its own.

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
- Program and place are radio groups with arrow keys. `⌘⏎` presses `Create`.

## Do not

- Do not ask for what Sigo can find out or choose.
- Do not draw it in the page: panes keep their size while it is open.
