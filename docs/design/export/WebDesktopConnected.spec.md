<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Web · Connected to Sigo (WebDesktopConnected)

- Source: [WebDesktopConnected.dc.html](../WebDesktopConnected.dc.html)
- Source hash: `sha256:d3c13c9333c30c24`
- Page title: Connected to Sigo
- Group: Desktop / Web
- Preview size: 1440 × 900
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `state` | enum | waiting / success / failed / expired | "success" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| state=waiting / success / failed / expired | web | implemented | 2 |

State screenshots (run `pnpm design:render WebDesktopConnected` into `docs/design/export/WebDesktopConnected/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| state=waiting | dark | `WebDesktopConnected/state-waiting.dark.png` |
| state=waiting | light | `WebDesktopConnected/state-waiting.light.png` |
| state=success | dark | `WebDesktopConnected/state-success.dark.png` |
| state=success | light | `WebDesktopConnected/state-success.light.png` |
| state=failed | dark | `WebDesktopConnected/state-failed.dark.png` |
| state=failed | light | `WebDesktopConnected/state-failed.light.png` |
| state=expired | dark | `WebDesktopConnected/state-expired.dark.png` |
| state=expired | light | `WebDesktopConnected/state-expired.light.png` |

## Shared components

Does not reference shared components.

## Token

`--danger`, `--fg`, `--fg-muted`, `--fg-on-danger`, `--fg-on-primary`, `--fg-subtle`, `--fill-hover`, `--fill-primary`, `--fill-regular`, `--font-sans`, `--line`, `--radius-capsule`, `--radius-card`, `--status-done`, `--surface-ground`, `--surface-pane`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- main
  - header
    - svg
    - “Sigo”
  - div role=“status”
    - if `{{isWaiting}}`
      - svg
    - if `{{isDone}}`
      - svg
    - h1 “{{title}}”
    - p “{{body}}”
    - if `{{action}}`
      - button type=“button” “{{action}}”

## Copy

### Template

- “Sigo”

### Script (default data and state-switched copy)

- “Signing in MacBook Pro”
- “Keep Sigo open on that computer. This takes a few seconds.”
- “MacBook Pro is signed in”
- “Go on in Sigo. You can close this tab.”
- “MacBook Pro is not signed in”
- “GitHub did not finish signing you in. Nothing has changed on that computer.”
- “Try again”
- “This page is too old to use”
- “Go back to Sigo on your computer and press Sign in again.”
