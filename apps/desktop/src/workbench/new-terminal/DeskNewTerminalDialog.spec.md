---
board: DeskNewTerminal
component: apps/desktop/src/workbench/new-terminal/DeskNewTerminalDialog.tsx#DeskNewTerminalDialog
ticket: SIGO-1111
---

# DeskNewTerminalDialog

Centered 560px native NSH modal `Dialog` for creating a terminal in a chosen Computer / Space / Branch with a program preset or custom command, optional task name, and placement (`DU-012`).

## Structure

- Centered `Dialog` (`w-[560px]`, `rounded-(--radius-panel)`, `bg-surface-card`, `border-line-hair`, `bg-fill-scrim` backdrop).
- Header with `New terminal` title (`text-(--text-title)`) and circular `Close` icon button.
- Four form sections: Where (34px capsule selector + `or New worktree` action), Program (4-column 52px radio cards + 34px mono Command input), optional Task name input, and Place (3-segment 34px radio group).
- Footer with core persistence note, `Cancel`, and primary `Create` (`Cmd+Enter`) buttons.

## Variants

- Program presets: `claude`, `codex`, `opencode`, `shell` (with `Last used` and `Not installed` subtitles).
- Placement modes: `On its own` (`createTab`), `Split right` (`createSplit` right), `Split below` (`createSplit` down).

## States

- `state`: ready / where / options / notInstalled / starting / failed
- Default open state (dark and light themes), submitting state, and inline `role="alert"` error state on creation failure.

## Props mapping

| Board prop | Component prop                                    | Notes                                                         |
| ---------- | ------------------------------------------------- | ------------------------------------------------------------- |
| `state`    | `open`, `layout`, `sidebarSpaces`, `availability` | Dialog visibility, Where destinations, and agent availability |

## Tokens

- `surface-card`, `fill-scrim`, `fill-regular`, `fill-hover`, `fill-selected`, `fill-segment`, `fill-segment-on`, `fill-primary`, `accent-dim`, `fg`, `fg-muted`, `fg-subtle`, `fg-on-accent`, `line-hair`, `danger`, `radius-panel`, `radius-card`, `radius-capsule`, `radius-row`, `radius-inner`, `text-title`, `text-body`, `text-body-sm`, `text-label`, `text-caption`.

## Accessibility

- `Dialog` sets `accessibilityLabel="New terminal"`, `closeOnEscape`, and `closeOnBackdropPress`.
- Program and Place use `role="radiogroup"` with `role="radio"` children and explicit `accessibilityLabel`.
- Supports `Cmd+Enter` submission and `Esc` dismissal without changing underlying terminal geometry.

## Do not

- Do not render inline in the workbench document flow or shrink underlying panes when opening.
- Do not use `bg-surface-float`; use semantic `bg-surface-card` / `bg-surface-popover` tokens.
