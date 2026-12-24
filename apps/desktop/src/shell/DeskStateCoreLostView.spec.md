---
board: DeskStateCoreLost
component: apps/desktop/src/shell/DeskStateCoreLostView.tsx#DeskStateCoreLostView
---

# DeskStateCoreLostView (Native macOS NSH)

The notice shown while this computer's terminals do not answer ([DeskStateCoreLost.dc.html](../../../../docs/design/DeskStateCoreLost.dc.html), `SIGO-1104`, `SIGO-1208`).

## Structure

- One `Notice` of `src/ui` at the bottom center of the page, over the dimmed panes, which take no input. The sidebar stays mounted and usable.
- `View connection log` opens `CoreLogDialog`. It reads the Host daemon's connection log through `SigoComputer.coreLog` each time it opens and lists it newest first. It stays open when the terminals answer again.

## Variants

- `reconnecting`: Sigo tries by itself, so there is a working mark and no button.
- `warning`: it did not work, so there is one line that says how old the view is, `View connection log` and `Reconnect`.

## States

- `phase`: reconnecting / warning
- `log`: closed / entries / loading / empty / failed

In code there are also `connected` and `grace`, which show nothing. A log that `failed` offers `Try again`.

## Props mapping

| Board   | Code                               | Notes                                                                                                     |
| ------- | ---------------------------------- | --------------------------------------------------------------------------------------------------------- |
| `phase` | `DeskStateCoreLostViewProps.phase` | Derived from `computerSnapshot().corePhase` and `transportBannerVisible`                                  |
| `log`   | `CoreLogDialog` state              | Follows `onLoadCoreLog`: pending, rejected, no entries or entries. `defaultLogOpen` opens it for fixtures |

## Tokens

- `surface-popover`, `line-overlay`, `radius-card`, `fg-on-popover`, `fg-muted`, `text-body`, `text-label`, all from `Notice`.
- `radius-panel`: dialog corner radius; `fg` and `fg-muted`: log entries and their times.

## Accessibility

- `reconnecting` is a status and `warning` an alert, each named by its whole text.
- The connection log is a modal `dialog` labeled `Connection log`; Escape, a press outside it and `Close` close it. Loading is a `status`, a failure an `alert`.

## Do not

- Do not block or dim the sidebar.
- Do not show a notice during a planned restart of the Host (`plannedRestartInFlight`).
- Do not ask for a socket here: which core it is, and how to choose another, is in Settings.
- Do not name internal parts (`core`, `socket`, `daemon`) in the notice.
