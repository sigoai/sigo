<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# iOS · Side menu (IOSSpaces)

- Source: [IOSSpaces.dc.html](../IOSSpaces.dc.html)
- Source hash: `sha256:c33faa20933d3afc`
- Page title: Phone · Side menu
- Group: iOS
- Preview size: 390 × 844
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `platform` | enum | ios / android | "ios" |
| `state` | enum | open / chosen / bots / oneComputer / worktrees / offline / offlineMenu / remove / removeFailed / reconnecting / noConnection / noSpace / access / loading / waitingLong / long | "open" |
| `popover` | data | — | — |
| `h` | data | — | — |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| platform=ios, state=open / chosen / bots / oneComputer / worktrees / offline / offlineMenu / remove / removeFailed / reconnecting / noConnection / noSpace / access / loading / waitingLong / long | ios | partial | 0 |
| platform=android, state=open / chosen / bots / oneComputer / worktrees / offline / offlineMenu / remove / removeFailed / reconnecting / noConnection / noSpace / access / loading / waitingLong / long | android | partial | 0 |

State screenshots (run `pnpm design:render IOSSpaces` into `docs/design/export/IOSSpaces/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| platform=ios, state=open | dark | `IOSSpaces/platform-ios__state-open.dark.png` |
| platform=ios, state=open | light | `IOSSpaces/platform-ios__state-open.light.png` |
| platform=ios, state=chosen | dark | `IOSSpaces/platform-ios__state-chosen.dark.png` |
| platform=ios, state=chosen | light | `IOSSpaces/platform-ios__state-chosen.light.png` |
| platform=ios, state=bots | dark | `IOSSpaces/platform-ios__state-bots.dark.png` |
| platform=ios, state=bots | light | `IOSSpaces/platform-ios__state-bots.light.png` |
| platform=ios, state=oneComputer | dark | `IOSSpaces/platform-ios__state-oneComputer.dark.png` |
| platform=ios, state=oneComputer | light | `IOSSpaces/platform-ios__state-oneComputer.light.png` |
| platform=ios, state=worktrees | dark | `IOSSpaces/platform-ios__state-worktrees.dark.png` |
| platform=ios, state=worktrees | light | `IOSSpaces/platform-ios__state-worktrees.light.png` |
| platform=ios, state=offline | dark | `IOSSpaces/platform-ios__state-offline.dark.png` |
| platform=ios, state=offline | light | `IOSSpaces/platform-ios__state-offline.light.png` |
| platform=ios, state=offlineMenu | dark | `IOSSpaces/platform-ios__state-offlineMenu.dark.png` |
| platform=ios, state=offlineMenu | light | `IOSSpaces/platform-ios__state-offlineMenu.light.png` |
| platform=ios, state=remove | dark | `IOSSpaces/platform-ios__state-remove.dark.png` |
| platform=ios, state=remove | light | `IOSSpaces/platform-ios__state-remove.light.png` |
| platform=ios, state=removeFailed | dark | `IOSSpaces/platform-ios__state-removeFailed.dark.png` |
| platform=ios, state=removeFailed | light | `IOSSpaces/platform-ios__state-removeFailed.light.png` |
| platform=ios, state=reconnecting | dark | `IOSSpaces/platform-ios__state-reconnecting.dark.png` |
| platform=ios, state=reconnecting | light | `IOSSpaces/platform-ios__state-reconnecting.light.png` |
| platform=ios, state=noConnection | dark | `IOSSpaces/platform-ios__state-noConnection.dark.png` |
| platform=ios, state=noConnection | light | `IOSSpaces/platform-ios__state-noConnection.light.png` |
| platform=ios, state=noSpace | dark | `IOSSpaces/platform-ios__state-noSpace.dark.png` |
| platform=ios, state=noSpace | light | `IOSSpaces/platform-ios__state-noSpace.light.png` |
| platform=ios, state=access | dark | `IOSSpaces/platform-ios__state-access.dark.png` |
| platform=ios, state=access | light | `IOSSpaces/platform-ios__state-access.light.png` |
| platform=ios, state=loading | dark | `IOSSpaces/platform-ios__state-loading.dark.png` |
| platform=ios, state=loading | light | `IOSSpaces/platform-ios__state-loading.light.png` |
| platform=ios, state=waitingLong | dark | `IOSSpaces/platform-ios__state-waitingLong.dark.png` |
| platform=ios, state=waitingLong | light | `IOSSpaces/platform-ios__state-waitingLong.light.png` |
| platform=ios, state=long | dark | `IOSSpaces/platform-ios__state-long.dark.png` |
| platform=ios, state=long | light | `IOSSpaces/platform-ios__state-long.light.png` |
| platform=android, state=open | dark | `IOSSpaces/platform-android__state-open.dark.png` |
| platform=android, state=open | light | `IOSSpaces/platform-android__state-open.light.png` |
| platform=android, state=chosen | dark | `IOSSpaces/platform-android__state-chosen.dark.png` |
| platform=android, state=chosen | light | `IOSSpaces/platform-android__state-chosen.light.png` |
| platform=android, state=bots | dark | `IOSSpaces/platform-android__state-bots.dark.png` |
| platform=android, state=bots | light | `IOSSpaces/platform-android__state-bots.light.png` |
| platform=android, state=oneComputer | dark | `IOSSpaces/platform-android__state-oneComputer.dark.png` |
| platform=android, state=oneComputer | light | `IOSSpaces/platform-android__state-oneComputer.light.png` |
| platform=android, state=worktrees | dark | `IOSSpaces/platform-android__state-worktrees.dark.png` |
| platform=android, state=worktrees | light | `IOSSpaces/platform-android__state-worktrees.light.png` |
| platform=android, state=offline | dark | `IOSSpaces/platform-android__state-offline.dark.png` |
| platform=android, state=offline | light | `IOSSpaces/platform-android__state-offline.light.png` |
| platform=android, state=offlineMenu | dark | `IOSSpaces/platform-android__state-offlineMenu.dark.png` |
| platform=android, state=offlineMenu | light | `IOSSpaces/platform-android__state-offlineMenu.light.png` |
| platform=android, state=remove | dark | `IOSSpaces/platform-android__state-remove.dark.png` |
| platform=android, state=remove | light | `IOSSpaces/platform-android__state-remove.light.png` |
| platform=android, state=removeFailed | dark | `IOSSpaces/platform-android__state-removeFailed.dark.png` |
| platform=android, state=removeFailed | light | `IOSSpaces/platform-android__state-removeFailed.light.png` |
| platform=android, state=reconnecting | dark | `IOSSpaces/platform-android__state-reconnecting.dark.png` |
| platform=android, state=reconnecting | light | `IOSSpaces/platform-android__state-reconnecting.light.png` |
| platform=android, state=noConnection | dark | `IOSSpaces/platform-android__state-noConnection.dark.png` |
| platform=android, state=noConnection | light | `IOSSpaces/platform-android__state-noConnection.light.png` |
| platform=android, state=noSpace | dark | `IOSSpaces/platform-android__state-noSpace.dark.png` |
| platform=android, state=noSpace | light | `IOSSpaces/platform-android__state-noSpace.light.png` |
| platform=android, state=access | dark | `IOSSpaces/platform-android__state-access.dark.png` |
| platform=android, state=access | light | `IOSSpaces/platform-android__state-access.light.png` |
| platform=android, state=loading | dark | `IOSSpaces/platform-android__state-loading.dark.png` |
| platform=android, state=loading | light | `IOSSpaces/platform-android__state-loading.light.png` |
| platform=android, state=waitingLong | dark | `IOSSpaces/platform-android__state-waitingLong.dark.png` |
| platform=android, state=waitingLong | light | `IOSSpaces/platform-android__state-waitingLong.light.png` |
| platform=android, state=long | dark | `IOSSpaces/platform-android__state-long.dark.png` |
| platform=android, state=long | light | `IOSSpaces/platform-android__state-long.light.png` |

## Shared components

- **SpaceMark** (theme={{theme}}, platform={{platform}}, space={{p.space}}, quiet={{p.off}}, size=22)
- **StateMark** (theme={{theme}}, platform={{platform}}, size=16, state=working)
- **IOSBotsList** (theme={{theme}}, platform={{platform}}, state=populated)
- **PhoneTerminals** (h=844, theme={{theme}}, platform={{platform}}, state={{under}})

## Token

`--danger`, `--elevation-overlay`, `--fg`, `--fg-muted`, `--fill-chip`, `--fill-faint`, `--fill-regular`, `--fill-scrim`, `--fill-selected`, `--fill-strong`, `--line`, `--line-glass`, `--status-attention`, `--surface-modal`, `--surface-sidebar`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- section role=“dialog” aria-label=“Spaces and Settings” aria-modal=“true”
  - button aria-pressed=“{{all.on}}” type=“button”
    - svg
    - “All Spaces”
  - if `{{note}}`
    - p role=“status” “{{note}}”
  - if `{{retry}}`
    - button type=“button” “Try again”
  - if `{{shapes}}`
    - each `{{shapes}}` as `w`
  - each `{{computers}}` as `c`
    - section aria-label=“{{c.name}}”
      - if `{{c.head}}`
        - h2
          - “{{c.name}}”
          - if `{{c.note}}` “{{c.note}}”
          - if `{{c.off}}`
            - button aria-label=“More for {{c.name}}” type=“button”
              - svg
      - if `{{c.menu}}`
        - div role=“menu” aria-label=“{{c.name}}”
          - button role=“menuitem” type=“button” “Remove…”
      - if `{{c.lost}}`
        - div role=“status”
          - “This is what was here last. Sigo keeps trying.”
          - button type=“button” “Try again”
      - if `{{c.none}}`
        - p “No Space yet”
      - if `{{c.shut}}`
        - button aria-label=“{{c.shut}}” type=“button”
          - svg
          - “Open {{c.name}}”
          - svg
      - each `{{c.spaces}}` as `p`
        - button aria-label=“{{p.label}}” aria-pressed=“{{p.on}}” type=“button”
          - if `{{p.space}}`
            - component **SpaceMark**
          - if `{{p.icon}}`
            - svg
          - “{{p.name}}”
          - if `{{p.behind}}` “{{p.behind}}”
          - if `{{p.needs}}`
          - if `{{p.runs}}`
            - component **StateMark**
  - button type=“button”
    - svg
    - “New Space”
  - button type=“button”
    - svg
    - “Add computer”
  - footer
    - button aria-label=“zio-314, Settings” type=“button”
      - “Z”
      - “zio-314”
      - svg
- if `{{phone}}`
  - if `{{bots}}`
    - component **IOSBotsList**
  - if `{{terminals}}`
    - component **PhoneTerminals**
  - button aria-label=“Close” type=“button”
- if `{{removing}}`
  - section role=“alertdialog” aria-modal=“true”
    - h2 “Remove vps-tokyo?”
    - p “It leaves your account. Everything on it stays, and signing in there adds it again.”
    - if `{{removeFailed}}`
      - p role=“alert” “It was not removed. Check your network, then try again.”
    - button type=“button” “Cancel”
    - button type=“button” “Remove”

## Copy

### Template

- “Spaces and Settings”
- “All Spaces”
- “Try again”
- “More for {{c.name}}”
- “Remove…”
- “This is what was here last. Sigo keeps trying.”
- “No Space yet”
- “Open {{c.name}}”
- “New Space”
- “Add computer”
- “zio-314, Settings”
- “Z”
- “zio-314”
- “Close”
- “Remove vps-tokyo?”
- “It leaves your account. Everything on it stays, and signing in there adds it again.”
- “It was not removed. Check your network, then try again.”
- “Cancel”
- “Remove”

### Script (default data and state-switched copy)

- “MacBook Pro”
- “Not in a Space”
- “Mac mini”
- “All Spaces”
- “This computer has to approve this phone first.,”
- “Offline 12 min”
- “Reconnecting…”
- “M7 5v14M7 5.500a2 2 0 1 0 0-.010M7 18.500a2 2 0 1 0 0-.010M17 8a2 2 0 1 0 0-.010M17 10c0 4-10 2-10 6”
- “m5 7 5 5-5 5M12.500 17H19”
- “needs you”
- “No connection. This is from 2 minutes ago.”
- “Your computers have not answered yet. Sigo keeps trying.”
