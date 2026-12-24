---
id: 0083
title: "Terminal peek: terminals outside the layout open over the pane grid, Observing until you type"
group: Inbox (decided 2026-12-08)
date: 2026-12-08
---

# 0083 Terminal peek: terminals outside the layout open over the pane grid, Observing until you type

## Background

Agents spawn helpers (`hc run --bg`, sub-agents, test runners). Helpers have no pane: they show only as nested rows in Inbox. Clicking one replaced the whole workbench with a standalone terminal page (an "All terminals" link, a large title, the core name and the PTY grid). The page swapped the user's layout away for a glance, looked unlike any other surface, and resized the helper's PTY on open, so its TUI reflowed every time someone looked at it. Herdr App shows the same helpers in a peek over the current workbench.

## Decision

- **One rule for Inbox, Cmd+K and Cmd+J**: a terminal that has a pane in the current computer's layout focuses that pane (switching Workspace or tab when needed). A terminal without a pane opens a **Terminal peek**. No click replaces the workbench with a standalone terminal page.
- **Sheet**: the peek covers the pane grid exactly, below the tab bar, with no scrim, like the narrow File peek ([0081](./0081-files-rail-peek-and-file-pane.md)). Terminals need width, so it is never a 100-column side sheet. File peek and Terminal peek share one slot: opening one closes the other.
- **Header**: agent mark, title, canonical status (`In progress`, `Needs you`, `Done`, `Idle`, `Error`), and `from <parent title>`, which opens the parent. When the parent has no Inbox title, the link shows a compact address suffix. More actions holds Copy address for the full address of the peeked terminal. On the right: `Open as pane ⌘↵`, More actions, Close.
- **Observing on open**: opening a peek is not attention in the sense of [ADR-0016](../../adr/0016-size-follows-attention.md). The screen uses the configured terminal font size, follows the latest output, and scrolls when an existing grid overflows. Fit view scales the screen locally on request, and Actual size restores the configured font size. The first passive attach can offer the measured Peek grid to a size-control core, which decides whether it can set the initial size before replay. Opening or resizing the sheet preserves a grid already set by another viewer. A status strip says `Observing · type to take control`.
- **Taking control**: the first key press, paste or click in the screen takes control ([0012](./0012-implicit-take-control.md)) and reflows the PTY to the sheet. The strip disappears and the header shows `You took control`.
- **Keys**: while Observing, the peek holds focus: `Esc` closes, `↑ ↓` move to the previous or next Inbox row and peek it, `⌘↵` opens it as a pane; any other key takes control and is delivered. After taking control every key, `Esc` included, belongs to the terminal, because agents need `Esc`. Close then with the close button, a click outside, or `⌘↵` to keep it. Focus returns to the terminal that had it.
- **Going somewhere else**: opening a Space, a tab or a terminal that has a pane closes the peek, also when that place is already in front, and the keyboard goes to the terminal there. One click in the sidebar is enough, after taking control too. Deleting the peeked agent ([0184](./0184-closing-ends-and-agents-are-deleted.md)) closes the peek. A change of the layout from another device does not.
- **Search**: `⌘F` opens the same search bar as a pane, over the top right of the screen; the header has no search button. Searching only looks: it never takes control or sends a byte to the PTY. `Esc` closes the search first and gives the keyboard back to the screen; the next `Esc` closes the peek while Observing and belongs to the terminal after taking control. This holds wherever the keyboard is, and in every pane and in Scratch: closing a search must not interrupt an agent. While the search field holds the keyboard, `↑ ↓` stay in it.
- **Open as pane**: `⌘↵` or the button splits the focused pane and places the terminal beside it (the `split-pane` layout op), with the sheet animating into its cell.
- **States**: header first, screen when the first frame arrives (`loading`); a finished terminal keeps its last screen with `Finished <time> · exit code <n>` and cannot take input (`exited`).
- **Inbox tree**: helpers nest under the terminal that spawned them (`parent`), a helper of a helper one level deeper (indent per level), never flattened onto the root. The row whose terminal is peeked shows the selected fill.
- Board TerminalPeek (`peek` axis: observing, control, exited, loading, nested).

## Rationale

Looking at a helper is far more frequent than working in it. Preserving the shared layout and any existing PTY grid makes glancing predictable, while a new terminal can use the Peek grid on its first paint. Typing is a deliberate act, so it is the moment to take control, as on every other device. Keeping `Esc` for the terminal after takeover avoids interrupting an agent by accident while still letting a glance end with `Esc`.

- **Exception**: a Scratch terminal takes control when summoned and is not observed first ([0113](./0113-scratch-terminal.md)).

## Superseded old decisions

Dragging the peek header into the grid (dropped 2026-12-22): `⌘↵` and `Open as pane` already place the terminal, and a pane can be dragged afterwards.

The standalone terminal page as the destination of Inbox rows, Cmd+K, Cmd+J, and legacy terminal links. Direct terminal links follow pane-first deduplication. A bookmark or history entry for a pinned terminal selects its existing Workspace, tab, and pane in the same preference order as Inbox. An unpinned terminal opens an observing Peek. Both outcomes canonicalize the URL to the workbench.

## Corresponding check rules

E2E covers actual size, manual fit, first-key takeover, searching a peek without taking control, and leaving a peek by a click on a Space. The core RPC tests cover negotiated initial sizing and observation on cores without size control.
