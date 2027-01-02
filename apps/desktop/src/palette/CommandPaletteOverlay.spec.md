---
board: DeskPalette
component: apps/desktop/src/palette/CommandPaletteOverlay.tsx#CommandPaletteOverlay
platform: desktop
---

# CommandPaletteOverlay (DeskPalette)

The Command palette (`⌘K`): one sheet of Liquid Glass over the window ([decision 0262](../../../../docs/design/decisions/0262-the-palette-is-one-sheet-of-glass.md)), with an Actions overlay, built on NSH `List` and the Rust palette index of `sigo-shell-client`.

## Structure

- A backdrop without color that closes the palette, and beside it the panel: 750 by 474, `radius-bubble`, `glassStyle("panel")`, or opaque `surface-popover` before macOS 26. It never changes its size with the results.
- 56px search field (`PaletteHeader`): search icon, Scope pills with an `x` (`Backspace` on an empty query pops one), the `Input`, and which computers are searched (`PaletteRangeButton`, [decision 0212](../../../../docs/design/decisions/0212-the-sidebar-lists-one-computer.md)). No line under it.
- A search starts as the filter of the sidebar. The button, or the last row `Search all computers`, widens this one search and keeps what was typed. A Scope searches every computer and has no button.
- Virtualized results list (`PaletteResultsList`): NSH `<List>` with section headers and 40px `PaletteRow` rows, which goes out before the foot. A row has its mark (`SpaceMark`, `AgentMark`, `BotMark`, the icon of its Command from `palette-icons.ts`, or a label dot), the title with what was typed in semibold, the labels that a Task was found by when the title is not enough (dot and name, at most 180px), its place, the state mark, and its kind or its keys as `KeyCaps`. Nothing found is a centered `No results found`.
- A Command that cannot run now stays listed: title in `fg-disabled`, and what it needs (the condition of `SHORTCUT_COMMAND_COPY`) in place of its target. It is never the first selection and `Enter` does nothing on it. Commands the app does not implement are not listed.
- 300px Actions overlay (`PaletteActionsOverlay`): opaque, at the right above the foot, with item header, 28px action rows with the 14px muted icon, the order and the lines of the menus (M11), and a 40px `Search actions` field. A row lists only what it can do now: `palette-row-actions.ts` has one handler for each action, and `Enter` is the only key shown because it is the only one that works there.
- Choosing a Computer lists it in the sidebar when the filter hides it, unfolds its row, brings it into view and gives it the keyboard. A Computer that cannot be reached is tried again.
- A Bot conversation is a row of its own, found by its latest message or by the name of its Bot, and opens the page of the Bot. A Project opens its page in the Workspace.
- `PaletteVisitRecorder` is the only writer of Recent. It watches the Space, terminal, page and Settings page in front, so every way to go somewhere counts; the palette itself records nothing.
- The foot (`PaletteFoot`): a capsule at the bottom right with the `hints` of the projection. What Return does and `Actions` are buttons; the keyboard stays in the field.

### NSH `Command` Spike Decision

Inspected NSH v0.10.1 `Command` (`apps/desktop/types/nsh/base.d.ts`). Although `Command` supports `filterable={false}` and custom `renderItem`/`renderGroup`, its `CommandEntry` omits per-query highlight spans (`pre`/`hit`/`post` and `metaPre`/`metaHit`/`metaPost`) and intercepts `Escape`/`ArrowUp`/`ArrowDown`/`Enter` internally in ways that conflict with `⌘P` Space quick-switch (commit on `Meta` release), `Tab` drill-in, `Backspace` scope-pill pop, `Ctrl+J`/`K`/`N`/`P` navigation (`DP-116`), `⌘1..⌘9` tab selection, and the anchored `⌘K` Actions overlay. Therefore `DeskPalette` uses `nsh` `<List>` with custom highlight spans backed by `crates/sigo-shell-client/src/palette.rs`.

## Variants

- Root views: `empty` (`Recent` / `Needs you` / `Favorites`) and `results` (cross-type native `Results` + async Web surface `Tasks`, `Projects`, `Documents`, `Explainers` sections when SPA is ready).
- Scoped views: `spaces` (`⌘P`), `spaces-switching` (held/cycling `⌘P`), `inside` (`Tab` drill-in grouped by Tab with `⌘1..⌘9`), and `pane-commands` (`Commands` scope).
- Specialized result views: `pane-name`, `actions` (`⌘K` Actions overlay), `labels-mixed`, `labels-similar`, `labels-long`, and `labels-empty`.

## States

- `view`: empty / results / actions / inside / spaces / spaces-switching / pane-name / pane-commands / labels-mixed / labels-similar / labels-empty / only-elsewhere
- `range`: this / all

## Props mapping

| Board              | Code                                                                                                     | Notes                                                                                                                         |
| ------------------ | -------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `view`             | Rust `query_palette` scope + query + `actionsOpen` + `quickSwitchPhase` (`fixtureProjection` in fixture) | Covers all views of `DeskPalette.dc.html`.                                                                                    |
| `range`            | `paletteRange` (`palette-range.ts`), sent as `rangeEnvironmentId`                                        | Starts as `shownEnvironmentId` of the sidebar, for one opening.                                                               |
| `explainerResults` | `SigoProjection.paletteIndex().webResults` populated via `SigoWebSurface.requestPaletteSearch`           | Appends `Tasks` / `Projects` / `Documents` / `Explainers` sections when Web SPA is ready; omitted while offline or unmounted. |

## Tokens

- `surface-glass-tint-field`, `surface-popover`, `fill-selected`, `fill-hover`, `fill-regular`
- `fg`, `fg-muted`, `fg-subtle`, `fg-disabled`, `accent`, `line-hair`
- `radius-bubble`, `radius-card`, `radius-row`, `radius-inner`, `radius-capsule`
- `status-attention`, `status-active`, `status-done`
- `label-blue`, `label-red`, `label-yellow`

## Accessibility

- Dialog surface uses `role="dialog"` with `accessibilityLabel="Search"`.
- Scope chips use `role="button"` with `Remove <Scope> scope` / `Leave <Space>` labels.
- Results container uses `role="listbox"` with dynamic `accessibilityLabel`; each row uses `role="option"` and canonical `accessibilityLabel`.
- Actions overlay uses `role="menu"` (`Actions for <Title>`) and `role="menuitem"`; empty state uses `role="status"`.
- Closing the palette restores keyboard focus to the previously active terminal pane (`SigoShortcuts.focusTerminalPane`).

## Do not

- Do not use `bg-surface-float` in desktop TSX (use `bg-surface-popover` per `tokens:check`).
- Do not create reactive signals inside `PaletteRow` or virtualized `<List>` renderers.
- Do not display raw internal Space or terminal IDs as primary titles or substitute emoji/text glyphs for vector icons.
- Do not block native search results while waiting for the Web surface bridge (`SigoWebSurface.requestPaletteSearch`).
