<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · Workspace settings · Statuses (DeskWorkspaceStatuses)

- Source: [DeskWorkspaceStatuses.dc.html](../DeskWorkspaceStatuses.dc.html)
- Source hash: `sha256:45179c24fec926c0`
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
| `state` | enum | owner / adding / editing / name-taken / color / menu / menu-blocked / delete / delete-role / deleted / roles / role-moved / undo-refused | "owner" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| state=owner / adding / editing / name-taken / color / menu, platform=desktop | desktop | partial | 1 |
| state=roles / role-moved / undo-refused, platform=desktop | desktop | partial | 1 |
| state=menu-blocked / delete / delete-role / deleted, platform=desktop | desktop | partial | 1 |
| state=owner / adding / editing / name-taken / color / menu, platform=web | web | partial | 1 |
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
| platform=desktop, state=color | dark | `DeskWorkspaceStatuses/platform-desktop__state-color.dark.png` |
| platform=desktop, state=color | light | `DeskWorkspaceStatuses/platform-desktop__state-color.light.png` |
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
| platform=web, state=color | dark | `DeskWorkspaceStatuses/platform-web__state-color.dark.png` |
| platform=web, state=color | light | `DeskWorkspaceStatuses/platform-web__state-color.light.png` |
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
- **StatusPicker** (theme={{theme}}, state=role, placed=true)
- **StatusPicker** (theme={{theme}}, state={{r.deleteState}}, placed=true)

## Token

`--accent`, `--danger`, `--elevation-modal`, `--elevation-overlay`, `--elevation-rest`, `--fg`, `--fg-disabled`, `--fg-muted`, `--fg-on-popover`, `--fg-on-primary`, `--fg-on-tile-1`, `--fg-subtle`, `--fill-faint`, `--fill-hover`, `--fill-primary`, `--fill-regular`, `--fill-scrim`, `--fill-selected`, `--fill-strong`, `--font-sans`, `--line`, `--line-hair`, `--line-overlay`, `--line-overlay-divider`, `--line-well`, `--radius-capsule`, `--radius-card`, `--radius-inner`, `--radius-panel`, `--radius-row`, `--radius-tile`, `--surface-card`, `--surface-card-dim`, `--surface-float`, `--surface-ground`, `--surface-group`, `--surface-popover`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- component **DeskTaskList**
- section role=“dialog” aria-label=“Workspace settings: Payments” aria-modal=“true”
  - aside
    - h2 “Payments”
    - “Workspace settings”
    - nav aria-label=“Workspace settings”
      - each `{{nav}}` as `n`
        - a aria-current=“{{n.current}}” “{{n.name}}”
  - header
    - h3 “Statuses”
    - button aria-label=“Close Workspace settings” type=“button”
      - svg
    - p “Every status belongs to a category. The category sets the icon, the order in lists, and whether a Task counts as done.”
  - main
    - section
      - h4 “Sigo moves Tasks”
      - “Where a Task goes when something happens to it. Anyone can still move it by hand.”
      - each `{{roles}}` as `r`
        - “{{r.label}}”
        - button aria-label=“{{r.label}}: {{r.status}}” aria-expanded=“{{r.open}}” type=“button”
          - svg
          - “{{r.status}}”
          - svg
        - “{{r.allowed}}”
        - if `{{r.isOpen}}`
          - component **StatusPicker**
    - each `{{cats}}` as `c`
      - section aria-label=“{{c.name}}”
        - h4
          - “{{c.name}}”
          - “{{c.hint}}”
          - button aria-label=“Add a status to {{c.name}}” type=“button”
            - svg
        - ul
          - each `{{c.rows}}` as `r`
            - li aria-label=“{{r.aria}}”
              - if `{{r.isEditing}}`
                - form aria-label=“{{editor.title}}”
                  - span role=“textbox” aria-label=“Name”
                    - svg
                    - “{{editor.name}}”
                  - if `{{editor.isTaken}}`
                    - span role=“alert” “In review already exists.”
                  - if `{{editor.isNew}}` “In Started, so Tasks in it are open. A status keeps its category.”
                  - “When to use it”
                  - span role=“textbox” “{{editor.about}}”
                  - “Shown in the status menu. Agents read it too.”
                  - div role=“radiogroup” aria-label=“Color”
                    - each `{{palette}}` as `p`
                      - button role=“radio” aria-label=“{{p.name}}” aria-checked=“{{p.checked}}” type=“button” title=“{{p.name}}”
                        - svg
                  - button type=“button” “Cancel”
                  - button type=“submit” “{{editor.save}}”
              - if `{{r.isRow}}`
                - svg role=“img” aria-label=“Drag to reorder”
                - button aria-label=“Color of {{r.name}}: {{r.color}}” aria-expanded=“{{r.colorOpen}}” type=“button”
                  - svg
                - button type=“button” title=“{{r.name}}” “{{r.name}}”
                - button type=“button” title=“{{r.about}}” “{{r.aboutText}}”
                - “{{r.roles}}”
                - a aria-label=“{{r.countLabel}}” “{{r.count}}”
                - button aria-label=“Actions for {{r.name}}” aria-expanded=“{{r.menuOpen}}” type=“button”
                  - svg
              - if `{{r.colorOpen}}`
                - div role=“dialog” aria-label=“Color of {{r.name}}”
                  - div role=“radiogroup” aria-label=“Color”
                    - each `{{palette}}` as `p`
                      - button role=“radio” aria-label=“{{p.name}}” aria-checked=“{{p.checked}}” type=“button” title=“{{p.name}}”
                        - svg
              - if `{{r.menuOpen}}`
                - div role=“menu” aria-label=“Actions for {{r.name}}”
                  - each `{{rowMenu}}` as `m`
                    - if `{{m.isSep}}`
                      - div role=“separator”
                    - if `{{m.isItem}}`
                      - button role=“menuitem” type=“button” title=“{{m.tip}}”
                        - “{{m.label}}”
                        - if `{{m.isSub}}`
                          - svg
                  - if `{{hasBlockedNote}}`
                    - div role=“separator”
                    - p “Accepted is the only Completed status. Add another before deleting it.”
              - if `{{r.deleteOpen}}`
                - component **StatusPicker**
  - if `{{hasToast}}`
    - div role=“status”
      - “{{toastText}}”
      - if `{{hasToastDetail}}` “{{toastDetail}}”
      - if `{{toastUndo}}`
        - button type=“button”
          - “Undo”
          - kbd “⌘Z”
      - button aria-label=“Dismiss notice” type=“button”
        - svg

