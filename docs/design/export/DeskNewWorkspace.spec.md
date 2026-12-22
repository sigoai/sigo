<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · New Workspace (DeskNewWorkspace)

- Source: [DeskNewWorkspace.dc.html](../DeskNewWorkspace.dc.html)
- Source hash: `sha256:5a2e680b5e4e4a90`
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
| `state` | enum | blank / suggested / keyTaken / keyInvalid / submitting | "suggested" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| state=blank / suggested / keyTaken / keyInvalid / submitting, platform=desktop | desktop | implemented | 0 |
| state=blank / suggested / keyTaken / keyInvalid / submitting, platform=web | web | implemented | 0 |

State screenshots (run `pnpm design:render DeskNewWorkspace` into `docs/design/export/DeskNewWorkspace/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| platform=desktop, state=blank | dark | `DeskNewWorkspace/platform-desktop__state-blank.dark.png` |
| platform=desktop, state=blank | light | `DeskNewWorkspace/platform-desktop__state-blank.light.png` |
| platform=desktop, state=suggested | dark | `DeskNewWorkspace/platform-desktop__state-suggested.dark.png` |
| platform=desktop, state=suggested | light | `DeskNewWorkspace/platform-desktop__state-suggested.light.png` |
| platform=desktop, state=keyTaken | dark | `DeskNewWorkspace/platform-desktop__state-keyTaken.dark.png` |
| platform=desktop, state=keyTaken | light | `DeskNewWorkspace/platform-desktop__state-keyTaken.light.png` |
| platform=desktop, state=keyInvalid | dark | `DeskNewWorkspace/platform-desktop__state-keyInvalid.dark.png` |
| platform=desktop, state=keyInvalid | light | `DeskNewWorkspace/platform-desktop__state-keyInvalid.light.png` |
| platform=desktop, state=submitting | dark | `DeskNewWorkspace/platform-desktop__state-submitting.dark.png` |
| platform=desktop, state=submitting | light | `DeskNewWorkspace/platform-desktop__state-submitting.light.png` |
| platform=web, state=blank | dark | `DeskNewWorkspace/platform-web__state-blank.dark.png` |
| platform=web, state=blank | light | `DeskNewWorkspace/platform-web__state-blank.light.png` |
| platform=web, state=suggested | dark | `DeskNewWorkspace/platform-web__state-suggested.dark.png` |
| platform=web, state=suggested | light | `DeskNewWorkspace/platform-web__state-suggested.light.png` |
| platform=web, state=keyTaken | dark | `DeskNewWorkspace/platform-web__state-keyTaken.dark.png` |
| platform=web, state=keyTaken | light | `DeskNewWorkspace/platform-web__state-keyTaken.light.png` |
| platform=web, state=keyInvalid | dark | `DeskNewWorkspace/platform-web__state-keyInvalid.dark.png` |
| platform=web, state=keyInvalid | light | `DeskNewWorkspace/platform-web__state-keyInvalid.light.png` |
| platform=web, state=submitting | dark | `DeskNewWorkspace/platform-web__state-submitting.dark.png` |
| platform=web, state=submitting | light | `DeskNewWorkspace/platform-web__state-submitting.light.png` |

## Shared components

- **DeskTaskList** (theme={{theme}}, platform={{platform}}, state=all)

## Token

`--danger`, `--elevation-modal`, `--fg`, `--fg-muted`, `--fg-on-primary`, `--fg-on-tile-`, `--fg-subtle`, `--fill-primary`, `--fill-regular`, `--fill-scrim`, `--fill-selected`, `--fill-strong`, `--font-mono`, `--font-sans`, `--line-control`, `--line-hair`, `--line-well`, `--line-well-focus`, `--radius-capsule`, `--radius-panel`, `--radius-tile`, `--surface-card`, `--surface-ground`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- component **DeskTaskList**
- section role=“dialog” aria-modal=“true”
  - header
    - h2 “New Workspace”
    - button aria-label=“Close” type=“button”
      - svg
  - label
    - “Name”
    - span role=“textbox” aria-label=“Workspace name” “{{nameText}}”
  - “Workspace key”
  - if `{{suggested}}` “Suggested from the name”
  - span role=“textbox” “{{keyText}}”
  - “{{example}}”
  - span role=“{{helpRole}}” “{{keyHelp}}”
  - “Color”
  - div role=“radiogroup”
    - each `{{tiles}}` as `t`
      - button role=“radio” aria-label=“{{t.name}}” aria-checked=“{{t.checked}}” type=“button”
  - footer
    - svg
    - “Only you until you invite people”
    - button type=“button” “Cancel”
    - button type=“button”
      - if `{{submitting}}`
        - svg
      - “{{createLabel}}”

## Copy

### Template

- “New Workspace”
- “Close”
- “Name”
- “Workspace name”
- “Workspace key”
- “Suggested from the name”
- “Color”
- “Only you until you invite people”
- “Cancel”

### Script (default data and state-switched copy)

- “Platform tools”
- “Mobile app”
- “PLT”
- “MOBILE”
- “MA”
- “Color”
- “, unused”
- “e.g. Mobile app”
- “KEY”
- “You already use PLT for another Workspace or as a former key.”
- “Use 2–5 letters, A–Z.”
- “Creating…”
- “Create Workspace”
