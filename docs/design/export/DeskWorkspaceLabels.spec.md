<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · Workspace settings · Labels (DeskWorkspaceLabels)

- Source: [DeskWorkspaceLabels.dc.html](../DeskWorkspaceLabels.dc.html)
- Source hash: `sha256:75a85a999d0a0bc2`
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
| `state` | enum | active / filter / no-match / create / edit / name-taken / color / menu / move-to-group / merge / group-menu / new-group / archived / deleted / restore-name / empty / merged / label-archived / label-deleted / group-one / group-deleted / undo-refused | "active" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| state=active / filter / no-match / create / edit / color / menu, platform=desktop | desktop | partial | 2 |
| state=name-taken, platform=desktop | desktop | partial | 1 |
| state=empty / move-to-group / group-menu / new-group / group-one / group-deleted, platform=desktop | desktop | partial | 1 |
| state=archived / deleted / restore-name / label-archived / label-deleted, platform=desktop | desktop | partial | 1 |
| state=merge / merged / undo-refused, platform=desktop | desktop | partial | 1 |
| state=active / filter / no-match / create / edit / color / menu, platform=web | web | partial | 2 |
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
| platform=desktop, state=color | dark | `DeskWorkspaceLabels/platform-desktop__state-color.dark.png` |
| platform=desktop, state=color | light | `DeskWorkspaceLabels/platform-desktop__state-color.light.png` |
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
| platform=web, state=color | dark | `DeskWorkspaceLabels/platform-web__state-color.dark.png` |
| platform=web, state=color | light | `DeskWorkspaceLabels/platform-web__state-color.light.png` |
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

- **DeskTaskList** (theme={{theme}}, platform={{platform}}, state={{taskState}})
- **LabelPicker** (theme={{theme}}, state=merge, placed=true)

## Token

