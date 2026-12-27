<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · Workspace settings · Labels (DeskWorkspaceLabels)

- Source: [DeskWorkspaceLabels.dc.html](../DeskWorkspaceLabels.dc.html)
- Source hash: `sha256:647bc728b2f17d26`
- Page title: Desktop · Workspace settings · Labels
- Group: Desktop / Web
- Preview size: 1440 × 900
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "light" |
| `platform` | enum | desktop / web | "desktop" |
| `state` | enum | active / filter / no-match / create / edit / name-taken / menu / move-to-group / merge / group-menu / new-group / archived / deleted / restore-name / empty / merged / label-archived / label-deleted / group-one / group-deleted / undo-refused | "active" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| state=active / filter / no-match / create / edit / menu, platform=desktop | desktop | partial | 2 |
| state=name-taken, platform=desktop | desktop | partial | 1 |
| state=empty / move-to-group / group-menu / new-group / group-one / group-deleted, platform=desktop | desktop | partial | 1 |
| state=archived / deleted / restore-name / label-archived / label-deleted, platform=desktop | desktop | partial | 1 |
| state=merge / merged / undo-refused, platform=desktop | desktop | partial | 1 |
| state=active / filter / no-match / create / edit / menu, platform=web | web | partial | 2 |
| state=name-taken, platform=web | web | partial | 1 |
| state=empty / move-to-group / group-menu / new-group / group-one / group-deleted, platform=web | web | partial | 1 |
| state=archived / deleted / restore-name / label-archived / label-deleted, platform=web | web | partial | 1 |
| state=merge / merged / undo-refused, platform=web | web | partial | 1 |

