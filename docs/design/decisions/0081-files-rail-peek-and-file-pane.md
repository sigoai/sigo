---
id: 0081
title: "Files: one tree rail, a peek that never resizes terminals, and file panes"
group: Files (decided 2026-12-07)
date: 2026-12-07
---

# 0081 Files: one tree rail, a peek that never resizes terminals, and file panes

> Partly superseded by [0187](./0187-changes-open-as-one-sheet.md) (2026-12-24): the panes behind a peek are out of focus, the peek lies in their middle, and a file chosen in Changes opens the Changes sheet. The rest stays.

## Background

Users watching agents need to see the files an agent touched, open a path printed in a terminal, and hand a file back to an agent. Comparable tools either swap the tree for the viewer in a narrow panel, add a third column, or open files as tabs that take the terminal's place. Sigo is a way to watch over agents and pick up work, not an IDE ([0038](./0038-changes-view.md)).

## Decision

- **Files rail**: a flat, full-height rail on the right, mirroring the sidebar ([0058](./0058-sidebar-flat-rail.md)), toggled with `Cmd+Shift+E`. It holds one tree and no tabs. Changes stays in the pane card ([0038](./0038-changes-view.md)).
- **Root follows the focused pane**: the root is the Git root of the focused pane, or its working directory outside a repository. Each root keeps its own expansion, scroll position and selection. A pin keeps the current folder. The computer name appears only for another computer.
- **Tree rows**: 28px rows, 16px indent, one stroke icon style with no file-type colors ([0019](./0019-icons-inline-svg-no-emoji.md)). Single-child folder chains are merged. Git state colors the name and a trailing letter: added uses the diff-added color, deleted uses the diff-removed color with a strikethrough, modified keeps the normal name with a muted `M`. A file an agent is writing shows a dot in the In progress color ([0008](./0008-agent-status-colors.md)). Ignored files use the subtle text color, never lower opacity.
- **Changed files only** is a toggle on the same tree, with the hierarchy kept. **Filter** opens from the search button, `/` or `Cmd+F`, and narrows the tree in place.
- **Peek**: a single click or `Workspace` opens a transient sheet over the pane grid, below the tab bar. It has no scrim and never resizes a terminal, so PTY sizes and other devices are unaffected. There is one peek at a time; the arrow keys browse the tree while it is open.
- **Peek width**: 100 columns of code (820px), anchored to the rail (to the window edge when the rail is closed), as long as at least 320px of the pane grid stays visible. Otherwise the peek covers the pane grid exactly, so no sliver of a cut terminal remains. Its left edge can be dragged and the width is remembered. Markdown wraps; code and diffs scroll horizontally.
- **Peek focus**: the peek holds keyboard focus while it is open. `Esc`, `Workspace`, the close button, or a click outside closes it, and focus returns to the terminal that had it (a clicked terminal takes focus instead). `Esc` therefore never reaches a terminal while a peek is open. Working in a terminal beside a file is what a file pane is for.
- **File pane**: `Enter`, a double click, the "Open as pane" button, or dragging the peek header pins the peek as a pane beside terminals. A file that already has a pane focuses that pane. A file pane uses the pane card shell ([0021](./0021-pane-card-shell.md), [0025](./0025-pane-card-header.md)), has no tabs and no history; links inside it open in the peek.
- **One viewer**: `File | Diff` for changed files (Diff is against HEAD and is the default when opened from changed-only mode), `Preview | Source` for Markdown. Lines an agent just wrote are tinted in the In progress color.
- **Read-only**: no editing in the first version. "Open in editor" and "Reveal in Finder" exist only for this computer.
- **Terminal and files**: `Cmd`-click on a path in a terminal opens the peek at that line. Dragging a file from the tree onto a pane inserts its path with the frame of [0045](./0045-insert-file.md). Selected lines can be sent to the last focused terminal; the button names that terminal, the target pane shows the same dashed frame when it is visible, Enter is never pressed, and the peek stays open. Closing the peek then puts focus on that terminal. On a terminal the device is Observing, sending takes control implicitly ([0012](./0012-implicit-take-control.md)).
- **States**: a folder being read shows skeleton rows; the peek shows its header first and content later; a deleted file keeps the last version read with a notice; when the computer is offline the tree shows the last known files and files cannot be opened. Boards DeskFiles (`files` axis), FilePeek (`peek` axis) and FilePeekWide (`peek` axis, 1920px window).
- **Row menu**: right-click a row (or the peek's More button) for Peek, Open as pane, Insert path (the last focused terminal is named beside it), Copy path, Copy relative path, Open in editor and Reveal in Finder, in that order.
- **Files that are not plain text**: images are previewed, fitted and never upscaled. Binary files show no preview, only Reveal in Finder and Copy path, and cannot become a pane. Text files over 512 KB (the limit of [0038](./0038-changes-view.md)) show their first 2,000 lines with a notice and no Diff.
- File panes live in the shared layout and therefore appear on every device that shows that tab ([ADR-0039](../../adr/0039-files-client-stack-and-file-pane-layout.md)). Phone and tablet layouts are decided later.

## Rationale

Looking at a file is far more frequent than keeping it open, so the frequent action must not move anything: an overlay keeps every PTY at its size, while pinning is a deliberate layout change. One reusable peek replaces preview tabs and hidden reuse rules. Because the peek owns focus, the meaning of `Esc` never depends on an invisible focus location, and an agent cannot be interrupted by accident. A single tree with toggles avoids a second copy of Changes. Read-only keeps the product out of IDE territory; edits go through the agent or the user's editor.

## Superseded old decisions

None.

## Corresponding check rules

Pending check: no automated check yet; relies on design review.