## Copy

### Template

- “Workspace settings: Payments”
- “Payments”
- “Workspace settings”
- “Statuses”
- “Close Workspace settings”
- “Every status belongs to a category. The category sets the icon, the order in lists, and whether a Task counts as done.”
- “Sigo moves Tasks”
- “Where a Task goes when something happens to it. Anyone can still move it by hand.”
- “{{r.label}}: {{r.status}}”
- “Add a status to {{c.name}}”
- “Name”
- “In review already exists.”
- “In Started, so Tasks in it are open. A status keeps its category.”
- “When to use it”
- “Shown in the status menu. Agents read it too.”
- “Color”
- “Cancel”
- “Drag to reorder”
- “Color of {{r.name}}: {{r.color}}”
- “Actions for {{r.name}}”
- “Color of {{r.name}}”
- “Accepted is the only Completed status. Add another before deleting it.”
- “Undo”
- “⌘Z”
- “Dismiss notice”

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
- “New Tasks start in”
- “Delegated work”
- “When a Bot starts work”
- “Review requests”
- “When review is requested”
- “Change requests”
- “When changes are requested”
- “Accepted work”
- “When work is accepted”
- “Canceled Tasks”
- “When a Task is canceled”
- “Duplicates”
- “When a Task is a duplicate”
- “QA on device”
- “M”
- “0Z”
- “M8 8L8”
- “A”
- “Z”
- “M5.2 8.3l1.9 1.9 3.7-4.1”
- “M5.9 5.9l4.2 4.2M10.1 5.9l-4.2 4.2”
- “Task”
- “Tasks”
- “, open in All tasks”
- “Add when to use it”
- “Any Backlog or Unstarted status”
- “Any Started status”
- “Any Completed status”
- “Any Canceled status”
- “Rename”
- “Edit description”
- “Change color”
- “Move up”
- “Move down”
- “Delete…”
- “Accepted is the only Completed status. Add another before deleting it.”
- “New status in Started”
- “Edit Staging”
- “For example: checked on a real iPhone and iPad before review.”
- “Add status”
- “Save”
- “Staging deleted”
- “New Tasks now start in Next up”
- “Could not undo”
- “Mei moved Review requests after you did. Nothing changed.”
- “General”
- “Members”
- “Statuses”
- “Labels”
