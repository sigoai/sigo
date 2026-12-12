---
id: 0130
title: "Command palette: one ranked list, Scope chips, an action panel, and going inside a Space"
group: Command palette (decided 2026-12-12)
date: 2026-12-12
---

# 0130 Command palette: one ranked list, Scope chips, an action panel, and going inside a Space

> 2026-12-12, decided by the agent on delegation from the owner. Implements [ADR-0065](../../adr/0065-command-registry-and-command-palette.md) on [`DeskPalette`](../DeskPalette.dc.html) (`view` = `empty`, `results`, `spaces`, `actions`, `inside`).

## Decision

- **Empty** (`⌘K`, no query): `Recent`, `Needs you`, `Favorites`, in that order. The first Recent row is the place before the current one and is preselected. Placeholder `Search or run a command`.
- **Results** (typed query): one list named `Results`, ranked across kinds instead of grouped by kind, so the best match is always first. Each row ends with its kind (`Space`, `Terminal`, `Bot`, `Task`, `Command`) in `fg-subtle`, then its shortcut if it has one. Matched characters use `accent`. An offline computer's items stay selectable and say `Offline` in the subtitle. Fallbacks follow under `Use "<query>" with`.
- **Scope chip** (`⌘P`, or a Scope name then `Tab`): a `fill-selected` capsule left of the query (`Spaces`), the placeholder becomes `Search Spaces`, and `⌫` on an empty query removes it. In the Spaces Scope the current Space is last and labelled `Current`; the selected row shows `⌘P` because pressing it again moves down.
- **Action panel** (`⌘K` on a selected item): a `surface-float` panel with `elevation-overlay` anchored above the footer at the right, titled with the item's name, listing its Commands with shortcuts and a `Search actions` field at the bottom. The list behind it stays visible.
- **Inside a Space** (`Tab` on a Space): the Space becomes the chip (`sigo`), rows are its terminals grouped by tab (`Tab 1 · main`), and tab rows show `⌘1`…`⌘9`.
- **Footer** shows only the keys that work for the current state and selection: `⌘↵` appears only when the selected item has another place to open, and the right side shows what `esc` will do (`Close`, `Clear`, `Back`).

## Not decided here

- Mobile search (pull-down search, long-press actions) gets its own boards when mobile is delivered.
- Inline arguments and per-item aliases have no board state yet; they are later work in ADR-0065.
