<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · ⌘K command palette (DeskPalette)

- Source: [DeskPalette.dc.html](../DeskPalette.dc.html)
- Source hash: `sha256:278abcffe2b5746b`
- Page title: Desktop · Search
- Group: Desktop / Web
- Preview size: 1440 × 900
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `view` | enum | empty / results / actions / inside / spaces / spaces-switching / pane-name / pane-commands / labels-mixed / labels-similar / labels-empty / only-elsewhere | "empty" |
| `range` | enum | this / all | "this" |
| `explainerResults` | data | — | — |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| view=empty / results / spaces / spaces-switching / actions / inside / only-elsewhere, range=this / all | desktop | partial | 2 |
| view=pane-name | desktop | partial | 0 |
| view=pane-commands | desktop | partial | 0 |
| view=labels-mixed / labels-similar / labels-empty | desktop | partial | 0 |
| view=empty / results | web | partial | 3 |

State screenshots (run `pnpm design:render DeskPalette` into `docs/design/export/DeskPalette/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| view=empty, range=this | dark | `DeskPalette/view-empty__range-this.dark.png` |
| view=empty, range=this | light | `DeskPalette/view-empty__range-this.light.png` |
| view=empty, range=all | dark | `DeskPalette/view-empty__range-all.dark.png` |
| view=empty, range=all | light | `DeskPalette/view-empty__range-all.light.png` |
| view=results, range=this | dark | `DeskPalette/view-results__range-this.dark.png` |
| view=results, range=this | light | `DeskPalette/view-results__range-this.light.png` |
| view=results, range=all | dark | `DeskPalette/view-results__range-all.dark.png` |
| view=results, range=all | light | `DeskPalette/view-results__range-all.light.png` |
| view=spaces, range=this | dark | `DeskPalette/view-spaces__range-this.dark.png` |
| view=spaces, range=this | light | `DeskPalette/view-spaces__range-this.light.png` |
| view=spaces, range=all | dark | `DeskPalette/view-spaces__range-all.dark.png` |
| view=spaces, range=all | light | `DeskPalette/view-spaces__range-all.light.png` |
| view=spaces-switching, range=this | dark | `DeskPalette/view-spaces-switching__range-this.dark.png` |
| view=spaces-switching, range=this | light | `DeskPalette/view-spaces-switching__range-this.light.png` |
| view=spaces-switching, range=all | dark | `DeskPalette/view-spaces-switching__range-all.dark.png` |
| view=spaces-switching, range=all | light | `DeskPalette/view-spaces-switching__range-all.light.png` |
| view=actions, range=this | dark | `DeskPalette/view-actions__range-this.dark.png` |
| view=actions, range=this | light | `DeskPalette/view-actions__range-this.light.png` |
| view=actions, range=all | dark | `DeskPalette/view-actions__range-all.dark.png` |
| view=actions, range=all | light | `DeskPalette/view-actions__range-all.light.png` |
| view=inside, range=this | dark | `DeskPalette/view-inside__range-this.dark.png` |
| view=inside, range=this | light | `DeskPalette/view-inside__range-this.light.png` |
| view=inside, range=all | dark | `DeskPalette/view-inside__range-all.dark.png` |
| view=inside, range=all | light | `DeskPalette/view-inside__range-all.light.png` |
| view=only-elsewhere, range=this | dark | `DeskPalette/view-only-elsewhere__range-this.dark.png` |
| view=only-elsewhere, range=this | light | `DeskPalette/view-only-elsewhere__range-this.light.png` |
| view=only-elsewhere, range=all | dark | `DeskPalette/view-only-elsewhere__range-all.dark.png` |
| view=only-elsewhere, range=all | light | `DeskPalette/view-only-elsewhere__range-all.light.png` |
| view=pane-name | dark | `DeskPalette/view-pane-name.dark.png` |
| view=pane-name | light | `DeskPalette/view-pane-name.light.png` |
| view=pane-commands | dark | `DeskPalette/view-pane-commands.dark.png` |
| view=pane-commands | light | `DeskPalette/view-pane-commands.light.png` |
| view=labels-mixed | dark | `DeskPalette/view-labels-mixed.dark.png` |
| view=labels-mixed | light | `DeskPalette/view-labels-mixed.light.png` |
| view=labels-similar | dark | `DeskPalette/view-labels-similar.dark.png` |
| view=labels-similar | light | `DeskPalette/view-labels-similar.light.png` |
| view=labels-empty | dark | `DeskPalette/view-labels-empty.dark.png` |
| view=labels-empty | light | `DeskPalette/view-labels-empty.light.png` |
| view=empty | dark | `DeskPalette/view-empty.dark.png` |
| view=empty | light | `DeskPalette/view-empty.light.png` |
| view=results | dark | `DeskPalette/view-results.dark.png` |
| view=results | light | `DeskPalette/view-results.light.png` |

## Shared components

- **DeskShell** (theme={{theme}}, explainer-entry={{explainerEntry}}, workspaces={{workspaces}}, offline-machine={{offlineMachine}})
- **MarkIcon** (theme={{theme}}, platform=desk, who={{r.who}}, size=18)
- **StateMark** (theme={{theme}}, state=working)

## Token

`--elevation-floating`, `--elevation-modal`, `--elevation-overlay`, `--fg`, `--fg-disabled`, `--fg-muted`, `--fg-on-popover`, `--fg-subtle`, `--fill-regular`, `--fill-selected`, `--fill-strong`, `--font-sans`, `--label-yellow`, `--line`, `--line-overlay`, `--line-overlay-divider`, `--radius-bubble`, `--radius-capsule`, `--radius-card`, `--radius-inner`, `--radius-row`, `--status-attention`, `--surface-glass-tint-field`, `--surface-ground`, `--surface-popover`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- component **DeskShell**
- div role=“dialog” aria-label=“Search” aria-modal=“true”
  - svg
  - if `{{chip}}`
    - button aria-label=“Search everything” type=“button”
      - “{{chip}}”
      - svg
  - input role=“combobox” aria-label=“Search” aria-expanded=“true” type=“text” placeholder=“{{placeholder}}”
  - if `{{rangeName}}`
    - button aria-label=“Search in: {{rangeName}}” type=“button”
      - “{{rangeName}}”
      - svg
  - div role=“listbox” aria-label=“Results”
    - each `{{groups}}` as `g`
      - if `{{g.label}}` “{{g.label}}”
      - if `{{g.about}}`
        - p “{{g.about}}”
      - each `{{g.rows}}` as `r`
        - div role=“option” aria-selected=“{{r.selected}}”
          - if `{{r.who}}`
            - component **MarkIcon**
          - if `{{r.icon}}`
            - svg
          - if `{{r.status}}`
            - svg
          - if `{{r.label}}`
          - “{{r.pre}}”
          - “{{r.hit}}”
          - “{{r.post}}”
          - if `{{r.tag}}`
            - “{{r.tag.pre}}”
            - “{{r.tag.hit}}”
            - “{{r.tag.post}}”
          - “{{r.metaPre}}”
          - “{{r.metaHit}}”
          - “{{r.metaPost}}”
          - “{{r.end}}”
          - if `{{r.keys}}`
            - each `{{r.keys}}` as `k`
              - kbd “{{k}}”
          - if `{{r.needs}}`
            - span role=“img” aria-label=“Needs you”
          - if `{{r.runs}}`
            - component **StateMark**
  - if `{{menu}}`
    - div role=“menu” aria-label=“Actions for sigo”
      - each `{{menu}}` as `m`
        - if `{{m.sep}}`
          - div role=“separator”
        - if `{{m.name}}`
          - div role=“menuitem”
            - svg
            - “{{m.name}}”
            - “{{m.note}}”
  - if `{{hasHints}}`
    - each `{{hints}}` as `h`
      - button type=“button”
        - “{{h.name}}”
        - each `{{h.keys}}` as `k`
          - kbd “{{k}}”

## Copy

### Template

- “Search”
- “Search everything”
- “Search in: {{rangeName}}”
- “Results”
- “Needs you”
- “Actions for sigo”

### Script (default data and state-switched copy)

- “M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.900a2 2 0 0 1-1.690-.900L9.600 3.900A2 2 0 0 0 7.930 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2z”
- “M6 3v12M18 9a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM6 21a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM18 9a9 9 0 0 1-9 9”
- “M4 4h16a1 1 0 0 1 1 1v5a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1zM4 13h16a1 1 0 0 1 1 1v5a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1v-5a1 1 0 0 1 1-1zM7 7.500h.01M7 16.500h.01”
- “M5 12h14M12 5v14”
- “M7 3h10a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2zM9 9h6M9 13h6”
- “m12 2 10 5-10 5L2 7zM2 12l10 5 10-5M2 17l10 5 10-5”
- “M12 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7M18.4 2.6a2.1 2.1 0 0 1 3 3L12 15l-4 1 1-4z”
- “m4 17 6-6-6-6M12 19h8”
- “M5 3h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z”
- “M8 2h8a2 2 0 0 1 2 2v16a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2zM12 18h.01”
- “M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2zM12 9a3 3 0 1 0 0 6a3 3 0 1 0 0-6”
- “M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9”
- “M21.174 6.812a1 1 0 0 0-3.986-3.987L3.842 16.174a2 2 0 0 0-.5.83l-1.321 4.352a.5.5 0 0 0 .623.622l4.353-1.32a2 2 0 0 0 .83-.497z”
- “m6 14 1.5-2.9A2 2 0 0 1 9.24 10H20a2 2 0 0 1 1.94 2.5l-1.54 6a2 2 0 0 1-1.95 1.5H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h3.9a2 2 0 0 1 1.69.9l.81 1.2a2 2 0 0 0 1.67.9H18a2 2 0 0 1 2 2v2”
- “M10 8h10a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H10a2 2 0 0 1-2-2V10a2 2 0 0 1 2-2zM4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2”
- “M5 4h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2zM12 4v16”
- “M5 4h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2zM3 12h18”
- “M12 5v8M8 9h8M8 18h8”
- “M21 11.5l-8.6 8.6a5.5 5.5 0 0 1-7.8-7.8l8.6-8.6a3.700 3.700 0 0 1 5.200 5.200l-8.600 8.600a1.800 1.800 0 0 1-2.600-2.600l7.900-7.900”
- “M12 2a10 10 0 1 0 0 20a10 10 0 1 0 0-20M12 6a6 6 0 1 0 0 12a6 6 0 1 0 0-12M12 10a2 2 0 1 0 0 4a2 2 0 1 0 0-4”
- “M12 17v5M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z”
- “M20 5v8a2 2 0 0 1-2 2H5M9 11l-4 4 4 4”
- “Stripe v2”
- “M8 4a4 4 0 0 1 0 8z”
- “Other computers”
- “m21 21-4.300-4.300M19 11a8 8 0 1 1-16 0a8 8 0 1 1 16 0”
- “Search all computers”
- “Needs you”
- “SIGO-13 wrap-up”
- “Iris”
- “Add an index to the orders table?”
- “Computer slowdown check”
- “Recent”
- “Audit terminal shortcuts”
- “Review MR 769”
- “Mac mini”
- “Commands”
- “New terminal”
- “⌘T”
- “Split right”
- “⌘D”
- “Settings”
- “MacBook Pro”
- “Space”
- “Agent”
- “The signal handler is fixed”
- “Conversation”
- “Design Crit”
- “Workspace”
- “Signal routing”
- “Project”
- “Sign out”
- “Action”
- “pnpm dev:web”
- “Offline”
- “Open now”
- “Auth refactor in shop-web”
- “CRIT-12 Auth expires during checkout”
- “Task”
- “Rename”
- “Split down”
- “⇧⌘D”
- “Changes”
- “Insert file…”
- “⇧⌘O”
- “Focus pane left”
- “Requires a pane to the left”
- “New agent…”
- “Terminal”
- “New terminal…”
- “New worktree…”
- “Open worktree…”
- “Checkout”
- “Payments”
- “PAY-40 Safari checkout fixes”
- “PAY-46 Apple Pay on web checkout”
- “PAY-37 Checkout button redesign”
- “PAY-39 Refund flow for partial captures”
- “PAY-34 Check the pay window with pop-ups blocked”
- “Bug”
- “Bugs”
- “No open Tasks”
- “Bug that needs reproduction on a physical iPhone or iPad”
- “Nothing here is called “Stripe v2”.”
- “Who controls a feature flag”
- “Explainer”
- “How a terminal reaches your phone”
- “Only one device controls the terminal at a time”
- “CRIT-9 Let support control a refund”
- “Actions”
- “K”
- “Choose”
- “Next”
- “P”
- “Let go to open”
- “Run command”
- “Show Tasks”
- “Open terminal”
- “On the right”
- “Open Space”
- “Search”
- “This computer”
- “All computers”
- “Spaces”
- “Search in sigo”
- “Search Commands”
- “Search Spaces”
- “Search or run a command”
- “Open”
- “New terminal here”
- “Reveal in Finder”
- “Copy path”
- “Pin”
