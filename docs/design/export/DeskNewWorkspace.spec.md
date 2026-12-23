<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · New Workspace (DeskNewWorkspace)

- Source: [DeskNewWorkspace.dc.html](../DeskNewWorkspace.dc.html)
- Source hash: `sha256:1c738e58fa9fcb63`
- Page title: Desktop · New Workspace
- Group: Desktop / Web
- Preview size: 1440 × 900
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "light" |
| `platform` | enum | desktop / web | "desktop" |
| `state` | enum | blank / named / creating / failed / limit | "blank" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| state=blank / named / creating, platform=desktop | desktop | implemented | 0 |
| state=blank / named / creating, platform=web | web | implemented | 0 |
| platform=desktop, state=failed / limit | desktop | not-started | 0 |
| platform=web, state=failed / limit | web | not-started | 0 |

State screenshots (run `pnpm design:render DeskNewWorkspace` into `docs/design/export/DeskNewWorkspace/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| platform=desktop, state=blank | dark | `DeskNewWorkspace/platform-desktop__state-blank.dark.png` |
| platform=desktop, state=blank | light | `DeskNewWorkspace/platform-desktop__state-blank.light.png` |
| platform=desktop, state=named | dark | `DeskNewWorkspace/platform-desktop__state-named.dark.png` |
| platform=desktop, state=named | light | `DeskNewWorkspace/platform-desktop__state-named.light.png` |
| platform=desktop, state=creating | dark | `DeskNewWorkspace/platform-desktop__state-creating.dark.png` |
| platform=desktop, state=creating | light | `DeskNewWorkspace/platform-desktop__state-creating.light.png` |
| platform=web, state=blank | dark | `DeskNewWorkspace/platform-web__state-blank.dark.png` |
| platform=web, state=blank | light | `DeskNewWorkspace/platform-web__state-blank.light.png` |
| platform=web, state=named | dark | `DeskNewWorkspace/platform-web__state-named.dark.png` |
| platform=web, state=named | light | `DeskNewWorkspace/platform-web__state-named.light.png` |
| platform=web, state=creating | dark | `DeskNewWorkspace/platform-web__state-creating.dark.png` |
| platform=web, state=creating | light | `DeskNewWorkspace/platform-web__state-creating.light.png` |
| platform=desktop, state=failed | dark | `DeskNewWorkspace/platform-desktop__state-failed.dark.png` |
| platform=desktop, state=failed | light | `DeskNewWorkspace/platform-desktop__state-failed.light.png` |
| platform=desktop, state=limit | dark | `DeskNewWorkspace/platform-desktop__state-limit.dark.png` |
| platform=desktop, state=limit | light | `DeskNewWorkspace/platform-desktop__state-limit.light.png` |
| platform=web, state=failed | dark | `DeskNewWorkspace/platform-web__state-failed.dark.png` |
| platform=web, state=failed | light | `DeskNewWorkspace/platform-web__state-failed.light.png` |
| platform=web, state=limit | dark | `DeskNewWorkspace/platform-web__state-limit.dark.png` |
| platform=web, state=limit | light | `DeskNewWorkspace/platform-web__state-limit.light.png` |

## Shared components

- **DeskTaskList** (theme={{theme}}, platform={{platform}}, state=all)

## Token

`--accent`, `--danger`, `--elevation-modal`, `--elevation-overlay`, `--fg`, `--fg-disabled`, `--fg-muted`, `--fg-on-popover`, `--fg-on-primary`, `--fg-subtle`, `--fill-faint`, `--fill-primary`, `--fill-regular`, `--fill-scrim`, `--fill-selected`, `--font-sans`, `--line`, `--line-focus`, `--line-overlay`, `--line-well`, `--radius-capsule`, `--radius-card`, `--radius-panel`, `--radius-row`, `--surface-float`, `--surface-ground`, `--surface-popover`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- component **DeskTaskList**
- if `{{form}}`
  - form role=“dialog” aria-modal=“true”
    - h2 “New Workspace”
    - p “Only you see it until you invite people.”
    - label “Name”
    - if `{{name}}`
      - span role=“textbox” “{{name}}”
    - if `{{typing}}`
    - if `{{blank}}` “Mobile app”
    - “{{hint}}”
    - if `{{problem}}`
      - p role=“alert” “{{problem}}”
    - button type=“button” “Cancel”
    - button type=“submit”
      - if `{{busy}}`
        - svg
        - “Creating…”
      - if `{{idle}}`
        - “Create Workspace”
        - kbd “⌘⏎”
- if `{{limit}}`
  - div role=“alertdialog” aria-modal=“true”
    - h2 “Free includes one Workspace”
    - p “You already own one. With Pro you can own as many as you like.”
    - button type=“button” “Cancel”
    - button type=“button”
      - “See Pro”
      - kbd “⌘⏎”

## Copy

### Template

- “New Workspace”
- “Only you see it until you invite people.”
- “Name”
- “Mobile app”
- “Cancel”
- “Creating…”
- “Create Workspace”
- “⌘⏎”
- “Free includes one Workspace”
- “You already own one. With Pro you can own as many as you like.”
- “See Pro”

### Script (default data and state-switched copy)

- “You can change it later”
- “Its Tasks are numbered MA-1, MA-2 and so on”
- “Mobile app”
- “Not created. Sigo could not be reached. Try again in a moment.”
