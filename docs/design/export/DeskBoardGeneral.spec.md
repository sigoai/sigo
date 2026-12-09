<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · Space settings · General (DeskBoardGeneral)

- Source: [DeskBoardGeneral.dc.html](../DeskBoardGeneral.dc.html)
- Source hash: `sha256:ed9afe0efe03ab61`
- Page title: Desktop · Space settings · General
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

| State | Platform | Implementation | Deviations |
| --- | --- | --- | --- |
| state=owner / member / keyTaken / delete, platform=desktop | desktop | not-started | 0 |
| state=owner / member / keyTaken / delete, platform=web | web | not-started | 0 |

State screenshots (run `pnpm design:render DeskBoardGeneral` into `docs/design/export/DeskBoardGeneral/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| platform=desktop, state=owner | dark | `DeskBoardGeneral/platform-desktop__state-owner.dark.png` |
| platform=desktop, state=owner | light | `DeskBoardGeneral/platform-desktop__state-owner.light.png` |
| platform=desktop, state=member | dark | `DeskBoardGeneral/platform-desktop__state-member.dark.png` |
| platform=desktop, state=member | light | `DeskBoardGeneral/platform-desktop__state-member.light.png` |
| platform=desktop, state=keyTaken | dark | `DeskBoardGeneral/platform-desktop__state-keyTaken.dark.png` |
| platform=desktop, state=keyTaken | light | `DeskBoardGeneral/platform-desktop__state-keyTaken.light.png` |
| platform=desktop, state=delete | dark | `DeskBoardGeneral/platform-desktop__state-delete.dark.png` |
| platform=desktop, state=delete | light | `DeskBoardGeneral/platform-desktop__state-delete.light.png` |
| platform=web, state=owner | dark | `DeskBoardGeneral/platform-web__state-owner.dark.png` |
| platform=web, state=owner | light | `DeskBoardGeneral/platform-web__state-owner.light.png` |
| platform=web, state=member | dark | `DeskBoardGeneral/platform-web__state-member.dark.png` |
| platform=web, state=member | light | `DeskBoardGeneral/platform-web__state-member.light.png` |
| platform=web, state=keyTaken | dark | `DeskBoardGeneral/platform-web__state-keyTaken.dark.png` |
| platform=web, state=keyTaken | light | `DeskBoardGeneral/platform-web__state-keyTaken.light.png` |
| platform=web, state=delete | dark | `DeskBoardGeneral/platform-web__state-delete.dark.png` |
| platform=web, state=delete | light | `DeskBoardGeneral/platform-web__state-delete.light.png` |

## Shared components

- **DeskShell** (theme={{theme}}, platform={{platform}}, bots=populated, boards=shared, boards-active=true)

## Token

`--danger`, `--elevation-modal`, `--fg`, `--fg-muted`, `--fg-on-danger`, `--fg-on-tile-`, `--fg-on-tile-1`, `--fg-subtle`, `--fill-regular`, `--fill-scrim`, `--fill-selected`, `--fill-strong`, `--font-mono`, `--font-sans`, `--line-control`, `--line-hair`, `--line-well`, `--radius-capsule`, `--radius-card`, `--radius-panel`, `--radius-row`, `--radius-tile`, `--surface-card`, `--surface-card-dim`, `--surface-ground`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- component **DeskShell**
- section role=“dialog” aria-label=“Space settings: Payments” aria-modal=“true”
  - aside
    - h2 “Payments”
    - “Space settings”
    - nav aria-label=“Space settings”
      - each `{{nav}}` as `n`
        - a aria-current=“{{n.current}}” “{{n.name}}”
  - header
    - h3 “General”
    - button aria-label=“Close Space settings” type=“button”
      - svg
  - main
    - if `{{isMember}}`
      - p
        - svg
        - “Only Space Owners can change the name, key, and color, or delete the Space.”
    - section aria-label=“Space”
      - h2 “Space”
      - “Name”
      - if `{{canEdit}}`
        - span role=“textbox” aria-label=“Space name” “Payments”
      - if `{{isMember}}` “Payments”
      - “Space key”
      - “2–5 letters, A–Z. Tasks show the new key, for example PAY-41 becomes PMT-41. Links and mentions with old numbers keep working.”
      - if `{{keyTaken}}`
        - span role=“alert” “You already use PLT for another Space or as a former key.”
      - if `{{canEdit}}`
        - span role=“textbox” aria-label=“Space key” “{{keyValue}}”
      - if `{{isMember}}` “PAY”
      - “Color”
      - div role=“radiogroup” aria-label=“Space color”
        - each `{{tiles}}` as `t`
          - button role=“radio” aria-label=“{{t.name}}” aria-checked=“{{t.checked}}” type=“button”
    - section aria-label=“Visibility”
      - h2 “Visibility”
      - svg
      - “Shared with 3 members”
      - “Every member sees every Task and its published evidence. A Space whose only member is you is private.”
      - button type=“button” “{{membersLink}}”
    - section aria-label=“Membership”
      - h2 “Membership”
      - “Leave Space”
      - “{{leaveHint}}”
      - button type=“button” “Leave Space…”
      - if `{{canEdit}}`
        - p role=“note”
          - svg
          - “To stop using this Space, delete it below. Transferring ownership isn’t available yet.”
    - if `{{canEdit}}`
      - section aria-label=“Danger zone”
        - h2 “Danger zone”
        - “Delete Space”
        - “Hides Payments from every member at once. You can restore it for 7 days.”
        - button type=“button” “Delete Space…”
  - if `{{deleting}}`
    - div role=“alertdialog” aria-modal=“true”
      - h2 “Delete Payments?”
      - p “Payments and its 49 Tasks disappear for all 3 members right away. Bots on the Space stop their in-progress work.”
      - p “You can restore it from Recently deleted in the Space switcher until Dec 16. After that, its Tasks, comments, and published evidence are permanently deleted.”
      - button type=“button” “Cancel”
      - button type=“button” “Delete Space”

## Copy

### Template

- “Space settings: Payments”
- “Payments”
- “Space settings”
- “General”
- “Close Space settings”
- “Only Space Owners can change the name, key, and color, or delete the Space.”
- “Space”
- “Name”
- “Space name”
- “Space key”
- “2–5 letters, A–Z. Tasks show the new key, for example PAY-41 becomes PMT-41. Links and mentions with old numbers keep working.”
- “You already use PLT for another Space or as a former key.”
- “PAY”
- “Color”
- “Space color”
- “Visibility”
- “Shared with 3 members”
- “Every member sees every Task and its published evidence. A Space whose only member is you is private.”
- “Membership”
- “Leave Space”
- “Leave Space…”
- “To stop using this Space, delete it below. Transferring ownership isn’t available yet.”
- “Danger zone”
- “Delete Space”
- “Hides Payments from every member at once. You can restore it for 7 days.”
- “Delete Space…”
- “Delete Payments?”
- “Payments and its 49 Tasks disappear for all 3 members right away. Bots on the Space stop their in-progress work.”
- “You can restore it from Recently deleted in the Space switcher until Dec 16. After that, its Tasks, comments, and published evidence are permanently deleted.”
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
- “You’re the Owner of this Space. The Owner can’t leave.”
- “You lose access to its Tasks. Your Bots leave with you, and their in-progress work on this Space stops.”
