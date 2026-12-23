---
board: DeskStateCoreLost
component: apps/desktop/src/shell/DeskStateCoreLostView.tsx#DeskStateCoreLostView
---

# DeskStateCoreLostView (Native macOS NSH)

The terminals of this computer stopped answering ([DeskStateCoreLost.dc.html](../../../../docs/design/DeskStateCoreLost.dc.html), `SIGO-1104`).

## Structure

- One `Notice` of `src/ui` at the bottom center of the page, over the dimmed panes, which take no input. The sidebar stays mounted and usable.

## Variants

- `reconnecting`: Sigo tries by itself, so there is a working mark and no button.
- `warning`: it did not work, so there is one line and `Reconnect`.

## States

- `phase`: reconnecting / warning

In code there are also `connected` and `grace`, which show nothing.

## Props mapping

| Board   | Code                               | Notes                                                                    |
| ------- | ---------------------------------- | ------------------------------------------------------------------------ |
| `phase` | `DeskStateCoreLostViewProps.phase` | Derived from `computerSnapshot().corePhase` and `transportBannerVisible` |

## Tokens

- `surface-popover`, `line-overlay`, `radius-card`, `fg-on-popover`, `fg-muted`, `text-body`, `text-label`, all from `Notice`.

## Accessibility

- `reconnecting` is a status and `warning` an alert, each named by its whole text.

## Do not

- Do not block or dim the sidebar.
- Do not show a notice during a planned restart of the Host (`plannedRestartInFlight`).
- Do not ask for a socket here: which core it is, and how to choose another, is in Settings.
