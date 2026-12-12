<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · New Task (DeskNewTask)

- Source: [DeskNewTask.dc.html](../DeskNewTask.dc.html)
- Source hash: `sha256:6420ee5db9b65188`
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
| `state` | enum | blank / filled / create-more / draft-restored / project | "filled" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| state=project, platform=desktop | desktop | not-started | 0 |
| state=project, platform=web | web | not-started | 0 |
| state=blank / filled, platform=desktop | desktop | partial | 1 |
| state=blank / filled, platform=web | web | partial | 1 |
| state=create-more / draft-restored, platform=desktop | desktop | partial | 1 |
| state=create-more / draft-restored, platform=web | web | partial | 1 |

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

## Shared components

- **DeskTaskList** (theme={{theme}}, platform={{platform}}, state={{listState}})

## Token

`--accent`, `--elevation-modal`, `--fg`, `--fg-disabled`, `--fg-muted`, `--fg-on-accent`, `--fg-on-tile-1`, `--fg-subtle`, `--fill-regular`, `--fill-scrim`, `--fill-switch-off`, `--fill-switch-on`, `--fill-switch-thumb`, `--font-sans`, `--label-red`, `--label-teal`, `--line-control`, `--line-hair`, `--radius-capsule`, `--radius-inner`, `--radius-panel`, `--radius-tile`, `--status-done`, `--surface-card`, `--surface-ground`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- component **DeskTaskList**
- div role=“dialog” aria-label=“New Task”
  - button aria-label=“Workspace: Payments” type=“button” title=“Visible to 3 Workspace members”
    - “Payments”
    - svg
  - svg
  - “New Task”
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
    - button aria-label=“Owner: Unassigned” type=“button” “Unassigned”
    - button aria-label=“Labels: {{labelsText}}” type=“button”
      - each `{{labels}}` as `l`
      - if `{{noLabels}}`
        - svg
      - “{{labelsText}}”
    - button aria-label=“Due date” type=“button”
      - svg
      - “{{dueText}}”
    - button aria-label=“More properties: parent Task, blocked by, related” type=“button” title=“Sub-task of…, Blocked by…, Related to…”
      - svg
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
    - “Create Task”
    - kbd “⌘↵”

## Copy

### Template

- “New Task”
- “Workspace: Payments”
- “Visible to 3 Workspace members”
- “Payments”
- “Close”
- “Title”
- “Task title”
- “Description”
- “Properties”
- “Status: Planned”
- “Planned”
- “Project: Payments v2”
- “Payments v2”
- “Priority: {{priorityText}}”
- “Owner: Unassigned”
- “Unassigned”
- “Labels: {{labelsText}}”
- “Due date”
- “More properties: parent Task, blocked by, related”
- “Sub-task of…, Blocked by…, Related to…”
- “Import GitHub Issue”
- “Created Show the card brand while typing”
- “Draft restored”
- “Discard”
- “Create more”
- “Create Task”
- “⌘↵”

### Script (default data and state-switched copy)

- “The pay button on the checkout page does not respond to clicks in Safari 17. Customers on Safari cannot complete payment.”
- “Safari 17: the pay window opens within 300 ms of a click”
- “Chrome and Firefox behavior unchanged”
- “VoiceOver reads the button label and price”
- “Add description... use - [ ] for what done looks like”
- “Bug, Safari”
- “Labels”
- “High”
- “Priority”
- “Dec 12”
- “Due date”
- “Fix Safari pay click”
