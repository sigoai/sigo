<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# iOS · Settings (IOSSettings)

- Source: [IOSSettings.dc.html](../IOSSettings.dc.html)
- Source hash: `sha256:551c3045425d0ee7`
- Page title: Phone · Settings
- Group: iOS
- Preview size: 390 × 844
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `platform` | enum | ios / android | "ios" |
| `state` | enum | open / notifications / notificationsOff / account | "open" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| platform=ios, state=open / notifications / notificationsOff / account | ios | not-started | 1 |
| platform=android, state=open / account / notifications / notificationsOff | android | not-started | 1 |

State screenshots (run `pnpm design:render IOSSettings` into `docs/design/export/IOSSettings/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| platform=ios, state=open | dark | `IOSSettings/platform-ios__state-open.dark.png` |
| platform=ios, state=open | light | `IOSSettings/platform-ios__state-open.light.png` |
| platform=ios, state=notifications | dark | `IOSSettings/platform-ios__state-notifications.dark.png` |
| platform=ios, state=notifications | light | `IOSSettings/platform-ios__state-notifications.light.png` |
| platform=ios, state=notificationsOff | dark | `IOSSettings/platform-ios__state-notificationsOff.dark.png` |
| platform=ios, state=notificationsOff | light | `IOSSettings/platform-ios__state-notificationsOff.light.png` |
| platform=ios, state=account | dark | `IOSSettings/platform-ios__state-account.dark.png` |
| platform=ios, state=account | light | `IOSSettings/platform-ios__state-account.light.png` |
| platform=android, state=open | dark | `IOSSettings/platform-android__state-open.dark.png` |
| platform=android, state=open | light | `IOSSettings/platform-android__state-open.light.png` |
| platform=android, state=account | dark | `IOSSettings/platform-android__state-account.dark.png` |
| platform=android, state=account | light | `IOSSettings/platform-android__state-account.light.png` |
| platform=android, state=notifications | dark | `IOSSettings/platform-android__state-notifications.dark.png` |
| platform=android, state=notifications | light | `IOSSettings/platform-android__state-notifications.light.png` |
| platform=android, state=notificationsOff | dark | `IOSSettings/platform-android__state-notificationsOff.dark.png` |
| platform=android, state=notificationsOff | light | `IOSSettings/platform-android__state-notificationsOff.light.png` |

## Shared components

- **MarkIcon** (theme={{theme}}, platform={{platform}}, who=person, letter=Z, quiet=false, size=44)

## Token

`--accent`, `--danger`, `--fg`, `--fg-muted`, `--fg-on-accent`, `--fg-on-primary`, `--fill-key-active`, `--fill-primary`, `--fill-regular`, `--fill-scrim`, `--fill-strong`, `--fill-switch-on`, `--fill-switch-thumb`, `--line-control`, `--line-overlay-divider`, `--surface-card`, `--surface-grouped`, `--surface-modal`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- if `{{ios}}`
- section role=“dialog” aria-label=“Settings” aria-modal=“true”
  - if `{{ios}}`
    - header
      - if `{{sub}}`
        - button aria-label=“Back to Settings” type=“button”
          - svg
      - h1 “{{title}}”
      - button aria-label=“Close” type=“button”
        - svg
  - if `{{android}}`
    - header
      - button aria-label=“Back” type=“button”
        - svg
      - h1 “{{title}}”
  - each `{{groups}}` as `g`
    - section aria-label=“{{g.name}}”
      - if `{{g.label}}`
        - h2 “{{g.label}}”
      - if `{{g.message}}`
        - “{{g.message}}”
        - “{{g.detail}}”
        - button type=“button” “{{g.action}}”
      - each `{{g.rows}}` as `r`
        - if `{{r.person}}`
          - button aria-label=“Account, zio-314” type=“button”
            - component **MarkIcon**
            - “zio-314”
            - “zio@example.com”
            - if `{{ios}}`
              - svg
        - if `{{r.go}}`
          - button type=“button”
            - “{{r.name}}”
            - if `{{r.under}}` “{{r.under}}”
            - “{{r.value}}”
            - if `{{r.more}}`
              - svg
        - if `{{r.toggle}}`
          - “{{r.name}}”
          - button role=“switch” aria-label=“{{r.name}}” aria-checked=“true” type=“button”
            - if `{{android}}`
              - svg
      - if `{{g.foot}}`
        - p “{{g.foot}}”
  - if `{{version}}`
    - p “Sigo 0.2.0”

## Copy

### Template

- “Settings”
- “Back to Settings”
- “Close”
- “Back”
- “Account, zio-314”
- “zio-314”
- “zio@example.com”
- “Sigo 0.2.0”

### Script (default data and state-switched copy)

- “Account”
- “zio@example.com”
- “GitHub”
- “Leave”
- “Sign out”
- “Delete account…”
- “Notifications”
- “Your iPhone keeps Sigo quiet”
- “Your phone keeps Sigo quiet”
- “Allow notifications for Sigo to hear when an agent needs you.”
- “Open iPhone Settings”
- “Open phone settings”
- “Notify me”
- “An agent needs you”
- “Always”
- “An agent is done”
- “While I use my Mac”
- “Stay quiet while I use my Mac”
- “Your phone will not tell you what is done while you work on your Mac. Questions still come through.”
- “Plan”
- “Pro”
- “Devices”
- “Appearance”
- “Theme”
- “System”
- “Terminal colors”
- “Follow theme”
- “Terminal size”
- “Models”
- “Settings”
