<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · Notification settings (DeskNotificationSettings)

- Source: [DeskNotificationSettings.dc.html](../DeskNotificationSettings.dc.html)
- Source hash: `sha256:3d8d7226dcb7757e`
- Page title: Sigo notification settings
- Group: Desktop / Web
- Preview size: 1440 × 900
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `permission` | enum | granted / notAsked / denied | "granted" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| permission=granted / notAsked / denied | desktop | not-started | 0 |

State screenshots (run `pnpm design:render DeskNotificationSettings` into `docs/design/export/DeskNotificationSettings/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| permission=granted | dark | `DeskNotificationSettings/permission-granted.dark.png` |
| permission=granted | light | `DeskNotificationSettings/permission-granted.light.png` |
| permission=notAsked | dark | `DeskNotificationSettings/permission-notAsked.dark.png` |
| permission=notAsked | light | `DeskNotificationSettings/permission-notAsked.light.png` |
| permission=denied | dark | `DeskNotificationSettings/permission-denied.dark.png` |
| permission=denied | light | `DeskNotificationSettings/permission-denied.light.png` |

## Shared components

- **DeskShell** (theme={{theme}})
- **DeskSettingsNav** (theme={{theme}}, page=notifications)

## Token

`--accent`, `--danger`, `--elevation-modal`, `--elevation-rest`, `--fg`, `--fg-muted`, `--fg-on-accent`, `--fg-subtle`, `--fill-faint`, `--fill-scrim`, `--fill-switch-off`, `--fill-switch-on`, `--fill-switch-thumb`, `--font-sans`, `--line`, `--line-control`, `--line-hair`, `--radius-capsule`, `--radius-card`, `--radius-panel`, `--surface-canvas`, `--surface-pane`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- component **DeskShell**
- section role=“dialog” aria-label=“Settings” aria-modal=“false”
  - aside
    - div role=“group” aria-label=“Window controls”
      - button aria-label=“Close Settings” type=“button”
      - button aria-label=“Minimize” type=“button”
      - button aria-label=“Zoom” type=“button”
    - component **DeskSettingsNav**
  - header
    - h1 “Notifications”
  - main
    - if `{{blocked}}`
      - div role=“status”
        - “{{noticeTitle}}”
        - “{{noticeBody}}”
        - button type=“button” “{{noticeAction}}”
    - section
      - h2 “Agents”
      - p “Never for the terminal you are looking at, or one you muted in Inbox”
      - label “Needs you”
      - “An agent is waiting for your answer, or stopped on an error”
      - button role=“switch” aria-checked=“true” type=“button”
      - label “Done”
      - “An agent finished its turn”
      - button role=“switch” aria-checked=“true” type=“button”
    - section
      - h2 “Style”
      - label “Play a sound”
      - button role=“switch” aria-checked=“true” type=“button”
      - label “Count on the Dock icon”
      - “How many agents need you”
      - button role=“switch” aria-checked=“true” type=“button”

## Copy

### Template

- “Settings”
- “Window controls”
- “Close Settings”
- “Minimize”
- “Zoom”
- “Notifications”
- “Agents”
- “Never for the terminal you are looking at, or one you muted in Inbox”
- “Needs you”
- “An agent is waiting for your answer, or stopped on an error”
- “Done”
- “An agent finished its turn”
- “Style”
- “Play a sound”
- “Count on the Dock icon”
- “How many agents need you”

### Script (default data and state-switched copy)

- “Notifications are off”
- “macOS will ask you to allow them”
- “Turn on…”
- “Notifications are off in macOS”
- “Allow Sigo under Notifications in System Settings”
- “Open System Settings”
