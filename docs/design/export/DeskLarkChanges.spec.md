<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · Change a Workspace Lark app (DeskLarkChanges)

- Source: [DeskLarkChanges.dc.html](../DeskLarkChanges.dc.html)
- Source hash: `sha256:0e127d3e494969fd`
- Page title: Desktop · Change a Workspace Lark app
- Group: Desktop / Web
- Preview size: 1440 × 900
- Theme: light / dark

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | light / dark | "light" |
| `platform` | enum | desktop / web | "desktop" |
| `state` | enum | turnOff / turnedOff / replace / testing / wrongCompany / replaceFailed / confirm / replaced / remove / noneAtRisk / scheduled / removed / failed | "turnOff" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| platform=desktop, state=turnOff / turnedOff | desktop | not-started | 0 |
| platform=desktop, state=replace / testing / wrongCompany / replaceFailed / confirm / replaced | desktop | not-started | 0 |
| platform=desktop, state=remove / noneAtRisk / scheduled / removed / failed | desktop | not-started | 0 |
| platform=web, state=turnOff / turnedOff | web | not-started | 0 |
| platform=web, state=replace / testing / wrongCompany / replaceFailed / confirm / replaced | web | not-started | 0 |
| platform=web, state=remove / noneAtRisk / scheduled / removed / failed | web | not-started | 0 |

