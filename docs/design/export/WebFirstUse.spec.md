<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Web · First use (WebFirstUse)

- Source: [WebFirstUse.dc.html](../WebFirstUse.dc.html)
- Source hash: `sha256:514249be5ccb008b`
- Page title: Web · First use
- Group: Desktop / Web
- Preview size: 1440 × 900
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `state` | enum | noComputer / choose / waiting / declined / expired | "noComputer" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| state=noComputer / choose / waiting / declined / expired | web | not-started | 0 |

State screenshots (run `pnpm design:render WebFirstUse` into `docs/design/export/WebFirstUse/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| state=noComputer | dark | `WebFirstUse/state-noComputer.dark.png` |
| state=noComputer | light | `WebFirstUse/state-noComputer.light.png` |
| state=choose | dark | `WebFirstUse/state-choose.dark.png` |
| state=choose | light | `WebFirstUse/state-choose.light.png` |
| state=waiting | dark | `WebFirstUse/state-waiting.dark.png` |
| state=waiting | light | `WebFirstUse/state-waiting.light.png` |
| state=declined | dark | `WebFirstUse/state-declined.dark.png` |
| state=declined | light | `WebFirstUse/state-declined.light.png` |
| state=expired | dark | `WebFirstUse/state-expired.dark.png` |
| state=expired | light | `WebFirstUse/state-expired.light.png` |

## Shared components

- **DeskShell** (theme={{theme}}, platform=web, reach={{reach}}, bots=empty, inbox={{inbox}}, panes={{panes}}, work-empty={{workEmpty}})
- **EmptyArt** (theme={{theme}}, shape=computer)

## Token

`--fg`, `--fg-muted`, `--fg-on-primary`, `--fg-subtle`, `--fill-hover`, `--fill-primary`, `--font-mono`, `--font-sans`, `--line`, `--radius-capsule`, `--radius-row`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- component **DeskShell**
- main
  - section
    - component **EmptyArt**
    - h1 “{{title}}”
    - p “{{text}}”
    - if `{{none}}`
      - button type=“button” “Get Sigo for Mac”
      - p
        - “On a server with Sigo, run”
        - code “sigo computer link --device-code”
    - if `{{choose}}`
      - ul aria-label=“Computers”
        - each `{{computers}}` as `c`
          - li
            - button type=“button”
              - svg
              - “{{c.name}}”
              - “{{c.state}}”
              - if `{{c.on}}`
                - svg
    - if `{{waiting}}`
      - span role=“img” aria-label=“Code K 7 Q M, 2 X F D” “K7QM-2XFD”
      - button type=“button” “Choose another computer”
      - p
        - “No screen there? Run”
        - code “sigo device list”
        - “, then”
        - code “sigo device approve”
        - “.”
    - if `{{again}}`
      - button type=“button” “Ask again”
      - button type=“button” “Choose another computer”

## Copy

### Template

- “Get Sigo for Mac”
- “On a server with Sigo, run”
- “sigo computer link --device-code”
- “Computers”
- “Code K 7 Q M, 2 X F D”
- “K7QM-2XFD”
- “Choose another computer”
- “No screen there? Run”
- “sigo device list”
- “, then”
- “sigo device approve”
- “.”
- “Ask again”

### Script (default data and state-switched copy)

- “Put your agents to work”
- “Install Sigo on your Mac and sign in there as zio-314. It opens here by itself.”
- “Choose a computer to open”
- “It asks you there before this browser gets in.”
- “Press Approve on MacBook Pro”
- “Only if Sigo shows this code there. It then opens here by itself.”
- “MacBook Pro did not let this browser in”
- “Someone pressed Deny there.”
- “Nobody answered on MacBook Pro”
- “The code is no longer valid. Ask again when you are at that computer.”
- “MacBook Pro”
- “M5 5h14a1 1 0 0 1 1 1v10H4V6a1 1 0 0 1 1-1zM2 19h20”
- “Mac mini”
- “M4 8h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2zM17.500 12.500h.01”
- “M4 4h16a1 1 0 0 1 1 1v5a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1zM4 13h16a1 1 0 0 1 1 1v5a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1v-5a1 1 0 0 1 1-1zM7 7.500h.01M7 16.500h.01”
- “Offline for 3 days”
