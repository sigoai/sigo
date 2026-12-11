<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# State · No computer yet (IOSStateNoMachine)

- Source: [IOSStateNoMachine.dc.html](../IOSStateNoMachine.dc.html)
- Source hash: `sha256:b51aa9f67ae9df8b`
- Page title: Sigo iOS No computer yet
- Group: iOS states
- Preview size: 390 × 844
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| — | ios | implemented | 0 |

State screenshots (run `pnpm design:render IOSStateNoMachine` into `docs/design/export/IOSStateNoMachine/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| default | dark | `IOSStateNoMachine/default.dark.png` |
| default | light | `IOSStateNoMachine/default.light.png` |

## Shared components

Does not reference shared components.

## Token

`--accent`, `--accent-dim`, `--fg`, `--fg-muted`, `--fg-on-accent`, `--fg-subtle`, `--fill-key`, `--line-hair`, `--surface-canvas`, `--surface-card`

Variables defined in the board itself (should move into design-tokens): `--accent`, `--accent-dim`, `--fg`, `--fg-muted`, `--fg-on-accent`, `--fg-subtle`, `--fill-key`, `--line-hair`, `--surface-canvas`, `--surface-card`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- button aria-label=“Settings” type=“button”
  - svg
- svg
- h1 “No computer yet”
- p
  - “Install Sigo on a computer and sign in as alex-chen.”
  - “It appears here automatically once the computer is online.”
- a
  - svg
  - “Send the download link to your computer”
  - “macOS · Windows · Linux desktop”
- svg
- “Server has no GUI”
- “sigo computer link --device-code”
- button aria-label=“Copy command” type=“button”
  - svg
- button type=“button”
  - svg
  - “Enter device code from computer”
  - svg
- p “CLI sign-in shows a device code. Confirm it on this iPhone.”
- div role=“status”
  - svg
  - “Waiting for computer to come online…”

## Copy

### Template

- “Settings”
- “No computer yet”
- “Install Sigo on a computer and sign in as alex-chen.”
- “It appears here automatically once the computer is online.”
- “Send the download link to your computer”
- “macOS · Windows · Linux desktop”
- “Server has no GUI”
- “sigo computer link --device-code”
- “Copy command”
- “Enter device code from computer”
- “CLI sign-in shows a device code. Confirm it on this iPhone.”
- “Waiting for computer to come online…”

### Script (default data and state-switched copy)

The script has no copy.
