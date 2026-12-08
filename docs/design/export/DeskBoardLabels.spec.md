<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · Space settings · Labels (DeskBoardLabels)

- Source: [DeskBoardLabels.dc.html](../DeskBoardLabels.dc.html)
- Source hash: `sha256:eb361d1369365bd6`
- Page title: Desktop · Space settings · Labels
- Group: Desktop / Web
- Preview size: 1440 × 900
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "light" |
| `platform` | enum | desktop / web | "desktop" |
| `state` | enum | owner / create / menu / merge / delete / empty / member | "owner" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Deviations |
| --- | --- | --- | --- |
| state=owner / create / menu / merge / delete / empty / member, platform=desktop | desktop | not-started | 0 |
| state=owner / create / menu / merge / delete / empty / member, platform=web | web | not-started | 0 |

State screenshots (run `pnpm design:render DeskBoardLabels` into `docs/design/export/DeskBoardLabels/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| platform=desktop, state=owner | dark | `DeskBoardLabels/platform-desktop__state-owner.dark.png` |
| platform=desktop, state=owner | light | `DeskBoardLabels/platform-desktop__state-owner.light.png` |
| platform=desktop, state=create | dark | `DeskBoardLabels/platform-desktop__state-create.dark.png` |
| platform=desktop, state=create | light | `DeskBoardLabels/platform-desktop__state-create.light.png` |
| platform=desktop, state=menu | dark | `DeskBoardLabels/platform-desktop__state-menu.dark.png` |
| platform=desktop, state=menu | light | `DeskBoardLabels/platform-desktop__state-menu.light.png` |
| platform=desktop, state=merge | dark | `DeskBoardLabels/platform-desktop__state-merge.dark.png` |
| platform=desktop, state=merge | light | `DeskBoardLabels/platform-desktop__state-merge.light.png` |
| platform=desktop, state=delete | dark | `DeskBoardLabels/platform-desktop__state-delete.dark.png` |
| platform=desktop, state=delete | light | `DeskBoardLabels/platform-desktop__state-delete.light.png` |
| platform=desktop, state=empty | dark | `DeskBoardLabels/platform-desktop__state-empty.dark.png` |
| platform=desktop, state=empty | light | `DeskBoardLabels/platform-desktop__state-empty.light.png` |
| platform=desktop, state=member | dark | `DeskBoardLabels/platform-desktop__state-member.dark.png` |
| platform=desktop, state=member | light | `DeskBoardLabels/platform-desktop__state-member.light.png` |
| platform=web, state=owner | dark | `DeskBoardLabels/platform-web__state-owner.dark.png` |
| platform=web, state=owner | light | `DeskBoardLabels/platform-web__state-owner.light.png` |
| platform=web, state=create | dark | `DeskBoardLabels/platform-web__state-create.dark.png` |
| platform=web, state=create | light | `DeskBoardLabels/platform-web__state-create.light.png` |
| platform=web, state=menu | dark | `DeskBoardLabels/platform-web__state-menu.dark.png` |
| platform=web, state=menu | light | `DeskBoardLabels/platform-web__state-menu.light.png` |
| platform=web, state=merge | dark | `DeskBoardLabels/platform-web__state-merge.dark.png` |
| platform=web, state=merge | light | `DeskBoardLabels/platform-web__state-merge.light.png` |
| platform=web, state=delete | dark | `DeskBoardLabels/platform-web__state-delete.dark.png` |
| platform=web, state=delete | light | `DeskBoardLabels/platform-web__state-delete.light.png` |
| platform=web, state=empty | dark | `DeskBoardLabels/platform-web__state-empty.dark.png` |
| platform=web, state=empty | light | `DeskBoardLabels/platform-web__state-empty.light.png` |
| platform=web, state=member | dark | `DeskBoardLabels/platform-web__state-member.dark.png` |
| platform=web, state=member | light | `DeskBoardLabels/platform-web__state-member.light.png` |

## Shared components

- **DeskShell** (theme={{theme}}, platform={{platform}}, bots=populated, boards=shared, boards-active=true)

## Token

`--accent`, `--danger`, `--elevation-modal`, `--elevation-overlay`, `--fg`, `--fg-muted`, `--fg-on-accent`, `--fg-on-danger`, `--fg-on-popover`, `--fg-on-tile-1`, `--fg-subtle`, `--fill-regular`, `--fill-scrim`, `--fill-selected`, `--font-sans`, `--label-blue`, `--label-orange`, `--line-control`, `--line-focus`, `--line-hair`, `--line-overlay`, `--line-well`, `--line-well-focus`, `--radius-capsule`, `--radius-card`, `--radius-inner`, `--radius-panel`, `--radius-row`, `--radius-tile`, `--surface-card`, `--surface-card-dim`, `--surface-ground`, `--surface-popover`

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
    - h3 “Labels”
    - button aria-label=“Close Space settings” type=“button”
      - svg
  - main
    - p “Labels belong to this Space. Members create them from the label picker; Owners rename, recolor, merge, and delete them here.”
    - if `{{isMember}}`
      - p
        - svg
        - “Only Space Owners can change labels here. You can still create labels from a Task.”
    - if `{{hasLabels}}`
      - span role=“searchbox” aria-label=“Filter labels”
        - svg
        - “Filter labels”
      - “{{countText}}”
      - if `{{canEdit}}`
        - button type=“button”
          - svg
          - “New label”
      - “Name”
      - “Tasks”
      - “Created”
      - if `{{canEdit}}`
      - ul
        - if `{{creating}}`
          - li
            - button aria-label=“Color: Blue” aria-expanded=“true” type=“button”
            - span role=“textbox” aria-label=“Label name” “Refunds”
            - button type=“button” “Cancel”
            - button type=“button” “Create”
        - each `{{labels}}` as `l`
          - li aria-label=“{{l.aria}}”
            - “{{l.name}}”
            - a aria-label=“{{l.countLabel}}” “{{l.count}}”
            - “{{l.created}}”
            - if `{{canEdit}}`
              - button aria-label=“Actions for {{l.name}}” aria-expanded=“{{l.menuOpen}}” type=“button”
                - svg
    - if `{{isEmpty}}`
      - section aria-label=“No labels”
        - svg
        - h2 “No labels yet”
        - p “Labels sort Tasks across statuses, like Bug or Checkout. Create one here, or type a new name in any Task’s label picker.”
        - button type=“button”
          - svg
          - “New label”
  - if `{{creating}}`
    - div role=“dialog” aria-label=“Label color”
      - each `{{palette}}` as `p`
        - button role=“radio” aria-label=“{{p.name}}” aria-checked=“{{p.checked}}” type=“button”
  - if `{{menuOpen}}`
    - div role=“menu” aria-label=“Actions for UI copy”
      - button role=“menuitem” type=“button” “Rename”
      - button role=“menuitem” type=“button”
        - “Change color”
        - svg
      - button role=“menuitem” type=“button” “Merge into…”
      - div role=“separator”
      - button role=“menuitem” type=“button” “Delete label…”
  - if `{{merging}}`
    - div role=“dialog” aria-modal=“true”
      - h2 “Merge UI copy into another label”
      - p “The 1 Task labeled UI copy gets the label you choose, then UI copy is deleted. Their timelines record the change.”
      - “Merge into”
      - button aria-label=“Merge into: Copy” type=“button”
        - “Copy”
        - svg
      - button type=“button” “Cancel”
      - button type=“button” “Merge labels”
  - if `{{deleting}}`
    - div role=“alertdialog” aria-modal=“true”
      - h2 “Delete Tech debt?”
      - p “It is removed from 6 Tasks. Saved filters that use it stop matching. This can’t be undone.”
      - button type=“button” “Cancel”
      - button type=“button” “Delete label”

## Copy

### Template

- “Space settings: Payments”
- “Payments”
- “Space settings”
- “Labels”
- “Close Space settings”
- “Labels belong to this Space. Members create them from the label picker; Owners rename, recolor, merge, and delete them here.”
- “Only Space Owners can change labels here. You can still create labels from a Task.”
- “Filter labels”
- “New label”
- “Name”
- “Tasks”
- “Created”
- “Color: Blue”
- “Label name”
- “Refunds”
- “Cancel”
- “Create”
- “Actions for {{l.name}}”
- “No labels”
- “No labels yet”
- “Labels sort Tasks across statuses, like Bug or Checkout. Create one here, or type a new name in any Task’s label picker.”
- “Label color”
- “Actions for UI copy”
- “Rename”
- “Change color”
- “Merge into…”
- “Delete label…”
- “Merge UI copy into another label”
- “The 1 Task labeled UI copy gets the label you choose, then UI copy is deleted. Their timelines record the change.”
- “Merge into”
- “Merge into: Copy”
- “Copy”
- “Merge labels”
- “Delete Tech debt?”
- “It is removed from 6 Tasks. Saved filters that use it stop matching. This can’t be undone.”
- “Delete label”

### Script (default data and state-switched copy)

- “Bug”
- “Mei · Oct 2”
- “Checkout”
- “Copy”
- “You · Oct 9”
- “Infra”
- “Leen · Oct 3”
- “Payouts”
- “You · Oct 12”
- “Safari”
- “Mei · Nov 18”
- “Tech debt”
- “Leen · Nov 2”
- “UI copy”
- “Ada · Nov 30”
- “Task”
- “Tasks”
- “, open in Task list”
- “General”
- “Members”
- “Statuses”
- “Labels”
