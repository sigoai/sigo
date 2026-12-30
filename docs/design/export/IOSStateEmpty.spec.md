<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# iOS · Sign in (IOSStateEmpty)

- Source: [IOSStateEmpty.dc.html](../IOSStateEmpty.dc.html)
- Source hash: `sha256:286e533b1bd6f029`
- Page title: iOS · Welcome
- Group: iOS
- Preview size: 390 × 844
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "light" |
| `state` | enum | welcome / signingIn / failed / offline / back / remembered / server / unreachable | "welcome" |
| `ways` | data | — | — |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| state=welcome / signingIn / failed / offline / back / remembered / server / unreachable | ios | partial | 1 |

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
| state=back | dark | `IOSStateEmpty/state-back.dark.png` |
| state=back | light | `IOSStateEmpty/state-back.light.png` |
| state=remembered | dark | `IOSStateEmpty/state-remembered.dark.png` |
| state=remembered | light | `IOSStateEmpty/state-remembered.light.png` |
| state=server | dark | `IOSStateEmpty/state-server.dark.png` |
| state=server | light | `IOSStateEmpty/state-server.light.png` |
| state=unreachable | dark | `IOSStateEmpty/state-unreachable.dark.png` |
| state=unreachable | light | `IOSStateEmpty/state-unreachable.light.png` |

## Shared components

- **EmptyArt** (theme={{theme}}, shape=mark)

## Token

`--danger`, `--fg`, `--fg-muted`, `--fg-on-primary`, `--fill-primary`, `--fill-strong`, `--surface-canvas`, `--surface-card-plain`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- section aria-label=“Sign in”
  - if `{{page}}`
    - component **EmptyArt**
  - if `{{page}}`
    - h1 “{{title}}”
    - p “{{text}}”
  - if `{{problem}}`
    - p role=“alert” “{{problem}}”
  - if `{{hint}}`
    - p “{{hint}}”
  - if `{{away}}`
    - button type=“button” “Try again”
  - if `{{here}}`
    - if `{{official}}`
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
    - button type=“button”
      - svg
      - “Scan code on computer”
  - if `{{remembered}}`
    - button type=“button” “Switch account…”
  - if `{{page}}`
    - button type=“button” “{{server}}”

## Copy

### Template

- “Sign in”
- “Try again”
- “Signing in…”
- “Continue with Apple”
- “Other ways to sign in”
- “GitHub”
- “Google”
- “Scan code on computer”
- “Switch account…”

### Script (default data and state-switched copy)

- “Sigo cannot be reached”
- “Your agents work while you are out”
- “Check your connection. You are still signed in.”
- “To sign in to this server, open Add phone on a computer that is signed in to it, then scan the code.”
- “They run on your own computers and ask you here when they need a decision.”
- “You used GitHub last time”
- “GitHub did not sign you in. Try again.”
- “No internet connection. Sigo needs one to sign you in.”
- “Server · sigo.example.com”
- “Use self-hosted server”
