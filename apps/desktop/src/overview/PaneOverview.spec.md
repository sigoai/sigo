---
board: DeskPaneOverview
component: apps/desktop/src/overview/PaneOverview.tsx#PaneOverview
---

# PaneOverview (`PaneOverviewHost`, `PaneOverview` & `PaneCard`, Native macOS NSH)

Every pane of the Space in front, one card each, over the whole window ([DeskPaneOverview.dc.html](../../../../docs/design/DeskPaneOverview.dc.html), Decision 0261).

## Structure

- `PaneOverviewHost` opens and closes it: Command twice, the number at the end of the tabs, `Show All Panes`. It gives out the letters per Space, keeps the pane used before, and reads what was said last each time it opens. It draws nothing while closed.
- `PaneOverview` blurs the window behind and lays the cards out as `pane-overview-model.ts` orders them. The outer view takes the press that leaves. The inner one holds the keyboard, so Return never counts as that press.
- `PaneCard` is one pane: its mark and title, a line on its state or place, and one line of words. The place of the words is there before they are, so nothing moves when they come.
- Terminals behind it keep their size, their program and their control. It mounts no terminal.

## Variants

- `view`: `few` / `many` / `search` / `nothing` / `loading` / `offline` / `narrow` / `pointer`

## States

- `view`: few / many / search / nothing / loading / offline / narrow / pointer

## Props mapping

| Board  | Code                                         | Notes                                                                   |
| ------ | -------------------------------------------- | ----------------------------------------------------------------------- |
| `view` | `PaneOverviewSliceVm`, `words` and the query | `loading` is a card whose words are not here; `offline` is `online` off |

## Tokens

- `fill-scrim` over a 12px blur; darker and without the blur while `plain` (Reduce transparency)
- `surface-popover`, `line-hair`, `fg`, `fg-muted`, `fg-subtle`: the cards

## Accessibility

- The overview is a `dialog` with the keyboard. A chosen card is `selected`, and scrolls into view.
- Without the focus in the search a letter goes to its pane and `/` starts the search. With it, letters are words. Arrows and Return work in both; Return does nothing while an input method composes.
- `Escape` empties the search first, then closes. The terminal gets the keyboard back.

## Do not

- Do not store what the person asked an agent. It can hold a secret.
- Do not move cards by state: a place that stays is what the hand learns.
- Do not blur anything else in the window.
