---
board: DeskStateEmptyWork
component: apps/desktop/src/shell/DeskStateEmptyWorkView.tsx#DeskStateEmptyWorkView
---

# DeskStateEmptyWorkView (Native macOS NSH)

Empty workbench Main Stage surface inside persistent `DeskShell` ([DeskStateEmptyWork.dc.html](../../../../docs/design/DeskStateEmptyWork.dc.html), `DP-012`, `DP-013`, `SIGO-1104`).

## Structure

- Renders centered inside `DeskMainStage` on `bg-surface-pane` with `rounded-(--radius-card) corner-squircle` while the 264px Sidebar remains mounted and interactive.
- Uses semantic theme classes from `apps/desktop/theme.json` and `Button` from `apps/desktop/src/ui/`.

## Variants

- `loading`: the workbench is connecting or its initial layout is loading.
- `noCore`: default `herdr-core` socket is not found; offers `Find again` and `Choose core in Settings`.

## States

- `kind`: loading / loadingLong / noCore

Without terminals the shell shows Home (`src/home/HomePage.tsx`, decision 0169). `loadingLong` (after 10 seconds) is not implemented. The state selects the heading, the line under it and the buttons.

## Props mapping

| Board  | Code                               | Notes                                                               |
| ------ | ---------------------------------- | ------------------------------------------------------------------- |
| `kind` | `DeskStateEmptyWorkViewProps.kind` | Derived from core health, connection, and initial layout readiness. |

## Tokens

- `surface-pane`: empty workbench stage card surface
- `fill-primary`, `fg-on-primary`: primary button
- `fill-regular`: secondary button
- `fg`: heading text
- `fg-muted`: body guidance copy
- `radius-card`: empty stage card corner radius
- `radius-row`: action button corner radius

## Accessibility

- Root container exposes `role="region"` and `accessibilityLabel` matching the active heading.
- Action buttons (`Find again`, `Choose core in Settings`) expose `accessibilityLabel` and keyboard activation via `nsh/base` `Button`.

## Do not

- Do not hide or unmount the 264px Sidebar when showing empty states.
- Do not hardcode hex colors or raw pixel font sizes outside `apps/desktop/src/ui/`.
