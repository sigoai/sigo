<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · Explainer list (DeskExplainerList)

- Source: [DeskExplainerList.dc.html](../DeskExplainerList.dc.html)
- Source hash: `sha256:53512011b849ef70`
- Page title: Desktop / Web - Explainer list
- Group: Desktop / Web
- Preview size: 1440 × 900
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `view` | enum | recent / older / shared / empty / workspace | "recent" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| view=recent / older / shared / empty / workspace | desktop | not-started | 0 |
| view=recent / older / shared / empty / workspace | web | not-started | 0 |

State screenshots (run `pnpm design:render DeskExplainerList` into `docs/design/export/DeskExplainerList/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| view=recent | dark | `DeskExplainerList/view-recent.dark.png` |
| view=recent | light | `DeskExplainerList/view-recent.light.png` |
| view=older | dark | `DeskExplainerList/view-older.dark.png` |
| view=older | light | `DeskExplainerList/view-older.light.png` |
| view=shared | dark | `DeskExplainerList/view-shared.dark.png` |
| view=shared | light | `DeskExplainerList/view-shared.light.png` |
| view=empty | dark | `DeskExplainerList/view-empty.dark.png` |
| view=empty | light | `DeskExplainerList/view-empty.light.png` |
| view=workspace | dark | `DeskExplainerList/view-workspace.dark.png` |
| view=workspace | light | `DeskExplainerList/view-workspace.light.png` |

## Shared components

- **DeskShell** (theme={{theme}}, explainer-entry={{entry}}, workspaces-active={{workspaceActive}})
- **DeskWorkspaceBar** (theme={{theme}}, explainer-tab=true)

## Token

`--accent`, `--fg`, `--fg-muted`, `--fill-hover`, `--fill-segment`, `--fill-segment-on`, `--font-sans`, `--line-hair`, `--radius-capsule`, `--radius-card`, `--radius-inner`, `--radius-row`, `--surface-canvas`, `--surface-card`, `--surface-ground`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- component **DeskShell**
- if `{{workspace}}`
  - component **DeskWorkspaceBar**
- main aria-label=“Explainers”
  - h1 “Explainers”
  - if `{{personal}}`
    - div role=“tablist” aria-label=“Explainer views”
      - button role=“tab” aria-selected=“{{mineSelected}}” type=“button” “Mine”
      - button role=“tab” aria-selected=“{{sharedSelected}}” type=“button” “Shared with me”
  - if `{{empty}}`
    - p “Ask an agent to explain something. It will appear here.”
  - each `{{sections}}` as `section`
    - if `{{section.older}}`
      - button aria-expanded=“{{olderOpen}}” type=“button”
        - svg
        - “Older”
    - if `{{section.showRows}}`
      - ul aria-label=“{{section.label}}”
        - each `{{section.rows}}` as `row`
          - li
            - a → DeskExplainerReader
              - svg
              - “{{row.title}}”
              - “{{row.repo}}”
              - “{{row.time}}”

## Copy

### Template

- “Explainers”
- “Explainer views”
- “Mine”
- “Shared with me”
- “Ask an agent to explain something. It will appear here.”
- “Older”

### Script (default data and state-switched copy)

- “M2 10h10v10H2zm16 0h10v10H18zm16 0h10v10H34zM12 15h6m10 0h6”
- “M3 23h10v-6h10v-6h10V5h10”
- “M5 6h8v8H5zm28 0h8v8h-8zM19 20h8v8h-8zM13 10h20m-10 0v10”
- “How retry works”
- “Today, 10:42 AM”
- “What happens during sign-in”
- “Yesterday”
- “How the cache handles misses”
- “Dec 10”
- “sigo / Payments”
- “Handling slow requests”
- “Dec 12”
- “Tracing a request”
- “Nov 8”
- “Recently used”
- “Older”
