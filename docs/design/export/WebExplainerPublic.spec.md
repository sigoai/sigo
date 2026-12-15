<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Web · Public Explainer (WebExplainerPublic)

- Source: [WebExplainerPublic.dc.html](../WebExplainerPublic.dc.html)
- Source hash: `sha256:2915dffb7e1a9b2c`
- Page title: Web - Public Explainer
- Group: Desktop / Web
- Preview size: 1440 × 900
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `view` | enum | published / named / report / reported / off / removed | "published" |
| `compact` | data | — | — |
| `preview` | data | — | — |
| `diff` | data | — | — |
| `version` | data | — | — |
| `showName` | data | — | — |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| view=published / named / report / reported / off / removed | web | not-started | 0 |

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

Does not reference shared components.

## Token

`--accent`, `--accent-dim`, `--elevation-overlay`, `--fg`, `--fg-diff-added`, `--fg-diff-removed`, `--fg-muted`, `--fg-on-accent`, `--fill-diff-added`, `--fill-diff-removed`, `--fill-regular`, `--fill-scrim`, `--font-sans`, `--line`, `--line-hair`, `--radius-capsule`, `--radius-card`, `--radius-inner`, `--surface-canvas`, `--surface-card`, `--surface-modal`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- main
  - if `{{available}}`
    - article aria-label=“Explainer content”
      - h1 “How retry works”
      - p “A request can time out after the server has already accepted it. A retry uses the same request ID so the server can return the original result without applying the work twice.”
      - figure aria-label=“A timed-out request retries with the same ID”
        - “Send request”
        - “>”
        - “Wait for response”
        - “>”
        - “Retry with the same ID”
      - h2 “When to stop”
      - if `{{showDiff}}`
        - p
          - “Removed:”
          - “Retry until the request budget runs out.”
          - “Added:”
          - “Each attempt uses the remaining request budget. Stop once that budget runs out or once the server returns a permanent error.”
      - if `{{plain}}`
        - p “{{stopText}}”
      - if `{{preview}}`
        - section aria-label=“Example”
          - h3 “Example”
          - p “If payment was accepted and the response was lost, the second request uses the same ID.”
      - if `{{plainDetails}}`
        - “Example”
        - p “If payment was accepted and the response was lost, the second request uses the same ID.”
  - if `{{unavailable}}`
    - section aria-label=“Public link status”
      - h1 “{{unavailableTitle}}”
      - if `{{removed}}`
        - p “Sigo removed this page after a review.”
- if `{{available}}`
  - footer aria-label=“About this public page”
    - a “Made with Sigo”
    - “{{dateLabel}}”
    - if `{{withName}}` “Made by Taylor Kim”
    - “Content is not verified by Sigo”
    - button type=“button” “Report”
- if `{{reporting}}`
  - section role=“dialog” aria-label=“Report this page” aria-modal=“true”
    - h2 “Report this page”
    - label
      - “Reason”
      - select
        - option “Contains private information”
        - option “Spam or abuse”
        - option “Other”
    - label
      - “Details (optional)”
      - textarea
    - button type=“button” “Cancel”
    - button type=“button” “Send report”
- if `{{reported}}`
  - section role=“status”
    - h2 “Report sent”
    - p “Sigo will review this page.”
    - button type=“button” “Done”

## Copy

### Template

- “Explainer content”
- “How retry works”
- “A request can time out after the server has already accepted it. A retry uses the same request ID so the server can return the original result without applying the work twice.”
- “A timed-out request retries with the same ID”
- “Send request”
- “>”
- “Wait for response”
- “Retry with the same ID”
- “When to stop”
- “Removed:”
- “Retry until the request budget runs out.”
- “Added:”
- “Each attempt uses the remaining request budget. Stop once that budget runs out or once the server returns a permanent error.”
- “Example”
- “If payment was accepted and the response was lost, the second request uses the same ID.”
- “Public link status”
- “Sigo removed this page after a review.”
- “About this public page”
- “Made with Sigo”
- “Made by Taylor Kim”
- “Content is not verified by Sigo”
- “Report”
- “Report this page”
- “Reason”
- “Contains private information”
- “Spam or abuse”
- “Other”
- “Details (optional)”
- “Cancel”
- “Send report”
- “Report sent”
- “Sigo will review this page.”
- “Done”

### Script (default data and state-switched copy)

- “This page was removed”
- “This link is turned off”
- “Dec 15, 2026”
- “Dec 10, 2026”
- “Each attempt uses the remaining request budget. Stop once that budget runs out or once the server returns a permanent error.”
- “Retry until the request budget runs out.”
