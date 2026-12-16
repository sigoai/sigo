---
board: ChatComposer
---

# ChatComposer (Pending Implementation)

The Chat input at the bottom of [ChatThread](../../../apps/web/src/ui/chat-thread.spec.md): a floating capsule that grows for several lines, `@` file references and pasted images. Board [ChatComposer](../../design/ChatComposer.dc.html), design decisions [0032](../../design/decisions/0032-chat-input-box.md), [0055](../../design/decisions/0055-desktop-macos-native-style.md) [0090](../../design/decisions/0090-chat-composer-files-and-images.md) and [0119](../../design/decisions/0119-chat-composer-row-menus-live-row-and-edit-diffs.md). The idle state is implemented inside ChatThread; move this spec next to the component once it is extracted.

## Structure

- Root: margin 10 / 12 / 12, a column of an optional file picker, the box, and a caption, 6px apart.
- Box:
  - `surface-float` with `elevation-rest` and a 0.5px `line-hair` ring, min height 44.
  - One line: a full capsule, padding 4 / 4 / 4 / 16.
  - Several lines or attachments: `radius-bubble`, padding 10 / 4 / 4 / 14, text above, send button bottom-aligned on the right.
- Text: 14 / 22 `fg` at the default font size (decision [0116](../../design/decisions/0116-chat-quiet-by-default.md)). `@` references become inline chips (20px, `fill-strong`, `radius-inner`, file icon, monospace 11.5px name); a reference being typed shows in `accent`.
- Send: 36px circle on `fill-primary` with an `fg-on-primary` arrow.
- Image strip, inside the box above the text:
  - 56 × 56 thumbnails with `radius-row` and a 0.5px `line-hair` ring, 8px apart.
  - An uploading thumbnail dims to half and shows a 20px progress ring (`line` track, `accent` arc).
  - A ready thumbnail has an 18px remove button on its corner (`surface-float`, `elevation-rest`).
- File picker:
  - Opens above the box at the caret: 380px wide on `surface-popover` with `elevation-overlay`, a 0.5px `line-hair` ring and `radius-card`, padding 4.
  - Rows are 32px with `radius-row`: file icon, monospace name with the typed part in `fg` weight 500 and the rest in `fg-muted`, and the folder on the right (11px `fg-subtle`, truncated).
  - The selected row takes `fill-selected`. A 24px footer reads `↑↓ Select · ⏎ Insert · esc Close`.
- Caption: 11 / 16 `fg-subtle`, padding 0 / 16: `⏎ Send · ⇧⏎ New line · Input goes to the same terminal`, or the upload status while images upload.

## Variants

None. The iOS composer is part of `IOSChat`.

## States

- `state`: idle / plus / typing / mention / image / command / skill / usage

`idle` is the one-line capsule with the placeholder `Message claude; sending takes control`. `plus` opens the `+` menu above the box: Attach image… and Reference a file, in the look of the composer's own menus (decision 0151). `typing` grows to three lines. `mention` shows the file picker for `@chat-`. `image` holds two pasted images, one still uploading, plus a file chip. Send stays available while uploading; the message goes once uploads finish, and the caption says so.

## Props mapping

| Board   | Code               | Notes                                                                                                                                                                                                                                                           |
| ------- | ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `state` | derived from draft | `plus` while the `+` menu is open, `typing` when the draft wraps, `mention` while an `@` query is open, `image` when images are attached, `command` while a `/` menu is open, `skill` while a Codex `$` menu is open, `usage` while the usage ring's card shows |

Code also takes `onSend`, the file search used by the picker, and the image upload flow from [ADR-0027](../../adr/0027-terminal-image-paste.md).

`question` puts a request at the top of the box, above the text field and a `line-hair` rule (decision [0117](../../design/decisions/0117-chat-task-board-and-status-line.md)); ChatThread passes its [RequestCard](../../../apps/web/src/ui/request-card.spec.md). `refused` keeps the field but refuses to send, with its text as the placeholder (`Pick an option to continue`, `Answer in the terminal to continue`): Enter does nothing and Send stays disabled.

## Tokens

- `surface-card`: board background
- `surface-float`: box, remove button
- `surface-popover`: file picker
- `surface-ground`: thumbnail backdrop
- `elevation-rest`: box, remove button
- `elevation-overlay`: file picker
- `line-hair`: rings, picker footer rule
- `line`: upload ring track
- `fill-primary`: send button
- `fg-on-primary`: send arrow
- `fill-strong`: file chip
- `fill-selected`: selected picker row
- `fg`: text, matched name part
- `fg-muted`: rest of the file name, icons
- `fg-subtle`: folders, caption, picker footer
- `accent`: `@` query, upload progress arc
- `radius-capsule`: one-line box, send, remove button
- `radius-bubble`: grown box
- `radius-card`: file picker
- `radius-row`: picker rows, thumbnails
- `radius-inner`: file chip
- `font-mono`: file names, chips

## Accessibility

- The text field has the accessible name `Message claude`. While the picker is open it is a `combobox` with `aria-expanded="true"` and `aria-controls` pointing at the `listbox`; picker rows are `option`s with `aria-selected`.
- Pressing anywhere in the box that is not a control focuses the text field (decision 0114).
- `⏎` sends, `⇧⏎` adds a line, IME composition `Enter` only commits composition, and `esc` closes the picker without clearing the draft.
- Thumbnails are `role="img"` with `Pasted image N` labels (plus `uploading` while uploading) inside a labelled group; each remove button is labelled `Remove image N`.
- The caption is a `status` region, so upload progress and failures are announced.

## Do not

- Do not add `+` or microphone buttons in the pane composer (decision 0055); images come in by paste or drop, files by `@`.
- Do not add a separate Take control button; sending takes control (decision 0012).
- Do not block typing while images upload.
- Do not write literal color values.

## Deviations

None.
