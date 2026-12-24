<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Component · LabelPicker label picker (LabelPicker)

- Source: [LabelPicker.dc.html](../LabelPicker.dc.html)
- Source hash: `sha256:fe02a0271294c8d5`
- Page title: Component · LabelPicker label picker
- Group: Shared components
- Preview size: 400 × 560
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "light" |
| `state` | enum | open / groups / search / search-group / create / create-new / restore / empty / full / selection / filter / merge | "open" |
| `labels` | data | — | — |
| `toggled` | data | — | — |
| `suggested` | data | — | — |
| `counts` | data | — | — |
| `placed` | data | — | — |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| state=empty / groups / search-group | desktop | partial | 0 |
| state=restore | desktop | partial | 0 |
| state=merge | desktop | partial | 0 |
| state=empty / groups / search-group | web | partial | 0 |
| state=restore | web | partial | 0 |
| state=merge | web | partial | 0 |
| state=open / search / create / create-new / full | web | partial | 0 |
| state=selection | web | partial | 0 |
| state=open / search / create / create-new / full | desktop | partial | 0 |
| state=selection | desktop | partial | 0 |
| state=filter | desktop | not-started | 0 |
| state=filter | web | not-started | 0 |

State screenshots (run `pnpm design:render LabelPicker` into `docs/design/export/LabelPicker/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| state=empty | dark | `LabelPicker/state-empty.dark.png` |
| state=empty | light | `LabelPicker/state-empty.light.png` |
| state=groups | dark | `LabelPicker/state-groups.dark.png` |
| state=groups | light | `LabelPicker/state-groups.light.png` |
| state=search-group | dark | `LabelPicker/state-search-group.dark.png` |
| state=search-group | light | `LabelPicker/state-search-group.light.png` |
| state=restore | dark | `LabelPicker/state-restore.dark.png` |
| state=restore | light | `LabelPicker/state-restore.light.png` |
| state=merge | dark | `LabelPicker/state-merge.dark.png` |
| state=merge | light | `LabelPicker/state-merge.light.png` |
| state=open | dark | `LabelPicker/state-open.dark.png` |
| state=open | light | `LabelPicker/state-open.light.png` |
| state=search | dark | `LabelPicker/state-search.dark.png` |
| state=search | light | `LabelPicker/state-search.light.png` |
| state=create | dark | `LabelPicker/state-create.dark.png` |
| state=create | light | `LabelPicker/state-create.light.png` |
| state=create-new | dark | `LabelPicker/state-create-new.dark.png` |
| state=create-new | light | `LabelPicker/state-create-new.light.png` |
| state=full | dark | `LabelPicker/state-full.dark.png` |
| state=full | light | `LabelPicker/state-full.light.png` |
| state=selection | dark | `LabelPicker/state-selection.dark.png` |
| state=selection | light | `LabelPicker/state-selection.light.png` |
| state=filter | dark | `LabelPicker/state-filter.dark.png` |
| state=filter | light | `LabelPicker/state-filter.light.png` |

## Shared components

Does not reference shared components.

## Token

`--accent`, `--elevation-overlay`, `--fg`, `--fg-disabled`, `--fg-muted`, `--fg-on-popover`, `--fg-on-primary`, `--fg-subtle`, `--fill-primary`, `--fill-regular`, `--fill-scrollbar-hover`, `--fill-segment-on`, `--fill-strong`, `--font-sans`, `--label-blue`, `--label-gray`, `--label-green`, `--label-orange`, `--label-red`, `--label-teal`, `--label-violet`, `--label-yellow`, `--line-control`, `--line-overlay`, `--line-overlay-divider`, `--radius-capsule`, `--radius-card`, `--radius-inner`, `--surface-card`, `--surface-popover`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- div role=“dialog” aria-label=“{{dialogLabel}}”
  - div role=“combobox” aria-label=“{{placeholder}}” aria-expanded=“{{expanded}}”
    - “{{query}}”
    - if `{{noQuery}}` “{{placeholder}}”
  - if `{{hasQuery}}`
    - button aria-label=“Clear search” type=“button”
      - svg
  - if `{{matches}}`
    - div role=“radiogroup” aria-label=“Match”
      - each `{{matches}}` as `m`
        - button role=“radio” aria-checked=“{{m.on}}” type=“button”
          - “{{m.name}}”
          - “{{m.count}}”
  - if `{{hasList}}`
    - div role=“listbox” aria-label=“Labels”
      - each `{{sections}}` as `g`
        - div role=“group” aria-label=“{{g.label}}”
          - if `{{g.hasTitle}}` “{{g.title}}”
          - each `{{g.rows}}` as `r`
            - div role=“option” aria-label=“{{r.aria}}” aria-checked=“{{r.checked}}” title=“{{r.about}}”
              - if `{{hasMarks}}`
                - if `{{r.hasIcon}}`
                  - svg
              - “{{r.pre}}”
              - “{{r.hit}}”
              - “{{r.post}}”
              - if `{{r.hasMatch}}`
                - “{{r.matchPre}}”
                - “{{r.matchHit}}”
                - “{{r.matchPost}}”
              - if `{{r.hasTrail}}` “{{r.trail}}”
              - if `{{r.hasCount}}` “{{r.count}}”
      - if `{{hasAction}}`
        - if `{{hasSimilar}}`
        - div role=“option”
          - svg
          - if `{{action.hasDot}}`
          - “{{action.verb}} “{{query}}””
          - if `{{action.hasTrail}}` “{{action.trail}}”
        - if `{{isFull}}`
          - p “500 labels is the most a Workspace can have. Delete or merge some first.”
    - if `{{scrolled}}`
  - if `{{isEmpty}}`
    - “No labels yet”
    - “Type a name to create one, or start with these three.”
    - each `{{starters}}` as `l` “{{l.name}}”
    - button type=“button” “Add these labels”
  - if `{{hasAbout}}`
    - p “{{outcome}}”
  - if `{{hasFooter}}`
    - button type=“button”
      - svg
      - “Manage labels…”

## Copy

### Template

- “Clear search”
- “Match”
- “Labels”
- “{{action.verb}} “{{query}}””
- “500 labels is the most a Workspace can have. Delete or merge some first.”
- “No labels yet”
- “Type a name to create one, or start with these three.”
- “Add these labels”
- “Manage labels…”

### Script (default data and state-switched copy)

- “Type”
- “Something that should work does not.”
- “Something people could not do before.”
- “Makes something that already works better.”
- “Area”
- “The cart, the payment form, and the pay button.”
- “Webhooks, queues, renderers, and deploys.”
- “Money sent to merchants, and the reports they download.”
- “Keyboard, screen reader, or contrast problems.”
- “Words people read in the product or in email.”
- “Needs reproduction on a physical iPhone or iPad”
- “Someone has to see it happen on real hardware before work starts. Say which device and system version in a comment.”
- “Money going back to a customer, in part or in full.”
- “Only happens in Safari, including the Apple Pay sheet.”
- “Tech debt”
- “Nothing visible changes, but later work gets easier.”
- “Nobody has looked at this yet. Remove it once someone has.”
- “Bugs”
- “Bug:4,Checkout:3,Safari:3,Feature:2,Payouts:2,Needs reproduction on a physical iPhone or iPad:1,Refund:1”
- “Bug:4,Checkout:3,Copy:1,Feature:2,Improvement:1,Infra:2,Needs reproduction on a physical iPhone or iPad:1,Payouts:3,Refund:1,Safari:3”
- “Bug,Safari”
- “Bug,Checkout”
- “Safari”
- “Bug”
- “Checkout,Accessibility”
- “Replaces”
- “Adds to”
- “Removes from”
- “None of”
- “Similar name”
- “M4 8h8”
- “M3.5 8.5 6.5 11.5 12.5 4.5”
- “, on”
- “Tasks”
- “, one per Task”
- “Refunds”
- “Subscriptions”
- “Feature”
- “Payouts”
- “Improvement”
- “Refund”
- “Checkout”
- “Labels”
- “On these Tasks”
- “On this Task”
- “open Tasks”
- “No labels”
- “Any Area”
- “Any Type”
- “Suggested”
- “All labels”
- “… including the Apple Pay sheet.”
- “Matching labels”
- “Restore”
- “Create”
- “Archived Nov 12”
- “M2.500 8a5.500 5.500 0 1 0 1.700-4M2.500 2.500v3h3”
- “M8 3v10M3 8h10”
- “Tasks with”
- “will show”
- “is deleted.”
- “Filter by label”
- “Merge”
- “into…”
- “Search or create a label”
- “Labels on”
- “Any of”
- “All of”