State screenshots (run `pnpm design:render DeskWorkspaceLabels` into `docs/design/export/DeskWorkspaceLabels/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| platform=desktop, state=active | dark | `DeskWorkspaceLabels/platform-desktop__state-active.dark.png` |
| platform=desktop, state=active | light | `DeskWorkspaceLabels/platform-desktop__state-active.light.png` |
| platform=desktop, state=filter | dark | `DeskWorkspaceLabels/platform-desktop__state-filter.dark.png` |
| platform=desktop, state=filter | light | `DeskWorkspaceLabels/platform-desktop__state-filter.light.png` |
| platform=desktop, state=no-match | dark | `DeskWorkspaceLabels/platform-desktop__state-no-match.dark.png` |
| platform=desktop, state=no-match | light | `DeskWorkspaceLabels/platform-desktop__state-no-match.light.png` |
| platform=desktop, state=create | dark | `DeskWorkspaceLabels/platform-desktop__state-create.dark.png` |
| platform=desktop, state=create | light | `DeskWorkspaceLabels/platform-desktop__state-create.light.png` |
| platform=desktop, state=edit | dark | `DeskWorkspaceLabels/platform-desktop__state-edit.dark.png` |
| platform=desktop, state=edit | light | `DeskWorkspaceLabels/platform-desktop__state-edit.light.png` |
| platform=desktop, state=menu | dark | `DeskWorkspaceLabels/platform-desktop__state-menu.dark.png` |
| platform=desktop, state=menu | light | `DeskWorkspaceLabels/platform-desktop__state-menu.light.png` |
| platform=desktop, state=name-taken | dark | `DeskWorkspaceLabels/platform-desktop__state-name-taken.dark.png` |
| platform=desktop, state=name-taken | light | `DeskWorkspaceLabels/platform-desktop__state-name-taken.light.png` |
| platform=desktop, state=empty | dark | `DeskWorkspaceLabels/platform-desktop__state-empty.dark.png` |
| platform=desktop, state=empty | light | `DeskWorkspaceLabels/platform-desktop__state-empty.light.png` |
| platform=desktop, state=move-to-group | dark | `DeskWorkspaceLabels/platform-desktop__state-move-to-group.dark.png` |
| platform=desktop, state=move-to-group | light | `DeskWorkspaceLabels/platform-desktop__state-move-to-group.light.png` |
| platform=desktop, state=group-menu | dark | `DeskWorkspaceLabels/platform-desktop__state-group-menu.dark.png` |
| platform=desktop, state=group-menu | light | `DeskWorkspaceLabels/platform-desktop__state-group-menu.light.png` |
| platform=desktop, state=new-group | dark | `DeskWorkspaceLabels/platform-desktop__state-new-group.dark.png` |
| platform=desktop, state=new-group | light | `DeskWorkspaceLabels/platform-desktop__state-new-group.light.png` |
| platform=desktop, state=group-one | dark | `DeskWorkspaceLabels/platform-desktop__state-group-one.dark.png` |
| platform=desktop, state=group-one | light | `DeskWorkspaceLabels/platform-desktop__state-group-one.light.png` |
| platform=desktop, state=group-deleted | dark | `DeskWorkspaceLabels/platform-desktop__state-group-deleted.dark.png` |
| platform=desktop, state=group-deleted | light | `DeskWorkspaceLabels/platform-desktop__state-group-deleted.light.png` |
| platform=desktop, state=archived | dark | `DeskWorkspaceLabels/platform-desktop__state-archived.dark.png` |
| platform=desktop, state=archived | light | `DeskWorkspaceLabels/platform-desktop__state-archived.light.png` |
| platform=desktop, state=deleted | dark | `DeskWorkspaceLabels/platform-desktop__state-deleted.dark.png` |
| platform=desktop, state=deleted | light | `DeskWorkspaceLabels/platform-desktop__state-deleted.light.png` |
| platform=desktop, state=restore-name | dark | `DeskWorkspaceLabels/platform-desktop__state-restore-name.dark.png` |
| platform=desktop, state=restore-name | light | `DeskWorkspaceLabels/platform-desktop__state-restore-name.light.png` |
| platform=desktop, state=label-archived | dark | `DeskWorkspaceLabels/platform-desktop__state-label-archived.dark.png` |
| platform=desktop, state=label-archived | light | `DeskWorkspaceLabels/platform-desktop__state-label-archived.light.png` |
| platform=desktop, state=label-deleted | dark | `DeskWorkspaceLabels/platform-desktop__state-label-deleted.dark.png` |
| platform=desktop, state=label-deleted | light | `DeskWorkspaceLabels/platform-desktop__state-label-deleted.light.png` |
| platform=desktop, state=merge | dark | `DeskWorkspaceLabels/platform-desktop__state-merge.dark.png` |
| platform=desktop, state=merge | light | `DeskWorkspaceLabels/platform-desktop__state-merge.light.png` |
| platform=desktop, state=merged | dark | `DeskWorkspaceLabels/platform-desktop__state-merged.dark.png` |
| platform=desktop, state=merged | light | `DeskWorkspaceLabels/platform-desktop__state-merged.light.png` |
| platform=desktop, state=undo-refused | dark | `DeskWorkspaceLabels/platform-desktop__state-undo-refused.dark.png` |
| platform=desktop, state=undo-refused | light | `DeskWorkspaceLabels/platform-desktop__state-undo-refused.light.png` |
| platform=web, state=active | dark | `DeskWorkspaceLabels/platform-web__state-active.dark.png` |
| platform=web, state=active | light | `DeskWorkspaceLabels/platform-web__state-active.light.png` |
| platform=web, state=filter | dark | `DeskWorkspaceLabels/platform-web__state-filter.dark.png` |
| platform=web, state=filter | light | `DeskWorkspaceLabels/platform-web__state-filter.light.png` |
| platform=web, state=no-match | dark | `DeskWorkspaceLabels/platform-web__state-no-match.dark.png` |
| platform=web, state=no-match | light | `DeskWorkspaceLabels/platform-web__state-no-match.light.png` |
| platform=web, state=create | dark | `DeskWorkspaceLabels/platform-web__state-create.dark.png` |
| platform=web, state=create | light | `DeskWorkspaceLabels/platform-web__state-create.light.png` |
| platform=web, state=edit | dark | `DeskWorkspaceLabels/platform-web__state-edit.dark.png` |
| platform=web, state=edit | light | `DeskWorkspaceLabels/platform-web__state-edit.light.png` |
| platform=web, state=menu | dark | `DeskWorkspaceLabels/platform-web__state-menu.dark.png` |
| platform=web, state=menu | light | `DeskWorkspaceLabels/platform-web__state-menu.light.png` |
| platform=web, state=name-taken | dark | `DeskWorkspaceLabels/platform-web__state-name-taken.dark.png` |
| platform=web, state=name-taken | light | `DeskWorkspaceLabels/platform-web__state-name-taken.light.png` |
| platform=web, state=empty | dark | `DeskWorkspaceLabels/platform-web__state-empty.dark.png` |
| platform=web, state=empty | light | `DeskWorkspaceLabels/platform-web__state-empty.light.png` |
| platform=web, state=move-to-group | dark | `DeskWorkspaceLabels/platform-web__state-move-to-group.dark.png` |
| platform=web, state=move-to-group | light | `DeskWorkspaceLabels/platform-web__state-move-to-group.light.png` |
| platform=web, state=group-menu | dark | `DeskWorkspaceLabels/platform-web__state-group-menu.dark.png` |
| platform=web, state=group-menu | light | `DeskWorkspaceLabels/platform-web__state-group-menu.light.png` |
| platform=web, state=new-group | dark | `DeskWorkspaceLabels/platform-web__state-new-group.dark.png` |
| platform=web, state=new-group | light | `DeskWorkspaceLabels/platform-web__state-new-group.light.png` |
| platform=web, state=group-one | dark | `DeskWorkspaceLabels/platform-web__state-group-one.dark.png` |
| platform=web, state=group-one | light | `DeskWorkspaceLabels/platform-web__state-group-one.light.png` |
| platform=web, state=group-deleted | dark | `DeskWorkspaceLabels/platform-web__state-group-deleted.dark.png` |
| platform=web, state=group-deleted | light | `DeskWorkspaceLabels/platform-web__state-group-deleted.light.png` |
| platform=web, state=archived | dark | `DeskWorkspaceLabels/platform-web__state-archived.dark.png` |
| platform=web, state=archived | light | `DeskWorkspaceLabels/platform-web__state-archived.light.png` |
| platform=web, state=deleted | dark | `DeskWorkspaceLabels/platform-web__state-deleted.dark.png` |
| platform=web, state=deleted | light | `DeskWorkspaceLabels/platform-web__state-deleted.light.png` |
| platform=web, state=restore-name | dark | `DeskWorkspaceLabels/platform-web__state-restore-name.dark.png` |
| platform=web, state=restore-name | light | `DeskWorkspaceLabels/platform-web__state-restore-name.light.png` |
| platform=web, state=label-archived | dark | `DeskWorkspaceLabels/platform-web__state-label-archived.dark.png` |
| platform=web, state=label-archived | light | `DeskWorkspaceLabels/platform-web__state-label-archived.light.png` |
| platform=web, state=label-deleted | dark | `DeskWorkspaceLabels/platform-web__state-label-deleted.dark.png` |
| platform=web, state=label-deleted | light | `DeskWorkspaceLabels/platform-web__state-label-deleted.light.png` |
| platform=web, state=merge | dark | `DeskWorkspaceLabels/platform-web__state-merge.dark.png` |
| platform=web, state=merge | light | `DeskWorkspaceLabels/platform-web__state-merge.light.png` |
| platform=web, state=merged | dark | `DeskWorkspaceLabels/platform-web__state-merged.dark.png` |
| platform=web, state=merged | light | `DeskWorkspaceLabels/platform-web__state-merged.light.png` |
| platform=web, state=undo-refused | dark | `DeskWorkspaceLabels/platform-web__state-undo-refused.dark.png` |
| platform=web, state=undo-refused | light | `DeskWorkspaceLabels/platform-web__state-undo-refused.light.png` |

## Shared components

- **DeskTaskList** (theme={{theme}}, platform={{platform}}, state=all)
- **LabelPicker** (theme={{theme}}, state=merge, placed=true)

## Token

`--accent`, `--danger`, `--elevation-composer-focus`, `--elevation-modal`, `--elevation-overlay`, `--elevation-rest`, `--fg`, `--fg-disabled`, `--fg-muted`, `--fg-on-danger`, `--fg-on-popover`, `--fg-on-primary`, `--fg-on-tile-1`, `--fg-subtle`, `--fill-faint`, `--fill-hover`, `--fill-primary`, `--fill-regular`, `--fill-scrim`, `--fill-selected`, `--fill-strong`, `--fill-switch-off`, `--fill-switch-on`, `--fill-switch-thumb`, `--font-mono`, `--font-sans`, `--label-blue`, `--label-gray`, `--label-green`, `--label-orange`, `--label-red`, `--label-teal`, `--label-violet`, `--label-yellow`, `--line`, `--line-control`, `--line-focus`, `--line-overlay`, `--line-overlay-divider`, `--line-well`, `--radius-capsule`, `--radius-card`, `--radius-panel`, `--radius-row`, `--radius-tile`, `--surface-canvas`, `--surface-float`, `--surface-pane`, `--surface-popover`, `--tile-1`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- component **DeskTaskList**
- section role=“dialog” aria-label=“Payments settings” aria-modal=“{{modal}}”
  - aside
    - if `{{isDesktop}}`
      - div role=“group” aria-label=“Window controls”
        - button aria-label=“Close Workspace settings” type=“button”
        - button aria-label=“Minimize” type=“button”
        - button aria-label=“Zoom” type=“button”
    - if `{{isWeb}}` “Workspace”
    - “P”
    - “Payments”
    - nav aria-label=“Workspace settings”
      - a → DeskWorkspaceGeneral
        - svg
        - “General”
      - a → DeskWorkspaceMembers
        - svg
        - “Members”
      - a → DeskWorkspaceStatuses
        - svg
        - “Statuses”
      - a aria-current=“page” → DeskWorkspaceLabels
        - svg
        - “Labels”
  - header
    - if `{{onPast}}`
      - button aria-label=“Back to Labels” type=“button”
        - svg
    - h1 “{{title}}”
    - if `{{searchable}}`
      - div role=“search”
        - svg
        - span role=“searchbox” aria-label=“Find a label” “{{searchText}}”
        - if `{{query}}`
      - button type=“button”
        - svg
        - “New label”
    - if `{{isWeb}}`
      - button aria-label=“Close Workspace settings” type=“button”
        - svg
  - main
    - if `{{onList}}`
      - each `{{groups}}` as `g`
        - section aria-label=“{{g.name}}”
          - h2
            - “{{g.name}}”
            - if `{{g.mode}}`
              - “{{g.mode}}”
              - button aria-label=“More for {{g.name}}” type=“button”
                - svg
              - if `{{g.menu}}`
                - div role=“menu” aria-label=“{{g.name}}”
                  - button role=“menuitem” type=“button” “Rename…”
                  - button role=“menuitemradio” aria-checked=“false” type=“button” “One per Task”
                  - button role=“menuitemradio” aria-checked=“true” type=“button”
                    - “Several per Task”
                    - svg
                  - button role=“menuitem” type=“button”
                    - “Delete group”
                    - “Its 3 labels stay”
          - each `{{g.rows}}` as `r`
            - “{{r.name}}”
            - “{{r.about}}”
            - a aria-label=“{{r.count}} Tasks with {{r.name}}” → DeskTaskList “{{r.count}}”
            - button aria-label=“More for {{r.name}}” type=“button”
              - svg
            - if `{{r.menu}}`
              - div role=“menu” aria-label=“{{r.name}}”
                - button role=“menuitem” type=“button” “Edit…”
                - button role=“menuitem” type=“button”
                  - “Move to group”
                  - svg
                - button role=“menuitem” type=“button” “Merge into…”
                - button role=“menuitem” type=“button” “Archive”
                - button role=“menuitem” type=“button” “Delete”
              - if `{{r.move}}`
                - div role=“menu” aria-label=“Move to group”
                  - button role=“menuitemradio” aria-checked=“false” type=“button” “Area”
                  - button role=“menuitemradio” aria-checked=“false” type=“button” “Type”
                  - button role=“menuitemradio” aria-checked=“true” type=“button”
                    - “No group”
                    - svg
                  - button role=“menuitem” type=“button” “New group…”
            - if `{{r.merge}}`
              - component **LabelPicker**
    - if `{{noMatch}}`
      - “No label is called “Onboarding””
      - p “It may be under Archived or Deleted.”
      - button type=“button” “Create “Onboarding””
    - if `{{empty}}`
      - “No labels yet”
      - p “Labels sort Tasks across statuses and Projects. Most teams start with Bug, Feature and Improvement.”
      - button type=“button” “New label”
      - button type=“button” “Add these three”
    - if `{{links}}`
      - section aria-label=“Out of use”
        - a
          - “Archived”
          - “{{archivedCount}}”
          - svg
        - a
          - “Deleted”
          - “{{deletedCount}}”
          - svg
    - if `{{onPast}}`
      - section aria-label=“{{title}}”
        - each `{{past}}` as `r`
          - “{{r.name}}”
          - “{{r.fact}}”
          - button type=“button” “Restore”
        - p “{{pastHelp}}”
  - if `{{form}}`
    - form role=“dialog” aria-modal=“true”
      - h2 “{{form.title}}”
      - label “Name”
      - span role=“textbox” “{{form.name}}”
      - if `{{form.isTaken}}`
        - span role=“alert”
          - “There is already a Bug.”
          - button type=“button” “Merge Bugs into it”
          - “or use another name.”
      - label “When to use it”
      - textarea placeholder=“Say when a Task should have it” “{{form.about}}”
      - “Agents read this too”
      - “Color”
      - div role=“radiogroup”
        - each `{{form.colors}}` as `c`
          - button role=“radio” aria-label=“{{c.name}}” aria-checked=“{{c.on}}” type=“button”
      - “Group”
      - button aria-label=“Group: {{form.group}}” type=“button”
        - “{{form.group}}”
        - svg
      - button type=“button” “Cancel”
      - button type=“submit”
        - “{{form.save}}”
        - kbd “⌘⏎”
  - if `{{newGroup}}`
    - form role=“dialog” aria-modal=“true”
      - h2 “New group”
      - label “Name”
      - span role=“textbox” “Customer”
      - “How many on one Task”
      - div role=“radiogroup”
        - button role=“radio” aria-checked=“true” type=“button” “One”
        - button role=“radio” aria-checked=“false” type=“button” “Several”
      - button type=“button” “Cancel”
      - button type=“submit”
        - “Create group”
        - kbd “⌘⏎”
  - if `{{restoring}}`
    - form role=“dialog” aria-modal=“true”
      - h2 “Restore Safari?”
      - p “Another label is called Safari now, so this one needs a new name.”
      - label “Name”
      - span role=“textbox” “Safari on Mac”
      - button type=“button” “Cancel”
      - button type=“submit”
        - “Restore”
        - kbd “⌘⏎”
  - if `{{toast}}`
    - div role=“status”
      - “{{toast.text}}”
      - “{{toast.more}}”
      - if `{{toast.undo}}`
        - button type=“button”
          - “Undo”
          - “⌘Z”
      - button aria-label=“Close message” type=“button”
        - svg

## Copy

### Template

- “Payments settings”
- “Window controls”
- “Close Workspace settings”
- “Minimize”
- “Zoom”
- “Workspace”
- “P”
- “Payments”
- “Workspace settings”
- “General”
- “Members”
- “Statuses”
- “Labels”
- “Back to Labels”
- “Find a label”
- “New label”
- “More for {{g.name}}”
- “Rename…”
- “One per Task”
- “Several per Task”
- “Delete group”
- “Its 3 labels stay”
- “{{r.count}} Tasks with {{r.name}}”
- “More for {{r.name}}”
- “Edit…”
- “Move to group”
- “Merge into…”
- “Archive”
- “Delete”
- “Area”
- “Type”
- “No group”
- “New group…”
- “No label is called “Onboarding””
- “It may be under Archived or Deleted.”
- “Create “Onboarding””
- “No labels yet”
- “Labels sort Tasks across statuses and Projects. Most teams start with Bug, Feature and Improvement.”
- “Add these three”
- “Out of use”
- “Archived”
- “Deleted”
- “Restore”
- “Name”
- “There is already a Bug.”
- “Merge Bugs into it”
- “or use another name.”
- “When to use it”
- “Say when a Task should have it”
- “Agents read this too”
- “Color”
- “Group”
- “Group: {{form.group}}”
- “Cancel”
- “⌘⏎”
- “New group”
- “Customer”
- “How many on one Task”
- “One”
- “Several”
- “Create group”
- “Restore Safari?”
- “Another label is called Safari now, so this one needs a new name.”
- “Safari on Mac”
- “Undo”
- “⌘Z”
- “Close message”

### Script (default data and state-switched copy)

- “Checkout”
- “Area”
- “The cart, the payment form, and the pay button.”
- “Infra”
- “Webhooks, queues, renderers, and deploys.”
- “Payouts”
- “Money sent to merchants, and the reports they download.”
- “Bug”
- “Type”
- “Something that should work does not.”
- “Feature”
- “Something people could not do before.”
- “Improvement”
- “Makes something that already works better.”
- “Accessibility”
- “Keyboard, screen reader, or contrast problems.”
- “Bugs”
- “Copy”
- “Words people read in the product or in email.”
- “Needs reproduction on a physical iPhone or iPad”
- “Someone has to see it happen on real hardware before work starts. Say which device and system version in a comment.”
- “Refund”
- “Money going back to a customer, in part or in full.”
- “Safari”
- “Only happens in Safari, including the Apple Pay sheet.”
- “Tech debt”
- “Nothing visible changes, but later work gets easier.”
- “Triage”
- “Nobody has looked at this yet. Remove it once someone has.”
- “Onboarding”
- “Several per Task”
- “One per Task”
- “Other labels”
- “ws-icon end”
- “Refunds”
- “On 3 Tasks”
- “Stripe v2”
- “On 4 Tasks”
- “Performance”
- “Was on 5 Tasks, 25 days left”
- “Was on 3 Tasks, 10 days left”
- “New label”
- “Edit Bugs”
- “Edit Checkout”
- “Subscriptions”
- “No group”
- “Create label”
- “Save”
- “Archived”
- “Deleted”
- “Labels”
- “Find”
- “Tasks keep an archived label. It is only no longer offered.”
- “A deleted label can come back for 30 days, with the Tasks it was on.”
- “Bugs is merged into Bug”
- “Triage is archived”
- “Tasks that have it keep it”
- “Triage is deleted”
- “It was on 12 Tasks. It can come back for 30 days”
- “Type allows one label per Task now”
- “Area is deleted”
- “Its 3 labels are under Other labels”
- “Bugs could not come back”
- “Leen has made a new label with this name. Nothing was changed”
