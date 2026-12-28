<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · New Task (DeskNewTask)

- Source: [DeskNewTask.dc.html](../DeskNewTask.dc.html)
- Source hash: `sha256:ff48e3d5cf04820e`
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
| `state` | enum | blank / filled / hand-off / create-more / created / draft-restored / suggested / sub-task / label-picker | "filled" |
| `width` | enum | wide / narrow | "wide" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| state=blank / filled, platform=desktop | desktop | partial | 1 |
| state=blank / filled, platform=web | web | partial | 1 |
| state=draft-restored, platform=desktop | desktop | partial | 1 |
| state=draft-restored, platform=web | web | partial | 1 |
| state=sub-task, width=wide / narrow, platform=desktop | desktop | partial | 1 |
| state=sub-task, width=wide / narrow, platform=web | web | partial | 1 |
| state=suggested / label-picker, width=wide / narrow, platform=desktop | desktop | partial | 1 |
| state=suggested / label-picker, width=wide / narrow, platform=web | web | partial | 1 |
| state=hand-off / created, platform=desktop, width=wide | desktop | not-started | 0 |
| state=hand-off / created, platform=web, width=wide | web | not-started | 0 |
| state=create-more, platform=desktop, width=wide | desktop | not-started | 0 |
| state=create-more, platform=web, width=wide | web | not-started | 0 |

