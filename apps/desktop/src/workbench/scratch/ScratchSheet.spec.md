---
board: ScratchTerminal
component: apps/desktop/src/workbench/scratch/ScratchSheet.tsx#ScratchSheet
ticket: SIGO-1111
---

# ScratchSheet

Floating bottom sheet hosting the persistent Scratch terminal above the pane stage without resizing any layout pane (`Decision 0113`, `DP-091`, `DP-112`, `DU-012`).

## Structure

- Floating container aligned to the pane stage edges (`left-[268px]` or `left-[4px]`, `right-[4px]`, `bottom-[4px]`), `h-[342px]` by default or `top-[42px]` when zoomed.
- Top 8px resize handle pill (when not zoomed), 40px header (`terminal` icon, `Scratch · <root>`, `Open as pane`, zoom/restore toggle, hide button), and `bg-surface-card` body with `TerminalPaneView` and `TerminalSearchBar`.

## Variants

- Default 40% height sheet, zoomed full-stage sheet, and core-lost dimmed sheet.

## States

- `scratch`: hidden / open / running-dot / zoomed / with-peek / offline / core-lost

## Props mapping

| Board prop | Component prop                                     | Notes                                                   |
| ---------- | -------------------------------------------------- | ------------------------------------------------------- |
| `scratch`  | `scratch().open`, `scratch().zoomed`, `coreLost()` | Controls visibility, height/zoom, and core-lost dimming |

## Tokens

- `surface-modal`, `surface-card`, `fill-regular`, `fill-hover`, `fill-strong`, `fg`, `fg-muted`, `fg-subtle`, `line-overlay`, `line-hair`, `radius-card`, `radius-capsule`, `text-body`, `text-body-sm`, `text-caption`.

## Accessibility

- `role="dialog"` with `accessibilityLabel="Scratch · <root>"`, focusable header actions (`Open as pane`, `Zoom Scratch` / `Restore Scratch`, `Hide Scratch`), and immediate input control on summon.

## Do not

- Do not show an `Observing` strip on Scratch (`Decision 0113`); summoning always takes control immediately.
- Do not resize or unmount underlying workbench panes when opening, zooming, or closing Scratch.
