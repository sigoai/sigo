---
id: 0187
title: "Changes open as one sheet, and what is behind a file is out of focus"
group: Files (decided 2026-12-24)
date: 2026-12-24
---

# 0187 Changes open as one sheet, and what is behind a file is out of focus

> 2026-12-24, decided by the owner on a comparison page of two versions. The owner had asked why the window that opens from Changes has no blur behind it, and for a better way to show the changes.

## Background

- **It did not look like it lay on top.** [0081](./0081-files-rail-peek-and-file-pane.md) gave the peek no scrim, so the terminals stay readable. In the app it also had no shadow, and it lay over the tabs and the Files rail. The text of the terminals ran into the text of the file.
- **It showed one file.** People open Changes to look over what an agent did. That is all files, one after the other, and each needed a trip to the rail.
- **It spoke Git.** `@@ -18,5 +19,10 @@` says nothing to most people, and a full green or red row hides which words changed.

## Decision

### The Changes sheet

- **A file chosen in the Changes list opens the Changes sheet**, with every changed file one under the other, at that file. It is centered in the window, 100px from its sides and at most 1240px wide.
- **At the left are the files**, 272px, in the order of the rail, each with its folder and its counts. The header names the file at the top of the view, and its row is the selected one; both follow the scroll. A press on a row goes to that file.
- `File` shows the whole of the file in the header. `Open as pane`, `More` and the lines that are added to a terminal work as in a peek.
- **Keys**: Up and Down go to the file before and after, Return opens a file pane, Esc or Space closes. A press outside closes too. The keyboard goes back to where it was.
- **Below 1080px the list gives way** to two arrows and `1 of 5` in the header, and `Open as pane` is in `More`.
- **A file without text says so in its place**, and a very large change waits behind `Show it`. Neither stops the files after it.
- The sheet only shows. There is no staging, discarding or committing ([0038](./0038-changes-view.md)).

### Behind it

- **Behind the Changes sheet the whole window is out of focus**, as behind Settings ([0167](./0167-settings-window-on-s2.md)): 8px blur and `fill-scrim` at 40%, the window controls sharp, and only dimmed with Reduce transparency.
- **Behind a peek of one file only the panes are.** The rail stays sharp, because the next file is chosen there; so do the tabs and the sidebar. The peek is 832px wide in the middle of the panes, with at least 32px of them around it.
- Both lie on `surface-float` with `radius-panel` and `elevation-modal`. Neither resizes a terminal.

### Lines

One way to draw them, [DiffLines](../DiffLines.dc.html), in the sheet, the peek and the file pane:

- Rows of 22px, with the colors of the code.
- A changed row has a light tint, a 3px bar at its left and its sign. **The words that changed have the strong tint.**
- Between two changes stands `11 unchanged lines`, not a hunk header.
- There is no row of key hints at the bottom (rule [M12](../rules/main-window.md)).

## Rationale

Looking at the result is a step of the main line ([0169](./0169-one-main-line-and-home.md)), and it is done from the first file to the last. While someone reads, the terminals behind are noise. Whoever wants both at once opens the file as a pane, which 0081 already says is what a pane is for.

## Rejected alternatives

- **The same peek with a blur behind it, and arrows to the next file.** Less work, and it is what one file still gets, but all changes would remain a file at a time.
- **No blur, as before.** It keeps the terminals readable, but nobody reads two texts at once.

## Not covered

- `Terminal | Chat | Changes` in a card ([0038](./0038-changes-view.md)), the diffs in Chat, the terminal peek ([0083](./0083-terminal-peek.md)), Web, phone and tablet.

## Superseded old decisions

- [0081](./0081-files-rail-peek-and-file-pane.md): "It has no scrim"; the peek anchored to the rail or covering the panes, and its left edge that can be dragged; and the peek for a file chosen in Changes. One peek at a time, the PTY that keeps its size, its focus and its keys stay.

## Corresponding check rules

- Rule [M19](../rules/main-window.md), checked by eye on [DeskChanges](../DeskChanges.dc.html), [FilePeek](../FilePeek.dc.html) and [FilePeekWide](../FilePeekWide.dc.html).
- When code follows, check in a real window that the blur covers native terminals and stays smooth while an agent writes.
