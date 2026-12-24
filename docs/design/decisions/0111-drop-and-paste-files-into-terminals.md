---
id: 0111
title: "Drop and paste files into terminals: local paths on this computer, upload across computers"
group: Pane card (decided 2026-12-10)
date: 2026-12-10
---

# 0111 Drop and paste files into terminals: local paths on this computer, upload across computers

> 2026-12-10: partially supersedes [0045](./0045-insert-file.md) (the "always upload" and "single file" rules). Board: `MainInsertFile` (drop overlay copy and multi-item states to be updated when implemented).

> 2026-12-24 (SIGO-1279): on Web a drop on a pane that is `Observing` takes control, as a paste does, and the overlay says "Continue here and insert the path". Web takes images only for now: any other file is refused with a notice, and the browser never opens it.

## Background

Dragging files or folders from Finder into a terminal or an agent TUI (Claude Code, Codex) is how people hand an agent a file. Sigo only accepts drags from the Files rail; OS drops are ignored. herdr-app inserts the original path, which needs no copy, has no size limit, and works for folders. 0045 uploaded every drop because it was written for the cross-device case.

## Decision

- **Same computer, desktop app:** when the pane's terminal runs on the computer the desktop app runs on (any Workspace on `This computer`), insert the original absolute paths. Nothing is copied. Files and folders of any size work.
- **Across computers:** when the terminal runs on another computer or a Remote machine, upload each file to the terminal's computer and insert the path where it landed (0045's transfer path, ADR-0027). Folders are refused one by one with "Folders can only be inserted into terminals on this computer"; the other items still upload. The current 8 MiB per-file limit stays for now.
- **Web:** browsers cannot read local paths or tell whether the core is local, so Web always uses the cross-computer rule (files only, upload).
- **Several items at once:** allowed. Paths are joined by one space, followed by one trailing space. Enter is never pressed.
- **Quoting:** a path made only of `A-Z a-z 0-9 / . _ - + = : @ % ~ ,` is inserted bare. Anything else (spaces, CJK, apostrophes) is wrapped in POSIX single quotes, with `'` written as `'\''`. Paths with control characters are refused. Remote targets always use POSIX quoting.
- **Delivery:** the text goes in as a paste: bracketed (`ESC[200~ … ESC[201~`) when the program enabled it, so agent TUIs treat it as pasted content.
- **Target and focus:** the drop goes to the pane under the pointer, which then takes focus. Tabs and the sidebar ignore file drops for now. A pane the viewer is only `Observing` refuses the drop and the overlay says "Take control to insert".
- **Overlay:** reuse the Files rail drop overlay. Same computer: `Insert path into <pane>`. Across computers: `Upload to <Computer> and insert path`. Both say "Won't press Enter". Upload progress and failures use 0045's pane feedback bar.
- **macOS screenshot thumbnail:** a dropped file the core cannot read (the floating screenshot thumbnail lives in a sandboxed temporary folder) is first copied into the local core's files folder, and the copy's path is inserted.
- **Paste copied files:** files copied in Finder (`⌘C`) and pasted into a terminal (`⌘V`) behave exactly like dropping them. Plain text and image paste keep their current behavior.
- Phones are out of scope.

## Rationale

Inserting the original path is what makes herdr-app feel instant, and it is what agents expect: they edit the real file and read images from their path. Upload is only a fallback for when the file cannot be reached by path. The overlay and focus-on-drop are added on top of herdr-app's behavior because the drop target and whether Enter is pressed should be visible before letting go.

## Superseded old decisions

- [0045](./0045-insert-file.md): "single files, transferred only to the target machine" for drag and drop. The menu command "Insert file…" and the feedback bar stay.

## Corresponding check rules

Pending check: none yet. Board: MainInsertFile.
