<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · Explainer entry (DeskExplainerEntry)

- Source: [DeskExplainerEntry.dc.html](../DeskExplainerEntry.dc.html)
- Source hash: `sha256:d9a82de2fc53da69`
- Page title: Desktop / Web - Explainer publish confirmation and search
- Group: Desktop / Web
- Preview size: 1440 × 900
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `view` | enum | first-publish / search | "first-publish" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| view=first-publish / search | desktop | not-started | 0 |
| view=first-publish / search | web | not-started | 0 |

State screenshots (run `pnpm design:render DeskExplainerEntry` into `docs/design/export/DeskExplainerEntry/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| view=first-publish | dark | `DeskExplainerEntry/view-first-publish.dark.png` |
| view=first-publish | light | `DeskExplainerEntry/view-first-publish.light.png` |
| view=search | dark | `DeskExplainerEntry/view-search.dark.png` |
| view=search | light | `DeskExplainerEntry/view-search.light.png` |

## Shared components

- **DeskPalette** (theme={{theme}}, explainer-results=true)
- **DeskShell** (theme={{theme}}, explainer-entry=available)

## Token

`--accent`, `--elevation-overlay`, `--fg`, `--fg-muted`, `--fg-on-accent`, `--fill-regular`, `--fill-scrim`, `--font-sans`, `--line-overlay`, `--radius-capsule`, `--radius-card`, `--surface-modal`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- if `{{search}}`
  - component **DeskPalette**
- if `{{confirm}}`
  - component **DeskShell**
  - section role=“dialog” aria-modal=“true”
    - h1 “Publish Explainers from this computer?”
    - p “Explainers are stored on Sigo so you can open them on any device. They are not end-to-end encrypted.”
    - p “How retry works will be visible only to you.”
    - button type=“button” “Keep file on this computer”
    - button type=“button” “Publish Explainer”

## Copy

### Template

- “Publish Explainers from this computer?”
- “Explainers are stored on Sigo so you can open them on any device. They are not end-to-end encrypted.”
- “How retry works will be visible only to you.”
- “Keep file on this computer”
- “Publish Explainer”

### Script (default data and state-switched copy)

The script has no copy.
