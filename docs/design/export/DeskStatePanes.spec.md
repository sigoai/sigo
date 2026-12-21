<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · Pane error states (DeskStatePanes)

- Source: [DeskStatePanes.dc.html](../DeskStatePanes.dc.html)
- Source hash: `sha256:777c2faa0a7d603d`
- Page title: Sigo · Pane error states
- Group: Desktop / Web
- Preview size: 1440 × 900
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `platform` | enum | web / desktop | "web" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| platform=desktop | desktop | partial | 1 |
| — | ios | partial | 0 |
| platform=web | web | not-started | 1 |

State screenshots (run `pnpm design:render DeskStatePanes` into `docs/design/export/DeskStatePanes/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| platform=desktop | dark | `DeskStatePanes/platform-desktop.dark.png` |
| platform=desktop | light | `DeskStatePanes/platform-desktop.light.png` |
| default | dark | `DeskStatePanes/default.dark.png` |
| default | light | `DeskStatePanes/default.light.png` |
| platform=web | dark | `DeskStatePanes/platform-web.dark.png` |
| platform=web | light | `DeskStatePanes/platform-web.light.png` |

## Shared components

- **DeskShell** (theme={{theme}}, platform={{platform}}, focus=claude, panes={{panes}}, offline-machine={{offlineMachine}}, offline-for=unreachable for 3 min)

## Token

Does not reference tokens.

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- component **DeskShell**

## Copy

### Template

The template has no copy.

### Script (default data and state-switched copy)

- “About to tick SIGO-13 in the issue tracker”
- “acceptance. Android verified only up to the pairing page, observing”
- “/ take control / input not tested on a real device.”
- “record them as ‘unverified items’ and move on”
- “done?”
- “❯ 2 Wait for me to finish testing on Android”
- “Running 24 tests using 4 workers”
- “pairing › invite once only”
- “observe › keeps PTY size”
- “takeover › generation race”
- “· 23 passed (41s)”
- “go test ./metrics/...”
- “ok metrics/collector 0.42s”
- “ok metrics/export 1.08s”
- “Adding pagination params to /v1/metrics…”
- “SIGO-13 wrap-up”
- “claude · sigo-13 · feat/sigo-13”
- “Waiting for reply · 4 min”
- “iPhone just typed”
- “iPhone 17 Pro just typed in this terminal”
- “The view now lays out at the other device’s size; type here to switch back to this computer’s size.”
- “pnpm test:e2e”
- “Process exited · code 1 · 2 min ago”
- “Metrics API”
- “claude · service-api · vps-tokyo”
- “vps-tokyo unreachable for 3 min · this is the view from before it went offline; the agent keeps running”
