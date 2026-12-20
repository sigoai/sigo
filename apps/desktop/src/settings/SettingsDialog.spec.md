---
board: DeskSettingsGeneral
component: apps/desktop/src/settings/SettingsWindow.tsx#SettingsWindow
ticket: SIGO-1122
---

# Settings window (Native Desktop)

Decision 0160 presents app-level Settings in one independent native macOS window. The workbench stays mounted, visible, and interactive.

## Structure

- The `settings` window is 740 by 570 points, limited by the display work area, and keeps its size across sections.
- NSH places each new window over the workbench's center and keeps it within that display's work area. When the workbench is unavailable, Settings opens centered on the primary display. An open window keeps its position when focused.
- The 208-point sidebar places native macOS window controls above the scrollable `DeskSettingsNav`. Close is enabled. Minimize and zoom are disabled.
- The right column aligns the current section heading with the window controls and scrolls independently. The heading and window control areas support dragging.

## Navigation and integration

- Call `openSettings()` to open the last selected section (General on first entry), or `openSettings(section)` to select a target. Both use `SigoShortcuts.setSettingsState` and increment `settingsRequest` on every open request, so repeated requests focus the same window.
- `SettingsContent` renders existing native pages with application-owned snapshot accessors. Use the supplied `onNavigateSection` or `openSettings(section)` for directed entries.
- SIGO-1123 and SIGO-1124 own remaining page-specific migration and legacy entries. SIGO-1125 can open Settings from the recovery view without creating another presenter.
- The application root has one `SettingsWindow` presenter. Page fixtures render `SettingsContent` directly, and the Settings window fixture exercises close and reopen.
- Native automation exposes `settingsWindowSnapshot()` (RPC `window.settingsSnapshot`), reporting the real AppKit window number, bounds, content bounds, visibility, focus, and control states.

## Variants

- Local & account sections (`general`, `appearance`, `shortcuts`, `terminal`, `computer`, `updates`, `account`) rendered natively in `SIGO-1119`.
- Extensible `pageSlots` (`plan`, `models`, `tokens`) for Stage 5 (`SIGO-1120`) with signed-out sign-in guidance fallback.

## States

- `platform`: desktop / web
- `view`: default / updates / updateReady / attention / degraded / removeConfirm

The native window hosts ten settings sections. General uses SigoComputer for Startup and Advanced, including the core socket chooser, retry, and native Remove Sigo confirmation.

## Props mapping

| Board prop | Component prop                         | Notes                                                                                 |
| ---------- | -------------------------------------- | ------------------------------------------------------------------------------------- |
| `platform` | native desktop                         | Always desktop-native; browser Web hides Settings under `host: "desktop"`             |
| `view`     | `computerSnapshot` / `updaterSnapshot` | Reflects default, updates, degraded, updateReady, attention, and removeConfirm states |

## Tokens

- `surface-ground`, `surface-card`, `surface-card-dim`, `fill-scrim`, `fill-regular`, `fill-selected`, `accent`, `fg`, `fg-muted`, `fg-subtle`, `line-hair`, `radius-panel`, `radius-card`, `radius-row`, `radius-capsule`, `text-title`, `text-body-lg`, `text-body`, `text-label`.

## Accessibility

- System close controls and Command-W close the focused Settings window. Closing retains the selected section.
- All switches, radio groups, and buttons expose explicit `role`, `accessibilityLabel`, `accessibilityState`, and keyboard activation.

## Do not

- Do not add a Save button; all settings apply immediately (`Decision 0039`).
- Do not stack a second modal dialog on top of Settings (`Decision 0039`).
- Do not create, load, or move `sigo.webview` when opening or closing Settings (`Decision 0158`).
