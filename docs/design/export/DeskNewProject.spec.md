<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · New Project (DeskNewProject)

- Source: [DeskNewProject.dc.html](../DeskNewProject.dc.html)
- Source hash: `sha256:35e41cfb8db112a2`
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
| state=default / filled / appearance-picker / repository-suggestions, platform=desktop | desktop | partial | 0 |
| state=default / filled / appearance-picker / repository-suggestions, platform=web | web | partial | 0 |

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

## Token

`--accent`, `--elevation-modal`, `--elevation-overlay`, `--fg`, `--fg-disabled`, `--fg-muted`, `--fg-on-popover`, `--fg-on-primary`, `--fg-on-tile-`, `--fg-on-tile-1`, `--fg-subtle`, `--fill-faint`, `--fill-primary`, `--fill-regular`, `--fill-scrim`, `--fill-strong`, `--font-mono`, `--font-sans`, `--line-control`, `--line-hair`, `--line-overlay`, `--radius-capsule`, `--radius-card`, `--radius-inner`, `--radius-panel`, `--radius-tile`, `--surface-card`, `--surface-ground`, `--surface-popover`, `--tile-`, `--tile-1`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- component **DeskProjectList**
- div role=“dialog” aria-label=“New Project”
  - “Payments”
  - svg
  - “New Project”
  - button aria-label=“Close” type=“button”
    - svg
  - button aria-label=“Project icon and color” aria-expanded=“{{appearanceExpanded}}” type=“button”
    - svg
  - input aria-label=“Project name” type=“text” placeholder=“Project name”
  - if `{{appearanceOpen}}`
    - div role=“dialog” aria-label=“Project appearance”
      - div role=“group” aria-label=“Icon”
        - “Icon”
        - each `{{icons}}` as `icon`
          - button aria-label=“{{icon.label}}” aria-pressed=“{{icon.selected}}” type=“button”
            - svg
      - div role=“group” aria-label=“Color”
        - “Color”
        - each `{{colors}}` as `color`
          - button aria-label=“{{color.label}}” aria-pressed=“{{color.selected}}” type=“button”
            - svg
  - input aria-label=“Summary” type=“text” placeholder=“Add a short summary…”
  - if `{{briefFolded}}`
    - button type=“button”
      - svg
      - “Write a brief: the goal, context, and what is out of scope”
  - if `{{briefOpen}}`
    - div role=“textbox” aria-label=“Brief”
      - “Goal”
      - “Every card payment settles through the new ledger, and EU cards pass 3DS2 without a second redirect.”
      - “Bots working this Project's Tasks read this brief.”
  - div role=“group” aria-label=“Properties”
    - button aria-label=“Status: Planned” type=“button”
      - svg
      - “Planned”
    - button aria-label=“Lead: zio-314” type=“button”
      - “Z”
      - “zio-314”
    - button aria-label=“Target date” type=“button”
      - svg
      - “{{dateText}}”
  - “Repositories”
  - “Where Bots work on this Project's Tasks”
  - each `{{repos}}` as `r`
    - “{{r.name}}”
    - if `{{r.isDefault}}` “Default”
    - button aria-label=“{{r.removeLabel}}” type=“button”
      - svg
  - “{{repoInput}}”
  - if `{{suggestOpen}}`
    - div role=“listbox” aria-label=“Repository suggestions”
      - each `{{suggestions}}` as `s`
        - div role=“option” aria-selected=“{{s.selected}}”
          - svg
          - “{{s.name}}”
          - “{{s.meta}}”
  - button type=“button”
    - “Create Project”
    - kbd “⌘↵”

## Copy

### Template

- “New Project”
- “Payments”
- “Close”
- “Project icon and color”
- “Project name”
- “Project appearance”
- “Icon”
- “Color”
- “Summary”
- “Add a short summary…”
- “Write a brief: the goal, context, and what is out of scope”
- “Brief”
- “Goal”
- “Every card payment settles through the new ledger, and EU cards pass 3DS2 without a second redirect.”
- “Bots working this Project's Tasks read this brief.”
- “Properties”
- “Status: Planned”
- “Planned”
- “Lead: zio-314”
- “Z”
- “zio-314”
- “Target date”
- “Repositories”
- “Where Bots work on this Project's Tasks”
- “Default”
- “Repository suggestions”
- “Create Project”
- “⌘↵”

### Script (default data and state-switched copy)

- “M2.5 4.5h11v7h-11zM2.5 7h11”
- “Card”
- “Bolt”
- “M9 1.75L4 9h4l-1 5.25L12 7H8z”
- “Flag”
- “M3.5 14.25V2.25M3.5 2.75h8l-1.75 3 1.75 3h-8”
- “Forest”
- “Lagoon”
- “Rose”
- “Amber”
- “Remove”
- “Used by Instant payouts”
- “Used by Fraud rules engine”
- “Used by 2 Projects”
- “Payments v2”
- “Move card checkout to the new ledger and 3DS2”
- “Target date”
- “Dec 19”
- “Paste a repository, like github.com/acme/pay”
