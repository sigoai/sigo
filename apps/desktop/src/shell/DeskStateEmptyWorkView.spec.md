---
board: DeskStateEmptyWork
component: apps/desktop/src/shell/DeskStateEmptyWorkView.tsx#DeskStateEmptyWorkView
---

# DeskStateEmptyWorkView (Native macOS NSH)

Empty workbench Main Stage surface inside persistent `DeskShell` ([DeskStateEmptyWork.dc.html](../../../../docs/design/DeskStateEmptyWork.dc.html), `DP-012`, `DP-013`, `SIGO-1104`).

## Structure

- Renders centered inside `DeskMainStage` on `bg-surface-pane` with `rounded-(--radius-card) corner-squircle` while the 44px fused TitleBar and 264px Sidebar remain mounted and interactive.
- Uses semantic theme classes from `apps/desktop/theme.json` and `Button` from `apps/desktop/src/ui/`.

## Variants

- `loading`: the workbench is connecting or its initial layout is loading.
- `noTerminals`: local core is reachable with zero open terminals; offers primary `New terminal` action.
- `noCore`: default `herdr-core` socket is not found; offers `Find again` and `Choose core in Settings`.

## States

- `kind`: loading / loadingLong / noCore

Selects heading, guidance copy, and the action. `loadingLong` (after 10 seconds) is not in code yet. The code's `noTerminals` is board `DeskHome`, state `firstUse`.

## Props mapping

| Board  | Code                               | Notes                                                               |
| ------ | ---------------------------------- | ------------------------------------------------------------------- |
| `kind` | `DeskStateEmptyWorkViewProps.kind` | Derived from core health, connection, and initial layout readiness. |

## Tokens

- `surface-pane`: empty workbench stage card surface
- `surface-card`: secondary button background
- `fg`: heading text
- `fg-muted`: body guidance copy
- `line`: secondary button border
- `radius-card`: empty stage card corner radius
- `radius-row`: action button corner radius

## Accessibility

- Root container exposes `role="region"` and `accessibilityLabel` matching the active heading.
- Action buttons (`New terminal`, `Find again`, `Choose core in Settings`) expose `accessibilityLabel` and keyboard activation via `nsh/base` `Button`.

## Do not

- Do not hide or unmount the 44px TitleBar or 264px Sidebar when showing empty states.
- Do not hardcode hex colors or raw pixel font sizes outside `apps/desktop/src/ui/`.
