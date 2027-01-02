---
id: 0130
title: "Command palette: one ranked list, Scope chips, an action panel, and going inside a Space"
group: Command palette (decided 2026-12-12)
date: 2026-12-12
---

# 0130 Command palette: one ranked list, Scope chips, an action panel, and going inside a Space

> Amended by [0278](./0278-what-a-person-pins-is-on-top-of-the-sidebar.md) (2027-01-02, not built yet): the empty palette has no `Favorites`.

> 2026-12-12, decided by the agent on delegation from the owner. Implements [ADR-0065](../../adr/0065-command-registry-and-command-palette.md) on [`DeskPalette`](../DeskPalette.dc.html) (`view` = `empty`, `results`, `spaces`, `spaces-switching`, `actions`, `inside`).

> **Revised 2026-12-31 by [0262](./0262-the-palette-is-one-sheet-of-glass.md).** The palette is glass of one size, rows have their real marks, and the footer is a capsule with what Return does and `Actions`.

## Decision

- **Empty** (`⌘K`, no query) shows `Recent`, `Needs you`, and `Favorites`, in that order. Preselect the previous destination if it can still be opened. Leave selection empty when there is no such destination. The placeholder is `Search or run a command`.
- **Results** (typed query) shows a single list ranked across kinds. Each row ends with its kind (`Space`, `Terminal`, `Bot`, `Task`, `Command`) in `fg-subtle`, followed by its effective shortcut if available. Matched characters use `accent`. An offline computer's items stay selectable and say `Offline` in the subtitle.
- **Remaining kinds** (2026-12-13, SIGO-739) use the same `results` row with kind labels `Conversation`, `Project`, `Workspace`, `Document`, `Computer`, and `Settings`, and the generic initial tile. Subtitles: a Bot conversation's title is its latest message with `<Bot> · <computer>` (plus `Offline`); a Project shows `<Workspace> · <Project status>`; a Document shows `<Workspace>`, or `<Workspace> · <parent Document>` when nested; a Workspace shows `<Workspace key> · <role>` (`PAY · Owner`); a computer shows `This computer` or `Offline` when that applies; a settings page shows its Settings dialog name with no subtitle. `↵` opens the conversation, the Workspaces view on the Workspace, Project, or Document, Settings on that page, and for a computer narrows the sidebar computer filter to it.
- **Scope chip** (`⌘P` on macOS Desktop, or typing a Scope name and pressing `Tab` in Search) shows a `fill-selected` capsule left of the query. The placeholder becomes `Search Spaces`, and `⌫` on an empty query removes the chip. The current Space is last and labelled `Current`. The first press leaves the scope open for typing after `⌘` is released. Show `⌘P Next` and `Release ⌘ Open` in `spaces-switching` once the second distinct `P` press arms quick switch. Web keeps the browser's print shortcut.
- **Action panel** (`⌘K` on a selected item) shows a `surface-float` panel with `radius-card` and `elevation-overlay` above the footer at the right. Its title is the item's name, its rows show Commands with shortcuts, and the `Search actions` field sits below the rows. The results list stays visible behind the panel.
- **Inside a Space** (`Tab` on a Space): the Space becomes the chip (`sigo`), rows are its terminals grouped by tab (`Tab 1 · main`), and tab rows show `⌘1`…`⌘9`.
- **Footer** shows only the keys that work for the current state and selection. An alternative-open shortcut appears when its Command is enabled for the selected item and destination. The right side shows what `esc` will do (`Close`, `Clear`, `Back`, `Cancel`).

## Not decided here

- Mobile search (pull-down search, long-press actions) gets its own boards when mobile is delivered.
- Inline arguments and per-item aliases have no board state yet; they are later work in ADR-0065.
- No-result actions such as creating a Space at a typed path are later work in ADR-0065.