`--accent`, `--danger`, `--elevation-modal`, `--elevation-overlay`, `--elevation-rest`, `--fg`, `--fg-disabled`, `--fg-muted`, `--fg-on-popover`, `--fg-on-primary`, `--fg-on-tile-`, `--fg-subtle`, `--fill-faint`, `--fill-hover`, `--fill-primary`, `--fill-regular`, `--fill-scrim`, `--fill-segment-on`, `--fill-selected`, `--fill-strong`, `--font-sans`, `--label-blue`, `--label-gray`, `--label-green`, `--label-orange`, `--label-red`, `--label-teal`, `--label-violet`, `--label-yellow`, `--line`, `--line-focus`, `--line-hair`, `--line-overlay`, `--line-overlay-divider`, `--line-well`, `--radius-capsule`, `--radius-card`, `--radius-inner`, `--radius-panel`, `--radius-row`, `--radius-tile`, `--surface-card`, `--surface-card-dim`, `--surface-float`, `--surface-ground`, `--surface-group`, `--surface-popover`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- component **DeskTaskList**
- section role=“dialog” aria-label=“Workspace settings: {{workspace}}” aria-modal=“true”
  - aside
    - h2 “{{workspace}}”
    - “Workspace settings”
    - nav aria-label=“Workspace settings”
      - each `{{nav}}` as `n`
        - a aria-current=“{{n.current}}” “{{n.name}}”
  - header
    - h3 “Labels”
    - button aria-label=“Close Workspace settings” type=“button”
      - svg
  - if `{{hasLabels}}`
    - div role=“toolbar” aria-label=“Labels”
      - div role=“radiogroup” aria-label=“Show”
        - each `{{views}}` as `v`
          - button role=“radio” aria-checked=“{{v.checked}}” type=“button”
            - “{{v.name}}”
            - “{{v.count}}”
      - div role=“searchbox” aria-label=“Filter labels”
        - svg
        - if `{{noQuery}}` “Filter labels”
        - if `{{hasQuery}}`
          - “{{query}}”
          - button aria-label=“Clear filter” type=“button”
            - svg
      - if `{{isActive}}`
        - button type=“button” “New group”
        - button type=“button”
          - svg
          - “New label”
  - main
    - if `{{showGroups}}`
      - “Tasks”
      - “Last changed”
      - if `{{creating}}`
        - form aria-label=“{{editor.title}}”
          - span role=“textbox” aria-label=“Name” “{{editor.name}}”
          - if `{{editor.isTaken}}`
            - span role=“alert”
              - “Bug already exists.”
              - button type=“button” “Merge into Bug”
          - button aria-label=“Group: {{editor.group}}” type=“button”
            - “{{editor.group}}”
            - svg
          - “When to use it”
          - span role=“textbox” “{{editor.about}}”
          - “Shown in the picker and read by agents.”
          - div role=“radiogroup” aria-label=“Color”
            - each `{{palette}}` as `p`
              - button role=“radio” aria-label=“{{p.name}}” aria-checked=“{{p.checked}}” type=“button” title=“{{p.name}}”
          - button type=“button” “Cancel”
          - button type=“submit” “{{editor.save}}”
      - if `{{creatingGroup}}`
        - form aria-label=“New group”
          - span role=“textbox” aria-label=“Group name” “Customer”
          - div role=“radiogroup” aria-label=“Labels per Task”
            - each `{{selectionModes}}` as `v`
              - button role=“radio” aria-checked=“{{v.checked}}” type=“button” “{{v.name}}”
          - button type=“button” “Cancel”
          - button type=“submit” “Create group”
      - each `{{groups}}` as `g`
        - section aria-label=“{{g.name}}”
          - h4
            - “{{g.name}}”
            - “{{g.count}}”
            - “{{g.mode}}”
            - if `{{g.isGroup}}`
              - button aria-label=“Actions for the group {{g.name}}” aria-expanded=“{{g.menuOpen}}” type=“button”
                - svg
          - if `{{g.menuOpen}}`
            - div role=“menu” aria-label=“Actions for the group Area”
              - each `{{groupMenu}}` as `m`
                - if `{{m.isSep}}`
                  - div role=“separator”
                - if `{{m.isItem}}`
                  - button role=“{{m.role}}” aria-checked=“{{m.checked}}” type=“button”
                    - if `{{m.hasLead}}`
                      - if `{{m.isOn}}`
                        - svg
                    - “{{m.label}}”
                    - if `{{m.hasHint}}` “{{m.hint}}”
                    - if `{{m.onTrail}}`
                      - svg
                    - if `{{m.isSub}}`
                      - svg
          - ul
            - each `{{g.rows}}` as `l`
              - li aria-label=“{{l.aria}}”
                - if `{{l.isEditing}}`
                  - form aria-label=“{{editor.title}}”
                    - span role=“textbox” aria-label=“Name” “{{editor.name}}”
                    - if `{{editor.isTaken}}`
                      - span role=“alert”
                        - “Bug already exists.”
                        - button type=“button” “Merge into Bug”
                    - button aria-label=“Group: {{editor.group}}” type=“button”
                      - “{{editor.group}}”
                      - svg
                    - “When to use it”
                    - span role=“textbox” “{{editor.about}}”
                    - “Shown in the picker and read by agents.”
                    - div role=“radiogroup” aria-label=“Color”
                      - each `{{palette}}` as `p`
                        - button role=“radio” aria-label=“{{p.name}}” aria-checked=“{{p.checked}}” type=“button” title=“{{p.name}}”
                    - button type=“button” “Cancel”
                    - button type=“submit” “{{editor.save}}”
                - if `{{l.isRow}}`
                  - button aria-label=“Color of {{l.name}}: {{l.color}}” aria-expanded=“{{l.colorOpen}}” type=“button”
                  - button type=“button” title=“{{l.name}}”
                    - “{{l.pre}}”
                    - “{{l.hit}}”
                    - “{{l.post}}”
                  - button type=“button” title=“{{l.about}}”
                    - “{{l.aboutPre}}”
                    - “{{l.aboutHit}}”
                    - “{{l.aboutPost}}”
                  - a aria-label=“{{l.countLabel}}” “{{l.count}}”
                  - “{{l.changed}}”
                  - button aria-label=“Actions for {{l.name}}” aria-expanded=“{{l.menuOpen}}” type=“button”
                    - svg
                - if `{{l.colorOpen}}`
                  - div role=“dialog” aria-label=“Color of {{l.name}}”
                    - div role=“radiogroup” aria-label=“Color”
                      - each `{{palette}}` as `p`
                        - button role=“radio” aria-label=“{{p.name}}” aria-checked=“{{p.checked}}” type=“button” title=“{{p.name}}”
                - if `{{l.menuOpen}}`
                  - div role=“menu” aria-label=“Actions for Bugs”
                    - each `{{rowMenu}}` as `m`
                      - if `{{m.isSep}}`
                        - div role=“separator”
                      - if `{{m.isItem}}`
                        - button role=“{{m.role}}” aria-checked=“{{m.checked}}” type=“button”
                          - if `{{m.hasLead}}`
                            - if `{{m.isOn}}`
                              - svg
                          - “{{m.label}}”
                          - if `{{m.hasHint}}` “{{m.hint}}”
                          - if `{{m.onTrail}}`
                            - svg
                          - if `{{m.isSub}}`
                            - svg
                - if `{{l.moveOpen}}`
                  - div role=“menu” aria-label=“Move to group”
                    - each `{{moveMenu}}` as `m`
                      - if `{{m.isSep}}`
                        - div role=“separator”
                      - if `{{m.isItem}}`
                        - button role=“{{m.role}}” aria-checked=“{{m.checked}}” type=“button”
                          - if `{{m.hasLead}}`
                            - if `{{m.isOn}}`
                              - svg
                          - “{{m.label}}”
                          - if `{{m.hasHint}}` “{{m.hint}}”
                          - if `{{m.onTrail}}`
                            - svg
                          - if `{{m.isSub}}`
                            - svg
                - if `{{l.mergeOpen}}`
                  - component **LabelPicker**
    - if `{{showPast}}`
      - p “{{pastHint}}”
      - ul
        - each `{{past}}` as `l`
          - li
            - “{{l.name}}”
            - “{{l.about}}”
            - “{{l.when}}”
            - button type=“button” “Restore”
            - if `{{l.isRenaming}}`
              - form aria-label=“Restore Safari under another name”
                - “Another label is named Safari now. Restore this one under a new name.”
                - span role=“textbox” “Safari 16”
                - button type=“button” “Cancel”
                - button type=“submit” “Restore”
    - if `{{isNoMatch}}`
      - section aria-label=“No matching labels”
        - p “No active label matches "{{query}}".”
        - button type=“button” “Create "{{query}}"”
    - if `{{isEmpty}}`
      - section aria-label=“No labels”
        - h4 “No labels yet”
        - p “Labels sort Tasks across statuses and Projects. Start with a Type group, or make your own.”
        - “Type”
        - “One per Task”
        - each `{{starters}}` as `l`
          - “{{l.name}}”
          - “{{l.about}}”
        - button type=“button” “New label”
        - button type=“button” “Add starter labels”
  - if `{{hasToast}}`
    - div role=“status”
      - “{{toastText}}”
      - “{{toastDetail}}”
      - if `{{toastUndo}}`
        - button type=“button”
          - “Undo”
          - kbd “⌘Z”
      - button aria-label=“Dismiss notice” type=“button”
        - svg