State screenshots (run `pnpm design:render DeskNewTask` into `docs/design/export/DeskNewTask/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| platform=desktop, state=blank | dark | `DeskNewTask/platform-desktop__state-blank.dark.png` |
| platform=desktop, state=blank | light | `DeskNewTask/platform-desktop__state-blank.light.png` |
| platform=desktop, state=filled | dark | `DeskNewTask/platform-desktop__state-filled.dark.png` |
| platform=desktop, state=filled | light | `DeskNewTask/platform-desktop__state-filled.light.png` |
| platform=web, state=blank | dark | `DeskNewTask/platform-web__state-blank.dark.png` |
| platform=web, state=blank | light | `DeskNewTask/platform-web__state-blank.light.png` |
| platform=web, state=filled | dark | `DeskNewTask/platform-web__state-filled.dark.png` |
| platform=web, state=filled | light | `DeskNewTask/platform-web__state-filled.light.png` |
| platform=desktop, state=draft-restored | dark | `DeskNewTask/platform-desktop__state-draft-restored.dark.png` |
| platform=desktop, state=draft-restored | light | `DeskNewTask/platform-desktop__state-draft-restored.light.png` |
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
| platform=desktop, state=label-picker, width=wide | dark | `DeskNewTask/platform-desktop__state-label-picker__width-wide.dark.png` |
| platform=desktop, state=label-picker, width=wide | light | `DeskNewTask/platform-desktop__state-label-picker__width-wide.light.png` |
| platform=desktop, state=label-picker, width=narrow | dark | `DeskNewTask/platform-desktop__state-label-picker__width-narrow.dark.png` |
| platform=desktop, state=label-picker, width=narrow | light | `DeskNewTask/platform-desktop__state-label-picker__width-narrow.light.png` |
| platform=web, state=suggested, width=wide | dark | `DeskNewTask/platform-web__state-suggested__width-wide.dark.png` |
| platform=web, state=suggested, width=wide | light | `DeskNewTask/platform-web__state-suggested__width-wide.light.png` |
| platform=web, state=suggested, width=narrow | dark | `DeskNewTask/platform-web__state-suggested__width-narrow.dark.png` |
| platform=web, state=suggested, width=narrow | light | `DeskNewTask/platform-web__state-suggested__width-narrow.light.png` |
| platform=web, state=label-picker, width=wide | dark | `DeskNewTask/platform-web__state-label-picker__width-wide.dark.png` |
| platform=web, state=label-picker, width=wide | light | `DeskNewTask/platform-web__state-label-picker__width-wide.light.png` |
| platform=web, state=label-picker, width=narrow | dark | `DeskNewTask/platform-web__state-label-picker__width-narrow.dark.png` |
| platform=web, state=label-picker, width=narrow | light | `DeskNewTask/platform-web__state-label-picker__width-narrow.light.png` |
| platform=desktop, state=hand-off, width=wide | dark | `DeskNewTask/platform-desktop__state-hand-off__width-wide.dark.png` |
| platform=desktop, state=hand-off, width=wide | light | `DeskNewTask/platform-desktop__state-hand-off__width-wide.light.png` |
| platform=desktop, state=created, width=wide | dark | `DeskNewTask/platform-desktop__state-created__width-wide.dark.png` |
| platform=desktop, state=created, width=wide | light | `DeskNewTask/platform-desktop__state-created__width-wide.light.png` |
| platform=web, state=hand-off, width=wide | dark | `DeskNewTask/platform-web__state-hand-off__width-wide.dark.png` |
| platform=web, state=hand-off, width=wide | light | `DeskNewTask/platform-web__state-hand-off__width-wide.light.png` |
| platform=web, state=created, width=wide | dark | `DeskNewTask/platform-web__state-created__width-wide.dark.png` |
| platform=web, state=created, width=wide | light | `DeskNewTask/platform-web__state-created__width-wide.light.png` |
| platform=desktop, state=create-more, width=wide | dark | `DeskNewTask/platform-desktop__state-create-more__width-wide.dark.png` |
| platform=desktop, state=create-more, width=wide | light | `DeskNewTask/platform-desktop__state-create-more__width-wide.light.png` |
| platform=web, state=create-more, width=wide | dark | `DeskNewTask/platform-web__state-create-more__width-wide.dark.png` |
| platform=web, state=create-more, width=wide | light | `DeskNewTask/platform-web__state-create-more__width-wide.light.png` |

## Shared components

- **DeskTaskList** (theme={{theme}}, platform={{platform}}, state={{behind}}, width={{width}})
- **MarkIcon** (theme={{theme}}, platform=desk, who={{f.who.who}}, letter={{f.who.letter}}, size=18)
- **LabelPicker** (theme={{theme}}, state=open, labels=Bug,Safari, toggled=Checkout, suggested=Checkout,Accessibility, placed=true)
- **MarkIcon** (theme={{theme}}, platform=desk, who={{target.who}}, letter={{target.letter}}, size=18)

## Token

`--accent`, `--elevation-composer-focus`, `--elevation-modal`, `--elevation-overlay`, `--fg`, `--fg-disabled`, `--fg-muted`, `--fg-on-popover`, `--fg-on-primary`, `--fg-subtle`, `--fill-faint`, `--fill-hover`, `--fill-primary`, `--fill-regular`, `--fill-scrim`, `--fill-selected`, `--fill-strong`, `--font-sans`, `--label-blue`, `--label-gray`, `--label-green`, `--label-orange`, `--label-red`, `--label-teal`, `--label-violet`, `--label-yellow`, `--line`, `--line-control`, `--line-focus`, `--line-hair`, `--line-overlay`, `--line-well`, `--radius-capsule`, `--radius-card`, `--radius-inner`, `--radius-panel`, `--radius-row`, `--surface-float`, `--surface-ground`, `--surface-pane`, `--surface-popover`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- component **DeskTaskList**
- if `{{open}}`
  - div role=“dialog” aria-label=“{{heading}}” aria-modal=“true”
    - header
      - h1 “{{heading}}”
      - button aria-label=“{{placeLabel}}” type=“button”
        - “{{place}}”
        - svg
      - if `{{canImport}}`
        - button type=“button” “Import from GitHub…”
      - if `{{restored}}`
        - span role=“status” “Your draft is back.”
        - button type=“button” “Start over”
    - div role=“textbox” aria-label=“Title”
      - if `{{empty}}` “What has to be done?”
      - “{{title}}”
      - if `{{typing}}`
    - div role=“textbox” aria-label=“Details”
      - if `{{about}}`
        - p “{{about}}”
      - each `{{done}}` as `d` “{{d}}”
      - if `{{noDetails}}` “Add details, or a list of what done looks like”
    - div role=“group” aria-label=“Facts”
      - each `{{facts}}` as `f`
        - button aria-label=“{{f.label}}” type=“button”
          - if `{{f.icon}}`
            - svg
          - if `{{f.p}}`
            - span role=“img” aria-label=“{{f.p.label}}” title=“{{f.p.label}}”
              - svg
          - if `{{f.who}}`
            - component **MarkIcon**
          - each `{{f.labels}}` as `l` “{{l.name}}”
          - “{{f.name}}”
      - each `{{suggested}}` as `l`
        - button aria-label=“Add the label {{l.name}}” type=“button”
          - svg
          - “{{l.name}}”
      - if `{{picker}}`
        - component **LabelPicker**
    - footer
      - “Hand it to”
      - button aria-expanded=“false” type=“button”
        - if `{{target}}`
          - component **MarkIcon**
        - “{{targetName}}”
        - svg
      - “{{targetNote}}”
      - button type=“button” “Cancel”
      - button type=“button”
        - “{{submit}}”
        - if `{{submitKey}}` “⌘⏎”
      - button aria-label=“Other ways to create” aria-expanded=“{{moreOpen}}” type=“button”
        - svg
      - if `{{more}}`
        - div role=“menu” aria-label=“Other ways to create”
          - button role=“menuitem” type=“button”
            - “Create, then write another”
            - kbd “⌥⌘⏎”
- if `{{created}}`
  - div role=“status”
    - “Show the card brand while typing was added to Planned”
    - button type=“button” “Open”
    - button aria-label=“Close message” type=“button”
      - svg

## Copy

### Template

- “Import from GitHub…”
- “Your draft is back.”
- “Start over”
- “Title”
- “What has to be done?”
- “Details”
- “Add details, or a list of what done looks like”
- “Facts”
- “Add the label {{l.name}}”
- “Hand it to”
- “Cancel”
- “⌘⏎”
- “Other ways to create”
- “Create, then write another”
- “⌥⌘⏎”
- “Show the card brand while typing was added to Planned”
- “Open”
- “Close message”

### Script (default data and state-switched copy)

- “Urgent”
- “High”
- “Medium”
- “Low”
- “No priority”
- “You”
- “Z”
- “Sentry on-call”
- “PR acceptance”
- “Needs reproduction on a physical iPhone or iPad”
- “Tech debt”
- “Bug”
- “Checkout”
- “Safari”
- “, not set”
- “Owner”
- “Mei”
- “Priority”
- “M3 13v-3M8 13V7M13 13V3”
- “Labels”
- “M2.500 3.500v4l6 6 5-5-6-6h-4z”
- “Due date”
- “Dec 29”
- “M3.500 3.500h9a1 1 0 0 1 1 1v8a1 1 0 0 1-1 1h-9a1 1 0 0 1-1-1v-8a1 1 0 0 1 1-1zM2.500 7h11M5.500 2v3M10.500 2v3”
- “Project”
- “Payments v2”
- “M2.500 4.500h11v7h-11zM2.500 7h11”
- “Task”
- “New”
- “of Safari checkout fixes”
- “in Payments”
- “Parent: Safari checkout fixes”
- “Workspace: Payments”
- “Say what to do when pop-ups are blocked”
- “Fix Safari pay click”
- “The pay button on the checkout page does not respond to clicks in Safari 17. Customers on Safari cannot pay.”
- “The pay window opens within 300 ms in Safari 17”
- “Chrome and Firefox behave as before”
- “VoiceOver reads the button label and the price”
- “Copy”
- “Iris”
- “Nobody yet”
- “Starts at once”
- “Create and start”
- “Create”
