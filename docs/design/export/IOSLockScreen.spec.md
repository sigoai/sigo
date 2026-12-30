<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# iOS · Lock screen notifications and live activity (IOSLockScreen)

- Source: [IOSLockScreen.dc.html](../IOSLockScreen.dc.html)
- Source hash: `sha256:00a89d4692f8830d`
- Page title: Sigo iOS lock screen notifications
- Group: iOS
- Preview size: 390 × 844
- Theme: fixed appearance (the board has no theme attribute)

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `platform` | enum | ios / android | "ios" |
| `state` | enum | needsYou / done / bots / working / mention / assignment / assignments / handled / private | "needsYou" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| state=mention / assignment / assignments / handled / private, platform=ios | ios | partial | 0 |
| state=mention / assignment / assignments / handled / private, platform=android | android | partial | 0 |
| platform=ios, state=needsYou / working | ios | partial | 1 |
| platform=ios, state=done | ios | not-started | 0 |
| platform=ios, state=bots | ios | partial | 1 |
| platform=android, state=needsYou / done / bots / working | android | not-started | 0 |

State screenshots (run `pnpm design:render IOSLockScreen` into `docs/design/export/IOSLockScreen/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| platform=ios, state=mention | fixed | `IOSLockScreen/platform-ios__state-mention.fixed.png` |
| platform=ios, state=assignment | fixed | `IOSLockScreen/platform-ios__state-assignment.fixed.png` |
| platform=ios, state=assignments | fixed | `IOSLockScreen/platform-ios__state-assignments.fixed.png` |
| platform=ios, state=handled | fixed | `IOSLockScreen/platform-ios__state-handled.fixed.png` |
| platform=ios, state=private | fixed | `IOSLockScreen/platform-ios__state-private.fixed.png` |
| platform=android, state=mention | fixed | `IOSLockScreen/platform-android__state-mention.fixed.png` |
| platform=android, state=assignment | fixed | `IOSLockScreen/platform-android__state-assignment.fixed.png` |
| platform=android, state=assignments | fixed | `IOSLockScreen/platform-android__state-assignments.fixed.png` |
| platform=android, state=handled | fixed | `IOSLockScreen/platform-android__state-handled.fixed.png` |
| platform=android, state=private | fixed | `IOSLockScreen/platform-android__state-private.fixed.png` |
| platform=ios, state=needsYou | fixed | `IOSLockScreen/platform-ios__state-needsYou.fixed.png` |
| platform=ios, state=working | fixed | `IOSLockScreen/platform-ios__state-working.fixed.png` |
| platform=ios, state=done | fixed | `IOSLockScreen/platform-ios__state-done.fixed.png` |
| platform=ios, state=bots | fixed | `IOSLockScreen/platform-ios__state-bots.fixed.png` |
| platform=android, state=needsYou | fixed | `IOSLockScreen/platform-android__state-needsYou.fixed.png` |
| platform=android, state=done | fixed | `IOSLockScreen/platform-android__state-done.fixed.png` |
| platform=android, state=bots | fixed | `IOSLockScreen/platform-android__state-bots.fixed.png` |
| platform=android, state=working | fixed | `IOSLockScreen/platform-android__state-working.fixed.png` |

## Shared components

- **MarkIcon** (theme=dark, platform={{platform}}, who={{n.who}}, size=32)

## Token

`--accent`, `--fg`, `--fg-bot-2`, `--fg-muted`, `--fg-subtle`, `--line`, `--line-glass-highlight`, `--surface-canvas`, `--surface-glass`, `--surface-ground`, `--surface-modal`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- “Wednesday, December 23”
- “9:41”
- if `{{showLive}}`
  - section aria-label=“Sigo, live”
    - svg
    - “{{live.title}}”
    - “{{live.text}}”
    - if `{{live.busy}}`
      - svg
- each `{{news}}` as `n`
  - section aria-label=“{{n.name}}”
    - if `{{n.who}}`
      - component **MarkIcon**
    - if `{{n.several}}`
      - svg
    - “{{n.name}}”
    - “{{n.time}}”
    - “{{n.text}}”
    - if `{{n.about}}` “{{n.about}}”

## Copy

### Template

- “Wednesday, December 23”
- “9:41”
- “Sigo, live”

### Script (default data and state-switched copy)

- “Sigo”
- “Notification”
- “Content hidden”
- “Mei in PAY-41”
- “Handled elsewhere”
- “Mei gave you PAY-46”
- “Apple Pay on web checkout”
- “Leen gave you 12 Tasks”
- “Open Needs you in PAY.”
- “@Leen can you check this in Safari 17.2?”
- “Computer slowdown check”
- “Reading powermetrics needs sudo.”
- “Iris”
- “Add an index to the orders table?”
- “Production writes need your approval.”
- “SIGO-13 wrap-up”
- “Mark the Android items as unverified and move on to done?”
- “Audit terminal shortcuts and Translate checkout errors”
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