## Copy

### Template

- “Workspace settings: {{workspace}}”
- “Workspace settings”
- “Labels”
- “Close Workspace settings”
- “Show”
- “Filter labels”
- “Clear filter”
- “New group”
- “New label”
- “Tasks”
- “Last changed”
- “Name”
- “Bug already exists.”
- “Merge into Bug”
- “Group: {{editor.group}}”
- “When to use it”
- “Shown in the picker and read by agents.”
- “Color”
- “Cancel”
- “Group name”
- “Customer”
- “Labels per Task”
- “Create group”
- “Actions for the group {{g.name}}”
- “Actions for the group Area”
- “Color of {{l.name}}: {{l.color}}”
- “Actions for {{l.name}}”
- “Color of {{l.name}}”
- “Actions for Bugs”
- “Move to group”
- “Restore”
- “Restore Safari under another name”
- “Another label is named Safari now. Restore this one under a new name.”
- “Safari 16”
- “No matching labels”
- “No active label matches "{{query}}".”
- “Create "{{query}}"”
- “No labels”
- “No labels yet”
- “Labels sort Tasks across statuses and Projects. Start with a Type group, or make your own.”
- “Type”
- “One per Task”
- “Add starter labels”
- “Undo”
- “⌘Z”
- “Dismiss notice”

