<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · Workspace settings · Statuses (DeskWorkspaceStatuses)

- Source: [DeskWorkspaceStatuses.dc.html](../DeskWorkspaceStatuses.dc.html)
- Source hash: `sha256:f940473e0b020ea4`
- Page title: Desktop · Workspace settings · Statuses
- Group: Desktop / Web
- Preview size: 1440 × 900
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "light" |
| `platform` | enum | desktop / web | "desktop" |
| `state` | enum | owner / adding / editing / name-taken / menu / menu-blocked / delete / delete-role / deleted / roles / role-moved / undo-refused | "owner" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| state=owner / adding / editing / name-taken / menu, platform=desktop | desktop | partial | 1 |
| state=roles / role-moved / undo-refused, platform=desktop | desktop | partial | 1 |
| state=menu-blocked / delete / delete-role / deleted, platform=desktop | desktop | partial | 1 |
| state=owner / adding / editing / name-taken / menu, platform=web | web | partial | 1 |
| state=roles / role-moved / undo-refused, platform=web | web | partial | 1 |
| state=menu-blocked / delete / delete-role / deleted, platform=web | web | partial | 1 |

State screenshots (run `pnpm design:render DeskWorkspaceStatuses` into `docs/design/export/DeskWorkspaceStatuses/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| platform=desktop, state=owner | dark | `DeskWorkspaceStatuses/platform-desktop__state-owner.dark.png` |
| platform=desktop, state=owner | light | `DeskWorkspaceStatuses/platform-desktop__state-owner.light.png` |
| platform=desktop, state=adding | dark | `DeskWorkspaceStatuses/platform-desktop__state-adding.dark.png` |
| platform=desktop, state=adding | light | `DeskWorkspaceStatuses/platform-desktop__state-adding.light.png` |
| platform=desktop, state=editing | dark | `DeskWorkspaceStatuses/platform-desktop__state-editing.dark.png` |
| platform=desktop, state=editing | light | `DeskWorkspaceStatuses/platform-desktop__state-editing.light.png` |
| platform=desktop, state=name-taken | dark | `DeskWorkspaceStatuses/platform-desktop__state-name-taken.dark.png` |
| platform=desktop, state=name-taken | light | `DeskWorkspaceStatuses/platform-desktop__state-name-taken.light.png` |
| platform=desktop, state=menu | dark | `DeskWorkspaceStatuses/platform-desktop__state-menu.dark.png` |
| platform=desktop, state=menu | light | `DeskWorkspaceStatuses/platform-desktop__state-menu.light.png` |
| platform=desktop, state=roles | dark | `DeskWorkspaceStatuses/platform-desktop__state-roles.dark.png` |
| platform=desktop, state=roles | light | `DeskWorkspaceStatuses/platform-desktop__state-roles.light.png` |
| platform=desktop, state=role-moved | dark | `DeskWorkspaceStatuses/platform-desktop__state-role-moved.dark.png` |
| platform=desktop, state=role-moved | light | `DeskWorkspaceStatuses/platform-desktop__state-role-moved.light.png` |
| platform=desktop, state=undo-refused | dark | `DeskWorkspaceStatuses/platform-desktop__state-undo-refused.dark.png` |
| platform=desktop, state=undo-refused | light | `DeskWorkspaceStatuses/platform-desktop__state-undo-refused.light.png` |
| platform=desktop, state=menu-blocked | dark | `DeskWorkspaceStatuses/platform-desktop__state-menu-blocked.dark.png` |
| platform=desktop, state=menu-blocked | light | `DeskWorkspaceStatuses/platform-desktop__state-menu-blocked.light.png` |
| platform=desktop, state=delete | dark | `DeskWorkspaceStatuses/platform-desktop__state-delete.dark.png` |
| platform=desktop, state=delete | light | `DeskWorkspaceStatuses/platform-desktop__state-delete.light.png` |
| platform=desktop, state=delete-role | dark | `DeskWorkspaceStatuses/platform-desktop__state-delete-role.dark.png` |
| platform=desktop, state=delete-role | light | `DeskWorkspaceStatuses/platform-desktop__state-delete-role.light.png` |
| platform=desktop, state=deleted | dark | `DeskWorkspaceStatuses/platform-desktop__state-deleted.dark.png` |
| platform=desktop, state=deleted | light | `DeskWorkspaceStatuses/platform-desktop__state-deleted.light.png` |
| platform=web, state=owner | dark | `DeskWorkspaceStatuses/platform-web__state-owner.dark.png` |
| platform=web, state=owner | light | `DeskWorkspaceStatuses/platform-web__state-owner.light.png` |
| platform=web, state=adding | dark | `DeskWorkspaceStatuses/platform-web__state-adding.dark.png` |
| platform=web, state=adding | light | `DeskWorkspaceStatuses/platform-web__state-adding.light.png` |
| platform=web, state=editing | dark | `DeskWorkspaceStatuses/platform-web__state-editing.dark.png` |
| platform=web, state=editing | light | `DeskWorkspaceStatuses/platform-web__state-editing.light.png` |
| platform=web, state=name-taken | dark | `DeskWorkspaceStatuses/platform-web__state-name-taken.dark.png` |
| platform=web, state=name-taken | light | `DeskWorkspaceStatuses/platform-web__state-name-taken.light.png` |
| platform=web, state=menu | dark | `DeskWorkspaceStatuses/platform-web__state-menu.dark.png` |
| platform=web, state=menu | light | `DeskWorkspaceStatuses/platform-web__state-menu.light.png` |
| platform=web, state=roles | dark | `DeskWorkspaceStatuses/platform-web__state-roles.dark.png` |
| platform=web, state=roles | light | `DeskWorkspaceStatuses/platform-web__state-roles.light.png` |
| platform=web, state=role-moved | dark | `DeskWorkspaceStatuses/platform-web__state-role-moved.dark.png` |
| platform=web, state=role-moved | light | `DeskWorkspaceStatuses/platform-web__state-role-moved.light.png` |
| platform=web, state=undo-refused | dark | `DeskWorkspaceStatuses/platform-web__state-undo-refused.dark.png` |
| platform=web, state=undo-refused | light | `DeskWorkspaceStatuses/platform-web__state-undo-refused.light.png` |
| platform=web, state=menu-blocked | dark | `DeskWorkspaceStatuses/platform-web__state-menu-blocked.dark.png` |
| platform=web, state=menu-blocked | light | `DeskWorkspaceStatuses/platform-web__state-menu-blocked.light.png` |
| platform=web, state=delete | dark | `DeskWorkspaceStatuses/platform-web__state-delete.dark.png` |
| platform=web, state=delete | light | `DeskWorkspaceStatuses/platform-web__state-delete.light.png` |
| platform=web, state=delete-role | dark | `DeskWorkspaceStatuses/platform-web__state-delete-role.dark.png` |
| platform=web, state=delete-role | light | `DeskWorkspaceStatuses/platform-web__state-delete-role.light.png` |
| platform=web, state=deleted | dark | `DeskWorkspaceStatuses/platform-web__state-deleted.dark.png` |
| platform=web, state=deleted | light | `DeskWorkspaceStatuses/platform-web__state-deleted.light.png` |

## Shared components

- **DeskTaskList** (theme={{theme}}, platform={{platform}}, state=all)
- **StatusPicker** (theme={{theme}}, state={{r.pick}}, placed=true)
- **StatusPicker** (theme={{theme}}, state=role, placed=true)

## Token

`--accent`, `--danger`, `--elevation-composer-focus`, `--elevation-modal`, `--elevation-overlay`, `--elevation-rest`, `--fg`, `--fg-disabled`, `--fg-muted`, `--fg-on-danger`, `--fg-on-popover`, `--fg-on-primary`, `--fg-on-tile-1`, `--fg-subtle`, `--fill-faint`, `--fill-hover`, `--fill-primary`, `--fill-regular`, `--fill-scrim`, `--fill-selected`, `--fill-strong`, `--fill-switch-off`, `--fill-switch-on`, `--fill-switch-thumb`, `--font-mono`, `--font-sans`, `--line`, `--line-control`, `--line-focus`, `--line-overlay`, `--line-overlay-divider`, `--line-well`, `--radius-capsule`, `--radius-card`, `--radius-panel`, `--radius-row`, `--radius-tile`, `--surface-canvas`, `--surface-float`, `--surface-pane`, `--surface-popover`, `--tile-1`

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
      - a → DeskWorkspaceGeneral
        - svg
        - “General”
      - a → DeskWorkspaceMembers
        - svg
        - “Members”
      - a aria-current=“page” → DeskWorkspaceStatuses
        - svg
        - “Statuses”
      - a → DeskWorkspaceLabels
        - svg
        - “Labels”
  - header
    - if `{{onRoles}}`
      - button aria-label=“Back to Statuses” type=“button”
        - svg
    - h1 “{{title}}”
    - if `{{isWeb}}`
      - button aria-label=“Close Workspace settings” type=“button”
        - svg
  - main
    - if `{{onList}}`
      - each `{{cats}}` as `c`
        - section aria-label=“{{c.name}}”
          - h2
            - “{{c.name}}”
            - button aria-label=“Add a status to {{c.name}}” type=“button”
              - svg
          - each `{{c.rows}}` as `r`
            - if `{{r.on}}`
              - svg
            - svg
            - “{{r.name}}”
            - “{{r.about}}”
            - a aria-label=“{{r.count}} Tasks in {{r.name}}” → DeskTaskList “{{r.count}}”
            - button aria-label=“More for {{r.name}}” type=“button”
              - svg
            - if `{{r.menu}}`
              - div role=“menu” aria-label=“{{r.name}}”
                - button role=“menuitem” type=“button” “Edit…”
                - button role=“menuitem” type=“button” “Move up”
                - button role=“menuitem” type=“button” “Move down”
                - if `{{r.canDelete}}`
                  - button role=“menuitem” type=“button” “Delete…”
                - if `{{r.only}}`
                  - button role=“menuitem” type=“button”
                    - “Delete…”
                    - “Finished work needs one status”
            - if `{{r.deleting}}`
              - component **StatusPicker**
      - section
        - a
          - “What Sigo moves by itself”
          - “Where a Task goes when work starts, is reviewed or is accepted”
          - svg
    - if `{{onRoles}}`
      - section aria-label=“What Sigo moves by itself”
        - each `{{roles}}` as `r`
          - “{{r.label}}”
          - button aria-label=“{{r.label}}: {{r.status}}” type=“button”
            - svg
            - “{{r.status}}”
            - svg
          - if `{{r.open}}`
            - component **StatusPicker**
  - if `{{form}}`
    - form role=“dialog” aria-modal=“true”
      - h2 “{{form.title}}”
      - if `{{form.isNew}}`
        - p “A Task in it counts as open, like the others under Started.”
      - label “Name”
      - svg
      - span role=“textbox” “{{form.name}}”
      - if `{{form.isTaken}}`
        - span role=“alert” “There is already an In review. Use another name.”
      - label “When to use it”
      - textarea placeholder=“Checked on a real iPhone and iPad before review” “{{form.about}}”
      - “Agents read this too”
      - “Color”
      - div role=“radiogroup”
        - each `{{form.colors}}` as `c`
          - button role=“radio” aria-label=“{{c.name}}” aria-checked=“{{c.on}}” type=“button”
            - svg
      - button type=“button” “Cancel”
      - button type=“submit”
        - “{{form.save}}”
        - kbd “⌘⏎”
  - if `{{toast}}`
    - div role=“status”
      - “{{toast.text}}”
      - “{{toast.more}}”
      - if `{{toast.undo}}`
        - button type=“button”
          - “Undo”
          - “⌘Z”
      - button aria-label=“Close message” type=“button”
        - svg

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
- “Back to Statuses”
- “Add a status to {{c.name}}”
- “{{r.count}} Tasks in {{r.name}}”
- “More for {{r.name}}”
- “Edit…”
- “Move up”
- “Move down”
- “Delete…”
- “Finished work needs one status”
- “What Sigo moves by itself”
- “Where a Task goes when work starts, is reviewed or is accepted”
- “{{r.label}}: {{r.status}}”
- “A Task in it counts as open, like the others under Started.”
- “Name”
- “There is already an In review. Use another name.”
- “When to use it”
- “Checked on a real iPhone and iPad before review”
- “Agents read this too”
- “Color”
- “Cancel”
- “⌘⏎”
- “Undo”
- “⌘Z”
- “Close message”

### Script (default data and state-switched copy)

- “Backlog”
- “Worth doing some day. Nobody has planned it yet.”
- “Planned”
- “Unstarted”
- “Agreed to do, but not picked for this week.”
- “Next up”
- “Picked for this week. Start these first.”
- “In progress”
- “Started”
- “Someone or a Bot is working on it.”
- “In review”
- “A delivery waits for its reviewer.”
- “Changes requested”
- “The reviewer asked for changes. The owner picks it up again.”
- “Staging”
- “Merged after review and on staging. Check it there before the release.”
- “Accepted”
- “Completed”
- “The work is done and accepted, by review or by hand.”
- “Canceled”
- “Duplicate”
- “The same work as another Task. Link to it.”
- “New Tasks”
- “A Task is new”
- “Delegated work”
- “A Bot starts work”
- “Review requests”
- “Someone asks for review”
- “Change requests”
- “Changes are requested”
- “Accepted work”
- “The work is accepted”
- “Canceled Tasks”
- “A Task is canceled”
- “Duplicates”
- “A Task is a duplicate”
- “M”
- “0Z”
- “M8 8L8”
- “A”
- “Z”
- “M5.2 8.3l1.9 1.9 3.7-4.1”
- “M5.9 5.9l4.2 4.2M10.1 5.9l-4.2 4.2”
- “ws-icon end”
- “New status”
- “Edit Staging”
- “On device”
- “Add status”
- “Save”
- “What Sigo moves by itself”
- “Statuses”
- “Staging is deleted”
- “Its 4 Tasks are in In review now”
- “New Tasks start in Next up now”
- “Tasks you already have stay where they are”
- “In review could not come back”
- “Mei has changed what Sigo moves since then. Nothing was changed”
