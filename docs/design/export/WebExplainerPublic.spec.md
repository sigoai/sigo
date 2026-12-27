<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Web · Public Explainer (WebExplainerPublic)

- Source: [WebExplainerPublic.dc.html](../WebExplainerPublic.dc.html)
- Source hash: `sha256:e712251b43332f75`
- Page title: Web - Public Explainer page
- Group: Desktop / Web
- Preview size: 1440 × 900
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "light" |
| `view` | enum | published / named / report / reported / off / removed | "published" |
| `small` | data | — | — |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| view=published / named / report / reported / off / removed | web | partial | 0 |

State screenshots (run `pnpm design:render WebExplainerPublic` into `docs/design/export/WebExplainerPublic/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| view=published | dark | `WebExplainerPublic/view-published.dark.png` |
| view=published | light | `WebExplainerPublic/view-published.light.png` |
| view=named | dark | `WebExplainerPublic/view-named.dark.png` |
| view=named | light | `WebExplainerPublic/view-named.light.png` |
| view=report | dark | `WebExplainerPublic/view-report.dark.png` |
| view=report | light | `WebExplainerPublic/view-report.light.png` |
| view=reported | dark | `WebExplainerPublic/view-reported.dark.png` |
| view=reported | light | `WebExplainerPublic/view-reported.light.png` |
| view=off | dark | `WebExplainerPublic/view-off.dark.png` |
| view=off | light | `WebExplainerPublic/view-off.light.png` |
| view=removed | dark | `WebExplainerPublic/view-removed.dark.png` |
| view=removed | light | `WebExplainerPublic/view-removed.light.png` |

## Shared components

- **ExplainerPage** (theme={{theme}}, revised=true)

## Token

`--elevation-composer-focus`, `--elevation-modal`, `--fg`, `--fg-muted`, `--fg-on-popover`, `--fg-on-primary`, `--fg-subtle`, `--fill-primary`, `--fill-scrim`, `--fill-selected`, `--font-sans`, `--line`, `--radius-capsule`, `--radius-panel`, `--radius-row`, `--surface-canvas`, `--surface-float`, `--surface-popover`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- if `{{page}}`
  - main aria-label=“Page content”
    - component **ExplainerPage**
- if `{{message}}`
  - main
    - h1 “{{message.title}}”
    - p “{{message.text}}”
- footer aria-label=“Sigo”
  - a
    - svg
    - “Made with Sigo”
  - if `{{page}}`
    - “{{meta}}”
    - “Sigo does not check what pages say”
    - button type=“button” “Report”
- if `{{report}}`
  - section role=“dialog” aria-modal=“true”
    - h2 “What is wrong with this page?”
    - p “Someone at Sigo looks at it. If it breaks the rules, the link is turned off.”
    - div role=“radiogroup”
      - each `{{reasons}}` as `r`
        - button role=“radio” aria-checked=“{{r.on}}” type=“button”
          - “{{r.text}}”
          - if `{{r.chosen}}`
            - svg
    - button type=“button” “Cancel”
    - button type=“button”
      - “Send report”
      - kbd “⌘⏎”
- if `{{reported}}`
  - div role=“status”
    - “Thank you. We will look at it.”
    - button aria-label=“Close message” type=“button”
      - svg

## Copy

### Template

- “Page content”
- “Sigo”
- “Made with Sigo”
- “Sigo does not check what pages say”
- “Report”
- “What is wrong with this page?”
- “Someone at Sigo looks at it. If it breaks the rules, the link is turned off.”
- “Cancel”
- “Send report”
- “⌘⏎”
- “Thank you. We will look at it.”
- “Close message”

### Script (default data and state-switched copy)

- “This link is turned off”
- “Ask whoever sent it to you.”
- “This page was removed”
- “It broke the rules for public pages on Sigo.”
- “By zio-314,”
- “Dec 23, 2026”
- “It pretends to be someone else”
- “It shows something private”
- “It is harmful or against the law”
- “Something else”
