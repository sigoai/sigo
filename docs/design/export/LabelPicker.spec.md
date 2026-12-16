<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Component · LabelPicker label picker (LabelPicker)

- Source: [LabelPicker.dc.html](../LabelPicker.dc.html)
- Source hash: `sha256:e0132e15ec3f9502`
- Page title: Component · LabelPicker label picker
- Group: Shared components
- Preview size: 400 × 560
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "light" |
| `state` | enum | open / groups / search / search-group / create / restore / empty / full | "open" |
| `labels` | data | — | — |
| `toggled` | data | — | — |
| `suggested` | data | — | — |
| `placed` | data | — | — |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| state=open / groups / search / search-group / create / restore / empty / full | desktop | not-started | 0 |
| state=open / groups / search / search-group / create / restore / empty / full | web | not-started | 0 |

State screenshots (run `pnpm design:render LabelPicker` into `docs/design/export/LabelPicker/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| state=open | dark | `LabelPicker/state-open.dark.png` |
| state=open | light | `LabelPicker/state-open.light.png` |
| state=groups | dark | `LabelPicker/state-groups.dark.png` |
| state=groups | light | `LabelPicker/state-groups.light.png` |
| state=search | dark | `LabelPicker/state-search.dark.png` |
| state=search | light | `LabelPicker/state-search.light.png` |
| state=search-group | dark | `LabelPicker/state-search-group.dark.png` |
| state=search-group | light | `LabelPicker/state-search-group.light.png` |
| state=create | dark | `LabelPicker/state-create.dark.png` |
| state=create | light | `LabelPicker/state-create.light.png` |
| state=restore | dark | `LabelPicker/state-restore.dark.png` |
| state=restore | light | `LabelPicker/state-restore.light.png` |
| state=empty | dark | `LabelPicker/state-empty.dark.png` |
| state=empty | light | `LabelPicker/state-empty.light.png` |
| state=full | dark | `LabelPicker/state-full.dark.png` |
| state=full | light | `LabelPicker/state-full.light.png` |

## Shared components

Does not reference shared components.

## Token

`--accent`, `--elevation-overlay`, `--fg`, `--fg-muted`, `--fg-on-accent`, `--fg-on-popover`, `--fg-on-primary`, `--fg-subtle`, `--fill-primary`, `--fill-regular`, `--fill-scrollbar-hover`, `--fill-selected`, `--font-sans`, `--label-blue`, `--label-gray`, `--label-green`, `--label-orange`, `--label-red`, `--label-teal`, `--label-violet`, `--label-yellow`, `--line-control`, `--line-overlay`, `--line-overlay-divider`, `--radius-capsule`, `--radius-card`, `--radius-inner`, `--radius-row`, `--surface-card`, `--surface-popover`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- div role=“dialog” aria-label=“Labels”
  - div role=“combobox” aria-label=“Search or create a label” aria-expanded=“true”
    - “{{query}}”
    - if `{{noQuery}}` “Search or create a label”
  - if `{{noQuery}}`
    - kbd “L”
  - if `{{hasQuery}}`
    - button aria-label=“Clear search” type=“button”
      - svg
  - if `{{hasList}}`
    - div role=“listbox” aria-label=“Labels”
      - each `{{sections}}` as `g`
        - div role=“group” aria-label=“{{g.label}}”
          - if `{{g.hasTitle}}`
            - “{{g.title}}”
            - if `{{g.single}}` “One per Task”
          - each `{{g.rows}}` as `r`
            - div role=“option” aria-label=“{{r.aria}}” aria-checked=“{{r.checked}}”
              - if `{{r.isChecked}}`
                - svg
              - “{{r.pre}}”
              - “{{r.hit}}”
              - “{{r.post}}”
              - if `{{r.hasMatch}}`
                - “{{r.matchPre}}”
                - “{{r.matchHit}}”
                - “{{r.matchPost}}”
              - if `{{r.hasTrail}}` “{{r.trail}}”
      - if `{{hasAction}}`
        - div role=“option”
          - svg
          - if `{{action.hasDot}}`
          - “{{action.verb}}”
          - “"{{query}}"”
          - if `{{action.hasTrail}}` “{{action.trail}}”
        - if `{{isFull}}`
          - p “This Workspace has 500 labels, the most it can have. Merge or delete some first.”
    - if `{{scrolled}}`
  - if `{{isEmpty}}`
    - “No labels yet”
    - “Type a name to create one, or start with a Type group. A Task can have one of these.”
    - each `{{starters}}` as `l` “{{l.name}}”
    - button type=“button” “Add starter labels”
  - if `{{hasAbout}}` “{{about}}”
  - button type=“button”
    - svg
    - “Manage labels…”

## Copy

### Template

- “Labels”
- “Search or create a label”
- “L”
- “Clear search”
- “One per Task”
- “"{{query}}"”
- “This Workspace has 500 labels, the most it can have. Merge or delete some first.”
- “No labels yet”
- “Type a name to create one, or start with a Type group. A Task can have one of these.”
- “Add starter labels”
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
- “UI copy”
- “Safari”
- “Bug”
- “Payouts”
- “Copy”
- “Bug,Safari”
- “Checkout,Accessibility”
- “Replaces”
- “, one per Task”
- “Refunds”
- “Feature”
- “Improvement”
- “Refund”
- “On this Task”
- “Suggested”
- “Recent”
- “Other labels”
- “Checkout”
- “… including the Apple Pay sheet.”
- “Matching labels”
- “Restore”
- “Create”
- “Archived”
- “M2.500 8a5.500 5.500 0 1 0 1.700-4M2.500 2.500v3h3”
- “M8 3v10M3 8h10”
- “Adds a new label to this Workspace and puts it on the Task.”
- “Money returned after a captured payment. Archived by Leen on Nov 12.”
- “No description”
