---
id: 0217
title: "The Web app draws text at its true size, on one scale with one token for each size"
group: Visual (decided 2026-12-27)
date: 2026-12-27
---

# 0217 The Web app draws text at its true size, on one scale with one token for each size

> 2026-12-27, asked for by the owner after comparing the Task list and Kanban with Linear, who delegated the choices. Rules: [text sizes](../rules/text.md). Board: [Foundations](../Foundations.dc.html).

## Background

The text of the Web app looked small. The tokens give sizes in rem of a 16px root, but the stylesheet set the root to 15px, so all text and all spacing in rem was drawn at 15/16: 12.19px for a card title that the board draws at 13px, 11.25px for a label of 12px, and 10.31px for a caption of 11px. Layout tokens were in px and kept their size, so half of a row was shrunk and half was not. Some components knew about it and multiplied by 16/15.

The scale also had two names for 12px, `label` and `body-sm`, and 11px had spread to notes, times and buttons.

## Decision

- **The root is `100%`**, not 15px and not 16px. At the default setting every token has the size its board shows, and a person who chose larger text in the browser gets larger text. An element that names no size is `body`.
- **What holds text grows with it.** Layout tokens are written in rem for the Web. A list that places its rows by number reads the size of one rem with `useRem` and follows it, so rows never overlap.
- **The roles are those of the [rules page](../rules/text.md)**: 14px for the title of a row in a list, 13px for card titles, menus and body text, 12px for identifiers, labels, dates and buttons, 11px only for counts, badges, keys and initials.
- **`body-sm` is merged into `label`**, 12/16. Text of that size that wraps takes 18px lines.
- **A button is 12px, and 13px when it is the main action** of a bar, a dialog or a banner, as the boards draw it.
- **Identifiers stay at 12px**, although Linear gives them 13px: they are secondary to the title.
- **The title of an empty page is `title-lg`**, 18/24. The boards had 17px for a page and 20px for a new conversation, which are not on the scale.
- **Documents have their own steps**, `prose-*`, because a page that is read for minutes needs more air than a row. Code blocks in Documents, Markdown files and replies are all 13/20.
- **The group heading of a menu is 12/16.** This changes [0166](./0166-sidebar-context-menus-and-one-menu-row.md), which had 11/16.
- **A Task row gives up facts, not its title**, as the list gets narrower: its second label below 960px, its labels below 768px, its count of sub-tasks below 704px, its Project below 672px, and its due date below 480px. The board already drew most of this for small windows; at the true size it is needed at 1100px too. The widths are in rem, so larger text does it sooner. The Project comes before the due date, because a late Task has to be seen.
- **The Workspace bar says `New` instead of `New Task` when it is narrow**, as its board already drew it. At the true size the bar no longer fits a window of 760px otherwise.

## Rationale

P1: text that has to be read is at least 12px, and the browser's setting is respected. P2: a size has one owner, the token; a component cannot disagree with it. P3: one name for one size.

## Rejected alternatives

- **Make the tokens larger and keep the 15px root.** Every number in the code would still mean something else than on the board, and layout in px would still not match.
- **`16px` for the root.** The same picture by default, but it ignores the person's own setting.
- **Convert px to rem for the frame of the window too.** The sidebar and the title row line up with the window controls of macOS, which do not follow the browser.
- **A text size setting in Sigo.** The browser has one.
- **A second token for 12px text that wraps.** Two names for one size is what made people choose by accident.

## Checks

`sigo/web-text-size` and `tooling/tests/web-text-size.test.mjs` reject a font size that is not a token, a root that is not `100%`, and arithmetic with 15 and 16. `tooling/tests/web-text-size.spec.ts` reads the sizes that the browser computes on the Task list and Kanban, by default and at 125%.
