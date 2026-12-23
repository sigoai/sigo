---
board: DeskStateCoreLost
component: apps/desktop/src/shell/DeskStateCoreLostView.tsx#DeskStateCoreLostView
---

# DeskStateCoreLostView (Native macOS NSH)

Local core disconnect and recovery banner inside `DeskShell`'s Main Stage ([DeskStateCoreLost.dc.html](../../../../docs/design/DeskStateCoreLost.dc.html), `SIGO-1104`).

## Structure

- Floats at the top of `DeskMainStage` above the dimmed Workbench stage (`opacity: 0.45`, `pointerEvents: "none"`) while keeping the 44px TitleBar and 264px Sidebar mounted and interactive.
- The warning card is centered and at most 560px wide. Its footer explains what a stopped core means and opens `CoreLogDialog`.
- `CoreLogDialog` reads the Host daemon's connection log through `SigoComputer.coreLog` each time it opens and lists it newest first. It stays open when the core reconnects.
- Uses semantic theme classes from `apps/desktop/theme.json` and `Button` / `Icon` from `apps/desktop/src/ui/`.

## Variants

- `platform=desktop`: native macOS disconnect status pill (`reconnecting`) and recovery card (`warning`) with socket path and `Use another socket` action.
- `platform=web`: browser workbench recovery banner (`apps/web`), not rendered by this native macOS component.

## States

- `platform`: desktop / web
- `phase`: connected / grace / reconnecting / warning
- `log`: closed / entries / loading / empty / failed

`connected` and `grace` render nothing; `reconnecting` renders the compact status pill; `warning` renders the full recovery card with `Retry`, `Use another socket` and the footer. `log` is the connection log dialog behind `View connection log`; `failed` offers `Try again`.

## Props mapping

| Board      | Code                               | Notes                                                                                                     |
| ---------- | ---------------------------------- | --------------------------------------------------------------------------------------------------------- |
| `platform` | Native macOS NSH target            | Always `desktop` in `apps/desktop`                                                                        |
| `phase`    | `DeskStateCoreLostViewProps.phase` | Derived from `computerSnapshot().corePhase` and `transportBannerVisible`                                  |
| `log`      | `CoreLogDialog` state              | Follows `onLoadCoreLog`: pending, rejected, no entries or entries. `defaultLogOpen` opens it for fixtures |

## Tokens

- `surface-float`: warning recovery card surface
- `surface-popover`: reconnecting capsule surface
- `surface-modal`: connection log dialog surface
- `line-hair`: card and capsule hairline border, footer divider
- `fg`: warning title, `hc ls` and log entries
- `fg-muted`: status, guidance and log entry times
- `fg-subtle`: note about the dimmed view
- `danger`: alert icon tint
- `accent`: `View connection log`
- `radius-card`: warning card corner radius
- `radius-capsule`: reconnecting capsule corner radius
- `radius-panel`: connection log dialog corner radius

## Accessibility

- The connection log is a modal `dialog` labeled `Connection log`; Escape, a press outside it and `Close` close it. Loading is a `status`, a failure an `alert`.
- `reconnecting` pill uses `role="status"` with `accessibilityLabel="Reconnecting to local core"`.
- `warning` card uses `role="region"` with `accessibilityLabel="Can't reach local core"`, and `Retry` / `Use another socket` buttons carry explicit `accessibilityLabel` values.

## Do not

- Do not block or dim the 264px Sidebar or 44px TitleBar when the local core disconnects.
- Do not show disconnect banners during planned Host daemon restarts (`plannedRestartInFlight`).
- Do not hardcode hex colors or raw pixel font sizes outside `apps/desktop/src/ui/`.
