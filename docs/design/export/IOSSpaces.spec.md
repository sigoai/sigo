<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# iOS · Computers (IOSSpaces)

- Source: [IOSSpaces.dc.html](../IOSSpaces.dc.html)
- Source hash: `sha256:018d3b748ab55e31`
- Page title: Phone · Computers
- Group: iOS
- Preview size: 390 × 844
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `platform` | enum | ios / android | "ios" |
| `state` | enum | open / scrolled / offline / noConnection / nothingRuns / loading / waitingLong / long / worktrees / reconnecting / offlineMenu / remove / removeFailed | "open" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| platform=ios, state=open / scrolled / offline / noConnection / nothingRuns / loading / waitingLong / long / worktrees / reconnecting | ios | partial | 2 |
| platform=ios, state=offlineMenu / remove / removeFailed | ios | partial | 2 |
| platform=android, state=open / worktrees | android | partial | 2 |
| platform=android, state=offlineMenu / remove / removeFailed | android | partial | 2 |

State screenshots (run `pnpm design:render IOSSpaces` into `docs/design/export/IOSSpaces/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| platform=ios, state=open | dark | `IOSSpaces/platform-ios__state-open.dark.png` |
| platform=ios, state=open | light | `IOSSpaces/platform-ios__state-open.light.png` |
| platform=ios, state=scrolled | dark | `IOSSpaces/platform-ios__state-scrolled.dark.png` |
| platform=ios, state=scrolled | light | `IOSSpaces/platform-ios__state-scrolled.light.png` |
| platform=ios, state=offline | dark | `IOSSpaces/platform-ios__state-offline.dark.png` |
| platform=ios, state=offline | light | `IOSSpaces/platform-ios__state-offline.light.png` |
| platform=ios, state=noConnection | dark | `IOSSpaces/platform-ios__state-noConnection.dark.png` |
| platform=ios, state=noConnection | light | `IOSSpaces/platform-ios__state-noConnection.light.png` |
| platform=ios, state=nothingRuns | dark | `IOSSpaces/platform-ios__state-nothingRuns.dark.png` |
| platform=ios, state=nothingRuns | light | `IOSSpaces/platform-ios__state-nothingRuns.light.png` |
| platform=ios, state=loading | dark | `IOSSpaces/platform-ios__state-loading.dark.png` |
| platform=ios, state=loading | light | `IOSSpaces/platform-ios__state-loading.light.png` |
| platform=ios, state=waitingLong | dark | `IOSSpaces/platform-ios__state-waitingLong.dark.png` |
| platform=ios, state=waitingLong | light | `IOSSpaces/platform-ios__state-waitingLong.light.png` |
| platform=ios, state=long | dark | `IOSSpaces/platform-ios__state-long.dark.png` |
| platform=ios, state=long | light | `IOSSpaces/platform-ios__state-long.light.png` |
| platform=ios, state=worktrees | dark | `IOSSpaces/platform-ios__state-worktrees.dark.png` |
| platform=ios, state=worktrees | light | `IOSSpaces/platform-ios__state-worktrees.light.png` |
| platform=ios, state=reconnecting | dark | `IOSSpaces/platform-ios__state-reconnecting.dark.png` |
| platform=ios, state=reconnecting | light | `IOSSpaces/platform-ios__state-reconnecting.light.png` |
| platform=ios, state=offlineMenu | dark | `IOSSpaces/platform-ios__state-offlineMenu.dark.png` |
| platform=ios, state=offlineMenu | light | `IOSSpaces/platform-ios__state-offlineMenu.light.png` |
| platform=ios, state=remove | dark | `IOSSpaces/platform-ios__state-remove.dark.png` |
| platform=ios, state=remove | light | `IOSSpaces/platform-ios__state-remove.light.png` |
| platform=ios, state=removeFailed | dark | `IOSSpaces/platform-ios__state-removeFailed.dark.png` |
| platform=ios, state=removeFailed | light | `IOSSpaces/platform-ios__state-removeFailed.light.png` |
| platform=android, state=open | dark | `IOSSpaces/platform-android__state-open.dark.png` |
| platform=android, state=open | light | `IOSSpaces/platform-android__state-open.light.png` |
| platform=android, state=worktrees | dark | `IOSSpaces/platform-android__state-worktrees.dark.png` |
| platform=android, state=worktrees | light | `IOSSpaces/platform-android__state-worktrees.light.png` |
| platform=android, state=offlineMenu | dark | `IOSSpaces/platform-android__state-offlineMenu.dark.png` |
| platform=android, state=offlineMenu | light | `IOSSpaces/platform-android__state-offlineMenu.light.png` |
| platform=android, state=remove | dark | `IOSSpaces/platform-android__state-remove.dark.png` |
| platform=android, state=remove | light | `IOSSpaces/platform-android__state-remove.light.png` |
| platform=android, state=removeFailed | dark | `IOSSpaces/platform-android__state-removeFailed.dark.png` |
| platform=android, state=removeFailed | light | `IOSSpaces/platform-android__state-removeFailed.light.png` |

## Shared components

- **StateMark** (theme={{theme}}, platform={{platform}}, size=16, state=working)
- **MarkIcon** (theme={{theme}}, platform={{platform}}, who={{r.who}}, letter={{r.letter}}, quiet={{r.off}}, size=24)
- **StateMark** (theme={{theme}}, platform={{platform}}, size=16, state=working)
- **PhoneTabs** (theme={{theme}}, platform={{platform}}, tab=computers, badge={{badge}})

## Token

`--danger`, `--elevation-overlay`, `--fg`, `--fg-muted`, `--fg-on-primary`, `--fg-subtle`, `--fill-primary`, `--fill-scrim`, `--fill-strong`, `--line-glass`, `--line-glass-highlight`, `--line-hair`, `--status-attention`, `--surface-card`, `--surface-glass`, `--surface-grouped`, `--surface-modal`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- main aria-label=“Computers”
  - h1 “Computers”
  - if `{{note}}`
    - p role=“status” “{{note}}”
  - if `{{retry}}`
    - button type=“button” “Try again”
  - if `{{loading}}`
    - each `{{shapes}}` as `b`
      - each `{{b.rows}}` as `w`
  - each `{{computers}}` as `c`
    - section aria-label=“{{c.name}}”
      - h2
        - svg
        - “{{c.name}}”
        - “{{c.note}}”
        - if `{{c.off}}`
          - button aria-label=“More for {{c.name}}” type=“button”
            - svg
      - if `{{c.menu}}`
        - div role=“menu” aria-label=“{{c.name}}”
          - button role=“menuitem” type=“button” “Remove…”
      - if `{{c.foot}}`
        - p “{{c.foot}}”
      - if `{{c.lost}}`
        - div role=“status”
          - “Could not reconnect. This is what was here last. Sigo keeps trying.”
          - button type=“button” “Try again”
      - if `{{c.empty}}`
        - “Nothing runs here yet”
        - “Hand something off and it starts on this computer. You can also open a terminal yourself.”
        - button type=“button” “New terminal”
      - each `{{c.spaces}}` as `p`
        - if `{{p.fold}}`
          - button aria-label=“{{p.foldLabel}}” aria-expanded=“{{p.open}}” type=“button”
            - svg
        - if `{{p.bare}}`
          - svg
        - button aria-label=“{{p.label}}” type=“button”
          - “{{p.name}}”
          - if `{{p.behind}}` “{{p.behind}}”
          - if `{{p.needs}}`
            - span role=“img” aria-label=“Needs you”
          - if `{{p.runs}}`
            - component **StateMark**
        - each `{{p.rows}}` as `r`
          - button aria-label=“{{r.label}}” type=“button”
            - if `{{r.who}}`
              - component **MarkIcon**
            - if `{{r.icon}}`
              - svg
            - “{{r.name}}”
            - if `{{r.needs}}`
              - span role=“img” aria-label=“Needs you”
            - if `{{r.runs}}`
              - component **StateMark**
            - if `{{r.time}}` “{{r.time}}”
            - if `{{r.line}}` “{{r.line}}”
- header aria-label=“Computers bar”
  - “{{inline}}”
  - if `{{android}}`
    - button aria-label=“Search” type=“button”
      - svg
  - if `{{canAdd}}`
    - button aria-label=“Add computer” type=“button”
      - svg
- if `{{scrolled}}`
- component **PhoneTabs**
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

- “Computers”
- “Try again”
- “More for {{c.name}}”
- “Remove…”
- “Could not reconnect. This is what was here last. Sigo keeps trying.”
- “Nothing runs here yet”
- “Hand something off and it starts on this computer. You can also open a terminal yourself.”
- “New terminal”
- “Needs you”
- “Computers bar”
- “Search”
- “Add computer”
- “Remove vps-tokyo?”
- “It leaves your account. Everything on it stays, and signing in there adds it again.”
- “It was not removed. Check your network, then try again.”
- “Cancel”
- “Remove”

### Script (default data and state-switched copy)

- “Needs you”
- “Working”
- “Done”
- “M5 5h14a1 1 0 0 1 1 1v10H4V6a1 1 0 0 1 1-1zM2 19h20”
- “M4 8h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2zM17.500 12.500h.01”
- “M4 4h16a1 1 0 0 1 1 1v5a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1zM4 13h16a1 1 0 0 1 1 1v5a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1v-5a1 1 0 0 1 1-1zM7 7.500h.01M7 16.500h.01”
- “SIGO-13 wrap-up”
- “Mark the Android items as unverified and move on to done?”
- “Computer slowdown check”
- “Reading powermetrics needs sudo.”
- “Audit terminal shortcuts”
- “Two wrong shortcuts are fixed”
- “pnpm dev:web”
- “Local: http://localhost:5173”
- “Review MR 769”
- “Reading src/routes/orders.ts”
- “Metrics API”
- “Running cargo test --package api”
- “Translate every checkout error and check that no language wraps badly”
- “Update the English text at the same time?”
- “Move the pairing page to the new design system without changing the protocol”
- “Writing the second half of the tests”
- “Not in a Space”
- “pnpm test --watch”
- “MacBook Pro”
- “Mac mini”
- “Offline 12 min”
- “Reconnecting…”
- “Its agents keep running. What they do shows up here when it is back.”
- “Was running cargo test 12 minutes ago”
- “M7 5v14M7 5.500a2 2 0 1 0 0-.010M7 18.500a2 2 0 1 0 0-.010M17 8a2 2 0 1 0 0-.010M17 10c0 4-10 2-10 6”
- “M3 7a2 2 0 0 1 2-2h4l2 2.500h8a2 2 0 0 1 2 2V17a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z”
- “Fold”
- “Show agents in”
- “Computers”
- “No connection. This is from 2 minutes ago.”
- “Your computers have not answered yet. Sigo keeps trying.”
