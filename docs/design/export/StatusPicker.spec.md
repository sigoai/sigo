<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Component · StatusPicker status picker (StatusPicker)

- Source: [StatusPicker.dc.html](../StatusPicker.dc.html)
- Source hash: `sha256:e67d5c25afa46b75`
- Page title: Component · StatusPicker status picker
- Group: Shared components
- Preview size: 400 × 720
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "light" |
| `state` | enum | menu / search / filter / role / delete / delete-role | "menu" |
| `placed` | data | — | — |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| state=menu / search / filter / role / delete / delete-role | desktop | partial | 1 |
| state=menu / search / filter / role / delete / delete-role | web | partial | 1 |

State screenshots (run `pnpm design:render StatusPicker` into `docs/design/export/StatusPicker/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| state=menu | dark | `StatusPicker/state-menu.dark.png` |
| state=menu | light | `StatusPicker/state-menu.light.png` |
| state=search | dark | `StatusPicker/state-search.dark.png` |
| state=search | light | `StatusPicker/state-search.light.png` |
| state=filter | dark | `StatusPicker/state-filter.dark.png` |
| state=filter | light | `StatusPicker/state-filter.light.png` |
| state=role | dark | `StatusPicker/state-role.dark.png` |
| state=role | light | `StatusPicker/state-role.light.png` |
| state=delete | dark | `StatusPicker/state-delete.dark.png` |
| state=delete | light | `StatusPicker/state-delete.light.png` |
| state=delete-role | dark | `StatusPicker/state-delete-role.dark.png` |
| state=delete-role | light | `StatusPicker/state-delete-role.light.png` |

## Shared components

Does not reference shared components.

## Token

`--accent`, `--elevation-overlay`, `--fg`, `--fg-muted`, `--fg-on-popover`, `--fg-on-primary`, `--fg-subtle`, `--fill-primary`, `--fill-regular`, `--fill-strong`, `--font-sans`, `--line-control`, `--line-overlay`, `--line-overlay-divider`, `--radius-capsule`, `--radius-card`, `--radius-inner`, `--surface-card`, `--surface-popover`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- div role=“dialog” aria-label=“{{dialogLabel}}”
  - div role=“combobox” aria-label=“{{placeholder}}” aria-expanded=“true”
    - “{{query}}”
    - if `{{noQuery}}` “{{placeholder}}”
  - if `{{hasQuery}}`
    - button aria-label=“Clear search” type=“button”
      - svg
  - div role=“listbox” aria-label=“Statuses”
    - each `{{sections}}` as `g`
      - div role=“group” aria-label=“{{g.name}}”
        - if `{{g.hasLine}}`
          - div role=“separator”
        - each `{{g.rows}}` as `r`
          - div role=“option” aria-label=“{{r.aria}}” aria-checked=“{{r.checked}}” aria-selected=“{{r.selected}}” title=“{{r.about}}”
            - if `{{isMulti}}`
              - if `{{r.isOn}}`
                - svg
            - if `{{r.s}}`
              - svg
            - “{{r.pre}}”
            - “{{r.hit}}”
            - “{{r.post}}”
            - if `{{r.hasCount}}` “{{r.count}}”
            - if `{{r.isCurrent}}`
              - svg role=“img” aria-label=“Current”
  - if `{{hasNote}}`
    - p
      - “{{outcome}}”
      - “{{why}}”
  - if `{{hasFooter}}`
    - button type=“button”
      - svg
      - “Manage statuses…”

## Copy

### Template

- “Clear search”
- “Statuses”
- “Current”
- “Manage statuses…”

### Script (default data and state-switched copy)

- “Backlog”
- “Planned”
- “Unstarted”
- “Next up”
- “In progress”
- “Started”
- “In review”
- “Changes requested”
- “Staging”
- “Accepted”
- “Completed”
- “Canceled”
- “Duplicate”
- “Worth doing some day. Nobody has planned it yet.”
- “Agreed to do, but not picked for this week.”
- “Picked for this week. Start these first.”
- “Someone or a Bot is working on it.”
- “A delivery waits for its reviewer.”
- “The reviewer asked for changes. Its Assignee picks it up again.”
- “Merged after review and on staging. Check it there before the release.”
- “The work is done and accepted, by review or by hand.”
- “The same work as another Task. Link to it.”
- “Open”
- “Over”
- “M”
- “0Z”
- “M8 8L8”
- “A”
- “Z”
- “M5.2 8.3l1.9 1.9 3.7-4.1”
- “M5.9 5.9l4.2 4.2M10.1 5.9l-4.2 4.2”
- “Change status…”
- “Filter by status”
- “Any started”
- “New Tasks start in…”
- “Only a status for work that has not started.”
- “Move 4 Tasks to…”
- “Move 2 Tasks to…”
- “Review requests go there too.”
- “Any not started”
- “Any canceled”
- “, current”
- “Tasks”
- “Whole categories”
- “Tasks move to”
- “You can undo it.”
- “Move”
- “Tasks to”
