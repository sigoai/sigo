<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# State · Welcome and sign-in (IOSStateEmpty)

- Source: [IOSStateEmpty.dc.html](../IOSStateEmpty.dc.html)
- Source hash: `sha256:af43b8b31c721a80`
- Page title: iOS · Welcome
- Group: iOS states
- Preview size: 390 × 844
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "light" |
| `state` | enum | welcome / signingIn / failed / offline | "welcome" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| state=welcome | ios | partial | 0 |
| state=signingIn / failed / offline | ios | not-started | 0 |

State screenshots (run `pnpm design:render IOSStateEmpty` into `docs/design/export/IOSStateEmpty/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| state=welcome | dark | `IOSStateEmpty/state-welcome.dark.png` |
| state=welcome | light | `IOSStateEmpty/state-welcome.light.png` |
| state=signingIn | dark | `IOSStateEmpty/state-signingIn.dark.png` |
| state=signingIn | light | `IOSStateEmpty/state-signingIn.light.png` |
| state=failed | dark | `IOSStateEmpty/state-failed.dark.png` |
| state=failed | light | `IOSStateEmpty/state-failed.light.png` |
| state=offline | dark | `IOSStateEmpty/state-offline.dark.png` |
| state=offline | light | `IOSStateEmpty/state-offline.light.png` |

## Shared components

- **MarkIcon** (theme={{theme}}, platform=ios, who=claude, size=26)

## Token

`--accent-dim`, `--danger`, `--fg`, `--fg-muted`, `--fg-on-primary`, `--fg-subtle`, `--fill-primary`, `--fill-strong`, `--line-hair`, `--surface-canvas`, `--surface-card`, `--surface-grouped`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- main aria-label=“Welcome”
  - svg role=“img” aria-label=“Sigo”
  - component **MarkIcon**
  - “SIGO-13 wrap-up”
  - “MacBook Pro”
  - p “Mark the Android items as unverified and move on to done?”
  - “Wait for Android”
  - svg
  - “Working again”
  - h1 “{{title}}”
  - p “{{text}}”
  - if `{{problem}}`
    - p role=“alert” “{{problem}}”
  - button type=“button”
    - if `{{busy}}`
      - svg
      - “Signing in…”
    - if `{{idle}}`
      - svg
      - “Continue with Apple”
  - div role=“group” aria-label=“Other ways to sign in”
    - button type=“button”
      - svg
      - “GitHub”
    - button type=“button”
      - svg
      - “Google”
  - button type=“button” “Scan code on computer”

## Copy

### Template

- “Welcome”
- “Sigo”
- “SIGO-13 wrap-up”
- “MacBook Pro”
- “Mark the Android items as unverified and move on to done?”
- “Wait for Android”
- “Working again”
- “Signing in…”
- “Continue with Apple”
- “Other ways to sign in”
- “GitHub”
- “Google”
- “Scan code on computer”

### Script (default data and state-switched copy)

- “Your agents work while you are out”
- “Sigo runs AI coding agents on your own computers and asks you here when one needs a decision.”
- “GitHub did not sign you in. Try again, or use Apple or Google.”
- “No internet connection. Sigo needs one to sign you in.”
