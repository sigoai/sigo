<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Component · StatusPicker status picker (StatusPicker)

- Source: [StatusPicker.dc.html](../StatusPicker.dc.html)
- Source hash: `sha256:f66ab528621a4655`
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
| state=menu / search / filter / role / delete / delete-role | desktop | not-started | 0 |
| state=menu / search / filter / role / delete / delete-role | web | not-started | 0 |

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

`--accent`, `--elevation-overlay`, `--fg`, `--fg-muted`, `--fg-on-popover`, `--fg-on-primary`, `--fg-subtle`, `--fill-primary`, `--fill-regular`, `--fill-selected`, `--font-sans`, `--line-control`, `--line-overlay`, `--line-overlay-divider`, `--radius-capsule`, `--radius-card`, `--radius-inner`, `--radius-row`, `--surface-card`, `--surface-popover`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- div role=“dialog” aria-label=“{{dialogLabel}}”
  - div role=“combobox” aria-label=“{{placeholder}}” aria-expanded=“true”
    - “{{query}}”
    - if `{{noQuery}}` “{{placeholder}}”
  - if `{{hasKeycap}}`
    - kbd “S”
  - if `{{hasQuery}}`
    - button aria-label=“Clear search” type=“button”
      - svg
  - div role=“listbox” aria-label=“Statuses”
    - each `{{sections}}` as `g`
      - div role=“group” aria-label=“{{g.name}}”
        - if `{{g.isTitle}}` “{{g.name}}”
        - if `{{g.isOption}}`
          - div role=“option” aria-label=“Any {{g.name}} status, {{g.count}} Tasks” aria-checked=“{{g.checked}}”
            - if `{{g.isOn}}`
              - svg
            - “{{g.name}}”
            - “{{g.count}}”
        - each `{{g.rows}}` as `r`
          - div role=“option” aria-label=“{{r.aria}}” aria-checked=“{{r.checked}}” aria-selected=“{{r.selected}}”
            - if `{{isMulti}}`
              - if `{{r.isOn}}`
                - svg
            - svg
            - “{{r.pre}}”
            - “{{r.hit}}”
            - “{{r.post}}”
            - if `{{r.hasMatch}}`
              - “{{r.matchPre}}”
              - “{{r.matchHit}}”
              - “{{r.matchPost}}”
            - if `{{r.hasCount}}` “{{r.count}}”
            - if `{{r.isCurrent}}`
              - svg role=“img” aria-label=“Current”
  - if `{{hasWhy}}`
    - p “{{why}}”
  - “{{outcome}}”
  - “{{about}}”
  - if `{{hasFooter}}`
    - button type=“button”
      - svg
      - “Manage statuses…”

## Copy

### Template

- “S”
- “Clear search”
- “Statuses”
- “Any {{g.name}} status, {{g.count}} Tasks”
- “Current”
- “Manage statuses…”

### Script (default data and state-switched copy)

- “Backlog”
- “Worth doing some day. Nobody has planned it yet.”
- “Planned”
- “Unstarted”
- “Agreed to do, but not picked for this week.”
- “New Tasks”
- “Next up”
- “Picked for this week. Start these first.”
- “In progress”
- “Started”
- “Someone or a Bot is working on it.”
- “Delegated work”
- “In review”
- “A delivery waits for its reviewer.”
- “Review requests”
- “Changes requested”
- “The reviewer asked for changes. The owner picks it up again.”
- “Change requests”
- “Staging”
- “Merged after review and on staging. Check it there before the release.”
- “Accepted”
- “Completed”
- “The work is done and accepted, by review or by hand.”
- “Accepted work”
- “Canceled”
- “Canceled Tasks”
- “Duplicate”
- “The same work as another Task. Link to it.”
- “Duplicates”
- “M”
- “0Z”
- “M8 8L8”
- “A”
- “Z”
- “M5.2 8.3l1.9 1.9 3.7-4.1”
- “M5.9 5.9l4.2 4.2M10.1 5.9l-4.2 4.2”
- “Change status…”
- “Filter by status”
- “New Tasks start in…”
- “New Tasks can only start in a Backlog or Unstarted status.”
- “Move 4 Tasks to…”
- “Move 2 Tasks to…”
- “It holds Review requests, so it can only go to a Started status.”
- “, current”
- “Tasks”
- “Tasks in”
- “will show”
- “go there too.”
- “is deleted, and Undo brings it back.”
- “Move”
- “Tasks to”
