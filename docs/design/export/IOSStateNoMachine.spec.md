<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# State · No computer yet (IOSStateNoMachine)

- Source: [IOSStateNoMachine.dc.html](../IOSStateNoMachine.dc.html)
- Source hash: `sha256:a4920fb1a1838565`
- Page title: iOS · Add your computer
- Group: iOS states
- Preview size: 390 × 844
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `state` | enum | first / waiting / notSeen / server / serverWrong | "first" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| state=first | ios | partial | 0 |
| state=waiting / notSeen / server / serverWrong | ios | not-started | 0 |

State screenshots (run `pnpm design:render IOSStateNoMachine` into `docs/design/export/IOSStateNoMachine/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| state=first | dark | `IOSStateNoMachine/state-first.dark.png` |
| state=first | light | `IOSStateNoMachine/state-first.light.png` |
| state=waiting | dark | `IOSStateNoMachine/state-waiting.dark.png` |
| state=waiting | light | `IOSStateNoMachine/state-waiting.light.png` |
| state=notSeen | dark | `IOSStateNoMachine/state-notSeen.dark.png` |
| state=notSeen | light | `IOSStateNoMachine/state-notSeen.light.png` |
| state=server | dark | `IOSStateNoMachine/state-server.dark.png` |
| state=server | light | `IOSStateNoMachine/state-server.light.png` |
| state=serverWrong | dark | `IOSStateNoMachine/state-serverWrong.dark.png` |
| state=serverWrong | light | `IOSStateNoMachine/state-serverWrong.light.png` |

## Shared components

Does not reference shared components.

## Token

`--accent`, `--danger`, `--fg`, `--fg-disabled`, `--fg-muted`, `--fg-on-primary`, `--fg-subtle`, `--fill-faint`, `--fill-primary`, `--fill-regular`, `--fill-scrim`, `--fill-strong`, `--line-focus`, `--line-glass`, `--line-glass-highlight`, `--line-hair`, `--surface-card`, `--surface-glass`, `--surface-grouped`, `--surface-modal`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- main aria-label=“Add your computer”
  - header aria-label=“Navigation”
    - button aria-label=“Settings” type=“button”
      - svg
  - div role=“status”
    - svg
    - “Your computer”
    - “Shows up here by itself”
    - svg
  - h1 “{{title}}”
  - p “{{text}}”
  - button type=“button” “{{primary}}”
  - button type=“button” “{{quiet}}”
  - if `{{server}}`
    - section role=“dialog” aria-label=“Set up a server” aria-modal=“true”
      - header
        - h2 “Set up a server”
        - button aria-label=“Close” type=“button”
          - svg
      - p “Install Sigo on it from sigo.sh, then run this there. It answers with a code.”
      - code “sigo computer link --device-code”
      - button aria-label=“Copy command” type=“button”
        - svg
      - label
        - “Code”
        - “{{code}}”
        - if `{{caret}}`
      - if `{{wrong}}`
        - p role=“alert” “This code is no longer valid. Run the command again for a new one.”
      - button type=“button” “Add server”

## Copy

### Template

- “Add your computer”
- “Navigation”
- “Settings”
- “Your computer”
- “Shows up here by itself”
- “Set up a server”
- “Close”
- “Install Sigo on it from sigo.sh, then run this there. It answers with a code.”
- “sigo computer link --device-code”
- “Copy command”
- “Code”
- “This code is no longer valid. Run the command again for a new one.”
- “Add server”

### Script (default data and state-switched copy)

- “Set it up on your computer”
- “Open the link there, install Sigo and sign in as zio@example.com. In a hurry? Scan the code it shows.”
- “Scan the code”
- “Send link again”
- “Still no computer”
- “Check that Sigo is open there and signed in as zio@example.com, or scan its code.”
- “Now add your computer”
- “Your agents work there. Get Sigo from sigo.sh and sign in as zio@example.com.”
- “Send download link”
- “Use a server instead”
- “K7QM-2XFD”
