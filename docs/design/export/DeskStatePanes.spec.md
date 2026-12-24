<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · Pane error states (DeskStatePanes)

- Source: [DeskStatePanes.dc.html](../DeskStatePanes.dc.html)
- Source hash: `sha256:fe62717c16a609be`
- Page title: Sigo · Pane error states
- Group: Desktop / Web
- Preview size: 1440 × 900
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `state` | enum | typedElsewhere / observing / ended / offline / restarted / restartedNew | "typedElsewhere" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| state=typedElsewhere / observing / ended / offline | desktop | partial | 1 |
| state=restarted / restartedNew | desktop | not-started | 0 |
| state=typedElsewhere | ios | partial | 0 |
| state=typedElsewhere | web | partial | 2 |

State screenshots (run `pnpm design:render DeskStatePanes` into `docs/design/export/DeskStatePanes/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| state=typedElsewhere | dark | `DeskStatePanes/state-typedElsewhere.dark.png` |
| state=typedElsewhere | light | `DeskStatePanes/state-typedElsewhere.light.png` |
| state=observing | dark | `DeskStatePanes/state-observing.dark.png` |
| state=observing | light | `DeskStatePanes/state-observing.light.png` |
| state=ended | dark | `DeskStatePanes/state-ended.dark.png` |
| state=ended | light | `DeskStatePanes/state-ended.light.png` |
| state=offline | dark | `DeskStatePanes/state-offline.dark.png` |
| state=offline | light | `DeskStatePanes/state-offline.light.png` |
| state=restarted | dark | `DeskStatePanes/state-restarted.dark.png` |
| state=restarted | light | `DeskStatePanes/state-restarted.light.png` |
| state=restartedNew | dark | `DeskStatePanes/state-restartedNew.dark.png` |
| state=restartedNew | light | `DeskStatePanes/state-restartedNew.light.png` |

## Shared components

- **DeskShell** (theme={{theme}}, focus={{focus}}, current={{current}}, panes={{panes}}, pane-props={{paneProps}}, viewer={{viewer}}, offline-machine={{offlineMachine}}, offline-for=offline for 12 minutes, inbox={{inbox}})

## Token

Does not reference tokens.

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- component **DeskShell**

## Copy

### Template

The template has no copy.

### Script (default data and state-switched copy)

- “All four sub-tickets are merged and check”
- “passes. Android was only tested up to the”
- “pairing page.”
- “Mark the Android items as unverified and”
- “move on to done?”
- “❯ 2 Wait for Android”
- “git:(feat/sigo-13) pnpm test:e2e”
- “Running 24 tests using 4 workers”
- “pairing › an invitation works once”
- “observing › the size stays”
- “typing › the last one to type wins”
- “· 23 passed (41s)”
- “Metrics API”
- “agy · service-api · vps-tokyo”
- “service-api · vps-tokyo”
- “cargo test --package metrics”
- “Adding pages to /v1/metrics…”
- “vps-tokyo is offline”
- “This is how it looked 12 minutes ago. Its agents keep running.”
- “iPhone is typing here”
- “Your y was not sent. The terminal has the width of the phone until you continue here.”
- “Continue here”
- “Stopped when the computer restarted”
- “The conversation is saved. Claude Code can go on from there.”
- “Continue”
- “New terminal”
- “There is no saved conversation. A new terminal opens in the same folder.”
- “Observing on iPhone”
- “pnpm test:e2e”
- “Ended with an error”
