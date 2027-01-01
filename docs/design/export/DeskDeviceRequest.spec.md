<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · A device wants to connect (DeskDeviceRequest)

- Source: [DeskDeviceRequest.dc.html](../DeskDeviceRequest.dc.html)
- Source hash: `sha256:bc8b509d44c693de`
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

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| state=waiting / connecting / connected | desktop | partial | 0 |

State screenshots (run `pnpm design:render DeskDeviceRequest` into `docs/design/export/DeskDeviceRequest/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| state=waiting | dark | `DeskDeviceRequest/state-waiting.dark.png` |
| state=waiting | light | `DeskDeviceRequest/state-waiting.light.png` |
| state=connecting | dark | `DeskDeviceRequest/state-connecting.dark.png` |
| state=connecting | light | `DeskDeviceRequest/state-connecting.light.png` |
| state=connected | dark | `DeskDeviceRequest/state-connected.dark.png` |
| state=connected | light | `DeskDeviceRequest/state-connected.light.png` |

## Shared components

- **DeskShell** (theme={{theme}}, device-waiting={{waits}})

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
