<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Web · Home page (WebHome)

- Source: [WebHome.dc.html](../WebHome.dc.html)
- Source hash: `sha256:bd24b186b6ae17c0`
- Page title: Sigo: AI workbench for coding agents
- Group: Desktop / Web
- Preview size: 1440 × 1900
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "light" |
| `visitor` | enum | mac / other / ios / android | "mac" |
| `skyW` | data | — | — |
| `skyH` | data | — | — |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| visitor=mac / other / ios / android | web | implemented | 0 |

State screenshots (run `pnpm design:render WebHome` into `docs/design/export/WebHome/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| visitor=mac | dark | `WebHome/visitor-mac.dark.png` |
| visitor=mac | light | `WebHome/visitor-mac.light.png` |
| visitor=other | dark | `WebHome/visitor-other.dark.png` |
| visitor=other | light | `WebHome/visitor-other.light.png` |
| visitor=ios | dark | `WebHome/visitor-ios.dark.png` |
| visitor=ios | light | `WebHome/visitor-ios.light.png` |
| visitor=android | dark | `WebHome/visitor-android.dark.png` |
| visitor=android | light | `WebHome/visitor-android.light.png` |

## Shared components

- **BrandMark** (paint=mono, size=26, frame=none)
- **BrandField** (moment=needsYou, w={{skyW}}, h={{skyH}}, live={{ true }}, paused={{paused}}, frame=none)
- **MainCards** (theme=dark)
- **IOSChat** (theme=dark, state=question)
- **BrandMark** (paint=mono, size=26, frame=none)

## Token

`--fg`, `--fg-muted`, `--fg-on-primary`, `--fg-subtle`, `--fill-primary`, `--font-mono`, `--font-sans`, `--line`, `--radius-bubble`, `--radius-capsule`, `--radius-card`, `--surface-canvas`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- section
  - header
    - a aria-label=“Sigo home”
      - component **BrandMark**
      - “SIGO”
    - nav aria-label=“Site”
      - ul
        - li
          - a “GitHub”
        - li
          - a “Sign in”
  - component **BrandField**
  - main
    - h1
      - “Agents work.”
      - “You answer.”
    - p “Real terminals on your own computers. Answer from your phone.”
    - p “Encrypted between your devices.”
    - if `{{isMac}}`
      - a “Download for Mac”
      - p
        - “For Mac with Apple Silicon. Also on”
        - a “iPhone”
        - “and”
        - a “Android”
        - “.”
    - if `{{isOther}}`
      - a “Add a Linux computer”
      - a “Open in browser”
      - p
        - “Sigo Desktop is for Mac with Apple Silicon. Also on”
        - a “iPhone”
        - “and”
        - a “Android”
        - “.”
    - if `{{isIos}}`
      - a “Get Sigo for iPhone”
    - if `{{isAndroid}}`
      - a “Get Sigo for Android”
    - if `{{isPhone}}`
      - p “For the Mac app, open sigo.sh on your Mac.”
    - button aria-label=“{{pauseLabel}}” type=“button”
      - svg
- section aria-label=“Sigo on a computer and on a phone”
  - div role=“img” aria-label=“The Sigo workbench: agents grouped by state on the left, and one agent asking a question in its terminal”
    - component **MainCards**
  - div role=“img” aria-label=“The same question in Sigo on a phone, with its answers as buttons”
    - component **IOSChat**
    - svg
- footer
  - component **BrandMark**
  - nav aria-label=“Footer”
    - ul
      - li
        - a “GitHub”
      - li
        - a “Self-host”
      - li
        - a “Apache-2.0”

## Copy

### Template

- “Sigo home”
- “SIGO”
- “Site”
- “GitHub”
- “Sign in”
- “Agents work.”
- “You answer.”
- “Real terminals on your own computers. Answer from your phone.”
- “Encrypted between your devices.”
- “Download for Mac”
- “For Mac with Apple Silicon. Also on”
- “iPhone”
- “and”
- “Android”
- “.”
- “Add a Linux computer”
- “Open in browser”
- “Sigo Desktop is for Mac with Apple Silicon. Also on”
- “Get Sigo for iPhone”
- “Get Sigo for Android”
- “For the Mac app, open sigo.sh on your Mac.”
- “Sigo on a computer and on a phone”
- “The Sigo workbench: agents grouped by state on the left, and one agent asking a question in its terminal”
- “The same question in Sigo on a phone, with its answers as buttons”
- “9:41”
- “Footer”
- “Self-host”
- “Apache-2.0”

### Script (default data and state-switched copy)

- “(prefers-reduced-motion: reduce)”
- “https://apps.apple.com/app/id6845472106”
- “https://play.google.com/store/apps/details?id=sh.sigo.app”
- “Play animation”
- “Pause animation”
- “M5 3.2v9.6a.6.6 0 0 0 .92.5l7.3-4.8a.6.6 0 0 0 0-1L5.92 2.7A.6.6 0 0 0 5 3.2Z”
- “M4 3h2.5v10H4zM9.5 3H12v10H9.5z”
