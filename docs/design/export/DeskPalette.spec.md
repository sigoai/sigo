<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · ⌘K command palette (DeskPalette)

- Source: [DeskPalette.dc.html](../DeskPalette.dc.html)
- Source hash: `sha256:abb19311d046240a`
- Page title: Sigo · Command palette
- Group: Desktop / Web
- Preview size: 1440 × 900
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `view` | enum | empty / results / spaces / spaces-switching / actions / inside / pane-name / pane-commands / labels-mixed / labels-similar / labels-long / labels-empty | "empty" |
| `explainerResults` | data | — | — |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| view=empty / results / spaces / spaces-switching / actions / inside | desktop | partial | 1 |
| view=empty / results / spaces / actions / inside | web | partial | 0 |
| view=pane-name | desktop | partial | 1 |
| view=pane-commands | desktop | partial | 0 |
| view=pane-name | web | partial | 1 |
| view=pane-commands | web | partial | 0 |
| view=labels-mixed / labels-similar / labels-long / labels-empty | desktop | partial | 1 |
| view=labels-mixed / labels-similar / labels-long / labels-empty | web | partial | 1 |

State screenshots (run `pnpm design:render DeskPalette` into `docs/design/export/DeskPalette/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| view=empty | dark | `DeskPalette/view-empty.dark.png` |
| view=empty | light | `DeskPalette/view-empty.light.png` |
| view=results | dark | `DeskPalette/view-results.dark.png` |
| view=results | light | `DeskPalette/view-results.light.png` |
| view=spaces | dark | `DeskPalette/view-spaces.dark.png` |
| view=spaces | light | `DeskPalette/view-spaces.light.png` |
| view=spaces-switching | dark | `DeskPalette/view-spaces-switching.dark.png` |
| view=spaces-switching | light | `DeskPalette/view-spaces-switching.light.png` |
| view=actions | dark | `DeskPalette/view-actions.dark.png` |
| view=actions | light | `DeskPalette/view-actions.light.png` |
| view=inside | dark | `DeskPalette/view-inside.dark.png` |
| view=inside | light | `DeskPalette/view-inside.light.png` |
| view=pane-name | dark | `DeskPalette/view-pane-name.dark.png` |
| view=pane-name | light | `DeskPalette/view-pane-name.light.png` |
| view=pane-commands | dark | `DeskPalette/view-pane-commands.dark.png` |
| view=pane-commands | light | `DeskPalette/view-pane-commands.light.png` |
| view=labels-mixed | dark | `DeskPalette/view-labels-mixed.dark.png` |
| view=labels-mixed | light | `DeskPalette/view-labels-mixed.light.png` |
| view=labels-similar | dark | `DeskPalette/view-labels-similar.dark.png` |
| view=labels-similar | light | `DeskPalette/view-labels-similar.light.png` |
| view=labels-long | dark | `DeskPalette/view-labels-long.dark.png` |
| view=labels-long | light | `DeskPalette/view-labels-long.light.png` |
| view=labels-empty | dark | `DeskPalette/view-labels-empty.dark.png` |
| view=labels-empty | light | `DeskPalette/view-labels-empty.light.png` |

## Shared components

- **DeskShell** (theme={{theme}}, explainer-entry={{explainerEntry}})

## Token

`--accent`, `--elevation-modal`, `--elevation-overlay`, `--fg`, `--fg-disabled`, `--fg-muted`, `--fg-on-popover`, `--fg-on-tile-`, `--fg-subtle`, `--fill-regular`, `--fill-scrim`, `--fill-selected`, `--fill-strong`, `--font-sans`, `--label-blue`, `--label-red`, `--label-yellow`, `--line-hair`, `--line-overlay`, `--line-overlay-divider`, `--radius-capsule`, `--radius-card`, `--radius-inner`, `--radius-panel`, `--radius-row`, `--radius-tile`, `--status-active`, `--status-attention`, `--surface-ground`, `--surface-popover`, `--tile-`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- component **DeskShell**
- div role=“dialog” aria-label=“Search”
  - svg
  - each `{{chips}}` as `c`
    - span role=“button” aria-label=“{{c.aria}}” “{{c.label}}”
  - label “Search”
  - input role=“combobox” aria-expanded=“{{resultsExpanded}}” type=“text” placeholder=“{{placeholder}}”
  - div role=“listbox” aria-label=“{{listLabel}}”
    - each `{{groups}}` as `g`
      - “{{g.label}}”
      - each `{{g.rows}}` as `r`
        - div role=“option” aria-selected=“{{r.selected}}”
          - “{{r.lead}}”
          - if `{{r.isPage}}`
            - svg
          - “{{r.pre}}”
          - “{{r.hit}}”
          - “{{r.post}}”
          - “{{r.metaPre}}”
          - “{{r.metaHit}}”
          - “{{r.metaPost}}”
          - “{{r.meta}}”
          - if `{{r.hasOpenCount}}` “{{r.openCount}}”
          - “{{r.kind}}”
          - kbd “{{r.kbd}}”
  - if `{{showEmpty}}`
    - div role=“status” “No results found”
  - if `{{showActions}}`
    - div role=“menu” aria-label=“Actions for sigo”
      - “sigo”
      - each `{{actions}}` as `a`
        - div role=“menuitem” aria-checked=“{{a.selected}}”
          - “{{a.label}}”
          - kbd “{{a.kbd}}”
      - div role=“separator”
      - “Search actions”
  - each `{{hintsLeft}}` as `h` “{{h}}”
  - each `{{hintsRight}}` as `h` “{{h}}”

## Copy

### Template

- “Search”
- “No results found”
- “Actions for sigo”
- “sigo”
- “Search actions”

### Script (default data and state-switched copy)

- “open Task”
- “open Tasks”
- “Payments ·”
- “Payments”
- “Label”
- “Results”
- “↑↓ Select”
- “↵ Open filtered All tasks”
- “esc Clear”
- “Search or run a command”
- “Recent, Needs you, and Favorites”
- “Recent”
- “H”
- “MacBook Pro · main”
- “Space”
- “R”
- “Reviewer”
- “Bot · reviewing PR 412”
- “Bot”
- “E”
- “Mac mini · feat/security-hardening”
- “SIGO-723 Project lifecycle”
- “Sigo · In progress”
- “Task”
- “Needs you”
- “claude — SIGO-13 wrap-up”
- “Waiting for reply · sigo”
- “Terminal”
- “Favorites”
- “B”
- “Add phone”
- “Command”
- “↵ Open”
- “⌘K Actions”
- “esc Close”
- “claude —”
- “SIG”
- “O-13 wrap-up”
- “O-723 Project lifecycle”
- “S”
- “Mac mini · Offline”
- “Sig”
- “n out”
- “⌘↵ Open in new window”
- “Who”
- “s a feature flag”
- “Explainer”
- “How a terminal reaches your phone”
- “Only one device”
- “s the terminal at a time”
- “SIGO-688 Hand over”
- “from the lock screen”
- “↵ Open at match”
- “Search Spaces”
- “Spaces”
- “Remove Spaces scope”
- “⌘P”
- “C”
- “MacBook Pro · develop”
- “MacBook Pro · main · Current”
- “⌘P Next”
- “Release ⌘ Open”
- “esc Cancel”
- “⌫ All results”
- “↵ Choose”
- “esc Back”
- “Search in sigo”
- “Leave sigo”
- “Tabs and terminals in sigo”
- “Tab 1 · main”
- “Waiting for reply”
- “codex — review”
- “In progress”
- “Tab 2 · web”
- “pnpm dev”
- “~/repos/github/sigoai/sigo”
- “⌘↵ Open in right pane”
- “codex — Review MR 769”
- “In progress · edgex-web”
- “Auth”
- “claude — Compare token formats”
- “Waiting for reply · cedar”
- “Token”
- “SIGO-701 Device”
- “Sigo · Planned”
- “Commands”
- “Remove Commands scope”
- “Rename”
- “SIGO-13 wrap-up”
- “Copy terminal ID”
- “Zoom”
- “Close”
- “(keep running)”
- “⌘W”
- “↵ Run”
- “Checkout”
- “Area”
- “PAY-40 Safari”
- “Payments · In progress”
- “PAY-46 Apple Pay on web”
- “Payments · Planned”
- “Bug”
- “Type”
- “needs reproduction”
- “Needs reproduction”
- “on a physical iPhone or iPad”
- “Stripe v2”
- “Open”
- “Open in new window”
- “New tab here”
- “⌘T”
- “⌘R”
- “Copy path”
- “⇧⌘C”
- “Add to Favorites”
- “⇧⌘F”
- “Close Space”
