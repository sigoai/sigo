---
board: DeskSettingsGeneral
component: apps/desktop/src/settings/SettingsDialog.tsx#SettingsDialog
ticket: SIGO-1119
---

# SettingsDialog (Native Desktop)

Centered 960x680 native NSH modal `Dialog` hosting Desktop Settings without creating or moving `sigo.webview` (`Decision 0039`, `Decision 0158`, `DU-014`).

Decision 0160 specifies an independent macOS Settings window. The current implementation uses the modal presentation until that window is implemented.

## Structure

- Centered modal `Dialog` (`960x680`, capped at viewport height minus 64px / 90%, `radius-panel`, `surface-ground`, `fill-scrim`).
- Left column: `208px` wide (`surface-card-dim`, `border-r border-line-hair`) with `Settings` heading and `DeskSettingsNav`.
- Right column: `48px` header with active section title and `Close settings` icon button (`border-b border-line-hair`), above an independently scrollable `720px` max-width content column.

## Variants

- Local & account sections (`general`, `appearance`, `shortcuts`, `terminal`, `computer`, `updates`, `account`) rendered natively in `SIGO-1119`.
- Extensible `pageSlots` (`plan`, `models`, `tokens`) for Stage 5 (`SIGO-1120`) with signed-out sign-in guidance fallback.

## States

- `platform`: desktop / web
- `view`: default / updates / updateReady / attention / degraded / removeConfirm

Desktop-native dialog hosts Startup, This computer, Updates, Terminal, Shortcuts, Appearance, and Account sections; `host: "desktop"` suppresses Web Settings. `view` reflects startup switch, update readiness in `Updates`, degraded module dot on `This computer`, and native `AlertDialog` confirmation for `Remove Sigo`.

## Props mapping

| Board prop | Component prop                         | Notes                                                                                 |
| ---------- | -------------------------------------- | ------------------------------------------------------------------------------------- |
| `platform` | native desktop                         | Always desktop-native; browser Web hides Settings under `host: "desktop"`             |
| `view`     | `computerSnapshot` / `updaterSnapshot` | Reflects default, updates, degraded, updateReady, attention, and removeConfirm states |

## Tokens

- `surface-ground`, `surface-card`, `surface-card-dim`, `fill-scrim`, `fill-regular`, `fill-selected`, `accent`, `fg`, `fg-muted`, `fg-subtle`, `line-hair`, `radius-panel`, `radius-card`, `radius-row`, `radius-capsule`, `text-title`, `text-body-lg`, `text-body`, `text-label`.

## Accessibility

- `Dialog` carries `accessibilityLabel="Settings"`, `closeOnEscape`, and `closeOnBackdropPress`.
- Close button has `accessibilityLabel="Close settings"`; dismissing restores focus to `restorePaneId`.
- All switches, radio groups, and buttons expose explicit `role`, `accessibilityLabel`, `accessibilityState`, and keyboard activation.

## Do not

- Do not add a Save button; all settings apply immediately (`Decision 0039`).
- Do not stack a second modal dialog on top of Settings (`Decision 0039`).
- Do not create, load, or move `sigo.webview` when opening or closing Settings (`Decision 0158`).
