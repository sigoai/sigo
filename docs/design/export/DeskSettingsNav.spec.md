<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Component · DeskSettingsNav settings nav (DeskSettingsNav)

- Source: [DeskSettingsNav.dc.html](../DeskSettingsNav.dc.html)
- Source hash: `sha256:18968c83d7f15b2a`
- Page title: Component · Settings nav
- Group: Shared components
- Preview size: 208 × 330
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `page` | enum | general / appearance / terminal / shortcuts / notifications / account / plan / models / tokens | "appearance" |
| `signedIn` | boolean | true / false | true |
| `platform` | enum | desktop / web | "desktop" |
| `planTag` | enum | Free / Pro / Max | "Pro" |
| `computerNotice` | data | — | — |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| page=general / appearance / account, platform=desktop, signedIn=true | desktop | partial | 0 |
| page=appearance / account, platform=web, signedIn=true | web | partial | 0 |
| page=plan, platform=desktop / web, signedIn=true | desktop | partial | 0 |
| page=account, signedIn=false, platform=desktop | desktop | partial | 0 |
| page=plan, platform=desktop, signedIn=true, planTag=Free / Pro / Max | desktop | partial | 0 |
| page=plan, platform=web, signedIn=true, planTag=Free / Pro / Max | web | not-started | 0 |
| page=terminal / shortcuts / models / tokens, platform=desktop, signedIn=true | desktop | partial | 0 |
| page=notifications, platform=desktop, signedIn=true | desktop | not-started | 0 |

