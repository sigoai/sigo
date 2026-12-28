---
board: TaskActivity
component: apps/web/src/features/tasks/task-activity-view.tsx#TaskActivityView
---

# TaskActivity

What happened to a Task and what people said about it, in one list, with the field to add to it. Board [TaskActivity](../../design/TaskActivity.dc.html), design decision [0215](../../design/decisions/0215-task-comments.md). The host is the Task page.

## Structure

- Header: `Activity` and `Following`, 28px high.
- Event: an 18px mark, one gray line, the time at the end. The mark is the person, the Bot, or the agent that started. `(Former member)` follows the name of someone who left.
- Comment: an 18px mark, a 20px line with the name and the time, then the body at 14px on 22px. `via Codex`, `Former member` and `Conclusion` follow the name; `Edited` stands before the time.
- Thread: the first comment, its replies 28px further in, and `Leave a reply…` at the end. One level only.
- Field: one line high, `radius-row`, on `fill-faint`. With text or the focus it has a foot: attach at the start, the button at the end. The same field writes a comment, a reply, and an edit.
- In code the field is [`CommentComposer`](../../../apps/web/src/features/comments/comment-composer.tsx) and the text is [`CommentBody`](../../../apps/web/src/features/comments/comment-body.tsx). They take a label and Markdown. What `@` and `#` offer comes from [`CommentReferencesContext`](../../../apps/web/src/features/comments/comment-references.ts), so Documents and Explainers can use them too.
- Mention: a chip at 14px on `fill-regular`, 4px at its sides. A person is `@Mei`; a Task is its key, with its title and status on hover, and leads there. A deleted Task is struck through with `Deleted`, a person who left is `fg-subtle`.
- List for `@` and `#`: 240px for people, 300px for Tasks, rows of 28px, under the caret or over it. The keys and the pointer move one selection. Enter and Esc belong to the list while it is open.
- Files: rows of 32px under the text of the field, each with its size or `Uploading 64%` and a button to remove it. In a comment they stand under the body, outside the cut: an image as a 260 by 132px tile that opens large, any other file as a row of the same width that saves it. The tile has its size before the image arrives. In Markdown they are the last lines, one link or image each, so a draft, an edit and the CLI carry them.
- The tools of a comment, React and More, show under the pointer or the focus and stay reachable with the keyboard.

## Variants

- The button of the field says what it does: `Comment` at the end of the page, `Reply` in a thread, `Save` with `Cancel` in an edit.
- An open thread shows everything. A resolved one is one line, or its first comment and its conclusion.
- A Guest sees the same list and field. The menu has `Edit` only on your own comments, and `Delete` there and for the Owner.

## States

- `state`: open / empty / writing / replying / mentioning / offline / refused / hover / menu / reacting / editing / attachments / long / resolved / conclusion / deleted / unread / linked / assignments / work

A field that waits for an upload says so when somebody posts, and keeps the text. A file that is too large, empty or added offline is left out, with the reason under the field. An image that cannot be loaded is a file row.

`offline` has `Sends when you are online` in the place of the time. `refused` has the text back in its field. `linked` fades after a moment. `long` is cut after eight lines. `assignments` lists who had the Task, with the reason when they left the Workspace or became a Guest, and an event of a kind this version does not know as a plain line with its person and time. `work` lists the start of an agent and each way its work ends.

## Props mapping

| Board     | Code                | Notes                                                                      |
| --------- | ------------------- | -------------------------------------------------------------------------- |
| `state`   | `threads`, `reader` | Follows from the threads, the drafts, and the pointer.                     |
| `before`  | `history`           | Events before the first thread. The app merges all by time.                |
| `between` | `history`           | Events between the two threads.                                            |
| `after`   | `history`           | Events after the last thread.                                              |
| `placed`  | --                  | Board only: drops the stage around the list when another board imports it. |

## Keeping the place

Lines that arrive above a comment do not move it, and lines above the field do not move the field while somebody writes. [`KeepReadingPlace`](../../../apps/web/src/features/tasks/keep-reading-place.tsx) scrolls the page by what came in, and makes room at its end when the page is too short to scroll. It leaves the page alone in its first half second at the top, when nobody reads yet.

## Tokens

- `fg`: names, bodies, buttons
- `fg-muted`: names in events, `Conclusion`, `New`
- `fg-subtle`: events, times, `via`, placeholders, a folded thread
- `fg-disabled`: a button that has nothing to send
- `fill-faint`: field, file, reaction
- `fill-regular`: files in the field, chips, code, buttons
- `fill-selected`: the comment under the pointer or opened from a link, your own reaction
- `fill-strong`: highlighted menu row
- `surface-pane-dim`, `line-hair`: the tile of an image
- `line`, `line-well`, `line-control`: the `New` line, edges of fields and files, the place of a deleted comment
- `line-focus`: ring of the field with the focus
- `danger`: why a comment was not posted, a file that was not uploaded
- `accent`: caret
- `surface-popover`, `fg-on-popover`, `line-overlay`, `line-overlay-divider`, `elevation-overlay`: menus and the notice
- `radius-row`, `radius-inner`, `radius-capsule`, `radius-card`: rows and fields, chips, buttons, menus

## Accessibility

- A comment is an `article` named by its author. The field is a multiline `textbox`; people come up in a `listbox` that leaves the focus in the field.
- A link in the part of a long text that is cut off unfolds the text when it gets the focus.
- `⌘Enter` posts, Enter makes a new line, Esc closes the list first and then leaves the field with its text. An Enter that ends IME composition does nothing else.
- An upload is a `progressbar` named by its file. `Attach a file` leaves the focus in the text, and so does removing a file.
- A reaction is a toggle button whose name lists the people, the reader last as `You`. Emoji are what people wrote, not icons.
- `React` opens a row of six emoji and `All emoji`. The left and right arrows move in it, and an emoji that the reader has added has a line around it; choosing it again takes it back.
- `New` is a `separator` with a full name. New comments are announced politely and never move the focus.

## Do not

- Do not fail the list, or leave out a line, because one event is of an unknown kind.
- Do not say that an agent runs now: a line says when it started or how it ended.
- Do not move the page when a comment arrives.
- Do not fill the button of the field: the next step is the only filled button.
- Do not use a dot for unread, or a color for a resolved thread.
- Do not put a confirmation in front of delete.

## Deviations

- The board draws reactions as gray symbols, because the renderer has no color emoji yet. The app starts with thumbs up, party, eyes, check, heart, and smile in color.
- The board does not draw what `All emoji` opens. It takes the place of the six: a search over a list of eight 32px emoji in a row, in the groups of Unicode. The focus stays in the search and the arrow keys move in the list.