### Script (default data and state-switched copy)

- “Checkout”
- “Area”
- “The cart, the payment form, and the pay button.”
- “Mei, Oct 2”
- “Infra”
- “Webhooks, queues, renderers, and deploys.”
- “Leen, Oct 3”
- “Payouts”
- “Money sent to merchants, and the reports they download.”
- “You, Oct 12”
- “Bug”
- “Type”
- “Something that should work does not.”
- “Mei, Nov 20”
- “Feature”
- “Something people could not do before.”
- “Improvement”
- “Makes something that already works better.”
- “Accessibility”
- “Keyboard, screen reader, or contrast problems.”
- “You, Nov 6”
- “Bugs”
- “Leen, Nov 30”
- “Copy”
- “Words people read in the product or in email.”
- “You, Oct 9”
- “Needs reproduction on a physical iPhone or iPad”
- “Someone has to see it happen on real hardware before work starts. Say which device and system version in a comment.”
- “Mei, Nov 24”
- “Refund”
- “Money going back to a customer, in part or in full.”
- “Leen, Nov 12”
- “Safari”
- “Only happens in Safari, including the Apple Pay sheet.”
- “Mei, Nov 18”
- “Tech debt”
- “Nothing visible changes, but later work gets easier.”
- “Leen, Nov 2”
- “Triage”
- “Nobody has looked at this yet. Remove it once someone has.”
- “You, Oct 28”
- “Leen, Dec 7”
- “Refunds”
- “Money returned after a captured payment.”
- “Stripe v2”
- “Only on the old Stripe integration.”
- “Leen, Nov 3”
- “Performance”
- “Slow pages and slow jobs.”
- “Safari on the Mac.”
- “Onboarding”
- “Add when to use it”
- “Task”
- “Tasks”
- “, open in the Task list”
- “Several per Task”
- “One per Task”
- “Other labels”
- “Rename”
- “Change color”
- “Move to group”
- “Merge into…”
- “Archive”
- “Delete”
- “No group”
- “New group…”
- “Delete group”
- “Its 3 labels stay, without a group”
- “Subscriptions”
- “New label”
- “Edit”
- “For example: plans, renewals, and failed renewals.”
- “Say when a Task should have this label.”
- “Create label”
- “Save”
- “Archived”
- “Deleted”
- “Active”
- “Bugs merged into Bug”
- “Triage archived”
- “Tasks that have it keep it.”
- “Triage deleted”
- “Removed from 12 Tasks. Restore it within 30 days.”
- “Type now allows one label per Task”
- “Area deleted”
- “Its 3 labels are now without a group.”
- “Could not undo”
- “Another label is named Bugs now. Nothing was changed.”
- “General”
- “Members”
- “Statuses”
- “Labels”
- “Personal”
- “Payments”
- “Tasks keep archived labels and filters still find them. The picker no longer offers them.”
- “Deleted labels can be restored for 30 days, with the Tasks they were on.”
