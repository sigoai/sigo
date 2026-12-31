<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Web · Sign in (WebPair)

- Source: [WebPair.dc.html](../WebPair.dc.html)
- Source hash: `sha256:cf565a01ccd6e8ac`
- Page title: Sign in to Sigo
- Group: Desktop / Web
- Preview size: 1440 × 900
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `mode` | enum | web / webFailed / webExists / desktop / desktopContinue | "web" |
| `lastUsed` | enum | none / github / google | "none" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| mode=web, lastUsed=none | web | implemented | 2 |
| mode=web, lastUsed=github / google | web | implemented | 0 |
| mode=desktop / desktopContinue, lastUsed=none | web | implemented | 4 |
| mode=webFailed, lastUsed=none | web | not-started | 0 |
| mode=webExists, lastUsed=none | web | partial | 0 |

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
| mode=webFailed, lastUsed=none | dark | `WebPair/mode-webFailed__lastUsed-none.dark.png` |
| mode=webFailed, lastUsed=none | light | `WebPair/mode-webFailed__lastUsed-none.light.png` |
| mode=webExists, lastUsed=none | dark | `WebPair/mode-webExists__lastUsed-none.dark.png` |
| mode=webExists, lastUsed=none | light | `WebPair/mode-webExists__lastUsed-none.light.png` |

## Shared components

Does not reference shared components.

## Token

`--danger`, `--fg`, `--fg-muted`, `--fg-on-danger`, `--fg-on-primary`, `--fg-subtle`, `--fill-hover`, `--fill-primary`, `--fill-regular`, `--fill-strong`, `--font-sans`, `--line`, `--radius-capsule`, `--radius-card`, `--surface-ground`, `--surface-pane`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- main
  - header
    - svg
    - “Sigo”
  - h1 “{{title}}”
  - p “{{body}}”
  - if `{{problem}}`
    - p role=“alert” “{{problem}}”
  - if `{{note}}`
    - p role=“alert” “{{note}}”
  - if `{{choose}}`
    - button type=“button”
      - svg
      - “Continue with GitHub”
      - if `{{lastGithub}}` “Last used”
    - button type=“button”
      - svg
      - “Continue with Google”
      - if `{{lastGoogle}}` “Last used”
  - if `{{known}}`
    - “Z”
    - “zio-314”
    - “zio@example.com”
    - button type=“button” “Sign in MacBook Pro”
    - button type=“button” “Use another account”
  - if `{{server}}`
    - footer
      - button type=“button” “Use your own server”

## Copy

### Template

- “Sigo”
- “Continue with GitHub”
- “Last used”
- “Continue with Google”
- “Z”
- “zio-314”
- “zio@example.com”
- “Sign in MacBook Pro”
- “Use another account”
- “Use your own server”

### Script (default data and state-switched copy)

- “Sign in to Sigo”
- “Sign in on MacBook Pro”
- “See your computers and Bots from any browser.”
- “Sigo on that computer asked for this. If that was not you, close this page.”
- “GitHub did not finish signing you in. Try again, or use the other way.”
- “This email already has a Sigo account. Continue with GitHub to use it.”
