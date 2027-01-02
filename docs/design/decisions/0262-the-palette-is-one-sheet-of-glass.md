---
id: 0262
title: The Command palette is one sheet of glass with its actions at the foot
group: Command palette (decided 2026-12-31)
date: 2026-12-31
---

# 0262 The Command palette is one sheet of glass with its actions at the foot

> Amended by [0278](./0278-what-a-person-pins-is-on-top-of-the-sidebar.md) (2027-01-02, not built yet): the empty palette has no `Favorites`.

> 2026-12-31, asked for by the owner: the palette did not feel native, and should have the finish of Raycast.

## Background

The palette was an opaque card on a darkened window, cut in three by two lines, with a row of key hints at its foot and a letter in a colored square before each row. The board ([DeskPalette](../DeskPalette.dc.html)) already had no lines and the marks of the sidebar; the client had not followed.

## Decision

- **Glass, no scrim.** The panel is Liquid Glass with the stronger tint (`surface-glass-tint-field`) and the shadow of a dialog. The window behind it stays as bright as it was. Before macOS 26 the panel is opaque.
- **One size**: 750 by 474, smaller only in a smaller window. It does not grow or shrink while a person types.
- **No lines.** The list runs to the edge of the panel and goes out before the foot.
- **The foot is a capsule at the right**: what Return does, in words that name it (`Open Space`, `Run command`), and `Actions`, each with its keys as caps. Both can be pressed. Moving and leaving have no hint.
- **Every row has its real mark**: a Space and a Bot as in the sidebar, a terminal the mark of its agent, a Command the icon it has in the menus. There are no letter tiles.
- **Before anything is typed, `Commands` follows** Recent, Needs you and Favorites, with what can run now.
- **A Command says what it needs only when it cannot run.** One with a shortcut shows the keys in place of its kind.
- **The Actions of a row stay opaque**, so there is no glass on glass.

## Rationale

- Without the scrim the glass has something to show, and the person keeps sight of the work the search is about.
- A panel that changes its height with each letter moves the rows under the eye.
- A mark that is the same everywhere is found faster than a letter, which many rows share.
- Measured in Sigo on 2026-12-31 (M2 Pro, macOS 27.2, 120 Hz display) over a terminal at full output, two samples of 3 s each: 48 frames a second reached the screen with this palette and 41 with the old one. The GPU was 27% busy instead of 11%, only while the palette was open.

## Superseded old decisions

- [0130](./0130-command-palette-states.md): the hints of its **Footer** and the generic initial tile. Scopes, the order of the groups and what Return does are unchanged.
- [0261](./0261-small-floating-surfaces-are-glass.md): the palette is no longer among what is not glass.

## Corresponding check rules

- `apps/desktop/src/palette/CommandPaletteOverlay.test.tsx`: the panel keeps its size with and without results, a press in it does not close it, and a press beside it does.
- `crates/sigo-shell-client/src/palette.rs`: the words and keys of the foot, the marks of terminals, and which Commands are suggested.
