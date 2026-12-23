# Rules: dialogs, forms and settings (Desktop and Web)

What holds **now** when Sigo asks for something in a window over the page. Decisions [0156](../decisions/0156-desktop-native-nsmenu-and-anchored-popovers.md), [0167](../decisions/0167-settings-window-on-s2.md), [0170](../decisions/0170-one-primary-button-color.md) and [0176](../decisions/0176-one-dialog-and-plain-words.md) say why.

## The test

**Delete the field, the hint or the button. Does anyone miss it?** What Sigo can find out, choose or undo is not asked.

## Rules

| #   | Rule                                                                                                                                                                                                                                                                                                                                            |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| D1  | **One dialog.** `surface-float`, `radius-panel`, `elevation-modal` with a 0.5px `line`, 24px inside, centered over `fill-scrim`. Width 400 for a question, 480 for a form, 640 for writing. One surface: no header bar, no footer bar, no line between them.                                                                                    |
| D2  | The title is 17/24 600, a verb and its object for a question (`Remove Mac mini?`), a name for a form (`New terminal`). One sentence under it at most, 13/20 `fg-muted`.                                                                                                                                                                         |
| D3  | The buttons are at the bottom right: `Cancel` as plain text, then the one filled button. Its label says what happens (`Create worktree`, `Remove`), never `OK`, `Yes` or `Done` alone. `Esc` cancels, and `⌘⏎` presses the filled button and is shown on it. Only what is shown a single time, such as a token, has neither `Cancel` nor `Esc`. |
| D4  | A dialog with `Cancel` has no close button. A window that only shows something has a close button at the top right and no `Cancel`.                                                                                                                                                                                                             |
| D5  | A field is 36px, `radius-row`, `fill-faint` with a 1px `line-well`; with the focus it has a 2px `line-focus`. Its label is above it, 12/16 500 `fg-muted`. A hint is under it, 12/16 `fg-subtle`, only when the label is not enough.                                                                                                            |
| D6  | **An error is under its field, in `danger`, in the person's words, and says what to do.** The field keeps what was typed. An error that belongs to no field is one line above the buttons.                                                                                                                                                      |
| D7  | Choices of up to four are shown at once. The chosen one has `fill-selected`; it does not get a colored frame. More than four are a menu. What was used last is chosen already.                                                                                                                                                                  |
| D8  | The filled button waits, `fg-disabled` on `fill-regular`, only while a required field is empty. While it works it keeps its size, shows a spinner and says so (`Creating…`).                                                                                                                                                                    |
| D9  | Settings, and the settings of a Workspace, are the same window: 172px of pages at the left, plain rows of at least 38px, the value at the right in `fg-subtle`, groups 26px apart. No box around a group and no line above a row. The window is 760px wide, and 880px for a page of people, labels or statuses.                                 |
| D10 | What cannot be undone asks once, says what is lost and what stays, and its button is `danger`. What can be undone does not ask: it happens, and a notice offers `Undo`.                                                                                                                                                                         |
| D11 | A list of people, tokens or devices is rows of the same kind: the name, then at most two facts, then `⋯`. Rare facts are behind the dots.                                                                                                                                                                                                       |

## Not settled

Nothing at the moment.
