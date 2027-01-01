<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Component · DeskSettingsNav settings nav (DeskSettingsNav)

- Source: [DeskSettingsNav.dc.html](../DeskSettingsNav.dc.html)
- Source hash: `sha256:4e6a508dd2a4eb65`
- Page title: Settings sidebar
- Group: Shared components
- Preview size: 152 × 494
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `page` | enum | general / appearance / keyboard / devices / models / connectors / account | "general" |
| `signedIn` | boolean | true / false | true |
| `platform` | enum | desktop / web | "desktop" |
| `computerNotice` | data | — | — |
| `deviceWaiting` | data | — | — |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| page=general / appearance / keyboard / devices / models / account, platform=desktop, signedIn=true | desktop | partial | 0 |
| page=account, platform=desktop, signedIn=false | desktop | partial | 0 |
| page=appearance / keyboard / models / account, platform=web, signedIn=true | web | partial | 0 |
| page=connectors, platform=desktop, signedIn=true | desktop | partial | 0 |
| page=connectors, platform=web, signedIn=true | web | partial | 0 |
| page=devices, platform=web | web | not-started | 0 |

State screenshots (run `pnpm design:render DeskSettingsNav` into `docs/design/export/DeskSettingsNav/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| page=general, signedIn=true, platform=desktop | dark | `DeskSettingsNav/page-general__signedIn-true__platform-desktop.dark.png` |
| page=general, signedIn=true, platform=desktop | light | `DeskSettingsNav/page-general__signedIn-true__platform-desktop.light.png` |
| page=appearance, signedIn=true, platform=desktop | dark | `DeskSettingsNav/page-appearance__signedIn-true__platform-desktop.dark.png` |
| page=appearance, signedIn=true, platform=desktop | light | `DeskSettingsNav/page-appearance__signedIn-true__platform-desktop.light.png` |
| page=keyboard, signedIn=true, platform=desktop | dark | `DeskSettingsNav/page-keyboard__signedIn-true__platform-desktop.dark.png` |
| page=keyboard, signedIn=true, platform=desktop | light | `DeskSettingsNav/page-keyboard__signedIn-true__platform-desktop.light.png` |
| page=devices, signedIn=true, platform=desktop | dark | `DeskSettingsNav/page-devices__signedIn-true__platform-desktop.dark.png` |
| page=devices, signedIn=true, platform=desktop | light | `DeskSettingsNav/page-devices__signedIn-true__platform-desktop.light.png` |
| page=models, signedIn=true, platform=desktop | dark | `DeskSettingsNav/page-models__signedIn-true__platform-desktop.dark.png` |
| page=models, signedIn=true, platform=desktop | light | `DeskSettingsNav/page-models__signedIn-true__platform-desktop.light.png` |
| page=account, signedIn=true, platform=desktop | dark | `DeskSettingsNav/page-account__signedIn-true__platform-desktop.dark.png` |
| page=account, signedIn=true, platform=desktop | light | `DeskSettingsNav/page-account__signedIn-true__platform-desktop.light.png` |
| page=account, signedIn=false, platform=desktop | dark | `DeskSettingsNav/page-account__signedIn-false__platform-desktop.dark.png` |
| page=account, signedIn=false, platform=desktop | light | `DeskSettingsNav/page-account__signedIn-false__platform-desktop.light.png` |
| page=appearance, signedIn=true, platform=web | dark | `DeskSettingsNav/page-appearance__signedIn-true__platform-web.dark.png` |
| page=appearance, signedIn=true, platform=web | light | `DeskSettingsNav/page-appearance__signedIn-true__platform-web.light.png` |
| page=keyboard, signedIn=true, platform=web | dark | `DeskSettingsNav/page-keyboard__signedIn-true__platform-web.dark.png` |
| page=keyboard, signedIn=true, platform=web | light | `DeskSettingsNav/page-keyboard__signedIn-true__platform-web.light.png` |
| page=models, signedIn=true, platform=web | dark | `DeskSettingsNav/page-models__signedIn-true__platform-web.dark.png` |
| page=models, signedIn=true, platform=web | light | `DeskSettingsNav/page-models__signedIn-true__platform-web.light.png` |
| page=account, signedIn=true, platform=web | dark | `DeskSettingsNav/page-account__signedIn-true__platform-web.dark.png` |
| page=account, signedIn=true, platform=web | light | `DeskSettingsNav/page-account__signedIn-true__platform-web.light.png` |
| page=connectors, signedIn=true, platform=desktop | dark | `DeskSettingsNav/page-connectors__signedIn-true__platform-desktop.dark.png` |
| page=connectors, signedIn=true, platform=desktop | light | `DeskSettingsNav/page-connectors__signedIn-true__platform-desktop.light.png` |
| page=connectors, signedIn=true, platform=web | dark | `DeskSettingsNav/page-connectors__signedIn-true__platform-web.dark.png` |
| page=connectors, signedIn=true, platform=web | light | `DeskSettingsNav/page-connectors__signedIn-true__platform-web.light.png` |
| page=devices, platform=web | dark | `DeskSettingsNav/page-devices__platform-web.dark.png` |
| page=devices, platform=web | light | `DeskSettingsNav/page-devices__platform-web.light.png` |

## Shared components

Does not reference shared components.

## Token

`--danger`, `--elevation-modal`, `--elevation-overlay`, `--elevation-rest`, `--fg`, `--fg-disabled`, `--fg-muted`, `--fg-on-danger`, `--fg-on-popover`, `--fg-on-primary`, `--fg-subtle`, `--fill-faint`, `--fill-hover`, `--fill-primary`, `--fill-regular`, `--fill-scrim`, `--fill-selected`, `--fill-strong`, `--fill-switch-off`, `--fill-switch-on`, `--fill-switch-thumb`, `--font-mono`, `--font-sans`, `--line`, `--line-control`, `--line-focus`, `--line-overlay`, `--line-well`, `--radius-capsule`, `--radius-card`, `--radius-panel`, `--radius-row`, `--status-attention`, `--surface-canvas`, `--surface-float`, `--surface-pane`, `--surface-popover`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- nav aria-label=“Settings”
  - each `{{nav}}` as `n`
    - a aria-current=“{{n.current}}”
      - svg
      - “{{n.name}}”
      - if `{{n.notice}}`
        - span role=“img” aria-label=“{{n.noticeLabel}}”
  - a aria-current=“{{accountCurrent}}” → DeskAccount
    - if `{{signedIn}}` “Z”
    - if `{{signedOut}}`
      - svg
    - “{{accountName}}”

## Copy

### Template

- “Settings”
- “Z”

### Script (default data and state-switched copy)

- “A device waits for you”
- “This computer needs attention”
- “General”
- “M10 5H3M12 19H3M14 3v4M16 17v4M21 12h-9M21 19h-5M21 5h-7M8 10v4M8 12H3”
- “Appearance”
- “M16 12a4 4 0 1 1-8 0a4 4 0 1 1 8 0M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41”
- “Keyboard”
- “M10 8h.01M12 12h.01M14 8h.01M16 12h.01M18 8h.01M6 8h.01M7 16h10M8 12h.01M4 4h16a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z”
- “Devices”
- “M18 8V6a2 2 0 0 0-2-2H4a2 2 0 0 0-2 2v7a2 2 0 0 0 2 2h8M10 19v-4M7 19h5M18 12h2a2 2 0 0 1 2 2v6a2 2 0 0 1-2 2h-2a2 2 0 0 1-2-2v-6a2 2 0 0 1 2-2z”
- “Models”
- “M12 8V4H8M6 8h12a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2zM2 14h2M20 14h2M15 13v2M9 13v2”
- “Connectors”
- “M9 2v6M15 2v6M6 8h12v4a6 6 0 0 1-12 0zM12 18v4”
- “Sign in”
