<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · Explainer entry (DeskExplainerEntry)

- Source: [DeskExplainerEntry.dc.html](../DeskExplainerEntry.dc.html)
- Source hash: `sha256:0209bf5d63c9e7f0`
- Page title: Desktop · Explainer requests
- Group: Desktop / Web
- Preview size: 1440 × 900
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "light" |
| `view` | enum | first-publish / share-request / public-request / delete-request / not-sent / search | "first-publish" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| view=first-publish | desktop | partial | 1 |
| view=share-request / public-request / delete-request | desktop | partial | 0 |
| view=search | desktop | partial | 0 |
| view=not-sent | desktop | not-started | 0 |

State screenshots (run `pnpm design:render DeskExplainerEntry` into `docs/design/export/DeskExplainerEntry/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| view=first-publish | dark | `DeskExplainerEntry/view-first-publish.dark.png` |
| view=first-publish | light | `DeskExplainerEntry/view-first-publish.light.png` |
| view=share-request | dark | `DeskExplainerEntry/view-share-request.dark.png` |
| view=share-request | light | `DeskExplainerEntry/view-share-request.light.png` |
| view=public-request | dark | `DeskExplainerEntry/view-public-request.dark.png` |
| view=public-request | light | `DeskExplainerEntry/view-public-request.light.png` |
| view=delete-request | dark | `DeskExplainerEntry/view-delete-request.dark.png` |
| view=delete-request | light | `DeskExplainerEntry/view-delete-request.light.png` |
| view=search | dark | `DeskExplainerEntry/view-search.dark.png` |
| view=search | light | `DeskExplainerEntry/view-search.light.png` |
| view=not-sent | dark | `DeskExplainerEntry/view-not-sent.dark.png` |
| view=not-sent | light | `DeskExplainerEntry/view-not-sent.light.png` |

## Shared components

- **DeskPalette** (theme={{theme}}, explainer-results=true)
- **DeskExplainerReader** (theme={{theme}}, view=ready, card={{noCard}}, asking={{asking}}, publish-line={{publishLine}})
- **ExplainerPage** (theme={{theme}}, sample=terminal)

## Token

`--danger`, `--elevation-composer`, `--elevation-composer-focus`, `--elevation-modal`, `--elevation-overlay`, `--elevation-rest`, `--fg`, `--fg-disabled`, `--fg-muted`, `--fg-on-danger`, `--fg-on-popover`, `--fg-on-primary`, `--fg-subtle`, `--fill-primary`, `--fill-regular`, `--fill-scrim`, `--fill-selected`, `--fill-strong`, `--fill-switch-off`, `--fill-switch-on`, `--fill-switch-thumb`, `--font-sans`, `--line`, `--line-overlay`, `--line-overlay-divider`, `--radius-capsule`, `--radius-card`, `--radius-panel`, `--radius-row`, `--status-attention`, `--surface-canvas`, `--surface-float`, `--surface-ground`, `--surface-pane`, `--surface-popover`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- if `{{search}}`
  - component **DeskPalette**
- if `{{card}}`
  - component **DeskExplainerReader**
  - section role=“region”
    - h2 “{{card.title}}”
    - p “{{card.text}}”
    - if `{{card.problem}}`
      - p role=“alert” “{{card.problem}}”
    - button type=“button” “{{card.yes}}”
    - button type=“button” “{{card.no}}”
    - component **ExplainerPage**

## Copy

### Template

The template has no copy.

### Script (default data and state-switched copy)

- “Keep this page on Sigo?”
- “Then you can open it on every device. Sigo can read what is stored there, unlike your terminals.”
- “Keep on Sigo”
- “Only here”
- “Share this page with Payments?”
- “Its 6 people could read it and comment. What you asked about it stays private.”
- “Share”
- “Decline”
- “Make this page public?”
- “You see it as everyone will, before anything goes out.”
- “Review”
- “Delete this page?”
- “You can bring it back for 30 days.”
- “Delete”
- “Not sent. You are offline.”
- “Waiting for your answer in Sigo”
