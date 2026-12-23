<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# iOS · Lock screen notifications and live activity (IOSLockScreen)

- Source: [IOSLockScreen.dc.html](../IOSLockScreen.dc.html)
- Source hash: `sha256:4cf2610331013b2c`
- Page title: Sigo iOS lock screen notifications
- Group: iOS
- Preview size: 390 × 844
- Theme: fixed appearance (the board has no theme attribute)

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `platform` | enum | ios / android | "ios" |
| `state` | enum | needsYou / question / bots / working | "needsYou" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| platform=ios, state=needsYou / question / working | ios | partial | 1 |
| platform=ios, state=bots | ios | partial | 1 |
| platform=android, state=needsYou / question / bots / working | android | not-started | 0 |

State screenshots (run `pnpm design:render IOSLockScreen` into `docs/design/export/IOSLockScreen/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| platform=ios, state=needsYou | fixed | `IOSLockScreen/platform-ios__state-needsYou.fixed.png` |
| platform=ios, state=question | fixed | `IOSLockScreen/platform-ios__state-question.fixed.png` |
| platform=ios, state=working | fixed | `IOSLockScreen/platform-ios__state-working.fixed.png` |
| platform=ios, state=bots | fixed | `IOSLockScreen/platform-ios__state-bots.fixed.png` |
| platform=android, state=needsYou | fixed | `IOSLockScreen/platform-android__state-needsYou.fixed.png` |
| platform=android, state=question | fixed | `IOSLockScreen/platform-android__state-question.fixed.png` |
| platform=android, state=bots | fixed | `IOSLockScreen/platform-android__state-bots.fixed.png` |
| platform=android, state=working | fixed | `IOSLockScreen/platform-android__state-working.fixed.png` |

## Shared components

- **MarkIcon** (theme=dark, platform={{platform}}, who={{n.who}}, size=32)

## Token

`--accent`, `--fg`, `--fg-bot-2`, `--fg-muted`, `--fg-subtle`, `--fill-key-active`, `--line`, `--line-glass-highlight`, `--surface-canvas`, `--surface-glass`, `--surface-ground`, `--surface-modal`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- “Wednesday, December 23”
- “9:41”
- section aria-label=“Sigo, live”
  - svg
  - “{{live.title}}”
  - “{{live.text}}”
  - if `{{live.busy}}`
    - svg
- each `{{news}}` as `n`
  - section aria-label=“{{n.name}}”
    - component **MarkIcon**
    - “{{n.name}}”
    - “{{n.time}}”
    - “{{n.text}}”
    - if `{{n.about}}` “{{n.about}}”
    - if `{{n.options}}`
      - div role=“group” aria-label=“Options”
        - each `{{n.options}}` as `o`
          - button type=“button” “{{o}}”

## Copy

### Template

- “Wednesday, December 23”
- “9:41”
- “Sigo, live”
- “Options”

### Script (default data and state-switched copy)

- “Computer slowdown check”
- “Reading powermetrics needs sudo.”
- “Iris”
- “Add an index to the orders table?”
- “Production writes need your approval.”
- “SIGO-13 wrap-up”
- “Mark the Android items as unverified and move on to done?”
- “All four sub-tickets are merged and check passes. Android was only tested up to the pairing page.”
- “Mark as unverified”
- “Wait for Android”
- “Other reply…”
- “Sentry on-call”
- “Could not reach the staging database.”
- “It stopped and waits for you.”
- “The Safari pay click is fixed”
- “Audit terminal shortcuts”
- “Two wrong shortcuts are fixed”
- “Review MR 769 is reading src/routes/orders.ts”
- “Iris has waited 18 minutes”
- “SIGO-13 wrap-up has waited 12 minutes”
- “M”
