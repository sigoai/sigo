<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Component · AssigneePicker who has a Task (AssigneePicker)

- Source: [AssigneePicker.dc.html](../AssigneePicker.dc.html)
- Source hash: `sha256:6a1a2fae8b027279`
- Page title: Component · AssigneePicker who has a Task
- Group: Shared components
- Preview size: 480 × 420
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "light" |
| `state` | enum | unassigned / me / other / former / search / no-match / guest-match / several / filter / bots / confirm-unassign / confirm-assign / confirm-several / confirm-end | "unassigned" |
| `placed` | data | — | — |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| state=unassigned / me / other / search / no-match / guest-match / several / filter | desktop | partial | 1 |
| state=former / bots | desktop | not-started | 0 |
| state=confirm-unassign / confirm-assign / confirm-several / confirm-end | desktop | partial | 1 |
| state=unassigned / me / other / search / no-match / guest-match / several / filter | web | partial | 1 |
| state=former / bots | web | not-started | 0 |
| state=confirm-unassign / confirm-assign / confirm-several / confirm-end | web | partial | 1 |
| state=unassigned / me / other / former / search / no-match / guest-match / several / filter / bots / confirm-unassign / confirm-assign / confirm-several / confirm-end | desktop | not-started | 0 |
| state=unassigned / me / other / former / search / no-match / guest-match / several / filter / bots / confirm-unassign / confirm-assign / confirm-several / confirm-end | web | not-started | 0 |

State screenshots (run `pnpm design:render AssigneePicker` into `docs/design/export/AssigneePicker/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| state=unassigned | dark | `AssigneePicker/state-unassigned.dark.png` |
| state=unassigned | light | `AssigneePicker/state-unassigned.light.png` |
| state=me | dark | `AssigneePicker/state-me.dark.png` |
| state=me | light | `AssigneePicker/state-me.light.png` |
| state=other | dark | `AssigneePicker/state-other.dark.png` |
| state=other | light | `AssigneePicker/state-other.light.png` |
| state=search | dark | `AssigneePicker/state-search.dark.png` |
| state=search | light | `AssigneePicker/state-search.light.png` |
| state=no-match | dark | `AssigneePicker/state-no-match.dark.png` |
| state=no-match | light | `AssigneePicker/state-no-match.light.png` |
| state=guest-match | dark | `AssigneePicker/state-guest-match.dark.png` |
| state=guest-match | light | `AssigneePicker/state-guest-match.light.png` |
| state=several | dark | `AssigneePicker/state-several.dark.png` |
| state=several | light | `AssigneePicker/state-several.light.png` |
| state=filter | dark | `AssigneePicker/state-filter.dark.png` |
| state=filter | light | `AssigneePicker/state-filter.light.png` |
| state=former | dark | `AssigneePicker/state-former.dark.png` |
| state=former | light | `AssigneePicker/state-former.light.png` |
| state=bots | dark | `AssigneePicker/state-bots.dark.png` |
| state=bots | light | `AssigneePicker/state-bots.light.png` |
| state=confirm-unassign | dark | `AssigneePicker/state-confirm-unassign.dark.png` |
| state=confirm-unassign | light | `AssigneePicker/state-confirm-unassign.light.png` |
| state=confirm-assign | dark | `AssigneePicker/state-confirm-assign.dark.png` |
| state=confirm-assign | light | `AssigneePicker/state-confirm-assign.light.png` |
| state=confirm-several | dark | `AssigneePicker/state-confirm-several.dark.png` |
| state=confirm-several | light | `AssigneePicker/state-confirm-several.light.png` |
| state=confirm-end | dark | `AssigneePicker/state-confirm-end.dark.png` |
| state=confirm-end | light | `AssigneePicker/state-confirm-end.light.png` |

## Shared components

- **MarkIcon** (theme={{theme}}, platform=desk, who={{r.who.who}}, letter={{r.who.letter}}, size=18)

## Token

`--accent`, `--danger`, `--elevation-modal`, `--elevation-overlay`, `--fg`, `--fg-muted`, `--fg-on-danger`, `--fg-on-popover`, `--fg-on-primary`, `--fg-subtle`, `--fill-primary`, `--fill-regular`, `--fill-strong`, `--font-sans`, `--line`, `--line-control`, `--line-overlay`, `--line-overlay-divider`, `--radius-capsule`, `--radius-card`, `--radius-inner`, `--radius-panel`, `--surface-card`, `--surface-float`, `--surface-popover`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- if `{{picker}}`
  - div role=“dialog” aria-label=“{{picker.label}}”
    - div role=“combobox” aria-label=“{{picker.placeholder}}” aria-expanded=“true”
      - “{{picker.query}}”
      - if `{{picker.noQuery}}` “{{picker.placeholder}}”
    - if `{{picker.query}}`
      - button aria-label=“Clear search” type=“button”
        - svg
    - div role=“listbox” aria-label=“People”
      - each `{{picker.rows}}` as `r`
        - if `{{r.line}}`
          - div role=“separator”
        - div role=“option” aria-label=“{{r.aria}}” aria-selected=“{{r.on}}”
          - if `{{r.check}}`
            - if `{{r.isOn}}`
              - svg
          - if `{{r.who}}`
            - component **MarkIcon**
          - if `{{r.nobody}}`
            - svg
          - “{{r.pre}}”
          - “{{r.hit}}”
          - “{{r.post}}”
          - “{{r.note}}”
          - if `{{r.current}}`
            - svg role=“img” aria-label=“Current”
      - if `{{picker.none}}`
        - p role=“status” “{{picker.none}}”
- if `{{ask}}`
  - section role=“alertdialog” aria-label=“{{ask.title}}” aria-modal=“true”
    - h2 “{{ask.title}}”
    - p “{{ask.text}}”
    - footer
      - button type=“button” “Cancel”
      - button type=“button”
        - “{{ask.action}}”
        - “⌘⏎”

## Copy

### Template

- “Clear search”
- “People”
- “Current”
- “Cancel”
- “⌘⏎”

### Script (default data and state-switched copy)

- “Iris”
- “Cloud computer”
- “PR acceptance”
- “MacBook Pro”
- “Sentry on-call”
- “Mac mini”
- “Assign to me”
- “Ana”
- “Leen”
- “Noor”
- “Nobody in Payments has that name.”
- “Sam is a Guest. Guests cannot be assigned.”
- “Assign 8 Tasks”
- “Assign 8 Tasks to…”
- “Filter by Assignee”
- “Me”
- “Unassigned”
- “, current”
- “You”
- “Ken”
- “Mei”
- “Former member”
- “Unassign”
- “Assignee”
- “Assign to…”
- “Sigo does not stop the agent, and its files stay there.”
- “Unassign PAY-39?”
- “This ends the work of Claude Code on Leen’s MacBook.”
- “Assign PAY-39 to Mei?”
- “Assign to Mei”
- “Assign 8 Tasks to Mei?”
- “This ends the work of Claude Code on Leen’s MacBook for PAY-39.”
- “End the work on PAY-39?”
- “End work”
- “Claude Code on Leen’s MacBook can no longer report on it.”
