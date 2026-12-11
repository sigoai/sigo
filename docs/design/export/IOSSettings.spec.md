<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# iOS · Settings (IOSSettings)

- Source: [IOSSettings.dc.html](../IOSSettings.dc.html)
- Source hash: `sha256:f9fe93faebd1a617`
- Page title: Sigo iOS Settings
- Group: iOS
- Preview size: 390 × 844
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `scroll` | enum | top / scrolled | "top" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| scroll=top | ios | partial | 1 |
| scroll=top | android | partial | 1 |
| scroll=scrolled | ios | not-started | 0 |
| scroll=scrolled | android | not-started | 0 |

State screenshots (run `pnpm design:render IOSSettings` into `docs/design/export/IOSSettings/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| scroll=top | dark | `IOSSettings/scroll-top.dark.png` |
| scroll=top | light | `IOSSettings/scroll-top.light.png` |
| scroll=scrolled | dark | `IOSSettings/scroll-scrolled.dark.png` |
| scroll=scrolled | light | `IOSSettings/scroll-scrolled.light.png` |

## Shared components

Does not reference shared components.

## Token

`--accent`, `--accent-dim`, `--fg`, `--fg-muted`, `--fg-subtle`, `--fill-key-active`, `--fill-scrim`, `--fill-switch-off`, `--line-glass`, `--line-glass-highlight`, `--line-hair`, `--status-done`, `--surface-canvas`, `--surface-card`, `--surface-glass`, `--surface-grouped`

Variables defined in the board itself (should move into design-tokens): `--accent`, `--accent-dim`, `--danger`, `--fg`, `--fg-muted`, `--fg-subtle`, `--fill-switch-off`, `--line-glass`, `--line-glass-highlight`, `--line-hair`, `--status-done`, `--surface-canvas`, `--surface-card`, `--surface-glass`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- section role=“dialog” aria-label=“Settings” aria-modal=“true”
  - h1 “Settings”
  - each `{{groups}}` as `g`
    - section
      - “{{g.label}}”
      - each `{{g.rows}}` as `r`
        - if `{{r.isLink}}`
          - a
            - if `{{r.isDot}}`
            - if `{{r.isIcon}}`
              - svg
            - “{{r.label}}”
            - if `{{r.hasSub}}` “{{r.sub}}”
            - “{{r.value}}”
            - if `{{r.isNav}}`
              - svg
        - if `{{r.isSwitch}}`
          - svg
          - “{{r.label}}”
          - “{{r.sub}}”
          - button role=“switch” aria-label=“{{r.label}}” aria-checked=“{{r.on}}” type=“button”
      - if `{{g.hasFoot}}`
        - p “{{g.foot}}”
  - if `{{scrolled}}`
  - header aria-label=“Settings navigation bar”
    - if `{{scrolled}}` “Settings”
    - button aria-label=“Done” type=“button” “Done”

## Copy

### Template

- “Settings”
- “Settings navigation bar”
- “Done”

### Script (default data and state-switched copy)

- “M12 5v14M5 12h14”
- “M5 11a7 7 0 0 1 14 0v1M8.5 20c1-2 1.5-4.5 1.5-7a2 2 0 0 1 4 0c0 3-.5 5.5-1.5 8M16 19c.4-1.5.6-3.5.6-6”
- “M12 3l7 3v5c0 4.5-3 7.5-7 9-4-1.5-7-4.5-7-9V6zM9 12l2 2 4-4”
- “M6 16v-5a6 6 0 0 1 12 0v5l1.5 2h-15zM10 20.5h4”
- “M4 12a8 8 0 1 0 16 0 8 8 0 1 0-16 0M8.5 12l2.5 2.5 4.5-5”
- “M3 7h18v10H3zM6.5 10.5h1M10 10.5h1M13.5 10.5h1M17 10.5h.5M8 14h8”
- “M9 4a3 3 0 0 1 6 0v7a3 3 0 0 1-6 0zM5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21”
- “M7 8h12l-3-3M17 16H5l3 3”
- “M12 3a9 9 0 1 0 0 18 9 9 0 1 0 0-18zM12 3v18M12 8h5M12 12h6M12 16h5”
- “M3 5h18v14H3zM7 10l3 2-3 2M12 15h4”
- “M3 19l5-14 5 14M5 14h6M14 19l3.5-9 3.5 9M15.2 16h4.6”
- “M14 4h4a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1h-4M10 16l4-4-4-4M14 12H4”
- “M12 3l2.6 5.5 6 .8-4.4 4.2 1.1 6L12 16.6l-5.3 2.9 1.1-6-4.4-4.2 6-.8z”
- “M12 3l2 5 5 2-5 2-2 5-2-5-5-2 5-2z”
- “Account”
- “GitHub sign-in · official server”
- “Plan”
- “Free”
- “Models”
- “Sigo free model”
- “Computers”
- “Install Sigo on a computer and sign in with the same account to add it. Connects directly when on the same network, which is faster.”
- “MacBook Pro”
- “Online · LAN direct · 14 terminals”
- “Online · Relay · end-to-end encrypted”
- “Offline 3 days”
- “Look”
- “Pinch the terminal to change the font size. Only this phone changes; the computer keeps its own size.”
- “Appearance”
- “System”
- “Terminal theme”
- “Follow appearance”
- “Font”
- “SF Mono · 13 pt”
- “Notifications”
- “Needs you”
- “Show issue summary on lock screen”
- “Done”
- “Notify only when away from computer”
- “Input”
- “Key bar”
- “Dictation”
- “Apple on-device”
