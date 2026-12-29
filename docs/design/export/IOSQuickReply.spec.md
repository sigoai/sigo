<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# iOS · Quick reply (IOSQuickReply)

- Source: [IOSQuickReply.dc.html](../IOSQuickReply.dc.html)
- Source hash: `sha256:d6ec4f7a874c67f3`
- Page title: Sigo iOS Quick reply
- Group: iOS
- Preview size: 390 × 844
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `platform` | enum | ios / android | "ios" |
| `state` | enum | question / longOptions / terminalOnly / running | "question" |
| `lend` | data | — | — |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| platform=ios, state=question / terminalOnly | ios | partial | 0 |
| platform=ios, state=longOptions / running | ios | not-started | 0 |
| platform=android, state=question | android | not-started | 0 |
| platform=android, state=terminalOnly | android | not-started | 0 |
| platform=android, state=longOptions / running | android | not-started | 0 |

State screenshots (run `pnpm design:render IOSQuickReply` into `docs/design/export/IOSQuickReply/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| platform=ios, state=question | dark | `IOSQuickReply/platform-ios__state-question.dark.png` |
| platform=ios, state=question | light | `IOSQuickReply/platform-ios__state-question.light.png` |
| platform=ios, state=terminalOnly | dark | `IOSQuickReply/platform-ios__state-terminalOnly.dark.png` |
| platform=ios, state=terminalOnly | light | `IOSQuickReply/platform-ios__state-terminalOnly.light.png` |
| platform=ios, state=longOptions | dark | `IOSQuickReply/platform-ios__state-longOptions.dark.png` |
| platform=ios, state=longOptions | light | `IOSQuickReply/platform-ios__state-longOptions.light.png` |
| platform=ios, state=running | dark | `IOSQuickReply/platform-ios__state-running.dark.png` |
| platform=ios, state=running | light | `IOSQuickReply/platform-ios__state-running.light.png` |
| platform=android, state=question | dark | `IOSQuickReply/platform-android__state-question.dark.png` |
| platform=android, state=question | light | `IOSQuickReply/platform-android__state-question.light.png` |
| platform=android, state=terminalOnly | dark | `IOSQuickReply/platform-android__state-terminalOnly.dark.png` |
| platform=android, state=terminalOnly | light | `IOSQuickReply/platform-android__state-terminalOnly.light.png` |
| platform=android, state=longOptions | dark | `IOSQuickReply/platform-android__state-longOptions.dark.png` |
| platform=android, state=longOptions | light | `IOSQuickReply/platform-android__state-longOptions.light.png` |
| platform=android, state=running | dark | `IOSQuickReply/platform-android__state-running.dark.png` |
| platform=android, state=running | light | `IOSQuickReply/platform-android__state-running.light.png` |

## Shared components

- **PhoneTerminals** (h=844, theme={{theme}}, platform={{platform}}, state=open)
- **MarkIcon** (theme={{theme}}, platform={{platform}}, who={{who}}, size=24)
- **StateMark** (theme={{theme}}, platform={{platform}}, size=16, state=working)

## Token

`--elevation-overlay`, `--elevation-rest`, `--fg`, `--fg-muted`, `--fg-terminal`, `--fg-terminal-dim`, `--fill-scrim`, `--line-hair`, `--surface-canvas`, `--surface-modal`, `--surface-terminal`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- component **PhoneTerminals**
- a aria-label=“Open {{name}}” → IOSTerminal
  - component **MarkIcon**
  - “{{name}}”
  - “{{place}}”
  - if `{{time}}` “{{time}}”
  - if `{{runs}}`
    - component **StateMark**
  - pre aria-label=“End of the terminal”
    - each `{{end}}` as `l` “{{l.text}}”
- div role=“menu” aria-label=“Actions”
  - if `{{options}}`
    - div role=“group” aria-label=“Options”
      - each `{{options}}` as `o`
        - button role=“menuitem” type=“button” “{{o}}”
    - div role=“separator”
  - each `{{actions}}` as `m`
    - button role=“menuitem” type=“button”
      - svg
      - “{{m.label}}”

## Copy

### Template

- “Open {{name}}”
- “End of the terminal”
- “Actions”
- “Options”

### Script (default data and state-switched copy)

- “SIGO-13 wrap-up”
- “Mark as unverified”
- “Wait for Android”
- “All four sub-tickets are merged and check passes. Android was only tested up to the pairing page.”
- “? Mark the Android items as unverified and move on to done?”
- “❯ 1 Mark as unverified”
- “Audit terminal shortcuts”
- “Change the app to match the keymap, as the docs say”
- “Change the keymap to match the app, because people already use it”
- “? Two shortcuts differ from the keymap. Which one is right?”
- “Computer slowdown check”
- “The next command measures power per process. macOS asks for your password before it runs.”
- “● sudo powermetrics -n 1”
- “Password: ▮”
- “Review MR 769”
- “> Review MR 769 and write what must change.”
- “The new order list asks the server once per row. I look for the place that should ask once for all.”
- “● Read src/routes/orders.ts”
- “● Read src/api/orders.ts”
- “M21 11.500a8.500 8.500 0 0 1-12.400 7.600L3 21l1.900-5.600A8.500 8.500 0 1 1 21 11.500z”
- “M7 7h10v10H7z”
- “M12 17v5M9 10.760a2 2 0 0 1-1.110 1.790l-1.780.900A2 2 0 0 0 5 15.240V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.760a2 2 0 0 0-1.110-1.790l-1.780-.900A2 2 0 0 1 15 10.760V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z”
- “M12 3a9 9 0 1 0 0 18 9 9 0 1 0 0-18zM12 7v5l3 2”
- “M8.700 3A6 6 0 0 1 18 8a21.300 21.300 0 0 0 .600 5M17 17H3s3-2 3-9a4.670 4.670 0 0 1 .300-1.700M10.300 21a1.940 1.940 0 0 0 3.400 0M2 2l20 20”
- “M4 12h12M11 7l5 5-5 5M20 5v14”
- “Pin”
- “Remind in 1 hour”
- “Mute”
- “Open chat”
- “Stop”
