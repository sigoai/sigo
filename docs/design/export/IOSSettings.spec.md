<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# iOS · Settings (IOSSettings)

- Source: [IOSSettings.dc.html](../IOSSettings.dc.html)
- Source hash: `sha256:e72fc1177347b56c`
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
| `state` | enum | open / account / plan / devices / notifications / notificationsOff / appearance / keyboard / models | "open" |
| `w` | data | — | — |
| `h` | data | — | — |
| `fold` | data | — | — |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| platform=ios, state=open / account / plan / notifications / notificationsOff / appearance / keyboard / models | ios | partial | 7 |
| platform=ios, state=devices | ios | not-started | 0 |
| platform=android, state=open / account / plan / notifications / notificationsOff / appearance / keyboard / models | android | partial | 7 |
| platform=android, state=devices | android | not-started | 0 |

State screenshots (run `pnpm design:render IOSSettings` into `docs/design/export/IOSSettings/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| platform=ios, state=open | dark | `IOSSettings/platform-ios__state-open.dark.png` |
| platform=ios, state=open | light | `IOSSettings/platform-ios__state-open.light.png` |
| platform=ios, state=account | dark | `IOSSettings/platform-ios__state-account.dark.png` |
| platform=ios, state=account | light | `IOSSettings/platform-ios__state-account.light.png` |
| platform=ios, state=plan | dark | `IOSSettings/platform-ios__state-plan.dark.png` |
| platform=ios, state=plan | light | `IOSSettings/platform-ios__state-plan.light.png` |
| platform=ios, state=notifications | dark | `IOSSettings/platform-ios__state-notifications.dark.png` |
| platform=ios, state=notifications | light | `IOSSettings/platform-ios__state-notifications.light.png` |
| platform=ios, state=notificationsOff | dark | `IOSSettings/platform-ios__state-notificationsOff.dark.png` |
| platform=ios, state=notificationsOff | light | `IOSSettings/platform-ios__state-notificationsOff.light.png` |
| platform=ios, state=appearance | dark | `IOSSettings/platform-ios__state-appearance.dark.png` |
| platform=ios, state=appearance | light | `IOSSettings/platform-ios__state-appearance.light.png` |
| platform=ios, state=keyboard | dark | `IOSSettings/platform-ios__state-keyboard.dark.png` |
| platform=ios, state=keyboard | light | `IOSSettings/platform-ios__state-keyboard.light.png` |
| platform=ios, state=models | dark | `IOSSettings/platform-ios__state-models.dark.png` |
| platform=ios, state=models | light | `IOSSettings/platform-ios__state-models.light.png` |
| platform=ios, state=devices | dark | `IOSSettings/platform-ios__state-devices.dark.png` |
| platform=ios, state=devices | light | `IOSSettings/platform-ios__state-devices.light.png` |
| platform=android, state=open | dark | `IOSSettings/platform-android__state-open.dark.png` |
| platform=android, state=open | light | `IOSSettings/platform-android__state-open.light.png` |
| platform=android, state=account | dark | `IOSSettings/platform-android__state-account.dark.png` |
| platform=android, state=account | light | `IOSSettings/platform-android__state-account.light.png` |
| platform=android, state=plan | dark | `IOSSettings/platform-android__state-plan.dark.png` |
| platform=android, state=plan | light | `IOSSettings/platform-android__state-plan.light.png` |
| platform=android, state=notifications | dark | `IOSSettings/platform-android__state-notifications.dark.png` |
| platform=android, state=notifications | light | `IOSSettings/platform-android__state-notifications.light.png` |
| platform=android, state=notificationsOff | dark | `IOSSettings/platform-android__state-notificationsOff.dark.png` |
| platform=android, state=notificationsOff | light | `IOSSettings/platform-android__state-notificationsOff.light.png` |
| platform=android, state=appearance | dark | `IOSSettings/platform-android__state-appearance.dark.png` |
| platform=android, state=appearance | light | `IOSSettings/platform-android__state-appearance.light.png` |
| platform=android, state=keyboard | dark | `IOSSettings/platform-android__state-keyboard.dark.png` |
| platform=android, state=keyboard | light | `IOSSettings/platform-android__state-keyboard.light.png` |
| platform=android, state=models | dark | `IOSSettings/platform-android__state-models.dark.png` |
| platform=android, state=models | light | `IOSSettings/platform-android__state-models.light.png` |
| platform=android, state=devices | dark | `IOSSettings/platform-android__state-devices.dark.png` |
| platform=android, state=devices | light | `IOSSettings/platform-android__state-devices.light.png` |

## Shared components

- **PhoneTerminals** (theme={{theme}}, platform=ios, state=open)
- **MarkIcon** (theme={{theme}}, platform={{platform}}, who=person, letter=Z, quiet=false, size=44)
- **IOSModels** (theme={{theme}}, platform={{platform}}, view=connected, bare=true)
- **MarkIcon** (theme={{theme}}, platform={{platform}}, who=person, letter=Z, quiet=false, size=44)

## Token

`--accent`, `--danger`, `--elevation-floating`, `--elevation-overlay`, `--fg`, `--fg-muted`, `--fg-on-accent`, `--fg-on-primary`, `--fg-terminal`, `--fg-terminal-dim`, `--fill-faint`, `--fill-key-active`, `--fill-primary`, `--fill-scrim`, `--fill-selected`, `--fill-strong`, `--fill-switch-on`, `--fill-switch-thumb`, `--line`, `--line-overlay-divider`, `--status-attention`, `--status-done`, `--surface-canvas`, `--surface-card`, `--surface-grouped`, `--surface-modal`, `--surface-terminal`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- if `{{behind}}`
  - component **PhoneTerminals**
- if `{{ios}}`
- section role=“dialog” aria-label=“Settings” aria-modal=“true”
  - if `{{wide}}`
    - nav aria-label=“Settings”
      - h1 “Settings”
      - button aria-label=“Account, zio-314” aria-current=“{{accountOn}}” type=“button”
        - component **MarkIcon**
        - “zio-314”
        - “zio@example.com”
      - each `{{pages}}` as `p`
        - button aria-current=“{{p.on}}” type=“button”
          - svg
          - “{{p.name}}”
      - p “Sigo 0.2.0”
  - if `{{ios}}`
    - if `{{phone}}`
    - header
      - if `{{back}}`
        - button aria-label=“Back to {{back}}” type=“button”
          - svg
      - h2 “{{title}}”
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
        - h3 “{{g.label}}”
      - if `{{g.themes}}`
        - div role=“radiogroup” aria-label=“Theme”
          - each `{{themes}}` as `t`
            - button role=“radio” aria-checked=“{{t.on}}” type=“button”
              - each `{{t.faces}}` as `f`
                - each `{{f.rows}}` as `r`
              - “{{t.name}}”
      - if `{{g.models}}`
        - component **IOSModels**
      - if `{{g.card}}`
        - if `{{g.message}}`
          - “{{g.message}}”
          - “{{g.detail}}”
          - button type=“button” “{{g.action}}”
        - if `{{g.preview}}`
          - div role=“img” aria-label=“Terminal preview”
            - “➜”
            - “sigo”
            - “git:(”
            - “main”
            - “)”
            - “pnpm check”
            - “●”
            - “All checks passed”
            - “❯”
            - “Type here, or answer an agent”
        - each `{{g.rows}}` as `r`
          - if `{{r.person}}`
            - button aria-label=“Account, zio-314” type=“button”
              - component **MarkIcon**
              - “zio-314”
              - “zio@example.com”
              - if `{{r.more}}`
                - svg
          - if `{{r.go}}`
            - button type=“button”
              - if `{{r.icon}}`
                - svg
              - “{{r.name}}”
              - if `{{r.under}}` “{{r.under}}”
              - “{{r.value}}”
              - if `{{r.more}}`
                - svg
              - if `{{r.pick}}`
                - svg
              - if `{{r.dots}}`
                - svg
          - if `{{r.toggle}}`
            - “{{r.name}}”
            - if `{{r.keys}}`
              - each `{{r.keys}}` as `k` “{{k}}”
            - button role=“switch” aria-label=“{{r.name}}” aria-checked=“{{r.on}}” type=“button”
              - if `{{r.check}}`
                - svg
          - if `{{r.slider}}`
            - “{{r.name}}”
            - “13”
            - span role=“slider” aria-label=“Size”
      - if `{{g.foot}}`
        - p “{{g.foot}}”
  - if `{{version}}`
    - p “Sigo 0.2.0”

## Copy

### Template

- “Settings”
- “Account, zio-314”
- “zio-314”
- “zio@example.com”
- “Sigo 0.2.0”
- “Back to {{back}}”
- “Close”
- “Back”
- “Theme”
- “Terminal preview”
- “➜”
- “sigo”
- “git:(”
- “main”
- “)”
- “pnpm check”
- “●”
- “All checks passed”
- “❯”
- “Type here, or answer an agent”
- “13”
- “Size”

### Script (default data and state-switched copy)

- “M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9M10.3 21a1.94 1.94 0 0 0 3.4 0”
- “M16 12a4 4 0 1 1-8 0a4 4 0 1 1 8 0M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41”
- “M10 8h.01M12 12h.01M14 8h.01M16 12h.01M18 8h.01M6 8h.01M7 16h10M8 12h.01M4 4h16a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z”
- “M12 8V4H8M6 8h12a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2zM2 14h2M20 14h2M15 13v2M9 13v2”
- “M4 5h16a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1zM2 20h20”
- “M8 2h8a2 2 0 0 1 2 2v16a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2zM12 18h.01”
- “M4.5 9h15a1.5 1.5 0 0 1 1.5 1.5v3a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 13.5v-3A1.5 1.5 0 0 1 4.5 9zM17.5 12h.01”
- “M5 4h14a1 1 0 0 1 1 1v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1zM5 13h14a1 1 0 0 1 1 1v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1v-5a1 1 0 0 1 1-1zM8 7.5h.01M8 16.5h.01”
- “M6 2h12a2 2 0 0 1 2 2v16a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2zM12 18h.01”
- “M22 12a10 10 0 1 1-20 0a10 10 0 1 1 20 0M2 12h20M12 2c3.5 3.5 3.5 16.5 0 20M12 2c-3.5 3.5-3.5 16.5 0 20”
- “Notifications”
- “Appearance”
- “Keyboard”
- “Models”
- “Account”
- “Pages”
- “You”
- “Plan”
- “Pro”
- “Devices”
- “Leave”
- “Sign out”
- “Delete account…”
- “$96 a year, renews December 23, 2027”
- “Compare plans”
- “Manage with Apple”
- “Manage with Google”
- “Usage”
- “Cloud computer today”
- “Bots”
- “Routines”
- “MCP servers”
- “Files”
- “Computers”
- “MacBook Pro”
- “Mac mini”
- “Offline”
- “Phones and browsers”
- “Pixel”
- “This phone”
- “Chrome”
- “Dec 12”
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
- “Theme”
- “Terminal”
- “Colors”
- “Follow theme”
- “Size”
- “Keys above the keyboard”
- “Common”
- “⇧tab”
- “Control”
- “^C”
- “^D”
- “^Z”
- “^L”
- “Moving around”
- “Dictation”
- “On this iPhone”
- “On this phone”
- “System”
- “Light”
- “Dark”
- “Settings”
- “px 0 0 -”
