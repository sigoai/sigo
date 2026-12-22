---
id: 0158
title: "Desktop Settings are fully native in NSH with dedicated Terminal, This computer, and Updates sections"
group: Settings (decided 2026-12-20)
date: 2026-12-20
---

# 0158 Desktop Settings are fully native in NSH with dedicated Terminal, This computer, and Updates sections

> [Decision 0160](./0160-macos-settings-window.md) supersedes the modal presentation and sidebar order for the independent macOS Settings window. The native implementation remains applicable.

> [Decision 0167](./0167-settings-window-on-s2.md) replaces the section list: General, Appearance, Keyboard, Models, and Account.

> 2026-12-20. Extends [Decision 0039](./0039-settings-dialog.md), [Decision 0069](./0069-workspaces-entry-in-sidebar-footer.md), [Decision 0100](./0100-personal-access-tokens-settings-section.md), [Decision 0143](./0143-settings-forms-clarity.md), and [Decision 0152](./0152-this-computer-explains-itself.md). Implements [ADR-0087](../../adr/0087-native-desktop-workbench-on-nsh.md) sections 5 and 6 (`SIGO-1101` / `SIGO-1114`).

## Background

In the Electron workbench, Settings was a Web modal that mixed General, This computer, and Updates on one page while Terminal font settings lived in a separate fallback view on early NSH builds. Loading Settings inside a Web surface on NSH would either contend with the single `WKWebView` per window (when a Web tab is active) or add a second WebKit process. Promoting Desktop Settings to 100% native NSH requires an explicit, complete section list in `DeskSettingsNav`.

## Decision

### 1. Fully native Desktop Settings (no Web surface)

- Every Desktop Settings page is implemented natively in NSH inside the centered `960x680` modal `Dialog` ([Decision 0039](./0039-settings-dialog.md)): `208px` left navigation rail, `720px` max content width, `radius-panel` corners, `elevation-modal`, `fill-scrim`, `Esc` / outside-click / close button dismissal, and instant-apply controls with no Save button.
- Desktop Settings never create, load, or move a `WKWebView`. Opening Settings while a Web tab is active leaves the Web surface untouched underneath.
- Under `host: "desktop"`, `apps/web` hides its own Settings routes and entries. Appearance changes sync to the active Web surface over `sigo.desktop_bridge.v1`. Browser Web retains its own Settings modal.
- No modal stacks on top of Settings: opening **Add phone** or **Add provider** from inside Settings expands inline in the right column. Opening **Add phone** from the sidebar footer continues to open the standalone `DeskAddPhone` `Dialog`.

### 2. Desktop Settings sections in `DeskSettingsNav`

Desktop Settings presents ten sections in this order:

1. **General** — startup and general desktop preferences.
2. **Appearance** — theme (`System`, `Light`, `Dark`) and visual preferences.
3. **Shortcuts** — keyboard shortcuts and clipboard options.
4. **Terminal** — terminal font family, font size, cursor, and terminal behavior (desktop-only).
5. **This computer** — Host daemon status, failed-start diagnostics, degraded modules, and local computer controls (desktop-only). Carries the `status-attention` notice dot from [Decision 0152](./0152-this-computer-explains-itself.md) when a local module is degraded or needs attention.
6. **Updates** — Desktop app update channel, version status, and update action (desktop-only).
7. **Account and devices** — anchored at the top Account card in the left rail ([Decision 0069](./0069-workspaces-entry-in-sidebar-footer.md)); shows sign-in guidance when signed out.
8. **Plan and usage** — subscription tier and cloud computer / free model usage (shows sign-in guidance when signed out).
9. **Models** — Sigo free model and user-supplied model providers (shows sign-in guidance when signed out).
10. **Personal access tokens** — token list, create, show-once, and revoke ([Decision 0100](./0100-personal-access-tokens-settings-section.md)); hidden when signed out.

Browser Web omits the desktop-only sections (`General`, `Terminal`, `This computer`, `Updates`).

### 3. Board update

- Updated `DeskSettingsNav.dc.html` to include `Terminal`, `This computer` (carrying `computerNotice`), and `Updates` for `platform=desktop`, with `page` enum values covering `terminal`, `computer`, and `updates`.

## Rationale

Keeping Settings 100% native guarantees instant opening regardless of whether a Web surface is pre-warmed or active, eliminates a second WebKit process, and gives Terminal, This computer, and Updates clear homes instead of crowding General.

## Superseded old decisions

- Moves the `computerNotice` attention dot in `DeskSettingsNav` from `General` ([Decision 0152](./0152-this-computer-explains-itself.md)) to the dedicated `This computer` section on Desktop. The footer Settings button dot is unchanged.

## Corresponding check rules

- `pnpm design:generate` and `pnpm design:check` validate `DeskSettingsNav.dc.html` and `docs/design/manifest.json`.
- Desktop Settings implementation (`SIGO-1119`, `SIGO-1120`) verifies all ten sections natively without touching `sigo.webview`.
