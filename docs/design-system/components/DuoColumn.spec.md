---
board: DuoColumn
---

# DuoColumn (Pending Implementation)

The right edge of iPhone Duo, closed or open wide. iOS puts the camera, the time, the buttons of the bar and the tabs in one column there. Board [DuoColumn](../../design/DuoColumn.dc.html), [design decision 0235](../../design/decisions/0235-wide-screens-put-the-list-beside-what-is-open.md).

## Structure

- The system lays the column out. The app gives its bar buttons and its tabs, as everywhere else, and builds no column of its own.
- From the top: camera, time, the buttons of the bar, and at the foot the tabs with Search under them ([PhoneTabs](./PhoneTabs.spec.md), `side`).

## Variants

`page` picks the buttons: a root page has `+` (Tasks has none), an open agent has Back and `…`, and the wide screen has the button that hides the list and `…`.

## States

- `page`: terminals / bots / tasks / agent / wide / whole
- `calm`: true / false

## Props mapping

| Board  | Code | Notes                                                           |
| ------ | ---- | --------------------------------------------------------------- |
| `page` | -    | Pending: the bar buttons of the page that is open               |
| `calm` | -    | Pending: true when nothing waits, so there are no numbers       |
| `tab`  | -    | Pending: the selected tab                                       |
| `h`    | -    | Drawing only: the height of the screen the column stands beside |

## Tokens

- `fg`: buttons and time
- `status-attention`: the dot on the button that shows the list
- `fill-key-active`: the camera, for scale only

## Accessibility

- `Show the list, 2 more need you`: the dot is part of the button's name.
- Buttons are 48 by 48.

## Do not

- Do not draw this column in the app, and do not put anything of Sigo's own in it.
- Do not put a control within 20pt of the fold.
