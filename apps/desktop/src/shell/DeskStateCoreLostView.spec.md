---
board: DeskStateCoreLost
component: apps/desktop/src/shell/DeskStateCoreLostView.tsx#DeskStateCoreLostView
---

# DeskStateCoreLostView (Native macOS NSH)

The notice shown while this computer's terminals do not answer ([DeskStateCoreLost.dc.html](../../../../docs/design/DeskStateCoreLost.dc.html), `SIGO-1104`, `SIGO-1208`).

## Structure

- One notice at the bottom center of `DeskMainStage`, over the dimmed panes. The sidebar stays mounted and interactive.
- `View connection log` opens `CoreLogDialog`. It reads the Host daemon's connection log through `SigoComputer.coreLog` each time it opens and lists it newest first. It stays open when the terminals answer again.
- Choosing another core stays in Settings, under General.

## Variants

- None.

## States

- `phase`: reconnecting / warning
- `log`: closed / entries / loading / empty / failed

`reconnecting` has a spinner and no button. `warning` has one sentence, one line that says how old the view is, `View connection log` and `Reconnect`. In code `connected` and `grace` render nothing. `failed` offers `Try again`.

## Props mapping

| Board   | Code                               | Notes                                                                                                     |
| ------- | ---------------------------------- | --------------------------------------------------------------------------------------------------------- |
| `phase` | `DeskStateCoreLostViewProps.phase` | Derived from `computerSnapshot().corePhase` and `transportBannerVisible`                                  |
| `log`   | `CoreLogDialog` state              | Follows `onLoadCoreLog`: pending, rejected, no entries or entries. `defaultLogOpen` opens it for fixtures |

## Tokens

- `surface-popover`: notice and connection log dialog surface
- `line-overlay`: notice border
- `fg-on-popover`: notice sentence
- `fg-muted`: notice line, dialog description and entry times
- `fg`: `View connection log` and log entries
- `fill-regular`: `Reconnect`
- `radius-card`: notice corner radius
- `radius-capsule`: `Reconnect`
- `radius-panel`: dialog corner radius

## Accessibility

- `reconnecting` is a `status`, `warning` an `alert`.
- The connection log is a modal `dialog` labeled `Connection log`; Escape, a press outside it and `Close` close it. Loading is a `status`, a failure an `alert`.

## Do not

- Do not block or dim the 264px sidebar while the terminals do not answer.
- Do not show the notice during planned Host daemon restarts (`plannedRestartInFlight`).
- Do not name internal parts (`core`, `socket`, `daemon`) in the notice.
- Do not hardcode hex colors or raw pixel font sizes outside `apps/desktop/src/ui/`.
