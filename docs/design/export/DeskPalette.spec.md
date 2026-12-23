<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · ⌘K command palette (DeskPalette)

- Source: [DeskPalette.dc.html](../DeskPalette.dc.html)
- Source hash: `sha256:516ee3d77645eea1`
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
| view=pane-name | desktop | partial | 0 |
| view=pane-commands | desktop | partial | 0 |
| view=labels-mixed / labels-similar / labels-long / labels-empty | desktop | partial | 0 |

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

`--accent`, `--elevation-modal`, `--elevation-overlay`, `--fg`, `--fg-disabled`, `--fg-muted`, `--fg-on-popover`, `--fg-on-tile-3`, `--fg-subtle`, `--fill-regular`, `--fill-scrim`, `--fill-selected`, `--fill-strong`, `--font-sans`, `--label-blue`, `--label-red`, `--label-yellow`, `--line-hair`, `--line-overlay`, `--line-overlay-divider`, `--radius-capsule`, `--radius-card`, `--radius-inner`, `--radius-panel`, `--radius-row`, `--radius-tile`, `--status-active`, `--status-attention`, `--surface-ground`, `--surface-popover`, `--tile-3`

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
          - if `{{r.path}}`
            - svg
          - if `{{r.img}}`
            - img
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

- “M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.900a2 2 0 0 1-1.690-.900L9.600 3.900A2 2 0 0 0 7.930 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2z”
- “m4 17 6-6-6-6m8 14h8”
- “data:image/svg+xml;base64,PHN2ZyBoZWlnaHQ9IjFlbSIgc3R5bGU9ImZsZXg6bm9uZTtsaW5lLWhlaWdodDoxIiB2aWV3Qm94PSIwIDAgMjQgMjQiIHdpZHRoPSIxZW0iIHhtbG5zPSJodHRwOi8vd3d3LnczLm9yZy8yMDAwL3N2ZyI+PHRpdGxlPkNsYXVkZSBDb2RlPC90aXRsZT48cGF0aCBjbGlwLXJ1bGU9ImV2ZW5vZGQiIGQ9Ik0yMC45OTggMTAuOTQ5SDI0djMuMTAyaC0zdjMuMDI4aC0xLjQ4N1YyMEgxOHYtMi45MjFoLTEuNDg3VjIwSDE1di0yLjkyMUg5VjIwSDcuNDg4di0yLjkyMUg2VjIwSDQuNDg3di0yLjkyMUgzVjE0LjA1SDBWMTAuOTVoM1Y1aDE3Ljk5OHY1Ljk0OXpNNiAxMC45NDloMS40ODhWOC4xMDJINnYyLjg0N3ptMTAuNTEgMEgxOFY4LjEwMmgtMS40OXYyLjg0N3oiIGZpbGw9IiNEOTc3NTciIGZpbGwtcnVsZT0iZXZlbm9kZCI+PC9wYXRoPjwvc3ZnPg==”
- “data:image/svg+xml;base64,PHN2ZyBoZWlnaHQ9IjFlbSIgc3R5bGU9ImZsZXg6bm9uZTtsaW5lLWhlaWdodDoxIiB2aWV3Qm94PSIyIDIgMjAgMjAiIHdpZHRoPSIxZW0iIHhtbG5zPSJodHRwOi8vd3d3LnczLm9yZy8yMDAwL3N2ZyI+PHRpdGxlPkNvZGV4PC90aXRsZT48cGF0aCBkPSJNOS4wNjQgMy4zNDRhNC41NzggNC41NzggMCAwMTIuMjg1LS4zMTJjMSAuMTE1IDEuODkxLjU0IDIuNjczIDEuMjc1LjAxLjAxLjAyNC4wMTcuMDM3LjAyMWEuMDkuMDkgMCAwMC4wNDMgMCA0LjU1IDQuNTUgMCAwMTMuMDQ2LjI3NWwuMDQ3LjAyMi4xMTYuMDU3YTQuNTgxIDQuNTgxIDAgMDEyLjE4OCAyLjM5OWMuMjA5LjUxLjMxMyAxLjA0MS4zMTUgMS41OTVhNC4yNCA0LjI0IDAgMDEtLjEzNCAxLjIyMy4xMjMuMTIzIDAgMDAuMDMuMTE1Yy41OTQuNjA3Ljk4OCAxLjMzIDEuMTgzIDIuMTcuMjg5IDEuNDI1LS4wMDcgMi43MS0uODg3IDMuODU0bC0uMTM2LjE2NmE0LjU0OCA0LjU0OCAwIDAxLTIuMjAxIDEuMzg4LjEyMy4xMjMgMCAwMC0uMDgxLjA3NmMtLjE5MS41NTEtLjM4MyAxLjAyMy0uNzQgMS40OTQtLjkgMS4xODctMi4yMjIgMS44NDYtMy43MTEgMS44MzgtMS4xODctLjAwNi0yLjIzOS0uNDQtMy4xNTctMS4zMDJhLjEwNy4xMDcgMCAwMC0uMTA1LS4wMjRjLS4zODguMTI1LS43OC4xNDMtMS4yMDQuMTM4YTQuNDQxIDQuNDQxIDAgMDEtMS45NDUtLjQ2NiA0LjU0NCA0LjU0NCAwIDAxLTEuNjEtMS4zMzVjLS4xNTItLjIwMi0uMzAzLS4zOTItLjQxNC0uNjE3YTUuODEgNS44MSAwIDAxLS4zNy0uOTYxIDQuNTgyIDQuNTgyIDAgMDEtLjAxNC0yLjI5OC4xMjQuMTI0IDAgMDAuMDA2LS4wNTYuMDg1LjA4NSAwIDAwLS4wMjctLjA0OCA0LjQ2NyA0LjQ2NyAwIDAxLTEuMDM0LTEuNjUxIDMuODk2IDMuODk2IDAgMDEtLjI1MS0xLjE5MiA1LjE4OSA1LjE4OSAwIDAxLjE0MS0xLjZjLjMzNy0xLjExMi45ODItMS45ODUgMS45MzMtMi42MTguMjEyLS4xNDEuNDEzLS4yNTEuNjAxLS4zMy4yMTUtLjA4OS40My0uMTY0LjY0Ni0uMjI3YS4wOTguMDk4IDAgMDAuMDY1LS4wNjYgNC41MSA0LjUxIDAgMDEuODI5LTEuNjE1IDQuNTM1IDQuNTM1IDAgMDExLjgzNy0xLjM4OHptMy40ODIgMTAuNTY1YS42MzcuNjM3IDAgMDAwIDEuMjcyaDMuNjM2YS42MzcuNjM3IDAgMTAwLTEuMjcyaC0zLjYzNnpNOC40NjIgOS4yM2EuNjM3LjYzNyAwIDAwLTEuMTA2LjYzMWwxLjI3MiAyLjIyNC0xLjI2NiAyLjEzNmEuNjM2LjYzNiAwIDEwMS4wOTUuNjQ5bDEuNDU0LTIuNDU1YS42MzYuNjM2IDAgMDAuMDA1LS42NEw4LjQ2MiA5LjIzeiIgZmlsbD0idXJsKCNsb2JlLWljb25zLWNvZGV4LV9SXzBfKSI+PC9wYXRoPjxkZWZzPjxsaW5lYXJHcmFkaWVudCBncmFkaWVudFVuaXRzPSJ1c2VyU3BhY2VPblVzZSIgaWQ9ImxvYmUtaWNvbnMtY29kZXgtX1JfMF8iIHgxPSIxMiIgeDI9IjEyIiB5MT0iMyIgeTI9IjIxIj48c3RvcCBzdG9wLWNvbG9yPSIjQjFBN0ZGIj48L3N0b3A+PHN0b3Agb2Zmc2V0PSIuNSIgc3RvcC1jb2xvcj0iIzdBOURGRiI+PC9zdG9wPjxzdG9wIG9mZnNldD0iMSIgc3RvcC1jb2xvcj0iIzM5NDFGRiI+PC9zdG9wPjwvbGluZWFyR3JhZGllbnQ+PC9kZWZzPjwvc3ZnPg==”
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
- “MacBook Pro · main”
- “Space”
- “R”
- “Reviewer”
- “Bot · reviewing PR 412”
- “Bot”
- “Mac mini · feat/security-hardening”
- “SIGO-723 Project lifecycle”
- “Sigo · In progress”
- “Task”
- “Needs you”
- “claude — SIGO-13 wrap-up”
- “Waiting for reply · sigo”
- “Terminal”
- “Favorites”
- “Add phone”
- “Command”
- “↵ Open”
- “⌘K Actions”
- “esc Close”
- “claude —”
- “SIG”
- “O-13 wrap-up”
- “O-723 Project lifecycle”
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
- “Terminals in sigo”
- “Side by side”
- “Waiting for reply”
- “codex — review”
- “In progress”
- “On its own”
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
- “Resize”
- “Requires a resizable split”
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
- “New terminal here”
- “⌘T”
- “⌘R”
- “Copy path”
- “⇧⌘C”
- “Add to Favorites”
- “⇧⌘F”
- “Close Space”
