<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · Space settings · Statuses (DeskBoardStatuses)

- Source: [DeskBoardStatuses.dc.html](../DeskBoardStatuses.dc.html)
- Source hash: `sha256:35da5cff0a0fd7a1`
- Page title: Desktop · Space settings · Statuses
- Group: Desktop / Web
- Preview size: 1440 × 900
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "light" |
| `platform` | enum | desktop / web | "desktop" |
| `state` | enum | owner / adding / menu / delete / member | "owner" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| state=owner / adding / menu / delete / member, platform=desktop | desktop | not-started | 0 |
| state=owner / adding / menu / delete / member, platform=web | web | not-started | 0 |

State screenshots (run `pnpm design:render DeskBoardStatuses` into `docs/design/export/DeskBoardStatuses/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| platform=desktop, state=owner | dark | `DeskBoardStatuses/platform-desktop__state-owner.dark.png` |
| platform=desktop, state=owner | light | `DeskBoardStatuses/platform-desktop__state-owner.light.png` |
| platform=desktop, state=adding | dark | `DeskBoardStatuses/platform-desktop__state-adding.dark.png` |
| platform=desktop, state=adding | light | `DeskBoardStatuses/platform-desktop__state-adding.light.png` |
| platform=desktop, state=menu | dark | `DeskBoardStatuses/platform-desktop__state-menu.dark.png` |
| platform=desktop, state=menu | light | `DeskBoardStatuses/platform-desktop__state-menu.light.png` |
| platform=desktop, state=delete | dark | `DeskBoardStatuses/platform-desktop__state-delete.dark.png` |
| platform=desktop, state=delete | light | `DeskBoardStatuses/platform-desktop__state-delete.light.png` |
| platform=desktop, state=member | dark | `DeskBoardStatuses/platform-desktop__state-member.dark.png` |
| platform=desktop, state=member | light | `DeskBoardStatuses/platform-desktop__state-member.light.png` |
| platform=web, state=owner | dark | `DeskBoardStatuses/platform-web__state-owner.dark.png` |
| platform=web, state=owner | light | `DeskBoardStatuses/platform-web__state-owner.light.png` |
| platform=web, state=adding | dark | `DeskBoardStatuses/platform-web__state-adding.dark.png` |
| platform=web, state=adding | light | `DeskBoardStatuses/platform-web__state-adding.light.png` |
| platform=web, state=menu | dark | `DeskBoardStatuses/platform-web__state-menu.dark.png` |
| platform=web, state=menu | light | `DeskBoardStatuses/platform-web__state-menu.light.png` |
| platform=web, state=delete | dark | `DeskBoardStatuses/platform-web__state-delete.dark.png` |
| platform=web, state=delete | light | `DeskBoardStatuses/platform-web__state-delete.light.png` |
| platform=web, state=member | dark | `DeskBoardStatuses/platform-web__state-member.dark.png` |
| platform=web, state=member | light | `DeskBoardStatuses/platform-web__state-member.light.png` |

## Shared components

- **DeskShell** (theme={{theme}}, platform={{platform}}, bots=populated, boards=shared, boards-active=true)

## Token

`--accent`, `--danger`, `--elevation-modal`, `--elevation-overlay`, `--fg`, `--fg-muted`, `--fg-on-accent`, `--fg-on-danger`, `--fg-on-popover`, `--fg-on-tile-1`, `--fg-subtle`, `--fill-regular`, `--fill-scrim`, `--fill-selected`, `--fill-strong`, `--font-sans`, `--line-focus`, `--line-hair`, `--line-overlay`, `--line-well`, `--line-well-focus`, `--radius-capsule`, `--radius-card`, `--radius-inner`, `--radius-panel`, `--radius-row`, `--radius-tile`, `--status-active`, `--status-attention`, `--status-done`, `--surface-card`, `--surface-card-dim`, `--surface-ground`, `--surface-popover`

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
    - h3 “Statuses”
    - button aria-label=“Close Space settings” type=“button”
      - svg
  - main
    - p “Every status belongs to a category. The category sets the icon, the order in lists, and whether a Task counts as done.”
    - if `{{isMember}}`
      - p
        - svg
        - “Only Space Owners can change statuses.”
    - section
      - h2 “Defaults”
      - “New Tasks start in”
      - “Applies to New Task and C. A column’s + uses its own status.”
      - button aria-label=“New Tasks start in: Planned” type=“button”
        - svg
        - “Planned”
        - svg
    - each `{{cats}}` as `c`
      - section aria-label=“{{c.name}}”
        - h2 “{{c.name}}”
        - “{{c.hint}}”
        - if `{{canEdit}}`
          - button aria-label=“Add status to {{c.name}}” type=“button”
            - svg
        - ul
          - each `{{c.rows}}` as `r`
            - li aria-label=“{{r.aria}}”
              - if `{{canEdit}}`
                - svg role=“img” aria-label=“Drag to reorder”
              - svg
              - “{{r.name}}”
              - if `{{r.anchored}}`
                - svg role=“img” aria-label=“Used by Sigo: rename only”
              - “{{r.desc}}”
              - if `{{r.isDefault}}` “Default”
              - “{{r.count}}”
              - if `{{canEdit}}`
                - button aria-label=“Actions for {{r.name}}” aria-expanded=“{{r.menuOpen}}” type=“button”
                  - svg
          - if `{{c.adding}}`
            - li
              - svg
              - span role=“textbox” aria-label=“Status name” “QA on device”
              - span role=“textbox” aria-label=“Description” “Description (optional)”
              - button type=“button” “Cancel”
              - button type=“button” “Add”
  - if `{{menuOpen}}`
    - div role=“menu” aria-label=“Actions for Staging”
      - button role=“menuitem” type=“button” “Rename”
      - button role=“menuitem” type=“button” “Edit description”
      - div role=“separator”
      - button role=“menuitem” type=“button” “Delete status…”
  - if `{{deleting}}`
    - div role=“alertdialog” aria-modal=“true”
      - h2 “Delete Staging?”
      - p “2 Tasks are in Staging. Choose the status they move to. Their timelines record the move.”
      - “Move Tasks to”
      - button aria-label=“Move Tasks to: In review” type=“button”
        - svg
        - “In review”
        - svg
      - button type=“button” “Cancel”
      - button type=“button” “Delete status”

## Copy

### Template

- “Space settings: Payments”
- “Payments”
- “Space settings”
- “Statuses”
- “Close Space settings”
- “Every status belongs to a category. The category sets the icon, the order in lists, and whether a Task counts as done.”
- “Only Space Owners can change statuses.”
- “Defaults”
- “New Tasks start in”
- “Applies to New Task and C. A column’s + uses its own status.”
- “New Tasks start in: Planned”
- “Planned”
- “Add status to {{c.name}}”
- “Drag to reorder”
- “Used by Sigo: rename only”
- “Default”
- “Actions for {{r.name}}”
- “Status name”
- “QA on device”
- “Description”
- “Description (optional)”
- “Cancel”
- “Add”
- “Actions for Staging”
- “Rename”
- “Edit description”
- “Delete status…”
- “Delete Staging?”
- “2 Tasks are in Staging. Choose the status they move to. Their timelines record the move.”
- “Move Tasks to”
- “Move Tasks to: In review”
- “In review”
- “Delete status”

### Script (default data and state-switched copy)

- “M”
- “0Z”
- “M8 8L8”
- “A”
- “Z”
- “M5.2 8.3l1.9 1.9 3.7-4.1”
- “M5.9 5.9l4.2 4.2M10.1 5.9l-4.2 4.2”
- “Tasks”
- “Backlog”
- “Captured, not planned yet”
- “Unstarted”
- “Planned”
- “Planned to do”
- “Next up”
- “Picked for this week”
- “Started”
- “In progress”
- “Someone or a Bot is working on it”
- “In review”
- “A delivery revision waits for review”
- “Changes requested”
- “A reviewer asked for changes”
- “Staging”
- “Merged, checking on staging”
- “Completed”
- “Accepted”
- “Review accepted the delivery”
- “Canceled”
- “Will not be done”
- “Duplicate”
- “Same work as another Task”
- “, used by Sigo”
- “, default for new Tasks”
- “General”
- “Members”
- “Statuses”
- “Labels”