State screenshots (run `pnpm design:render DeskSettingsNav` into `docs/design/export/DeskSettingsNav/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| page=general, signedIn=true, platform=desktop | dark | `DeskSettingsNav/page-general__signedIn-true__platform-desktop.dark.png` |
| page=general, signedIn=true, platform=desktop | light | `DeskSettingsNav/page-general__signedIn-true__platform-desktop.light.png` |
| page=appearance, signedIn=true, platform=desktop | dark | `DeskSettingsNav/page-appearance__signedIn-true__platform-desktop.dark.png` |
| page=appearance, signedIn=true, platform=desktop | light | `DeskSettingsNav/page-appearance__signedIn-true__platform-desktop.light.png` |
| page=account, signedIn=true, platform=desktop | dark | `DeskSettingsNav/page-account__signedIn-true__platform-desktop.dark.png` |
| page=account, signedIn=true, platform=desktop | light | `DeskSettingsNav/page-account__signedIn-true__platform-desktop.light.png` |
| page=appearance, signedIn=true, platform=web | dark | `DeskSettingsNav/page-appearance__signedIn-true__platform-web.dark.png` |
| page=appearance, signedIn=true, platform=web | light | `DeskSettingsNav/page-appearance__signedIn-true__platform-web.light.png` |
| page=account, signedIn=true, platform=web | dark | `DeskSettingsNav/page-account__signedIn-true__platform-web.dark.png` |
| page=account, signedIn=true, platform=web | light | `DeskSettingsNav/page-account__signedIn-true__platform-web.light.png` |
| page=plan, signedIn=true, platform=desktop | dark | `DeskSettingsNav/page-plan__signedIn-true__platform-desktop.dark.png` |
| page=plan, signedIn=true, platform=desktop | light | `DeskSettingsNav/page-plan__signedIn-true__platform-desktop.light.png` |
| page=plan, signedIn=true, platform=web | dark | `DeskSettingsNav/page-plan__signedIn-true__platform-web.dark.png` |
| page=plan, signedIn=true, platform=web | light | `DeskSettingsNav/page-plan__signedIn-true__platform-web.light.png` |
| page=account, signedIn=false, platform=desktop | dark | `DeskSettingsNav/page-account__signedIn-false__platform-desktop.dark.png` |
| page=account, signedIn=false, platform=desktop | light | `DeskSettingsNav/page-account__signedIn-false__platform-desktop.light.png` |
| page=plan, signedIn=true, platform=desktop, planTag=Free | dark | `DeskSettingsNav/page-plan__signedIn-true__platform-desktop__planTag-Free.dark.png` |
| page=plan, signedIn=true, platform=desktop, planTag=Free | light | `DeskSettingsNav/page-plan__signedIn-true__platform-desktop__planTag-Free.light.png` |
| page=plan, signedIn=true, platform=desktop, planTag=Pro | dark | `DeskSettingsNav/page-plan__signedIn-true__platform-desktop__planTag-Pro.dark.png` |
| page=plan, signedIn=true, platform=desktop, planTag=Pro | light | `DeskSettingsNav/page-plan__signedIn-true__platform-desktop__planTag-Pro.light.png` |
| page=plan, signedIn=true, platform=desktop, planTag=Max | dark | `DeskSettingsNav/page-plan__signedIn-true__platform-desktop__planTag-Max.dark.png` |
| page=plan, signedIn=true, platform=desktop, planTag=Max | light | `DeskSettingsNav/page-plan__signedIn-true__platform-desktop__planTag-Max.light.png` |
| page=plan, signedIn=true, platform=web, planTag=Free | dark | `DeskSettingsNav/page-plan__signedIn-true__platform-web__planTag-Free.dark.png` |
| page=plan, signedIn=true, platform=web, planTag=Free | light | `DeskSettingsNav/page-plan__signedIn-true__platform-web__planTag-Free.light.png` |
| page=plan, signedIn=true, platform=web, planTag=Pro | dark | `DeskSettingsNav/page-plan__signedIn-true__platform-web__planTag-Pro.dark.png` |
| page=plan, signedIn=true, platform=web, planTag=Pro | light | `DeskSettingsNav/page-plan__signedIn-true__platform-web__planTag-Pro.light.png` |
| page=plan, signedIn=true, platform=web, planTag=Max | dark | `DeskSettingsNav/page-plan__signedIn-true__platform-web__planTag-Max.dark.png` |
| page=plan, signedIn=true, platform=web, planTag=Max | light | `DeskSettingsNav/page-plan__signedIn-true__platform-web__planTag-Max.light.png` |
| page=terminal, signedIn=true, platform=desktop | dark | `DeskSettingsNav/page-terminal__signedIn-true__platform-desktop.dark.png` |
| page=terminal, signedIn=true, platform=desktop | light | `DeskSettingsNav/page-terminal__signedIn-true__platform-desktop.light.png` |
| page=shortcuts, signedIn=true, platform=desktop | dark | `DeskSettingsNav/page-shortcuts__signedIn-true__platform-desktop.dark.png` |
| page=shortcuts, signedIn=true, platform=desktop | light | `DeskSettingsNav/page-shortcuts__signedIn-true__platform-desktop.light.png` |
| page=models, signedIn=true, platform=desktop | dark | `DeskSettingsNav/page-models__signedIn-true__platform-desktop.dark.png` |
| page=models, signedIn=true, platform=desktop | light | `DeskSettingsNav/page-models__signedIn-true__platform-desktop.light.png` |
| page=tokens, signedIn=true, platform=desktop | dark | `DeskSettingsNav/page-tokens__signedIn-true__platform-desktop.dark.png` |
| page=tokens, signedIn=true, platform=desktop | light | `DeskSettingsNav/page-tokens__signedIn-true__platform-desktop.light.png` |
| page=notifications, signedIn=true, platform=desktop | dark | `DeskSettingsNav/page-notifications__signedIn-true__platform-desktop.dark.png` |
| page=notifications, signedIn=true, platform=desktop | light | `DeskSettingsNav/page-notifications__signedIn-true__platform-desktop.light.png` |

## Shared components

Does not reference shared components.

## Token

`--accent`, `--accent-dim`, `--fg`, `--fg-muted`, `--fg-subtle`, `--fill-faint`, `--fill-selected`, `--fill-strong`, `--font-sans`, `--radius-capsule`, `--radius-row`, `--status-attention`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- nav aria-label=“Settings”
  - a aria-label=“{{accountName}}, Account” aria-current=“{{accountCurrent}}” → DeskDevices
    - if `{{signedIn}}` “Z”
    - if `{{signedOut}}`
      - svg
    - “{{accountName}}”
    - “Account”
    - if `{{signedIn}}` “{{planTag}}”
  - each `{{nav}}` as `n`
    - a aria-current=“{{n.current}}”
      - svg
      - “{{n.name}}”
      - if `{{n.notice}}`
        - span role=“img” aria-label=“This computer needs attention”

## Copy

### Template

- “Settings”
- “{{accountName}}, Account”
- “Z”
- “Account”
- “This computer needs attention”

### Script (default data and state-switched copy)

- “M10 5H3M12 19H3M14 3v4M16 17v4M21 12h-9M21 19h-5M21 5h-7M8 10v4M8 12H3”
- “M16 12a4 4 0 1 1-8 0a4 4 0 1 1 8 0M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41”
- “M12 19h8M4 17l6-6-6-6”
- “M10 8h.01M12 12h.01M14 8h.01M16 12h.01M18 8h.01M6 8h.01M7 16h10M8 12h.01M4 4h16a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z”
- “M10.268 21a2 2 0 0 0 3.464 0M3.262 15.326A1 1 0 0 0 4 17h16a1 1 0 0 0 .74-1.673C19.41 13.956 18 12.499 18 8A6 6 0 0 0 6 8c0 4.499-1.411 5.956-2.738 7.326”
- “M11.017 2.814a1 1 0 0 1 1.966 0l1.051 5.558a2 2 0 0 0 1.594 1.594l5.558 1.051a1 1 0 0 1 0 1.966l-5.558 1.051a2 2 0 0 0-1.594 1.594l-1.051 5.558a1 1 0 0 1-1.966 0l-1.051-5.558a2 2 0 0 0-1.594-1.594l-5.558-1.051a1 1 0 0 1 0-1.966l5.558-1.051a2 2 0 0 0 1.594-1.594zM20 2v4M22 4h-4M6 20a2 2 0 1 1-4 0a2 2 0 1 1 4 0”
- “M12 8V4H8M6 8h12a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2zM2 14h2M20 14h2M15 13v2M9 13v2”
- “M2 21l9.6-9.6M7.5 15.5l2.3 2.3a1 1 0 0 1 0 1.4l-2.1 2.1a1 1 0 0 1-1.4 0L4 19M21 7.5a5.5 5.5 0 1 1-11 0a5.5 5.5 0 1 1 11 0”
- “General”
- “Appearance”
- “Terminal”
- “Shortcuts”
- “Notifications”
- “Plan and usage”
- “Models”
- “Personal access tokens”
- “Pro”
- “Free”
- “Not signed in”
