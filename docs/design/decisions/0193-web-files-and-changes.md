---
id: 0193
title: "Web shows files and changes as Desktop does, and keeps none of them"
group: Files (decided 2026-12-25)
date: 2026-12-25
---

# 0193 Web shows files and changes as Desktop does, and keeps none of them

> 2026-12-25, for SIGO-1285 under [ADR-0098](../../adr/0098-web-workbench-through-the-relay.md). [0187](./0187-changes-open-as-one-sheet.md) left Web open.

## Background

Desktop has the Files rail, the Changes sheet, the peek and the file pane ([0081](./0081-files-rail-peek-and-file-pane.md), 0187). In a browser the window is often narrower, the browser owns some keys and the right mouse button, and the content of the files comes from another computer through the Relay.

## Decision

- **The same surfaces**: the rail with `Files` and `Changes`, the Changes sheet, a peek of one file over the panes, and the file pane. There is no `Changes` view in the card of a terminal ([0038](./0038-changes-view.md)).
- **The rail shows the folder of the focused terminal or file pane**, the Git root when it has one. The folder of the Space is used only for an empty tab. `Keep this folder` holds it.
- **It is closed at first**, and the browser remembers whether it was open. Below 1080px it lies over the panes, below the row of the tabs, and a chosen file closes it ([M15](../rules/main-window.md)).
- **Nothing of a file is stored in the browser**: no name, no content, no list of a folder. While a computer is offline the page shows what it read last, until it is reloaded.
- **A file is not trusted.** Its Markdown shows no raw HTML and loads no image, and an SVG is only the source of an `img`.
- **A path in the output of a terminal is a link only when the computer has that file.** Command-click, or Control-click outside macOS, opens it at its line and takes no control. A name without a folder counts from the folder that the shell reported; without a report it is no link.
- **`Insert path` types one quoted word** where the person writes: in the terminal, or in the message while Chat shows. It never presses Enter.
- **A Markdown file with changes has three views**: Preview, Source and Changes.

## Rationale

P4: the content is private, so the safest copy is the one that does not exist. The cost is that a reload while offline shows no tree. P1: a link that leads nowhere is worse than none, and most words with a dot are not files.

## Rejected alternatives

- **The offline snapshot of folder names of [ADR-0039](../../adr/0039-files-client-stack-and-file-pane-layout.md)** in IndexedDB. Names of files tell a lot, and a page without a connection can open none of them.
- **The folder of the Space first, as on Desktop.** On Web most Spaces are opened to look at what one agent did, in its folder.

## Not covered

Adding chosen lines to a terminal, dragging a file or the header of a peek, marks of the lines an agent just wrote, and reading ahead on hover. The phone is [ADR-0039](../../adr/0039-files-client-stack-and-file-pane-layout.md).

## Corresponding check rules

`tooling/tests/web-files-*.spec.ts` run on a real core through the Relay. `web-files-private.spec.ts` searches everything the browser stores.
