---
id: 0045
title: "Insert file: send to the terminal's computer and insert the path"
group: Pane card (decided 2026-12-03)
date: 2026-12-03
---

# 0045 Insert file: send to the terminal's machine and insert the path

> 2026-12-10: drag and drop is partly superseded by [0111](./0111-drop-and-paste-files-into-terminals.md): on the same computer the original paths are inserted without upload, and several items can be dropped at once.

## Background

When users continue work across devices, they need to hand logs or reproduction files at hand to a remote Agent (SIGO-281). Image paste already has a transfer path to the target machine (ADR-0027), and core provides `hc put`.

## Decision

- The first version covers desktop and Web only, with single files, transferred only to the target machine. There are three entry points: "Insert file…" `⌘⇧O` in the pane menu, a command of the same name in the command palette, and dragging a file into the pane.
- When a file is dragged into a pane, the whole pane shows an accent dashed frame that names the target machine and notes "will not press Enter automatically".
- Progress and results show in a feedback bar at the top of the pane: uploading (with progress and cancel), path inserted, failed (with the reason and a reselect option), or result unknown (suggest checking the command line first). The terminal stays usable during upload.
- After the file is fully written to disk, the path is inserted once, without pressing Enter automatically. Target binding, authorization, cancellation, receipts, and cleanup all follow ADR-0027.
- Phone support, batch transfer, and download will be done later.

## Rationale

Reusing the existing image transfer path and feedback area means users don't have to learn a new interaction. Inserting only the path and not auto-submitting matches the semantics of paste.

## Superseded old decisions

None.

## Corresponding check rules

Pending check: none yet. Board: MainInsertFile.
