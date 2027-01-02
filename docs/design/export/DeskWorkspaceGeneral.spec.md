<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · Workspace settings · General (DeskWorkspaceGeneral)

- Source: [DeskWorkspaceGeneral.dc.html](../DeskWorkspaceGeneral.dc.html)
- Source hash: `sha256:74048f7b686a1680`
- Page title: Desktop · Workspace settings · General
- Group: Desktop / Web
- Preview size: 1440 × 900
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "light" |
| `platform` | enum | desktop / web | "desktop" |
| `state` | enum | owner / member / keyTaken / urlEdit / waiting / delete / leave / offline | "owner" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| state=owner / member / keyTaken / urlEdit / delete, platform=desktop | desktop | partial | 0 |
| state=owner / member / keyTaken / urlEdit / delete, platform=web | web | partial | 0 |
| platform=desktop, state=waiting / leave / offline | desktop | not-started | 0 |
| platform=web, state=waiting / leave / offline | web | not-started | 0 |

State screenshots (run `pnpm design:render DeskWorkspaceGeneral` into `docs/design/export/DeskWorkspaceGeneral/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| platform=desktop, state=owner | dark | `DeskWorkspaceGeneral/platform-desktop__state-owner.dark.png` |
| platform=desktop, state=owner | light | `DeskWorkspaceGeneral/platform-desktop__state-owner.light.png` |
| platform=desktop, state=member | dark | `DeskWorkspaceGeneral/platform-desktop__state-member.dark.png` |
| platform=desktop, state=member | light | `DeskWorkspaceGeneral/platform-desktop__state-member.light.png` |
| platform=desktop, state=keyTaken | dark | `DeskWorkspaceGeneral/platform-desktop__state-keyTaken.dark.png` |
| platform=desktop, state=keyTaken | light | `DeskWorkspaceGeneral/platform-desktop__state-keyTaken.light.png` |
| platform=desktop, state=urlEdit | dark | `DeskWorkspaceGeneral/platform-desktop__state-urlEdit.dark.png` |
| platform=desktop, state=urlEdit | light | `DeskWorkspaceGeneral/platform-desktop__state-urlEdit.light.png` |
| platform=desktop, state=delete | dark | `DeskWorkspaceGeneral/platform-desktop__state-delete.dark.png` |
| platform=desktop, state=delete | light | `DeskWorkspaceGeneral/platform-desktop__state-delete.light.png` |
| platform=web, state=owner | dark | `DeskWorkspaceGeneral/platform-web__state-owner.dark.png` |
| platform=web, state=owner | light | `DeskWorkspaceGeneral/platform-web__state-owner.light.png` |
| platform=web, state=member | dark | `DeskWorkspaceGeneral/platform-web__state-member.dark.png` |
| platform=web, state=member | light | `DeskWorkspaceGeneral/platform-web__state-member.light.png` |
| platform=web, state=keyTaken | dark | `DeskWorkspaceGeneral/platform-web__state-keyTaken.dark.png` |
| platform=web, state=keyTaken | light | `DeskWorkspaceGeneral/platform-web__state-keyTaken.light.png` |
| platform=web, state=urlEdit | dark | `DeskWorkspaceGeneral/platform-web__state-urlEdit.dark.png` |
| platform=web, state=urlEdit | light | `DeskWorkspaceGeneral/platform-web__state-urlEdit.light.png` |
| platform=web, state=delete | dark | `DeskWorkspaceGeneral/platform-web__state-delete.dark.png` |
| platform=web, state=delete | light | `DeskWorkspaceGeneral/platform-web__state-delete.light.png` |
| platform=desktop, state=waiting | dark | `DeskWorkspaceGeneral/platform-desktop__state-waiting.dark.png` |
| platform=desktop, state=waiting | light | `DeskWorkspaceGeneral/platform-desktop__state-waiting.light.png` |
| platform=desktop, state=leave | dark | `DeskWorkspaceGeneral/platform-desktop__state-leave.dark.png` |
| platform=desktop, state=leave | light | `DeskWorkspaceGeneral/platform-desktop__state-leave.light.png` |
| platform=desktop, state=offline | dark | `DeskWorkspaceGeneral/platform-desktop__state-offline.dark.png` |
| platform=desktop, state=offline | light | `DeskWorkspaceGeneral/platform-desktop__state-offline.light.png` |
| platform=web, state=waiting | dark | `DeskWorkspaceGeneral/platform-web__state-waiting.dark.png` |
| platform=web, state=waiting | light | `DeskWorkspaceGeneral/platform-web__state-waiting.light.png` |
| platform=web, state=leave | dark | `DeskWorkspaceGeneral/platform-web__state-leave.dark.png` |
| platform=web, state=leave | light | `DeskWorkspaceGeneral/platform-web__state-leave.light.png` |
| platform=web, state=offline | dark | `DeskWorkspaceGeneral/platform-web__state-offline.dark.png` |
| platform=web, state=offline | light | `DeskWorkspaceGeneral/platform-web__state-offline.light.png` |

## Shared components

- **DeskTaskList** (theme={{theme}}, platform={{platform}}, state=all)

## Token

`--accent`, `--danger`, `--elevation-composer-focus`, `--elevation-modal`, `--elevation-overlay`, `--elevation-rest`, `--fg`, `--fg-disabled`, `--fg-muted`, `--fg-on-danger`, `--fg-on-popover`, `--fg-on-primary`, `--fg-on-tile-`, `--fg-on-tile-1`, `--fg-subtle`, `--fill-faint`, `--fill-hover`, `--fill-primary`, `--fill-regular`, `--fill-scrim`, `--fill-selected`, `--fill-strong`, `--fill-switch-off`, `--fill-switch-on`, `--fill-switch-thumb`, `--font-mono`, `--font-sans`, `--line`, `--line-control`, `--line-focus`, `--line-overlay`, `--line-overlay-divider`, `--line-well`, `--radius-capsule`, `--radius-card`, `--radius-panel`, `--radius-row`, `--radius-tile`, `--surface-canvas`, `--surface-float`, `--surface-pane`, `--surface-popover`, `--tile-1`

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
      - a aria-current=“page” → DeskWorkspaceGeneral
        - svg
        - “General”
      - a → DeskWorkspaceMembers
        - svg
        - “Members”
      - a → DeskWorkspaceStatuses
        - svg
        - “Statuses”
      - a → DeskWorkspaceLabels
        - svg
        - “Labels”
  - header
    - h1 “General”
    - if `{{isWeb}}`
      - button aria-label=“Close Workspace settings” type=“button”
        - svg
  - main
    - if `{{note}}`
      - p role=“status” “{{note}}”
    - section aria-label=“Workspace”
      - “Name”
      - if `{{canEdit}}`
        - button aria-label=“Name: Payments. Change” type=“button” “Payments”
      - if `{{locked}}` “Payments”
      - “Key”
      - “Starts every Task number, like {{key}}-41”
      - if `{{showKey}}`
        - button aria-label=“Key: PAY. Change” type=“button” “PAY”
      - if `{{locked}}` “PAY”
      - if `{{keyTaken}}`
        - input aria-label=“Key”
      - if `{{keyTaken}}`
        - p role=“alert” “Design Crit has this key. Use 2 to 5 other letters.”
      - if `{{canEdit}}`
        - label “Workspace URL”
        - “https://sigo.sh/”
        - input
        - if `{{editingUrl}}`
          - button type=“button” “Save”
        - p “{{urlHelp}}”
      - if `{{locked}}`
        - “Workspace URL”
        - “https://sigo.sh/payments”
      - “Color”
      - if `{{canEdit}}`
        - div role=“radiogroup”
          - each `{{colors}}` as `c`
            - button role=“radio” aria-label=“{{c.name}}” aria-checked=“{{c.on}}” type=“button”
      - if `{{locked}}`
    - section aria-label=“Owner”
      - “Owner”
      - if `{{waiting}}` “Mei was asked to take over. Nothing changes until then”
      - “{{owner}}”
      - if `{{ownerAction}}`
        - button type=“button” “{{ownerAction}}”
      - if `{{endAction}}`
        - “{{endTitle}}”
        - if `{{endHint}}` “{{endHint}}”
        - button type=“button” “{{endAction}}”
  - if `{{deleting}}`
    - div role=“alertdialog” aria-modal=“true”
      - h2 “Delete Payments?”
      - p “All 6 people lose it now, and their Bots stop working in it. You can bring it back until Dec 30.”
      - button type=“button” “Cancel”
      - button type=“button”
        - “Delete”
        - kbd “⌘⏎”
  - if `{{leaving}}`
    - div role=“alertdialog” aria-modal=“true”
      - h2 “Leave Payments?”
      - p “You lose its Tasks and Documents, and Iris and PR acceptance stop working in it. What you wrote stays.”
      - button type=“button” “Cancel”
      - button type=“button”
        - “Leave”
        - kbd “⌘⏎”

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
- “Name”
- “Name: Payments. Change”
- “Key”
- “Starts every Task number, like {{key}}-41”
- “Key: PAY. Change”
- “PAY”
- “Design Crit has this key. Use 2 to 5 other letters.”
- “Workspace URL”
- “https://sigo.sh/”
- “Save”
- “https://sigo.sh/payments”
- “Color”
- “Owner”
- “Mei was asked to take over. Nothing changes until then”
- “Delete Payments?”
- “All 6 people lose it now, and their Bots stop working in it. You can bring it back until Dec 30.”
- “Cancel”
- “Delete”
- “⌘⏎”
- “Leave Payments?”
- “You lose its Tasks and Documents, and Iris and PR acceptance stop working in it. What you wrote stays.”
- “Leave”

### Script (default data and state-switched copy)

- “Available”
- “Earlier links keep working.”
- “PAY”
- “Only Leen, the Owner, can change these.”
- “You are offline. You can change these when you are back.”
- “Color 1”
- “Color 2”
- “Color 3”
- “Color 4”
- “You”
- “Leen”
- “Take back”
- “Transfer…”
- “Delete Payments”
- “Leave Payments”
- “You can bring it back for 7 days”
- “Delete…”
- “Leave…”
