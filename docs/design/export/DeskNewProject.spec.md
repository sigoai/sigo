<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · New Project (DeskNewProject)

- Source: [DeskNewProject.dc.html](../DeskNewProject.dc.html)
- Source hash: `sha256:299c5e5f40a6c4af`
- Page title: Desktop · New Project
- Group: Desktop / Web
- Preview size: 1440 × 900
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "light" |
| `platform` | enum | desktop / web | "desktop" |
| `state` | enum | default / filled / appearance-picker / repository-suggestions | "default" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| state=default / filled / appearance-picker / repository-suggestions, platform=desktop | desktop | not-started | 0 |
| state=default / filled / appearance-picker / repository-suggestions, platform=web | web | not-started | 0 |

State screenshots (run `pnpm design:render DeskNewProject` into `docs/design/export/DeskNewProject/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| platform=desktop, state=default | dark | `DeskNewProject/platform-desktop__state-default.dark.png` |
| platform=desktop, state=default | light | `DeskNewProject/platform-desktop__state-default.light.png` |
| platform=desktop, state=filled | dark | `DeskNewProject/platform-desktop__state-filled.dark.png` |
| platform=desktop, state=filled | light | `DeskNewProject/platform-desktop__state-filled.light.png` |
| platform=desktop, state=appearance-picker | dark | `DeskNewProject/platform-desktop__state-appearance-picker.dark.png` |
| platform=desktop, state=appearance-picker | light | `DeskNewProject/platform-desktop__state-appearance-picker.light.png` |
| platform=desktop, state=repository-suggestions | dark | `DeskNewProject/platform-desktop__state-repository-suggestions.dark.png` |
| platform=desktop, state=repository-suggestions | light | `DeskNewProject/platform-desktop__state-repository-suggestions.light.png` |
| platform=web, state=default | dark | `DeskNewProject/platform-web__state-default.dark.png` |
| platform=web, state=default | light | `DeskNewProject/platform-web__state-default.light.png` |
| platform=web, state=filled | dark | `DeskNewProject/platform-web__state-filled.dark.png` |
| platform=web, state=filled | light | `DeskNewProject/platform-web__state-filled.light.png` |
| platform=web, state=appearance-picker | dark | `DeskNewProject/platform-web__state-appearance-picker.dark.png` |
| platform=web, state=appearance-picker | light | `DeskNewProject/platform-web__state-appearance-picker.light.png` |
| platform=web, state=repository-suggestions | dark | `DeskNewProject/platform-web__state-repository-suggestions.dark.png` |
| platform=web, state=repository-suggestions | light | `DeskNewProject/platform-web__state-repository-suggestions.light.png` |

## Shared components

- **DeskProjectList** (theme={{theme}}, platform={{platform}}, state=list)
- **MarkIcon** (theme={{theme}}, platform=desk, who={{f.who.who}}, letter={{f.who.letter}}, size=18)

## Token

`--accent`, `--elevation-modal`, `--elevation-overlay`, `--fg`, `--fg-disabled`, `--fg-muted`, `--fg-on-popover`, `--fg-on-primary`, `--fg-on-tile-`, `--fg-subtle`, `--fill-faint`, `--fill-hover`, `--fill-primary`, `--fill-regular`, `--fill-scrim`, `--fill-selected`, `--fill-strong`, `--font-sans`, `--line`, `--line-focus`, `--line-overlay`, `--line-well`, `--radius-capsule`, `--radius-card`, `--radius-inner`, `--radius-panel`, `--radius-row`, `--radius-tile`, `--surface-float`, `--surface-ground`, `--surface-pane`, `--surface-popover`, `--tile-`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- component **DeskProjectList**
- div role=“dialog” aria-label=“New Project” aria-modal=“true”
  - header
    - h1 “New Project”
    - button aria-label=“Workspace: Payments” type=“button”
      - “in Payments”
      - svg
  - button aria-label=“Icon and color” aria-expanded=“{{lookOpen}}” type=“button”
    - svg
  - span role=“textbox” aria-label=“Name”
    - “{{name}}”
    - if `{{blank}}` “Name”
  - if `{{looks}}`
    - div role=“dialog” aria-label=“Icon and color”
      - each `{{looks}}` as `k`
        - div role=“radiogroup” aria-label=“{{k.name}}”
          - each `{{k.items}}` as `i`
            - button role=“radio” aria-label=“{{i.name}}” aria-checked=“{{i.on}}” type=“button”
              - if `{{i.icon}}`
                - svg
              - if `{{i.dot}}`
  - div role=“textbox” aria-label=“Goal in one line” “{{about}}”
  - div role=“textbox” aria-label=“Brief” “{{brief}}”
  - div role=“group” aria-label=“Facts”
    - each `{{facts}}` as `f`
      - button aria-label=“{{f.label}}” type=“button”
        - if `{{f.who}}`
          - component **MarkIcon**
        - if `{{f.s}}`
          - svg
        - if `{{f.icon}}`
          - svg
        - “{{f.name}}”
  - “Repositories”
  - div role=“combobox” aria-expanded=“{{reposOpen}}”
    - each `{{repos}}` as `r`
      - “{{r}}”
      - button aria-label=“Remove {{r}}” type=“button”
        - svg
    - “{{typed}}”
    - if `{{suggested}}`
  - if `{{suggested}}`
    - div role=“listbox” aria-label=“Repositories”
      - each `{{suggested}}` as `m`
        - button role=“option” aria-selected=“{{m.on}}” type=“button”
          - “{{m.name}}”
          - “{{m.note}}”
  - p “Bots work in the first one unless a Task names another.”
  - footer
    - button type=“button” “Cancel”
    - button type=“button”
      - “{{submit}}”
      - if `{{submitKey}}` “⌘⏎”

## Copy

### Template

- “New Project”
- “Workspace: Payments”
- “in Payments”
- “Icon and color”
- “Name”
- “Goal in one line”
- “Brief”
- “Facts”
- “Repositories”
- “Remove {{r}}”
- “Bots work in the first one unless a Task names another.”
- “Cancel”
- “⌘⏎”

### Script (default data and state-switched copy)

- “M”
- “0Z”
- “M8 8L8”
- “A”
- “Z”
- “Backlog”
- “Todo”
- “Next up”
- “In progress”
- “In review”
- “Changes requested”
- “Staging”
- “Done”
- “Canceled”
- “Duplicate”
- “M5.2 8.3l1.9 1.9 3.7-4.1”
- “M5.9 5.9l4.2 4.2M10.1 5.9l-4.2 4.2”
- “You”
- “Sentry on-call”
- “PR acceptance”
- “M2.500 4.500h11v7h-11zM2.500 7h11”
- “M9 1.750L4 9h4l-1 5.250L12 7H8z”
- “M8 2l5 2v4c0 3-2 5-5 6-3-1-5-3-5-6V4z”
- “M4 1.750h5l3 3v9.500H4zM9 1.750v3h3”
- “M4 14V2.500M4 3h8l-2 2.750L12 8.500H4”
- “M3 4h10M3 8h10M3 12h10”
- “Tap to Pay”
- “What is it for, in one line”
- “Shops take cards on an iPhone, without a reader”
- “The goal, what to know, and what is left out. Bots read this before every Task.”
- “A shop with an iPhone XS or later takes a card payment in the app. It uses the ledger of Payments v2. Refunds stay on the web for now.”
- “Status”
- “Planned”
- “Lead”
- “Target date”
- “Mar 31”
- “M3.500 3.500h9a1 1 0 0 1 1 1v8a1 1 0 0 1-1 1h-9a1 1 0 0 1-1-1v-8a1 1 0 0 1 1-1zM2.500 7h11M5.500 2v3M10.500 2v3”
- “Icon”
- “Color”
- “Color 1”
- “Color 2”
- “Color 3”
- “Color 4”
- “Paste a link, or type a name”
- “in Payments v2”
- “Create Project”
