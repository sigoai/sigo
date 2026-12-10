<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Web · Sign in (WebPair)

- Source: [WebPair.dc.html](../WebPair.dc.html)
- Source hash: `sha256:5ce644c9f093ce50`
- Page title: Sign in to Sigo
- Group: Desktop / Web
- Preview size: 1440 × 900
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `mode` | enum | web / desktop / desktopContinue | "web" |
| `lastUsed` | enum | none / github / google | "none" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Deviations |
| --- | --- | --- | --- |
| mode=web, lastUsed=none | web | implemented | 0 |
| mode=web, lastUsed=github / google | web | not-started | 0 |
| mode=desktop / desktopContinue, lastUsed=none | web | not-started | 0 |

State screenshots (run `pnpm design:render WebPair` into `docs/design/export/WebPair/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| mode=web, lastUsed=none | dark | `WebPair/mode-web__lastUsed-none.dark.png` |
| mode=web, lastUsed=none | light | `WebPair/mode-web__lastUsed-none.light.png` |
| mode=web, lastUsed=github | dark | `WebPair/mode-web__lastUsed-github.dark.png` |
| mode=web, lastUsed=github | light | `WebPair/mode-web__lastUsed-github.light.png` |
| mode=web, lastUsed=google | dark | `WebPair/mode-web__lastUsed-google.dark.png` |
| mode=web, lastUsed=google | light | `WebPair/mode-web__lastUsed-google.light.png` |
| mode=desktop, lastUsed=none | dark | `WebPair/mode-desktop__lastUsed-none.dark.png` |
| mode=desktop, lastUsed=none | light | `WebPair/mode-desktop__lastUsed-none.light.png` |
| mode=desktopContinue, lastUsed=none | dark | `WebPair/mode-desktopContinue__lastUsed-none.dark.png` |
| mode=desktopContinue, lastUsed=none | light | `WebPair/mode-desktopContinue__lastUsed-none.light.png` |

## Shared components

Does not reference shared components.

## Token

`--accent`, `--elevation-rest`, `--fg`, `--fg-muted`, `--fg-on-accent`, `--fg-subtle`, `--fill-faint`, `--fill-primary-dim`, `--fill-regular`, `--fill-strong`, `--font-sans`, `--line`, `--line-hair`, `--radius-capsule`, `--radius-card`, `--radius-panel`, `--surface-card`, `--surface-ground`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- header
  - svg
  - “Sigo”
- main
  - h1 “{{heading}}”
  - p “{{subtitle}}”
  - if `{{showProviders}}`
    - button type=“button”
      - svg
      - “Continue with GitHub”
      - if `{{isLastGithub}}` “Last used”
    - button type=“button”
      - svg
      - “Continue with Google”
      - if `{{isLastGoogle}}` “Last used”
  - if `{{isDesktopContinue}}`
    - “A”
    - “alex-chen”
    - “alex@example.com”
    - button type=“button”
      - “A”
      - “Continue as alex-chen”
    - button type=“button” “Use another account”
  - ul
    - li
      - svg
      - “Terminal content is end-to-end encrypted; the Relay and we cannot see it.”
    - li
      - svg
      - “{{secondNote}}”
- footer
  - “Server · Official”
  - a “Use self-hosted server”

## Copy

### Template

- “Sigo”
- “Continue with GitHub”
- “Last used”
- “Continue with Google”
- “A”
- “alex-chen”
- “alex@example.com”
- “Continue as alex-chen”
- “Use another account”
- “Terminal content is end-to-end encrypted; the Relay and we cannot see it.”
- “Server · Official”
- “Use self-hosted server”

### Script (default data and state-switched copy)

- “Sign in to Sigo”
- “Sign in to Sigo Desktop on MacBook Pro”
- “After signing in, you can see every computer on your account and open a terminal to keep working.”
- “You are already signed in to Sigo in this browser. Confirm to connect this computer.”
- “Sign in once to connect this computer and keep your account signed in on this browser.”
- “No computer yet? Install Sigo on a computer and sign in with the same account.”
- “Confirming here signs in only Sigo Desktop on MacBook Pro. Desktop and browser keep separate account sessions.”
- “Desktop and browser keep separate account sessions; signing out of one leaves the other signed in.”
