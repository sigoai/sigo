<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# State · Welcome and sign-in (IOSStateEmpty)

- Source: [IOSStateEmpty.dc.html](../IOSStateEmpty.dc.html)
- Source hash: `sha256:bf2d8fdd6369d3e4`
- Page title: Sigo iOS First launch
- Group: iOS states
- Preview size: 390 × 844
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "light" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| — | ios | implemented | 0 |

State screenshots (run `pnpm design:render IOSStateEmpty` into `docs/design/export/IOSStateEmpty/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| default | dark | `IOSStateEmpty/default.dark.png` |
| default | light | `IOSStateEmpty/default.light.png` |

## Shared components

Does not reference shared components.

## Token

`--accent`, `--fg`, `--fg-muted`, `--fg-on-apple`, `--fg-subtle`, `--fill-apple`, `--fill-key`, `--line-hair`, `--status-active`, `--status-attention`, `--surface-canvas`, `--surface-card`

Variables defined in the board itself (should move into design-tokens): `--accent`, `--fg`, `--fg-muted`, `--fg-on-apple`, `--fg-subtle`, `--fill-apple`, `--fill-key`, `--line-hair`, `--status-active`, `--status-attention`, `--status-done`, `--surface-canvas`, `--surface-card`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- svg
- h1
  - “Away from your computer,”
  - “keep working”
- p “See which agent needs you and reply in its real terminal.”
- p “Example · Your agents will appear here after signing in”
- “claude · sigo”
- “Move to done?”
- “MacBook Pro”
- “codex · edgex-web”
- “running tests · 3 min”
- “vps-tokyo”
- button type=“button”
  - svg
  - “Sign in with Apple”
- button type=“button”
  - svg
  - “GitHub”
- button type=“button”
  - svg
  - “Google”
- a → IOSPair
  - svg
  - “Scan the QR code on your computer”
- “Server · official”

## Copy

### Template

- “Away from your computer,”
- “keep working”
- “See which agent needs you and reply in its real terminal.”
- “Example · Your agents will appear here after signing in”
- “claude · sigo”
- “Move to done?”
- “MacBook Pro”
- “codex · edgex-web”
- “running tests · 3 min”
- “vps-tokyo”
- “Sign in with Apple”
- “GitHub”
- “Google”
- “Scan the QR code on your computer”
- “Server · official”

### Script (default data and state-switched copy)

The script has no copy.