State screenshots (run `pnpm design:render DeskLarkChanges` into `docs/design/export/DeskLarkChanges/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| platform=desktop, state=turnOff | light | `DeskLarkChanges/platform-desktop__state-turnOff.light.png` |
| platform=desktop, state=turnOff | dark | `DeskLarkChanges/platform-desktop__state-turnOff.dark.png` |
| platform=desktop, state=turnedOff | light | `DeskLarkChanges/platform-desktop__state-turnedOff.light.png` |
| platform=desktop, state=turnedOff | dark | `DeskLarkChanges/platform-desktop__state-turnedOff.dark.png` |
| platform=desktop, state=replace | light | `DeskLarkChanges/platform-desktop__state-replace.light.png` |
| platform=desktop, state=replace | dark | `DeskLarkChanges/platform-desktop__state-replace.dark.png` |
| platform=desktop, state=testing | light | `DeskLarkChanges/platform-desktop__state-testing.light.png` |
| platform=desktop, state=testing | dark | `DeskLarkChanges/platform-desktop__state-testing.dark.png` |
| platform=desktop, state=wrongCompany | light | `DeskLarkChanges/platform-desktop__state-wrongCompany.light.png` |
| platform=desktop, state=wrongCompany | dark | `DeskLarkChanges/platform-desktop__state-wrongCompany.dark.png` |
| platform=desktop, state=replaceFailed | light | `DeskLarkChanges/platform-desktop__state-replaceFailed.light.png` |
| platform=desktop, state=replaceFailed | dark | `DeskLarkChanges/platform-desktop__state-replaceFailed.dark.png` |
| platform=desktop, state=confirm | light | `DeskLarkChanges/platform-desktop__state-confirm.light.png` |
| platform=desktop, state=confirm | dark | `DeskLarkChanges/platform-desktop__state-confirm.dark.png` |
| platform=desktop, state=replaced | light | `DeskLarkChanges/platform-desktop__state-replaced.light.png` |
| platform=desktop, state=replaced | dark | `DeskLarkChanges/platform-desktop__state-replaced.dark.png` |
| platform=desktop, state=remove | light | `DeskLarkChanges/platform-desktop__state-remove.light.png` |
| platform=desktop, state=remove | dark | `DeskLarkChanges/platform-desktop__state-remove.dark.png` |
| platform=desktop, state=noneAtRisk | light | `DeskLarkChanges/platform-desktop__state-noneAtRisk.light.png` |
| platform=desktop, state=noneAtRisk | dark | `DeskLarkChanges/platform-desktop__state-noneAtRisk.dark.png` |
| platform=desktop, state=scheduled | light | `DeskLarkChanges/platform-desktop__state-scheduled.light.png` |
| platform=desktop, state=scheduled | dark | `DeskLarkChanges/platform-desktop__state-scheduled.dark.png` |
| platform=desktop, state=removed | light | `DeskLarkChanges/platform-desktop__state-removed.light.png` |
| platform=desktop, state=removed | dark | `DeskLarkChanges/platform-desktop__state-removed.dark.png` |
| platform=desktop, state=failed | light | `DeskLarkChanges/platform-desktop__state-failed.light.png` |
| platform=desktop, state=failed | dark | `DeskLarkChanges/platform-desktop__state-failed.dark.png` |
| platform=web, state=turnOff | light | `DeskLarkChanges/platform-web__state-turnOff.light.png` |
| platform=web, state=turnOff | dark | `DeskLarkChanges/platform-web__state-turnOff.dark.png` |
| platform=web, state=turnedOff | light | `DeskLarkChanges/platform-web__state-turnedOff.light.png` |
| platform=web, state=turnedOff | dark | `DeskLarkChanges/platform-web__state-turnedOff.dark.png` |
| platform=web, state=replace | light | `DeskLarkChanges/platform-web__state-replace.light.png` |
| platform=web, state=replace | dark | `DeskLarkChanges/platform-web__state-replace.dark.png` |
| platform=web, state=testing | light | `DeskLarkChanges/platform-web__state-testing.light.png` |
| platform=web, state=testing | dark | `DeskLarkChanges/platform-web__state-testing.dark.png` |
| platform=web, state=wrongCompany | light | `DeskLarkChanges/platform-web__state-wrongCompany.light.png` |
| platform=web, state=wrongCompany | dark | `DeskLarkChanges/platform-web__state-wrongCompany.dark.png` |
| platform=web, state=replaceFailed | light | `DeskLarkChanges/platform-web__state-replaceFailed.light.png` |
| platform=web, state=replaceFailed | dark | `DeskLarkChanges/platform-web__state-replaceFailed.dark.png` |
| platform=web, state=confirm | light | `DeskLarkChanges/platform-web__state-confirm.light.png` |
| platform=web, state=confirm | dark | `DeskLarkChanges/platform-web__state-confirm.dark.png` |
| platform=web, state=replaced | light | `DeskLarkChanges/platform-web__state-replaced.light.png` |
| platform=web, state=replaced | dark | `DeskLarkChanges/platform-web__state-replaced.dark.png` |
| platform=web, state=remove | light | `DeskLarkChanges/platform-web__state-remove.light.png` |
| platform=web, state=remove | dark | `DeskLarkChanges/platform-web__state-remove.dark.png` |
| platform=web, state=noneAtRisk | light | `DeskLarkChanges/platform-web__state-noneAtRisk.light.png` |
| platform=web, state=noneAtRisk | dark | `DeskLarkChanges/platform-web__state-noneAtRisk.dark.png` |
| platform=web, state=scheduled | light | `DeskLarkChanges/platform-web__state-scheduled.light.png` |
| platform=web, state=scheduled | dark | `DeskLarkChanges/platform-web__state-scheduled.dark.png` |
| platform=web, state=removed | light | `DeskLarkChanges/platform-web__state-removed.light.png` |
| platform=web, state=removed | dark | `DeskLarkChanges/platform-web__state-removed.dark.png` |
| platform=web, state=failed | light | `DeskLarkChanges/platform-web__state-failed.light.png` |
| platform=web, state=failed | dark | `DeskLarkChanges/platform-web__state-failed.dark.png` |

## Shared components

- **DeskLarkVerification** (theme={{theme}}, platform={{platform}}, state={{behind}})

## Token

`--danger`, `--elevation-modal`, `--elevation-overlay`, `--fg`, `--fg-muted`, `--fg-on-danger`, `--fg-on-popover`, `--fg-on-primary`, `--fill-faint`, `--fill-primary`, `--fill-scrim`, `--font-sans`, `--line`, `--line-focus`, `--line-well`, `--radius-capsule`, `--radius-card`, `--radius-panel`, `--radius-row`, `--surface-float`, `--surface-popover`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- component **DeskLarkVerification**
- if `{{dialog}}`
  - section role=“dialog” aria-modal=“true”
    - h2 “{{title}}”
    - p “{{body}}”
    - if `{{fact}}`
      - p “{{fact}}”
    - if `{{fields}}`
      - label
        - “App ID”
        - input
      - label
        - “App Secret”
        - input type=“password”
    - if `{{error}}`
      - p role=“alert” “{{error}}”
    - button type=“button” “Cancel”
    - button type=“button”
      - “{{action}}”
      - kbd “⌘⏎”
- if `{{result}}`
  - aside role=“status”
    - “{{title}}”
    - p “{{body}}”
    - if `{{action}}`
      - button type=“button” “{{action}}”

## Copy

### Template

- “App ID”
- “App Secret”
- “Cancel”
- “⌘⏎”

### Script (default data and state-switched copy)

- “Replace Lark app”
- “The current app keeps working until you sign in with the new one and confirm Acme.”
- “Continue with Lark”
- “Remove Lark app from Payments?”
- “In 7 days, Lark sign-in and verification end. Members can keep using Payments.”
- “Remove Lark app”
- “Turn off verification?”
- “Members can use Payments without verifying. Paused Members regain access now. Lark sign-in stays available.”
- “Turn off verification”
- “Verification is off”
- “Members can use Payments and still sign in with Lark.”
- “Check the new app in Lark”
- “Finish signing in in your browser. The current app still works.”
- “Open Lark again”
- “This app belongs to another company. Use an Acme app and try again.”
- “Lark could not confirm the app. Check its App ID and App Secret, then try again.”
- “Replace the Acme app?”
- “Lark confirmed Acme. The new app will handle sign-in now.”
- “Members have 7 days to verify again, until Dec 30, 9:41 AM.”
- “The new Lark app is active”
- “View Members”
- “Lark sign-in ends on Dec 30, 9:41 AM”
- “Sigo notified the 2 people who need another way to sign in.”
- “Lark app removed”
- “Lark sign-in and verification have ended for Payments.”
- “The app is still connected. Try removing it again.”
