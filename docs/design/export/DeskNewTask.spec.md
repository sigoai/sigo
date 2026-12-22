<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · New Task (DeskNewTask)

- Source: [DeskNewTask.dc.html](../DeskNewTask.dc.html)
- Source hash: `sha256:05c45129421531c6`
- Page title: Desktop · New Task
- Group: Desktop / Web
- Preview size: 1440 × 900
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "light" |
| `platform` | enum | desktop / web | "desktop" |
| `state` | enum | blank / filled / create-more / draft-restored / project / sub-task / suggested / no-suggestions / label-picker | "filled" |
| `width` | enum | wide / narrow | "wide" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| state=project, platform=desktop | desktop | partial | 0 |
| state=project, platform=web | web | partial | 0 |
| state=blank / filled, platform=desktop | desktop | partial | 1 |
| state=blank / filled, platform=web | web | partial | 1 |
| state=create-more / draft-restored, platform=desktop | desktop | partial | 1 |
| state=create-more / draft-restored, platform=web | web | partial | 1 |
| state=sub-task, width=wide / narrow, platform=desktop | desktop | partial | 1 |
| state=sub-task, width=wide / narrow, platform=web | web | partial | 1 |
| state=suggested / no-suggestions / label-picker, width=wide / narrow, platform=desktop | desktop | partial | 1 |
| state=suggested / no-suggestions / label-picker, width=wide / narrow, platform=web | web | partial | 1 |

