<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · Explainer entry (DeskExplainerEntry)

- Source: [DeskExplainerEntry.dc.html](../DeskExplainerEntry.dc.html)
- Source hash: `sha256:68dededad92d55dd`
- Page title: Desktop / Web - Explainer requests and search
- Group: Desktop / Web
- Preview size: 1440 × 900
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "light" |
| `view` | enum | first-publish / share-request / public-request / delete-request / search | "first-publish" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| view=first-publish | desktop | partial | 1 |
| view=share-request / public-request / delete-request | desktop | partial | 0 |
| view=search | desktop | partial | 0 |
| view=first-publish | web | partial | 1 |
| view=share-request / public-request / delete-request | web | partial | 0 |
| view=search | web | partial | 0 |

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

## Shared components

- **DeskPalette** (theme={{theme}}, explainer-results=true)
- **DeskExplainerReader** (theme={{theme}}, view=ready, card={{noCard}}, inbox={{inbox}}, publish-line={{publishLine}})
- **ExplainerPage** (theme={{theme}})

## Token

`--accent`, `--accent-dim`, `--danger`, `--elevation-modal`, `--elevation-overlay`, `--fg`, `--fg-disabled`, `--fg-muted`, `--fg-on-accent`, `--fg-on-danger`, `--fg-on-popover`, `--fg-on-tile-1`, `--fg-subtle`, `--fill-regular`, `--fill-scrim`, `--fill-segment`, `--fill-segment-on`, `--fill-selected`, `--fill-strong`, `--fill-switch-off`, `--fill-switch-on`, `--fill-switch-thumb`, `--font-sans`, `--line`, `--line-overlay`, `--line-overlay-divider`, `--radius-capsule`, `--radius-card`, `--radius-inner`, `--radius-panel`, `--radius-tile`, `--status-active`, `--status-attention`, `--status-done`, `--surface-canvas`, `--surface-ground`, `--surface-popover`, `--tile-1`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- if `{{search}}`
  - component **DeskPalette**
- if `{{card}}`
  - component **DeskExplainerReader**
  - section role=“region”
    - component **ExplainerPage**
    - “Needs you”
    - h2 “{{card.title}}”
    - p “{{card.text}}”
    - button type=“button” “{{card.no}}”
    - button type=“button” “{{card.yes}}”

## Copy

### Template

- “Needs you”

### Script (default data and state-switched copy)

- “Keep Explainers on Sigo?”
- “Explainers are stored on Sigo so you can open them on any device. They are not end-to-end encrypted.”
- “Keep on this Mac”
- “Keep on Sigo”
- “Confirm”
- “Claude wants to share this with Payments”
- “Its 5 people could read v5 and comment. Your follow-ups stay private.”
- “Decline”
- “Share”
- “Claude wants to make v5 public”
- “You see exactly what readers get before anything goes out.”
- “Review…”
- “Public”
- “Claude wants to delete this Explainer”
- “You can restore it for 30 days.”
- “Delete”
- “Waiting for you to confirm the first Explainer from this Mac”
- “How a terminal reaches your phone”
