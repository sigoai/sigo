---
id: 0180
title: "Settings has lines again: a hairline between the rows of a group, and one beside the pages"
group: Settings (decided 2026-12-22)
date: 2026-12-23
---

# 0180 Settings has lines again: a hairline between the rows of a group, and one beside the pages

> 2026-12-23. After using the rows without lines of [0167](./0167-settings-window-on-s2.md), the owner found them hard to read. The owner picked this from three versions beside the current one: lines between rows only, lines between rows and beside the pages, and a filled card for each group. The desktop app follows it. Settings on Web and the settings of a Workspace still have the lines and rows of [0164](./0164-settings-open-list-and-plain-copy.md) and [0143](./0143-settings-forms-clarity.md); they take these when they are rebuilt after 0167 and [0178](./0178-one-dialog-and-plain-words.md).

## Background

0167 took every line out of Settings, to make it lighter than the version before it, which had 52px rows with a line above each. That went one step too far. The name of a setting is at the left edge of a 512px column and its switch at the right edge, with nothing between them that leads the eye. In a long list, such as the shortcuts, it is easy to land on the wrong row. The pages at the left and the rows at the right also ran into each other.

## Decision

- **A 1px `line` between two rows of a group**, from the first letter to the last control. There is none above the first row, under the last one, or under a group's label. Groups are still told apart by 26px of space.
- **A 1px `line` between the pages and the page**, over the full height of the window. The two still share `surface-pane`.
- **Rows give the line room**: 40px instead of 38px, and 52px instead of 46px with a second line. In the list of shortcuts, 34px as before and 48px with a second line. A group's label is 2px above its first row.
- **A row with a fill of its own has no line at its edges**: the row under the pointer, the one with its menu open, and a shortcut that is being changed.
- The same holds for the settings of a Workspace, for the dialogs Settings opens, and for the bars that stand in while rows load.

## Rationale

The line does one job: it takes the eye from a name to its value. That is why it stops at the edges of a group, where space already does the work, and why it is the faint `line` and not a stronger one. A filled card for each group also reads well, but it puts one more shape on the page for every group, and it makes the search field and the terminal preview look like cards too.

## Superseded old decisions

- [0167](./0167-settings-window-on-s2.md): no line above a row, no line between the pages and the page, and rows of 38px. The window, its pages, the copy and what is out of sight stay.

## Corresponding check rules

- Rule [D9](../rules/dialogs.md), checked by eye on every board that has the Settings kit, in light and dark.