State screenshots (run `pnpm design:render DeskNewTask` into `docs/design/export/DeskNewTask/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| platform=desktop, state=project | dark | `DeskNewTask/platform-desktop__state-project.dark.png` |
| platform=desktop, state=project | light | `DeskNewTask/platform-desktop__state-project.light.png` |
| platform=web, state=project | dark | `DeskNewTask/platform-web__state-project.dark.png` |
| platform=web, state=project | light | `DeskNewTask/platform-web__state-project.light.png` |
| platform=desktop, state=blank | dark | `DeskNewTask/platform-desktop__state-blank.dark.png` |
| platform=desktop, state=blank | light | `DeskNewTask/platform-desktop__state-blank.light.png` |
| platform=desktop, state=filled | dark | `DeskNewTask/platform-desktop__state-filled.dark.png` |
| platform=desktop, state=filled | light | `DeskNewTask/platform-desktop__state-filled.light.png` |
| platform=web, state=blank | dark | `DeskNewTask/platform-web__state-blank.dark.png` |
| platform=web, state=blank | light | `DeskNewTask/platform-web__state-blank.light.png` |
| platform=web, state=filled | dark | `DeskNewTask/platform-web__state-filled.dark.png` |
| platform=web, state=filled | light | `DeskNewTask/platform-web__state-filled.light.png` |
| platform=desktop, state=create-more | dark | `DeskNewTask/platform-desktop__state-create-more.dark.png` |
| platform=desktop, state=create-more | light | `DeskNewTask/platform-desktop__state-create-more.light.png` |
| platform=desktop, state=draft-restored | dark | `DeskNewTask/platform-desktop__state-draft-restored.dark.png` |
| platform=desktop, state=draft-restored | light | `DeskNewTask/platform-desktop__state-draft-restored.light.png` |
| platform=web, state=create-more | dark | `DeskNewTask/platform-web__state-create-more.dark.png` |
| platform=web, state=create-more | light | `DeskNewTask/platform-web__state-create-more.light.png` |
| platform=web, state=draft-restored | dark | `DeskNewTask/platform-web__state-draft-restored.dark.png` |
| platform=web, state=draft-restored | light | `DeskNewTask/platform-web__state-draft-restored.light.png` |
| platform=desktop, state=sub-task, width=wide | dark | `DeskNewTask/platform-desktop__state-sub-task__width-wide.dark.png` |
| platform=desktop, state=sub-task, width=wide | light | `DeskNewTask/platform-desktop__state-sub-task__width-wide.light.png` |
| platform=desktop, state=sub-task, width=narrow | dark | `DeskNewTask/platform-desktop__state-sub-task__width-narrow.dark.png` |
| platform=desktop, state=sub-task, width=narrow | light | `DeskNewTask/platform-desktop__state-sub-task__width-narrow.light.png` |
| platform=web, state=sub-task, width=wide | dark | `DeskNewTask/platform-web__state-sub-task__width-wide.dark.png` |
| platform=web, state=sub-task, width=wide | light | `DeskNewTask/platform-web__state-sub-task__width-wide.light.png` |
| platform=web, state=sub-task, width=narrow | dark | `DeskNewTask/platform-web__state-sub-task__width-narrow.dark.png` |
| platform=web, state=sub-task, width=narrow | light | `DeskNewTask/platform-web__state-sub-task__width-narrow.light.png` |
| platform=desktop, state=suggested, width=wide | dark | `DeskNewTask/platform-desktop__state-suggested__width-wide.dark.png` |
| platform=desktop, state=suggested, width=wide | light | `DeskNewTask/platform-desktop__state-suggested__width-wide.light.png` |
| platform=desktop, state=suggested, width=narrow | dark | `DeskNewTask/platform-desktop__state-suggested__width-narrow.dark.png` |
| platform=desktop, state=suggested, width=narrow | light | `DeskNewTask/platform-desktop__state-suggested__width-narrow.light.png` |
| platform=desktop, state=no-suggestions, width=wide | dark | `DeskNewTask/platform-desktop__state-no-suggestions__width-wide.dark.png` |
| platform=desktop, state=no-suggestions, width=wide | light | `DeskNewTask/platform-desktop__state-no-suggestions__width-wide.light.png` |
| platform=desktop, state=no-suggestions, width=narrow | dark | `DeskNewTask/platform-desktop__state-no-suggestions__width-narrow.dark.png` |
| platform=desktop, state=no-suggestions, width=narrow | light | `DeskNewTask/platform-desktop__state-no-suggestions__width-narrow.light.png` |
| platform=desktop, state=label-picker, width=wide | dark | `DeskNewTask/platform-desktop__state-label-picker__width-wide.dark.png` |
| platform=desktop, state=label-picker, width=wide | light | `DeskNewTask/platform-desktop__state-label-picker__width-wide.light.png` |
| platform=desktop, state=label-picker, width=narrow | dark | `DeskNewTask/platform-desktop__state-label-picker__width-narrow.dark.png` |
| platform=desktop, state=label-picker, width=narrow | light | `DeskNewTask/platform-desktop__state-label-picker__width-narrow.light.png` |
| platform=web, state=suggested, width=wide | dark | `DeskNewTask/platform-web__state-suggested__width-wide.dark.png` |
| platform=web, state=suggested, width=wide | light | `DeskNewTask/platform-web__state-suggested__width-wide.light.png` |
| platform=web, state=suggested, width=narrow | dark | `DeskNewTask/platform-web__state-suggested__width-narrow.dark.png` |
| platform=web, state=suggested, width=narrow | light | `DeskNewTask/platform-web__state-suggested__width-narrow.light.png` |
| platform=web, state=no-suggestions, width=wide | dark | `DeskNewTask/platform-web__state-no-suggestions__width-wide.dark.png` |
| platform=web, state=no-suggestions, width=wide | light | `DeskNewTask/platform-web__state-no-suggestions__width-wide.light.png` |
| platform=web, state=no-suggestions, width=narrow | dark | `DeskNewTask/platform-web__state-no-suggestions__width-narrow.dark.png` |
| platform=web, state=no-suggestions, width=narrow | light | `DeskNewTask/platform-web__state-no-suggestions__width-narrow.light.png` |
| platform=web, state=label-picker, width=wide | dark | `DeskNewTask/platform-web__state-label-picker__width-wide.dark.png` |
| platform=web, state=label-picker, width=wide | light | `DeskNewTask/platform-web__state-label-picker__width-wide.light.png` |
| platform=web, state=label-picker, width=narrow | dark | `DeskNewTask/platform-web__state-label-picker__width-narrow.dark.png` |
| platform=web, state=label-picker, width=narrow | light | `DeskNewTask/platform-web__state-label-picker__width-narrow.light.png` |

## Shared components

- **DeskTaskList** (theme={{theme}}, platform={{platform}}, state={{listState}}, width={{width}})
- **LabelPicker** (theme={{theme}}, state=open, labels=Bug,Safari, toggled=Checkout, suggested=Checkout,Accessibility, placed=true)

## Token

`--elevation-modal`, `--fg`, `--fg-disabled`, `--fg-muted`, `--fg-on-primary`, `--fg-on-tile-1`, `--fg-subtle`, `--fill-hover`, `--fill-primary`, `--fill-regular`, `--fill-scrim`, `--fill-selected`, `--fill-strong`, `--fill-switch-off`, `--fill-switch-on`, `--fill-switch-thumb`, `--font-sans`, `--label-blue`, `--label-orange`, `--label-red`, `--label-teal`, `--line-control`, `--line-hair`, `--radius-capsule`, `--radius-inner`, `--radius-panel`, `--radius-tile`, `--status-active`, `--status-done`, `--surface-card`, `--surface-ground`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- component **DeskTaskList**
- div role=“dialog” aria-label=“{{dialogTitle}}”
  - button aria-label=“Workspace: Payments” type=“button” title=“Visible to 3 Workspace members”
    - “Payments”
    - svg
  - svg
  - if `{{hasParent}}`
    - button aria-label=“Parent: PAY-40 Safari checkout fixes” type=“button”
      - svg
      - “PAY-40”
      - “Safari checkout fixes”
    - button aria-label=“Remove parent” type=“button”
      - svg
    - svg
  - “{{dialogTitle}}”
  - button aria-label=“Close” type=“button”
    - svg
  - input aria-label=“Title” type=“text” placeholder=“Task title”
  - div role=“textbox” aria-label=“Description”
    - each `{{descriptionLines}}` as `d`
      - if `{{d.isItem}}`
      - “{{d.text}}”
  - div role=“group” aria-label=“Properties”
    - button aria-label=“Status: Planned” type=“button”
      - svg
      - “Planned”
    - if `{{hasParent}}`
      - svg
      - “Payments v2”
    - if `{{showProject}}`
      - button aria-label=“Project: Payments v2” type=“button”
        - svg
        - “Payments v2”
    - button aria-label=“Priority: {{priorityText}}” type=“button”
      - if `{{hasPriority}}`
        - svg
      - if `{{noPriority}}`
        - svg
      - “{{priorityText}}”
    - button aria-label=“Owner: {{ownerText}}” type=“button”
      - if `{{noOwner}}`
      - if `{{hasOwner}}` “M”
      - “{{ownerText}}”
    - button aria-label=“Due date” type=“button”
      - svg
      - “{{dueText}}”
    - button aria-label=“More properties: parent Task, blocked by, related” type=“button” title=“Sub-task of…, Blocked by…, Related to…”
      - svg
  - div role=“group” aria-label=“Labels”
    - button aria-label=“Change labels” aria-expanded=“{{pickerOpen}}” type=“button” title=“Change labels (L)”
      - svg
      - if `{{noLabels}}` “Labels”
    - each `{{labels}}` as `l`
      - button aria-label=“{{l.name}}, change labels” type=“button” “{{l.name}}”
    - each `{{suggestions}}` as `l`
      - button aria-label=“Add suggested label {{l.name}}” type=“button”
        - svg
        - “{{l.name}}”
  - button aria-label=“Import GitHub Issue” type=“button” title=“Import GitHub Issue”
    - svg
  - if `{{justCreated}}`
    - span role=“status”
      - svg
      - “Created Show the card brand while typing”
  - if `{{restored}}`
    - “Draft restored”
    - button type=“button” “Discard”
  - label
    - span role=“switch” aria-label=“Create more” aria-checked=“{{createMoreOn}}”
    - “Create more”
  - button type=“button”
    - “{{createText}}”
    - kbd “⌘↵”
  - if `{{pickerOpen}}`
    - component **LabelPicker**

## Copy

### Template

- “Workspace: Payments”
- “Visible to 3 Workspace members”
- “Payments”
- “Parent: PAY-40 Safari checkout fixes”
- “PAY-40”
- “Safari checkout fixes”
- “Remove parent”
- “Close”
- “Title”
- “Task title”
- “Description”
- “Properties”
- “Status: Planned”
- “Planned”
- “Follows PAY-40”
- “Payments v2”
- “Project: Payments v2”
- “Priority: {{priorityText}}”
- “Owner: {{ownerText}}”
- “M”
- “Due date”
- “More properties: parent Task, blocked by, related”
- “Sub-task of…, Blocked by…, Related to…”
- “Labels”
- “Change labels”
- “Change labels (L)”
- “{{l.name}}, change labels”
- “Add suggested label {{l.name}}”
- “Import GitHub Issue”
- “Created Show the card brand while typing”
- “Draft restored”
- “Discard”
- “Create more”
- “⌘↵”

### Script (default data and state-switched copy)

- “The pay button on the checkout page does not respond to clicks in Safari 17. Customers on Safari cannot complete payment.”
- “Safari 17: the pay window opens within 300 ms of a click”
- “Chrome and Firefox behavior unchanged”
- “VoiceOver reads the button label and price”
- “Add description... use - [ ] for what done looks like”
- “Bug”
- “Checkout”
- “Safari”
- “Accessibility”
- “Copy”
- “Mei”
- “Unassigned”
- “New sub-task”
- “New Task”
- “Create sub-task”
- “Create Task”
- “High”
- “Priority”
- “Dec 12”
- “Due date”
- “Say what to do when pop-ups are blocked”
- “Fix Safari pay click”
- “Plan the Q1 vendor review”
