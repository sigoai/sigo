<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Web · Public Explainer (WebExplainerPublic)

- Source: [WebExplainerPublic.dc.html](../WebExplainerPublic.dc.html)
- Source hash: `sha256:8e0751928ed06130`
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

`--accent`, `--elevation-modal`, `--fg`, `--fg-muted`, `--fg-on-popover`, `--fg-on-primary`, `--fg-subtle`, `--fill-primary`, `--fill-regular`, `--font-sans`, `--line-control`, `--line-hair`, `--line-input`, `--line-overlay`, `--radius-capsule`, `--radius-panel`, `--radius-row`, `--surface-canvas`, `--surface-card`, `--surface-popover`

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
    - “Content is not verified by Sigo”
    - button type=“button” “Report”
- if `{{report}}`
  - section role=“dialog”
    - h2 “What is wrong with this page?”
    - div role=“radiogroup”
      - label “It pretends to be someone else”
      - label “It shows private information”
      - label “It is harmful or illegal”
      - label “Something else”
    - div role=“textbox” aria-label=“Details, optional” “Details (optional)”
    - button type=“button” “Cancel”
    - button type=“button” “Send report”
- if `{{reported}}`
  - section role=“status”
    - h2 “Thank you. We will look at it.”
    - p “If the page breaks the rules, Sigo turns the link off.”
    - button type=“button” “Close”

## Copy

### Template

- “Page content”
- “Sigo”
- “Made with Sigo”
- “Content is not verified by Sigo”
- “Report”
- “What is wrong with this page?”
- “It pretends to be someone else”
- “It shows private information”
- “It is harmful or illegal”
- “Something else”
- “Details, optional”
- “Details (optional)”
- “Cancel”
- “Send report”
- “Thank you. We will look at it.”
- “If the page breaks the rules, Sigo turns the link off.”
- “Close”

### Script (default data and state-switched copy)

- “This link is turned off”
- “Ask the person who sent it to you for a new one.”
- “This page was removed”
- “It did not follow the rules for public pages on Sigo.”
- “By Leen,”
- “Dec 15, 2026”
