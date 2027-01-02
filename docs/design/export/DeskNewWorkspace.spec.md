<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · New Workspace (DeskNewWorkspace)

- Source: [DeskNewWorkspace.dc.html](../DeskNewWorkspace.dc.html)
- Source hash: `sha256:fcec8c3ba89a743f`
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
| `state` | enum | blank / named / checking / suggested / taken / creating / failed / limit | "blank" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| state=blank / named / checking / suggested / taken / creating, platform=desktop | desktop | implemented | 0 |
| state=blank / named / checking / suggested / taken / creating, platform=web | web | implemented | 0 |
| platform=desktop, state=failed / limit | desktop | not-started | 0 |
| platform=web, state=failed / limit | web | not-started | 0 |

State screenshots (run `pnpm design:render DeskNewWorkspace` into `docs/design/export/DeskNewWorkspace/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| platform=desktop, state=blank | dark | `DeskNewWorkspace/platform-desktop__state-blank.dark.png` |
| platform=desktop, state=blank | light | `DeskNewWorkspace/platform-desktop__state-blank.light.png` |
| platform=desktop, state=named | dark | `DeskNewWorkspace/platform-desktop__state-named.dark.png` |
| platform=desktop, state=named | light | `DeskNewWorkspace/platform-desktop__state-named.light.png` |
| platform=desktop, state=checking | dark | `DeskNewWorkspace/platform-desktop__state-checking.dark.png` |
| platform=desktop, state=checking | light | `DeskNewWorkspace/platform-desktop__state-checking.light.png` |
| platform=desktop, state=suggested | dark | `DeskNewWorkspace/platform-desktop__state-suggested.dark.png` |
| platform=desktop, state=suggested | light | `DeskNewWorkspace/platform-desktop__state-suggested.light.png` |
| platform=desktop, state=taken | dark | `DeskNewWorkspace/platform-desktop__state-taken.dark.png` |
| platform=desktop, state=taken | light | `DeskNewWorkspace/platform-desktop__state-taken.light.png` |
| platform=desktop, state=creating | dark | `DeskNewWorkspace/platform-desktop__state-creating.dark.png` |
| platform=desktop, state=creating | light | `DeskNewWorkspace/platform-desktop__state-creating.light.png` |
| platform=web, state=blank | dark | `DeskNewWorkspace/platform-web__state-blank.dark.png` |
| platform=web, state=blank | light | `DeskNewWorkspace/platform-web__state-blank.light.png` |
| platform=web, state=named | dark | `DeskNewWorkspace/platform-web__state-named.dark.png` |
| platform=web, state=named | light | `DeskNewWorkspace/platform-web__state-named.light.png` |
| platform=web, state=checking | dark | `DeskNewWorkspace/platform-web__state-checking.dark.png` |
| platform=web, state=checking | light | `DeskNewWorkspace/platform-web__state-checking.light.png` |
| platform=web, state=suggested | dark | `DeskNewWorkspace/platform-web__state-suggested.dark.png` |
| platform=web, state=suggested | light | `DeskNewWorkspace/platform-web__state-suggested.light.png` |
| platform=web, state=taken | dark | `DeskNewWorkspace/platform-web__state-taken.dark.png` |
| platform=web, state=taken | light | `DeskNewWorkspace/platform-web__state-taken.light.png` |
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

`--accent`, `--danger`, `--elevation-composer-focus`, `--elevation-modal`, `--fg`, `--fg-disabled`, `--fg-muted`, `--fg-on-popover`, `--fg-on-primary`, `--fg-subtle`, `--fill-faint`, `--fill-primary`, `--fill-regular`, `--fill-scrim`, `--fill-selected`, `--font-sans`, `--line`, `--line-focus`, `--line-well`, `--radius-capsule`, `--radius-panel`, `--radius-row`, `--radius-tile`, `--surface-float`, `--surface-ground`, `--surface-popover`, `--tile-`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- component **DeskTaskList**
- if `{{form}}`
  - form role=“dialog” aria-modal=“true”
    - h2 “New Workspace”
    - label “Name”
    - if `{{name}}`
      - span role=“textbox” “{{name}}”
    - if `{{typing}}`
    - if `{{blank}}` “Mobile app”
    - label “Workspace key”
    - span role=“textbox” “{{key}}”
    - if `{{named}}` “Tasks: MA-1, MA-2”
    - “2-5 letters, A-Z. Unique among your Workspaces. You can change it later.”
    - label “Workspace URL”
    - “https://sigo.sh/”
    - span role=“textbox” “{{address}}”
    - span role=“status” “{{urlHint}}”
    - “Color”
    - div role=“radiogroup” aria-label=“Color”
      - each `{{colors}}` as `c`
        - button role=“radio” aria-label=“{{c.name}}” aria-checked=“{{c.on}}” type=“button”
    - if `{{problem}}`
      - p role=“alert” “{{problem}}”
    - “Only you until you invite people”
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
- “Name”
- “Mobile app”
- “Workspace key”
- “Tasks: MA-1, MA-2”
- “2-5 letters, A-Z. Unique among your Workspaces. You can change it later.”
- “Workspace URL”
- “https://sigo.sh/”
- “Color”
- “Only you until you invite people”
- “Cancel”
- “Creating…”
- “Create Workspace”
- “⌘⏎”
- “Free includes one Workspace”
- “You already own one. With Pro you can own as many as you like.”
- “See Pro”

### Script (default data and state-switched copy)

- “Color”
- “KEY”
- “MA”
- “Use 2 to 63 letters, digits or hyphens.”
- “Checking availability...”
- “Already taken. Use mobile-app-2”
- “Available”
- “Mobile app”
- “Not created. Sigo could not be reached. Try again in a moment.”
