<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · Workspace settings · General (DeskWorkspaceGeneral)

- Source: [DeskWorkspaceGeneral.dc.html](../DeskWorkspaceGeneral.dc.html)
- Source hash: `sha256:9484783a9fa0057a`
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
| `state` | enum | owner / member / keyTaken / delete | "owner" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| state=owner / member / keyTaken / delete, platform=desktop | desktop | partial | 0 |
| state=owner / member / keyTaken / delete, platform=web | web | partial | 0 |

State screenshots (run `pnpm design:render DeskWorkspaceGeneral` into `docs/design/export/DeskWorkspaceGeneral/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| platform=desktop, state=owner | dark | `DeskWorkspaceGeneral/platform-desktop__state-owner.dark.png` |
| platform=desktop, state=owner | light | `DeskWorkspaceGeneral/platform-desktop__state-owner.light.png` |
| platform=desktop, state=member | dark | `DeskWorkspaceGeneral/platform-desktop__state-member.dark.png` |
| platform=desktop, state=member | light | `DeskWorkspaceGeneral/platform-desktop__state-member.light.png` |
| platform=desktop, state=keyTaken | dark | `DeskWorkspaceGeneral/platform-desktop__state-keyTaken.dark.png` |
| platform=desktop, state=keyTaken | light | `DeskWorkspaceGeneral/platform-desktop__state-keyTaken.light.png` |
| platform=desktop, state=delete | dark | `DeskWorkspaceGeneral/platform-desktop__state-delete.dark.png` |
| platform=desktop, state=delete | light | `DeskWorkspaceGeneral/platform-desktop__state-delete.light.png` |
| platform=web, state=owner | dark | `DeskWorkspaceGeneral/platform-web__state-owner.dark.png` |
| platform=web, state=owner | light | `DeskWorkspaceGeneral/platform-web__state-owner.light.png` |
| platform=web, state=member | dark | `DeskWorkspaceGeneral/platform-web__state-member.dark.png` |
| platform=web, state=member | light | `DeskWorkspaceGeneral/platform-web__state-member.light.png` |
| platform=web, state=keyTaken | dark | `DeskWorkspaceGeneral/platform-web__state-keyTaken.dark.png` |
| platform=web, state=keyTaken | light | `DeskWorkspaceGeneral/platform-web__state-keyTaken.light.png` |
| platform=web, state=delete | dark | `DeskWorkspaceGeneral/platform-web__state-delete.dark.png` |
| platform=web, state=delete | light | `DeskWorkspaceGeneral/platform-web__state-delete.light.png` |

## Shared components

- **DeskShell** (theme={{theme}}, platform={{platform}}, bots=populated, workspaces=shared, workspaces-active=true)

## Token

`--danger`, `--elevation-modal`, `--fg`, `--fg-muted`, `--fg-on-danger`, `--fg-on-tile-`, `--fg-on-tile-1`, `--fg-subtle`, `--fill-regular`, `--fill-scrim`, `--fill-selected`, `--fill-strong`, `--font-mono`, `--font-sans`, `--line-control`, `--line-hair`, `--line-well`, `--radius-capsule`, `--radius-card`, `--radius-panel`, `--radius-row`, `--radius-tile`, `--surface-card`, `--surface-card-dim`, `--surface-ground`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- component **DeskShell**
- section role=“dialog” aria-label=“Workspace settings: Payments” aria-modal=“true”
  - aside
    - h2 “Payments”
    - “Workspace settings”
    - nav aria-label=“Workspace settings”
      - each `{{nav}}` as `n`
        - a aria-current=“{{n.current}}” “{{n.name}}”
  - header
    - h3 “General”
    - button aria-label=“Close Workspace settings” type=“button”
      - svg
  - main
    - if `{{isMember}}`
      - p
        - svg
        - “Only Workspace Owners can change the name, key, and color, or delete the Workspace.”
    - section aria-label=“Workspace”
      - h2 “Workspace”
      - “Name”
      - if `{{canEdit}}`
        - span role=“textbox” aria-label=“Workspace name” “Payments”
      - if `{{isMember}}` “Payments”
      - “Workspace key”
      - “2–5 letters, A–Z. Tasks show the new key, for example PAY-41 becomes PMT-41. Links and mentions with old numbers keep working.”
      - if `{{keyTaken}}`
        - span role=“alert” “You already use PLT for another Workspace or as a former key.”
      - if `{{canEdit}}`
        - span role=“textbox” aria-label=“Workspace key” “{{keyValue}}”
      - if `{{isMember}}` “PAY”
      - “Color”
      - div role=“radiogroup” aria-label=“Workspace color”
        - each `{{tiles}}` as `t`
          - button role=“radio” aria-label=“{{t.name}}” aria-checked=“{{t.checked}}” type=“button”
    - section aria-label=“Visibility”
      - h2 “Visibility”
      - svg
      - “Shared with 3 members”
      - “Every member sees every Task and its published evidence. A Workspace whose only member is you is private.”
      - button type=“button” “{{membersLink}}”
    - section aria-label=“Membership”
      - h2 “Membership”
      - “{{leaveTitle}}”
      - “{{leaveHint}}”
      - button type=“button” “{{leaveLabel}}”
    - if `{{canEdit}}`
      - section aria-label=“Danger zone”
        - h2 “Danger zone”
        - “Delete Workspace”
        - “Hides Payments from every member at once. You can restore it for 7 days.”
        - button type=“button” “Delete Workspace…”
  - if `{{deleting}}`
    - div role=“alertdialog” aria-modal=“true”
      - h2 “Delete Payments?”
      - p “Payments and its 49 Tasks disappear for all 3 members right away. Bots on the Workspace stop their in-progress work.”
      - p “You can restore it from Recently deleted in the Workspace switcher until Dec 16. After that, its Tasks, comments, and published evidence are permanently deleted.”
      - button type=“button” “Cancel”
      - button type=“button” “Delete Workspace”

## Copy

### Template

- “Workspace settings: Payments”
- “Payments”
- “Workspace settings”
- “General”
- “Close Workspace settings”
- “Only Workspace Owners can change the name, key, and color, or delete the Workspace.”
- “Workspace”
- “Name”
- “Workspace name”
- “Workspace key”
- “2–5 letters, A–Z. Tasks show the new key, for example PAY-41 becomes PMT-41. Links and mentions with old numbers keep working.”
- “You already use PLT for another Workspace or as a former key.”
- “PAY”
- “Color”
- “Workspace color”
- “Visibility”
- “Shared with 3 members”
- “Every member sees every Task and its published evidence. A Workspace whose only member is you is private.”
- “Membership”
- “Danger zone”
- “Delete Workspace”
- “Hides Payments from every member at once. You can restore it for 7 days.”
- “Delete Workspace…”
- “Delete Payments?”
- “Payments and its 49 Tasks disappear for all 3 members right away. Bots on the Workspace stop their in-progress work.”
- “You can restore it from Recently deleted in the Workspace switcher until Dec 16. After that, its Tasks, comments, and published evidence are permanently deleted.”
- “Cancel”

### Script (default data and state-switched copy)

- “General”
- “Members”
- “Statuses”
- “Labels”
- “Color 1”
- “Color 2”
- “Color 3”
- “Color 4”
- “Manage members”
- “View members”
- “PLT”
- “PAY”
- “Transfer ownership”
- “Leave Workspace”
- “To leave, make someone else the Owner first.”
- “You lose access to its Tasks. Your Bots leave with you, and their in-progress work on this Workspace stops.”
- “Transfer ownership…”
- “Leave Workspace…”
