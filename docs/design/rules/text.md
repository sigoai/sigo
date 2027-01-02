# Rules: text sizes

What holds **now** for the size of text in the Web app, and on the Desktop and Web boards. Why: decision [0217](../decisions/0217-one-text-scale-at-its-true-size.md). The values are in [`rules-type.ts`](../../../packages/design-tokens/src/rules-type.ts).

## The test

**Name what the text is, not how big it should look.** The role gives the size.

## Roles

| Size    | Token      | What it is                                                                                                                                    |
| ------- | ---------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| 22 / 28 | `headline` | The title of a page                                                                                                                           |
| 18 / 24 | `title-lg` | The title of a settings page, an empty page and a new conversation, what is typed into Search, and a heading in the description of a Task     |
| 16 / 22 | `title`    | The title of a card, a dialog or a section                                                                                                    |
| 15 / 24 | `body-xl`  | Messages in a conversation, the text a person writes there, and the description and result of a Task                                          |
| 14 / 20 | `body-lg`  | The title of a row in a list, text in a form or a dialog                                                                                      |
| 13 / 18 | `body`     | The title of a card on a Kanban, menus, tables, navigation, body text, the main action of a bar or a dialog. Text that names no size          |
| 12 / 16 | `label`    | Identifiers, labels, dates, times, other buttons, tabs in a toolbar, descriptions, group headings in a menu. Text that wraps takes 18px lines |
| 11 / 16 | `caption`  | A count, a badge, the keys of a shortcut, the initials of a person, the letter of a change. Never a sentence, a name or a time                |

## Rules

| No. | Rule                                                                                                                                                                                                                                                           |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| T1  | **Nothing is smaller than 11px**, and what has to be read is at least 12px.                                                                                                                                                                                    |
| T2  | **One size, one token.** Two roles with the same size share it; a line height is not a reason for a second one.                                                                                                                                                |
| T3  | **An identifier is smaller than the title beside it**: 12px next to 13px or 14px, in `fg-muted`.                                                                                                                                                               |
| T4  | **Long text that people write has its own steps**, `prose-*`: the title, headings, body and code of a Document. Nothing in the interface uses them, except that every code block in a text is `prose-code`.                                                    |
| T5  | **Text follows the font size of the browser.** Sizes, line heights, and the height of whatever holds text are in rem, and the root stays at `100%`. Lines, rings and scrollbars stay in px, and so does the frame of the window. Check a page at 125% as well. |
| T6  | **Code writes a token**, `text-label` or `var(--text-label)`, never a number. `sigo/web-text-size` checks classes and styles, `tooling/tests/web-text-size.test.mjs` the stylesheets, and `tooling/tests/web-text-size.spec.ts` what the browser draws.        |

## Not settled

- The native Desktop interface takes the same tokens in px, but still writes 17px for the titles of dialogs, and 11px for a tooltip and for the name of a computer in the sidebar.
