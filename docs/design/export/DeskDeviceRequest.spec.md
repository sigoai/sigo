<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · A device wants to connect (DeskDeviceRequest)

- Source: [DeskDeviceRequest.dc.html](../DeskDeviceRequest.dc.html)
- Source hash: `sha256:1e6b5092251d9e5a`
- Page title: Desktop · A device wants to connect
- Group: Desktop / Web
- Preview size: 1440 × 900
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `state` | enum | waiting / connecting / connected | "waiting" |
| `platform` | enum | desktop / web | "desktop" |
| `computer` | enum | mac / server | "mac" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| state=waiting / connecting / connected, platform=desktop | desktop | partial | 0 |
| state=waiting / connecting / connected, platform=web, computer=mac / server | web | not-started | 0 |

State screenshots (run `pnpm design:render DeskDeviceRequest` into `docs/design/export/DeskDeviceRequest/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| state=waiting, platform=desktop | dark | `DeskDeviceRequest/state-waiting__platform-desktop.dark.png` |
| state=waiting, platform=desktop | light | `DeskDeviceRequest/state-waiting__platform-desktop.light.png` |
| state=connecting, platform=desktop | dark | `DeskDeviceRequest/state-connecting__platform-desktop.dark.png` |
| state=connecting, platform=desktop | light | `DeskDeviceRequest/state-connecting__platform-desktop.light.png` |
| state=connected, platform=desktop | dark | `DeskDeviceRequest/state-connected__platform-desktop.dark.png` |
| state=connected, platform=desktop | light | `DeskDeviceRequest/state-connected__platform-desktop.light.png` |
| state=waiting, platform=web, computer=mac | dark | `DeskDeviceRequest/state-waiting__platform-web__computer-mac.dark.png` |
| state=waiting, platform=web, computer=mac | light | `DeskDeviceRequest/state-waiting__platform-web__computer-mac.light.png` |
| state=waiting, platform=web, computer=server | dark | `DeskDeviceRequest/state-waiting__platform-web__computer-server.dark.png` |
| state=waiting, platform=web, computer=server | light | `DeskDeviceRequest/state-waiting__platform-web__computer-server.light.png` |
| state=connecting, platform=web, computer=mac | dark | `DeskDeviceRequest/state-connecting__platform-web__computer-mac.dark.png` |
| state=connecting, platform=web, computer=mac | light | `DeskDeviceRequest/state-connecting__platform-web__computer-mac.light.png` |
| state=connecting, platform=web, computer=server | dark | `DeskDeviceRequest/state-connecting__platform-web__computer-server.dark.png` |
| state=connecting, platform=web, computer=server | light | `DeskDeviceRequest/state-connecting__platform-web__computer-server.light.png` |
| state=connected, platform=web, computer=mac | dark | `DeskDeviceRequest/state-connected__platform-web__computer-mac.dark.png` |
| state=connected, platform=web, computer=mac | light | `DeskDeviceRequest/state-connected__platform-web__computer-mac.light.png` |
| state=connected, platform=web, computer=server | dark | `DeskDeviceRequest/state-connected__platform-web__computer-server.dark.png` |
| state=connected, platform=web, computer=server | light | `DeskDeviceRequest/state-connected__platform-web__computer-server.light.png` |

## Shared components

- **DeskShell** (theme={{theme}}, platform={{platform}}, device-waiting={{waits}})

## Token

`--elevation-modal`, `--fg`, `--fg-muted`, `--fg-on-primary`, `--fg-subtle`, `--fill-primary`, `--fill-regular`, `--fill-scrim`, `--font-mono`, `--font-sans`, `--line`, `--line-control`, `--radius-capsule`, `--radius-panel`, `--status-done`, `--surface-float`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- component **DeskShell**
- section role=“dialog” aria-modal=“true”
  - if `{{open}}`
    - button aria-label=“Close” type=“button”
      - svg
  - svg
  - if `{{open}}`
  - if `{{connected}}`
    - svg
  - if `{{server}}`
    - svg
  - if `{{laptop}}`
    - svg
  - h2 “{{title}}”
  - p “{{text}}”
  - if `{{open}}`
    - span role=“img” aria-label=“Code K 7 Q M, 2 X F D” “K7QM-2XFD”
    - button type=“button” “Deny”
    - button type=“button”
      - if `{{busy}}`
        - svg
      - “{{approve}}”
  - if `{{connected}}`
    - button type=“button” “Done”
  - ol aria-label=“Steps”
    - each `{{steps}}` as `s`
      - li aria-current=“{{s.current}}”
        - “{{s.n}}”
        - if `{{s.done}}`
          - svg
        - “{{s.name}}”

## Copy

### Template

- “Close”
- “Code K 7 Q M, 2 X F D”
- “K7QM-2XFD”
- “Deny”
- “Done”
- “Steps”

### Script (default data and state-switched copy)

- “MacBook Pro”
- “Connecting…”
- “Approve”
- “iPhone is connected”
- “iPhone wants to connect”
- “What needs you now reaches you there too.”
- “Approve only if its screen shows this code.”
- “Signed in”
- “Approve here”
- “Connected”
- “Approved”
