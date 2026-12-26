<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# iOS · Space (IOSSpaceDetail)

- Source: [IOSSpaceDetail.dc.html](../IOSSpaceDetail.dc.html)
- Source hash: `sha256:8da1226f509c9bcb`
- Page title: Phone · Space
- Group: iOS
- Preview size: 390 × 844
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `platform` | enum | ios / android | "ios" |
| `state` | enum | open / split / outside / nothingRuns / offline / menu / long | "open" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| platform=android, state=open / menu / offline | android | partial | 2 |
| platform=ios, state=open / split / outside / nothingRuns / offline / menu / long | ios | partial | 2 |

State screenshots (run `pnpm design:render IOSSpaceDetail` into `docs/design/export/IOSSpaceDetail/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| platform=android, state=open | dark | `IOSSpaceDetail/platform-android__state-open.dark.png` |
| platform=android, state=open | light | `IOSSpaceDetail/platform-android__state-open.light.png` |
| platform=android, state=menu | dark | `IOSSpaceDetail/platform-android__state-menu.dark.png` |
| platform=android, state=menu | light | `IOSSpaceDetail/platform-android__state-menu.light.png` |
| platform=android, state=offline | dark | `IOSSpaceDetail/platform-android__state-offline.dark.png` |
| platform=android, state=offline | light | `IOSSpaceDetail/platform-android__state-offline.light.png` |
| platform=ios, state=open | dark | `IOSSpaceDetail/platform-ios__state-open.dark.png` |
| platform=ios, state=open | light | `IOSSpaceDetail/platform-ios__state-open.light.png` |
| platform=ios, state=split | dark | `IOSSpaceDetail/platform-ios__state-split.dark.png` |
| platform=ios, state=split | light | `IOSSpaceDetail/platform-ios__state-split.light.png` |
| platform=ios, state=outside | dark | `IOSSpaceDetail/platform-ios__state-outside.dark.png` |
| platform=ios, state=outside | light | `IOSSpaceDetail/platform-ios__state-outside.light.png` |
| platform=ios, state=nothingRuns | dark | `IOSSpaceDetail/platform-ios__state-nothingRuns.dark.png` |
| platform=ios, state=nothingRuns | light | `IOSSpaceDetail/platform-ios__state-nothingRuns.light.png` |
| platform=ios, state=offline | dark | `IOSSpaceDetail/platform-ios__state-offline.dark.png` |
| platform=ios, state=offline | light | `IOSSpaceDetail/platform-ios__state-offline.light.png` |
| platform=ios, state=menu | dark | `IOSSpaceDetail/platform-ios__state-menu.dark.png` |
| platform=ios, state=menu | light | `IOSSpaceDetail/platform-ios__state-menu.light.png` |
| platform=ios, state=long | dark | `IOSSpaceDetail/platform-ios__state-long.dark.png` |
| platform=ios, state=long | light | `IOSSpaceDetail/platform-ios__state-long.light.png` |

## Shared components

- **MarkIcon** (theme={{theme}}, platform={{platform}}, who={{r.who}}, letter={{r.letter}}, quiet={{r.off}}, size=24)
- **StateMark** (theme={{theme}}, platform={{platform}}, size=16, state=working)

## Token

`--accent`, `--accent-dim`, `--elevation-floating`, `--elevation-overlay`, `--fg`, `--fg-diff-added`, `--fg-diff-removed`, `--fg-muted`, `--fg-on-accent-dim`, `--fg-subtle`, `--line`, `--line-glass`, `--line-glass-highlight`, `--line-hair`, `--status-attention`, `--surface-card`, `--surface-glass`, `--surface-grouped`, `--surface-modal`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- main aria-label=“{{name}}”
  - if `{{note}}`
    - p role=“status” “{{note}}”
  - if `{{rows}}`
    - div role=“group” aria-label=“Agents and terminals”
      - each `{{rows}}` as `r`
        - button aria-label=“{{r.label}}” type=“button”
          - if `{{r.joined}}`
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
          - “{{r.line}}”
    - if `{{changes}}`
      - h2 “Changes”
      - button aria-label=“View changes, 5 files, 46 lines added, 12 removed” type=“button”
        - svg
        - “5 files, not committed yet”
        - “feat/sigo-13”
        - “+46”
        - “−12”
- if `{{empty}}`
  - h2 “Nothing runs here”
  - p “What you hand off here starts in acme-app.”
- header aria-label=“Space bar”
  - button aria-label=“Back to Spaces” type=“button”
    - if `{{ios}}`
      - svg
    - if `{{android}}`
      - svg
  - h1 “{{name}}”
  - “{{place}}”
  - if `{{outside}}`
  - if `{{more}}`
    - button aria-label=“More for {{name}}” aria-expanded=“{{menuOpen}}” type=“button”
      - svg
- if `{{menu}}`
  - div role=“menu” aria-label=“More for sigo”
    - each `{{menu}}` as `m`
      - button role=“menuitem” type=“button”
        - svg
        - “{{m.label}}”
- if `{{canStart}}`
  - button type=“button”
    - svg
    - “Hand something off in {{name}}”

## Copy

### Template

- “Agents and terminals”
- “Needs you”
- “Changes”
- “View changes, 5 files, 46 lines added, 12 removed”
- “5 files, not committed yet”
- “feat/sigo-13”
- “+46”
- “−12”
- “Nothing runs here”
- “What you hand off here starts in acme-app.”
- “Space bar”
- “Back to Spaces”
- “More for {{name}}”
- “More for sigo”
- “Hand something off in {{name}}”

### Script (default data and state-switched copy)

- “Needs you”
- “Working”
- “Done”
- “shares a tab”
- “SIGO-13 wrap-up”
- “Mark the Android items as unverified and move on to done?”
- “Computer slowdown check”
- “Reading powermetrics needs sudo.”
- “Audit terminal shortcuts”
- “Two wrong shortcuts are fixed · +38 −12”
- “pnpm dev:web”
- “Local: http://localhost:5173”
- “Translate every checkout error and check that no language wraps badly”
- “Update the English text at the same time?”
- “Move the pairing page to the new design system without changing the protocol”
- “Writing the second half of the tests”
- “Remove unused icons”
- “~/repos/sigo”
- “Metrics API”
- “Was running cargo test 12 minutes ago”
- “pnpm test --watch”
- “~/repos/acme-app”
- “Not in a Space”
- “MacBook Pro”
- “vps-tokyo is offline. Its agents keep running.”
- “M5 12h.01M12 12h.01M19 12h.01”
- “M12 5h.01M12 12h.01M12 19h.01”
- “New terminal”
- “m5 7 5 5-5 5M12.500 18H19”
- “Files”
- “M3 7a2 2 0 0 1 2-2h4l2 2.500h8a2 2 0 0 1 2 2V17a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z”
- “Rename…”
- “M12 20h9M16.500 3.500a2.120 2.120 0 0 1 3 3L7 19l-4 1 1-4z”
- “Close Space…”
- “M6 6l12 12M18 6 6 18”
