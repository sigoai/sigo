<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Component · DeskSettingsNav settings nav (DeskSettingsNav)

- Source: [DeskSettingsNav.dc.html](../DeskSettingsNav.dc.html)
- Source hash: `sha256:a369b68628cc9c9f`
- Page title: Component · Settings nav
- Group: Shared components
- Preview size: 208 × 344
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `page` | enum | general / appearance / terminal / computer / updates / account / plan | "appearance" |
| `signedIn` | boolean | true / false | true |
| `platform` | enum | desktop / web | "desktop" |
| `planTag` | enum | Free / Pro / Max | "Pro" |
| `computerNotice` | data | — | — |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| page=general / appearance / account, platform=desktop, signedIn=true | desktop | implemented | 0 |
| page=appearance / account, platform=web, signedIn=true | web | implemented | 0 |
| page=plan, platform=desktop / web, signedIn=true | desktop | implemented | 0 |
| page=account, signedIn=false, platform=desktop | desktop | implemented | 0 |
| page=plan, platform=desktop, signedIn=true, planTag=Free / Pro / Max | desktop | not-started | 0 |
| page=plan, platform=web, signedIn=true, planTag=Free / Pro / Max | web | not-started | 0 |
| page=terminal / computer / updates, platform=desktop, signedIn=true | desktop | not-started | 0 |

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
| page=computer, signedIn=true, platform=desktop | dark | `DeskSettingsNav/page-computer__signedIn-true__platform-desktop.dark.png` |
| page=computer, signedIn=true, platform=desktop | light | `DeskSettingsNav/page-computer__signedIn-true__platform-desktop.light.png` |
| page=updates, signedIn=true, platform=desktop | dark | `DeskSettingsNav/page-updates__signedIn-true__platform-desktop.dark.png` |
| page=updates, signedIn=true, platform=desktop | light | `DeskSettingsNav/page-updates__signedIn-true__platform-desktop.light.png` |

## Shared components

Does not reference shared components.

## Token

`--accent`, `--accent-dim`, `--fg`, `--fg-muted`, `--fg-subtle`, `--fill-faint`, `--fill-selected`, `--fill-strong`, `--font-sans`, `--radius-capsule`, `--radius-row`, `--status-attention`, `--surface-card-dim`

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

- “General”
- “Appearance”
- “Shortcuts”
- “Terminal”
- “This computer”
- “Updates”
- “Plan and usage”
- “Models”
- “Personal access tokens”
- “Pro”
- “Free”
- “Not Signed In”
