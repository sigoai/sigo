---
board: DeskStateCoreLost
component: apps/desktop/src/shell/DeskStateCoreLostView.tsx#DeskStateCoreLostView
---

# DeskStateCoreLostView (Native macOS NSH)

Local core disconnect and recovery banner inside `DeskShell`'s Main Stage ([DeskStateCoreLost.dc.html](../../../../docs/design/DeskStateCoreLost.dc.html), `SIGO-1104`).

## Structure

- Floats at the top of `DeskMainStage` above the dimmed Workbench stage (`opacity: 0.45`, `pointerEvents: "none"`) while keeping the 44px TitleBar and 264px Sidebar mounted and interactive.
- Uses semantic theme classes from `apps/desktop/theme.json` and `Button` / `Icon` from `apps/desktop/src/ui/`.

## Variants

- `platform=desktop`: native macOS disconnect status pill (`reconnecting`) and recovery card (`warning`) with socket path and `Use another socket` action.
- `platform=web`: browser workbench recovery banner (`apps/web`), not rendered by this native macOS component.

## States

- `platform`: desktop / web
- `phase`: connected / grace / reconnecting / warning

`connected` and `grace` render nothing; `reconnecting` renders the compact status pill; `warning` renders the full recovery card with `Retry` and `Use another socket`.

## Props mapping

| Board      | Code                               | Notes                                                                    |
| ---------- | ---------------------------------- | ------------------------------------------------------------------------ |
| `platform` | Native macOS NSH target            | Always `desktop` in `apps/desktop`                                       |
| `phase`    | `DeskStateCoreLostViewProps.phase` | Derived from `computerSnapshot().corePhase` and `transportBannerVisible` |

## Tokens

- `surface-card`: reconnecting pill and warning recovery card surface
- `line-hair`: card hairline border
- `fg`: primary text
- `fg-muted`: status and disconnect guidance text
- `fg-subtle`: retry cadence metadata
- `status-attention`: warning heading and alert icon tint
- `radius-card`: warning card corner radius
- `radius-row`: reconnecting pill corner radius

## Accessibility

- `reconnecting` pill uses `role="status"` with `accessibilityLabel="Reconnecting to local core"`.
- `warning` card uses `role="region"` with `accessibilityLabel="Can't reach local core"`, and `Retry` / `Use another socket` buttons carry explicit `accessibilityLabel` values.

## Do not

- Do not block or dim the 264px Sidebar or 44px TitleBar when the local core disconnects.
- Do not show disconnect banners during planned Host daemon restarts (`plannedRestartInFlight`).
- Do not hardcode hex colors or raw pixel font sizes outside `apps/desktop/src/ui/`.
