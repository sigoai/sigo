---
id: 0113
title: "Scratch terminal: one kept-alive shell per Files root, summoned over the pane grid with Ctrl+`"
group: Workbench (decided 2026-12-10)
date: 2026-12-10
---

# 0113 Scratch terminal: one kept-alive shell per Files root, summoned over the pane grid with Ctrl+`

## Background

Users often need a shell for a moment: run a command, check the repository, glance at a log. Today they split a pane (`Cmd+D` / `Cmd+Shift+D`). In Sigo that hurts twice. The split shrinks the neighbouring pane, so a running agent's PTY resizes and its TUI reflows, on every device watching it, once on open and again on close. And `Cmd+W` is `Close pane (keep running)`, so each throwaway shell stays alive in core and piles up in Cmd+K and terminal catalogs. Editors solve the first half with a terminal panel (VS Code and Zed toggle it with `` Ctrl+` ``), terminals with a drop-down window (Ghostty Quick Terminal, iTerm2 Hotkey Window), multiplexers with a popup (tmux `display-popup`), and tiling window managers with a scratchpad. None of them is bound to the repository of the focused work and shared across devices.

## Decision

- **Model**: each Files root (the Git top level of the focused terminal's working directory, or that directory outside a repository) has at most one **Scratch terminal**. It belongs to the environment, not to a device: every trusted device sees the same one. There is one per root and it has no tabs; long-running work moves into the layout with `Open as pane`.
- **Context**: the Scratch follows the same focus rule as the Files rail. A File pane uses its file's root, an open Peek uses the pane beneath it, and an empty tab uses the Space repository. While the Scratch is open, focusing a pane in another root swaps the drawer to that root's Scratch. The header always reads `Scratch · <root name>`.
- **Desktop Workspace pages**: `Cmd+J` opens Scratch over the current page using the Files root selected in that window's Workbench. If the window has no usable root, prompt for a Space and open its Scratch. Navigating between Workspace pages keeps the open Scratch on its root. Hiding Scratch returns focus to the current page and restores the originating editor's caret or selection if it is still on that page.
- **Working directory**: a new Scratch starts at its Files root. Sigo never injects `cd` or any other keys afterwards. The shell stays wherever the user left it.
- **Sheet**: the Scratch slides up from the bottom of the pane grid, full width, at 40% of the grid height by default. A drag handle resizes it and the height is remembered per device. It overlays the grid and never resizes any pane, so no other PTY changes size. With focus in the Scratch, `toggle-pane-zoom` (`Cmd+Shift+Enter`) expands it to the whole grid and back. Motion comes from the motion tokens and is skipped under reduced motion ([0020](./0020-motion-by-tokens.md)).
- **Layers**, bottom to top: pane grid, Peek (File or Terminal), Scratch, then Cmd+K, menus, dialogs and toasts. Scratch and Peek coexist: opening one never closes the other.
- **Shortcut**: `Cmd+J` toggles the Scratch on macOS, and `` Ctrl+` `` on Windows and Linux; both are remappable in the keymap. `next-attention` has no default chord; it is reached through the `Next` buttons in the Inbox header and pane attention bar, or bound by the user. Inside the Scratch, the toggle chord hides it and is not sent to the shell.
- **Taking control on open**: summoning the Scratch is attention. It takes control at once and sizes the PTY to the sheet, with no Observing step. This is the one exception to Observing-on-open in [0083](./0083-terminal-peek.md).
- **Desktop summon latency**: aim to show the sheet on the next display frame after the shortcut. On reopening a live Scratch for the same Files root, present the retained terminal and accept input without waiting for another Host summon. On first use or on a new summon after reconnecting, show the sheet while establishing the terminal. Input intended for Scratch must stay out of the pane or editor that previously had focus. A dismissed or superseded summon cannot reopen the sheet or move focus.
- **Hiding**: hiding returns focus to the pane that had it, and that pane takes control again, unless another device typed into it meanwhile. In that case it stays Observing with `<Device> just typed`. Clicking a pane above leaves the Scratch open and moves focus there. `Esc` belongs to the shell. Use `` Ctrl+` ``, the close button, or `Hide Scratch` in the tab Create menu to hide the Scratch.
- **Lifecycle**: hiding keeps the shell running in core with its history. When the shell exits (`exit`), the sheet hides and the terminal is removed. The next summon creates a fresh one, without a `Finished · exit code` state.
- **Open as pane**: `⌘↵` or the header button splits the focused pane and places the Scratch beside it, as with Peek. From a Workspace page, a successful placement reveals the target Space in the Workbench and focuses the new pane. If placement fails, keep the Scratch and its output open over the current page and show how to recover. After a successful placement it is an ordinary terminal and shows up everywhere terminals do. The next summon creates a fresh Scratch for that root.
- **Entry**: the tab bar's Create (+) menu lists `New Scratch Terminal` below `Terminal`, with the current shortcut. It opens the Files root's existing Scratch shell or creates one on first use. The row reads `Hide Scratch` while the sheet is open and shows a status dot while the sheet is hidden with a foreground process active. Offline and core loss prevent opening Scratch. An open sheet uses the existing core-lost state.
- **Lists**: a Scratch never appears in Inbox, the Cmd+K terminal list, or tab names. Cmd+K offers one command, `Toggle Scratch`.
- **Scope**: the first release covers Web, Desktop, and the Local workbench. Later releases add a mobile bottom sheet with the same model; an optional, default-off system-wide Desktop shortcut; and a finished-command success/failure mark, which needs shell integration.

## Rationale

The cost of a throwaway shell must be zero for everything else on screen: no layout change, no PTY resize, no leftover terminal. Binding the Scratch to the Files root makes its working directory right by construction, and reusing the Files rail focus rule means the rail and the Scratch can never disagree. A Scratch is summoned in order to type, so the Observing step that protects other people's terminals in Peek would only add a keystroke here. Keeping it out of lists is what stops it from becoming the clutter it replaces. `Cmd+J` is the editor convention for opening the terminal panel, so on macOS the Scratch takes it and attention navigation drops its default chord and stays on the `Next` buttons.

## Superseded old decisions

None. [0083](./0083-terminal-peek.md) keeps Observing-on-open for every terminal except the Scratch.

## Corresponding check rules

Pending check: E2E asserts that summoning and hiding the Scratch leaves every pane's PTY size unchanged, that the Scratch is absent from Inbox and the Cmd+K terminal list, and that two devices summoning in the same Files root attach to the same terminal.

- Desktop acceptance uses a real macOS shortcut. Measure shortcut-to-first-visible-frame and shortcut-to-first-key-echo separately for a warm reopen, first use, and recovery after a core restart. Include a Workspace Document with an active selection. Verify input reaches Scratch, then hide it and verify the original draft, selection, and scroll position. Verify successful placement reveals the target pane and a rejected placement preserves the Scratch session.
- Compare the native sheet against the [ScratchTerminal board](../ScratchTerminal.dc.html) in dark and light themes. The sheet has one header and a focused terminal body. Verify its default 40% stage height, resize, zoom, and overlay behavior without resizing the background workbench panes.

- 2026-12-17: `Cmd+J` no longer means `next-attention` anywhere (supersedes the `Cmd+J` mentions in 0010, 0031, 0037, 0051 and 0063 for the next-attention chord). `next-attention` ships without a default chord; the Inbox header and pane attention bar show a clickable `Next` button instead of a key hint.
