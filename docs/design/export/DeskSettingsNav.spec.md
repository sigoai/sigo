<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Component · DeskSettingsNav settings nav (DeskSettingsNav)

- Source: [DeskSettingsNav.dc.html](../DeskSettingsNav.dc.html)
- Source hash: `sha256:ca3660275ac04337`
- Page title: Component · Settings nav
- Group: Shared components
- Preview size: 208 × 300
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `page` | enum | general / appearance / account / plan | "appearance" |
| `signedIn` | boolean | true / false | true |
| `platform` | enum | desktop / web | "desktop" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Deviations |
| --- | --- | --- | --- |
| page=general / appearance / account, platform=desktop, signedIn=true | desktop | implemented | 5 |
| page=appearance / account, platform=web, signedIn=true | web | implemented | 5 |
| page=plan, platform=desktop / web, signedIn=true | desktop | implemented | 1 |
| page=account, signedIn=false, platform=desktop | desktop | implemented | 0 |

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

## Shared components

Does not reference shared components.

## Token

`--accent`, `--accent-dim`, `--fg`, `--fg-muted`, `--fg-subtle`, `--fill-faint`, `--fill-selected`, `--fill-strong`, `--font-sans`, `--radius-capsule`, `--radius-row`, `--surface-card-dim`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- nav aria-label=“Settings”
  - a aria-label=“{{accountName}}, Account” aria-current=“{{accountCurrent}}” → DeskDevices
    - if `{{signedIn}}` “Z”
    - if `{{signedOut}}`
      - svg
    - “{{accountName}}”
    - “Account”
    - if `{{signedIn}}` “Pro”
  - each `{{nav}}` as `n`
    - a aria-current=“{{n.current}}” “{{n.name}}”

## Copy

### Template

- “Settings”
- “{{accountName}}, Account”
- “Z”
- “Account”
- “Pro”

### Script (default data and state-switched copy)

- “General”
- “Appearance”
- “Shortcuts”
- “Plan and usage”
- “Notifications”
- “Labs”
- “Not Signed In”
