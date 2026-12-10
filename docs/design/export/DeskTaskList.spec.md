<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · Task list (DeskTaskList)

- Source: [DeskTaskList.dc.html](../DeskTaskList.dc.html)
- Source hash: `sha256:4d4791c20535c6d4`
- Page title: Desktop · Task list
- Group: Desktop / Web
- Preview size: 1440 × 900
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "light" |
| `platform` | enum | desktop / web | "desktop" |
| `tab` | enum | tasks / pages / designs | "tasks" |
| `state` | enum | mine / all / empty / members / switcher / switcherDeleted / board / display / bulk / noSpaces / loading / unavailable / offline / loadError | "all" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Deviations |
| --- | --- | --- | --- |
| tab=tasks / pages / designs, state=mine / all / empty / members / switcher / switcherDeleted / board / display / bulk, platform=desktop | desktop | not-started | 0 |
| tab=tasks / pages / designs, state=mine / all / empty / members / switcher / switcherDeleted / board / display / bulk, platform=web | web | not-started | 0 |
| tab=tasks, state=noSpaces / loading / unavailable / offline / loadError, platform=desktop | desktop | implemented | 0 |
| tab=tasks, state=noSpaces / loading / unavailable / offline / loadError, platform=web | web | implemented | 0 |

State screenshots (run `pnpm design:render DeskTaskList` into `docs/design/export/DeskTaskList/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| platform=desktop, tab=tasks, state=mine | dark | `DeskTaskList/platform-desktop__tab-tasks__state-mine.dark.png` |
| platform=desktop, tab=tasks, state=mine | light | `DeskTaskList/platform-desktop__tab-tasks__state-mine.light.png` |
| platform=desktop, tab=tasks, state=all | dark | `DeskTaskList/platform-desktop__tab-tasks__state-all.dark.png` |
| platform=desktop, tab=tasks, state=all | light | `DeskTaskList/platform-desktop__tab-tasks__state-all.light.png` |
| platform=desktop, tab=tasks, state=empty | dark | `DeskTaskList/platform-desktop__tab-tasks__state-empty.dark.png` |
| platform=desktop, tab=tasks, state=empty | light | `DeskTaskList/platform-desktop__tab-tasks__state-empty.light.png` |
| platform=desktop, tab=tasks, state=members | dark | `DeskTaskList/platform-desktop__tab-tasks__state-members.dark.png` |
| platform=desktop, tab=tasks, state=members | light | `DeskTaskList/platform-desktop__tab-tasks__state-members.light.png` |
| platform=desktop, tab=tasks, state=switcher | dark | `DeskTaskList/platform-desktop__tab-tasks__state-switcher.dark.png` |
| platform=desktop, tab=tasks, state=switcher | light | `DeskTaskList/platform-desktop__tab-tasks__state-switcher.light.png` |
| platform=desktop, tab=tasks, state=switcherDeleted | dark | `DeskTaskList/platform-desktop__tab-tasks__state-switcherDeleted.dark.png` |
| platform=desktop, tab=tasks, state=switcherDeleted | light | `DeskTaskList/platform-desktop__tab-tasks__state-switcherDeleted.light.png` |
| platform=desktop, tab=tasks, state=board | dark | `DeskTaskList/platform-desktop__tab-tasks__state-board.dark.png` |
| platform=desktop, tab=tasks, state=board | light | `DeskTaskList/platform-desktop__tab-tasks__state-board.light.png` |
| platform=desktop, tab=tasks, state=display | dark | `DeskTaskList/platform-desktop__tab-tasks__state-display.dark.png` |
| platform=desktop, tab=tasks, state=display | light | `DeskTaskList/platform-desktop__tab-tasks__state-display.light.png` |
| platform=desktop, tab=tasks, state=bulk | dark | `DeskTaskList/platform-desktop__tab-tasks__state-bulk.dark.png` |
| platform=desktop, tab=tasks, state=bulk | light | `DeskTaskList/platform-desktop__tab-tasks__state-bulk.light.png` |
| platform=desktop, tab=pages, state=mine | dark | `DeskTaskList/platform-desktop__tab-pages__state-mine.dark.png` |
| platform=desktop, tab=pages, state=mine | light | `DeskTaskList/platform-desktop__tab-pages__state-mine.light.png` |
| platform=desktop, tab=pages, state=all | dark | `DeskTaskList/platform-desktop__tab-pages__state-all.dark.png` |
| platform=desktop, tab=pages, state=all | light | `DeskTaskList/platform-desktop__tab-pages__state-all.light.png` |
| platform=desktop, tab=pages, state=empty | dark | `DeskTaskList/platform-desktop__tab-pages__state-empty.dark.png` |
| platform=desktop, tab=pages, state=empty | light | `DeskTaskList/platform-desktop__tab-pages__state-empty.light.png` |
| platform=desktop, tab=pages, state=members | dark | `DeskTaskList/platform-desktop__tab-pages__state-members.dark.png` |
| platform=desktop, tab=pages, state=members | light | `DeskTaskList/platform-desktop__tab-pages__state-members.light.png` |
| platform=desktop, tab=pages, state=switcher | dark | `DeskTaskList/platform-desktop__tab-pages__state-switcher.dark.png` |
| platform=desktop, tab=pages, state=switcher | light | `DeskTaskList/platform-desktop__tab-pages__state-switcher.light.png` |
| platform=desktop, tab=pages, state=switcherDeleted | dark | `DeskTaskList/platform-desktop__tab-pages__state-switcherDeleted.dark.png` |
| platform=desktop, tab=pages, state=switcherDeleted | light | `DeskTaskList/platform-desktop__tab-pages__state-switcherDeleted.light.png` |
| platform=desktop, tab=pages, state=board | dark | `DeskTaskList/platform-desktop__tab-pages__state-board.dark.png` |
| platform=desktop, tab=pages, state=board | light | `DeskTaskList/platform-desktop__tab-pages__state-board.light.png` |
| platform=desktop, tab=pages, state=display | dark | `DeskTaskList/platform-desktop__tab-pages__state-display.dark.png` |
| platform=desktop, tab=pages, state=display | light | `DeskTaskList/platform-desktop__tab-pages__state-display.light.png` |
| platform=desktop, tab=pages, state=bulk | dark | `DeskTaskList/platform-desktop__tab-pages__state-bulk.dark.png` |
| platform=desktop, tab=pages, state=bulk | light | `DeskTaskList/platform-desktop__tab-pages__state-bulk.light.png` |
| platform=desktop, tab=designs, state=mine | dark | `DeskTaskList/platform-desktop__tab-designs__state-mine.dark.png` |
| platform=desktop, tab=designs, state=mine | light | `DeskTaskList/platform-desktop__tab-designs__state-mine.light.png` |
| platform=desktop, tab=designs, state=all | dark | `DeskTaskList/platform-desktop__tab-designs__state-all.dark.png` |
| platform=desktop, tab=designs, state=all | light | `DeskTaskList/platform-desktop__tab-designs__state-all.light.png` |
| platform=desktop, tab=designs, state=empty | dark | `DeskTaskList/platform-desktop__tab-designs__state-empty.dark.png` |
| platform=desktop, tab=designs, state=empty | light | `DeskTaskList/platform-desktop__tab-designs__state-empty.light.png` |
| platform=desktop, tab=designs, state=members | dark | `DeskTaskList/platform-desktop__tab-designs__state-members.dark.png` |
| platform=desktop, tab=designs, state=members | light | `DeskTaskList/platform-desktop__tab-designs__state-members.light.png` |
| platform=desktop, tab=designs, state=switcher | dark | `DeskTaskList/platform-desktop__tab-designs__state-switcher.dark.png` |
| platform=desktop, tab=designs, state=switcher | light | `DeskTaskList/platform-desktop__tab-designs__state-switcher.light.png` |
| platform=desktop, tab=designs, state=switcherDeleted | dark | `DeskTaskList/platform-desktop__tab-designs__state-switcherDeleted.dark.png` |
| platform=desktop, tab=designs, state=switcherDeleted | light | `DeskTaskList/platform-desktop__tab-designs__state-switcherDeleted.light.png` |
| platform=desktop, tab=designs, state=board | dark | `DeskTaskList/platform-desktop__tab-designs__state-board.dark.png` |
| platform=desktop, tab=designs, state=board | light | `DeskTaskList/platform-desktop__tab-designs__state-board.light.png` |
| platform=desktop, tab=designs, state=display | dark | `DeskTaskList/platform-desktop__tab-designs__state-display.dark.png` |
| platform=desktop, tab=designs, state=display | light | `DeskTaskList/platform-desktop__tab-designs__state-display.light.png` |
| platform=desktop, tab=designs, state=bulk | dark | `DeskTaskList/platform-desktop__tab-designs__state-bulk.dark.png` |
| platform=desktop, tab=designs, state=bulk | light | `DeskTaskList/platform-desktop__tab-designs__state-bulk.light.png` |
| platform=web, tab=tasks, state=mine | dark | `DeskTaskList/platform-web__tab-tasks__state-mine.dark.png` |
| platform=web, tab=tasks, state=mine | light | `DeskTaskList/platform-web__tab-tasks__state-mine.light.png` |
| platform=web, tab=tasks, state=all | dark | `DeskTaskList/platform-web__tab-tasks__state-all.dark.png` |
| platform=web, tab=tasks, state=all | light | `DeskTaskList/platform-web__tab-tasks__state-all.light.png` |
| platform=web, tab=tasks, state=empty | dark | `DeskTaskList/platform-web__tab-tasks__state-empty.dark.png` |
| platform=web, tab=tasks, state=empty | light | `DeskTaskList/platform-web__tab-tasks__state-empty.light.png` |
| platform=web, tab=tasks, state=members | dark | `DeskTaskList/platform-web__tab-tasks__state-members.dark.png` |
| platform=web, tab=tasks, state=members | light | `DeskTaskList/platform-web__tab-tasks__state-members.light.png` |
| platform=web, tab=tasks, state=switcher | dark | `DeskTaskList/platform-web__tab-tasks__state-switcher.dark.png` |
| platform=web, tab=tasks, state=switcher | light | `DeskTaskList/platform-web__tab-tasks__state-switcher.light.png` |
| platform=web, tab=tasks, state=switcherDeleted | dark | `DeskTaskList/platform-web__tab-tasks__state-switcherDeleted.dark.png` |
| platform=web, tab=tasks, state=switcherDeleted | light | `DeskTaskList/platform-web__tab-tasks__state-switcherDeleted.light.png` |
| platform=web, tab=tasks, state=board | dark | `DeskTaskList/platform-web__tab-tasks__state-board.dark.png` |
| platform=web, tab=tasks, state=board | light | `DeskTaskList/platform-web__tab-tasks__state-board.light.png` |
| platform=web, tab=tasks, state=display | dark | `DeskTaskList/platform-web__tab-tasks__state-display.dark.png` |
| platform=web, tab=tasks, state=display | light | `DeskTaskList/platform-web__tab-tasks__state-display.light.png` |
| platform=web, tab=tasks, state=bulk | dark | `DeskTaskList/platform-web__tab-tasks__state-bulk.dark.png` |
| platform=web, tab=tasks, state=bulk | light | `DeskTaskList/platform-web__tab-tasks__state-bulk.light.png` |
| platform=web, tab=pages, state=mine | dark | `DeskTaskList/platform-web__tab-pages__state-mine.dark.png` |
| platform=web, tab=pages, state=mine | light | `DeskTaskList/platform-web__tab-pages__state-mine.light.png` |
| platform=web, tab=pages, state=all | dark | `DeskTaskList/platform-web__tab-pages__state-all.dark.png` |
| platform=web, tab=pages, state=all | light | `DeskTaskList/platform-web__tab-pages__state-all.light.png` |
| platform=web, tab=pages, state=empty | dark | `DeskTaskList/platform-web__tab-pages__state-empty.dark.png` |
| platform=web, tab=pages, state=empty | light | `DeskTaskList/platform-web__tab-pages__state-empty.light.png` |
| platform=web, tab=pages, state=members | dark | `DeskTaskList/platform-web__tab-pages__state-members.dark.png` |
| platform=web, tab=pages, state=members | light | `DeskTaskList/platform-web__tab-pages__state-members.light.png` |
| platform=web, tab=pages, state=switcher | dark | `DeskTaskList/platform-web__tab-pages__state-switcher.dark.png` |
| platform=web, tab=pages, state=switcher | light | `DeskTaskList/platform-web__tab-pages__state-switcher.light.png` |
| platform=web, tab=pages, state=switcherDeleted | dark | `DeskTaskList/platform-web__tab-pages__state-switcherDeleted.dark.png` |
| platform=web, tab=pages, state=switcherDeleted | light | `DeskTaskList/platform-web__tab-pages__state-switcherDeleted.light.png` |
| platform=web, tab=pages, state=board | dark | `DeskTaskList/platform-web__tab-pages__state-board.dark.png` |
| platform=web, tab=pages, state=board | light | `DeskTaskList/platform-web__tab-pages__state-board.light.png` |
| platform=web, tab=pages, state=display | dark | `DeskTaskList/platform-web__tab-pages__state-display.dark.png` |
| platform=web, tab=pages, state=display | light | `DeskTaskList/platform-web__tab-pages__state-display.light.png` |
| platform=web, tab=pages, state=bulk | dark | `DeskTaskList/platform-web__tab-pages__state-bulk.dark.png` |
| platform=web, tab=pages, state=bulk | light | `DeskTaskList/platform-web__tab-pages__state-bulk.light.png` |
| platform=web, tab=designs, state=mine | dark | `DeskTaskList/platform-web__tab-designs__state-mine.dark.png` |
| platform=web, tab=designs, state=mine | light | `DeskTaskList/platform-web__tab-designs__state-mine.light.png` |
| platform=web, tab=designs, state=all | dark | `DeskTaskList/platform-web__tab-designs__state-all.dark.png` |
| platform=web, tab=designs, state=all | light | `DeskTaskList/platform-web__tab-designs__state-all.light.png` |
| platform=web, tab=designs, state=empty | dark | `DeskTaskList/platform-web__tab-designs__state-empty.dark.png` |
| platform=web, tab=designs, state=empty | light | `DeskTaskList/platform-web__tab-designs__state-empty.light.png` |
| platform=web, tab=designs, state=members | dark | `DeskTaskList/platform-web__tab-designs__state-members.dark.png` |
| platform=web, tab=designs, state=members | light | `DeskTaskList/platform-web__tab-designs__state-members.light.png` |
| platform=web, tab=designs, state=switcher | dark | `DeskTaskList/platform-web__tab-designs__state-switcher.dark.png` |
| platform=web, tab=designs, state=switcher | light | `DeskTaskList/platform-web__tab-designs__state-switcher.light.png` |
| platform=web, tab=designs, state=switcherDeleted | dark | `DeskTaskList/platform-web__tab-designs__state-switcherDeleted.dark.png` |
| platform=web, tab=designs, state=switcherDeleted | light | `DeskTaskList/platform-web__tab-designs__state-switcherDeleted.light.png` |
| platform=web, tab=designs, state=board | dark | `DeskTaskList/platform-web__tab-designs__state-board.dark.png` |
| platform=web, tab=designs, state=board | light | `DeskTaskList/platform-web__tab-designs__state-board.light.png` |
| platform=web, tab=designs, state=display | dark | `DeskTaskList/platform-web__tab-designs__state-display.dark.png` |
| platform=web, tab=designs, state=display | light | `DeskTaskList/platform-web__tab-designs__state-display.light.png` |
| platform=web, tab=designs, state=bulk | dark | `DeskTaskList/platform-web__tab-designs__state-bulk.dark.png` |
| platform=web, tab=designs, state=bulk | light | `DeskTaskList/platform-web__tab-designs__state-bulk.light.png` |
| platform=desktop, tab=tasks, state=noSpaces | dark | `DeskTaskList/platform-desktop__tab-tasks__state-noSpaces.dark.png` |
| platform=desktop, tab=tasks, state=noSpaces | light | `DeskTaskList/platform-desktop__tab-tasks__state-noSpaces.light.png` |
| platform=desktop, tab=tasks, state=loading | dark | `DeskTaskList/platform-desktop__tab-tasks__state-loading.dark.png` |
| platform=desktop, tab=tasks, state=loading | light | `DeskTaskList/platform-desktop__tab-tasks__state-loading.light.png` |
| platform=desktop, tab=tasks, state=unavailable | dark | `DeskTaskList/platform-desktop__tab-tasks__state-unavailable.dark.png` |
| platform=desktop, tab=tasks, state=unavailable | light | `DeskTaskList/platform-desktop__tab-tasks__state-unavailable.light.png` |
| platform=desktop, tab=tasks, state=offline | dark | `DeskTaskList/platform-desktop__tab-tasks__state-offline.dark.png` |
| platform=desktop, tab=tasks, state=offline | light | `DeskTaskList/platform-desktop__tab-tasks__state-offline.light.png` |
| platform=desktop, tab=tasks, state=loadError | dark | `DeskTaskList/platform-desktop__tab-tasks__state-loadError.dark.png` |
| platform=desktop, tab=tasks, state=loadError | light | `DeskTaskList/platform-desktop__tab-tasks__state-loadError.light.png` |
| platform=web, tab=tasks, state=noSpaces | dark | `DeskTaskList/platform-web__tab-tasks__state-noSpaces.dark.png` |
| platform=web, tab=tasks, state=noSpaces | light | `DeskTaskList/platform-web__tab-tasks__state-noSpaces.light.png` |
| platform=web, tab=tasks, state=loading | dark | `DeskTaskList/platform-web__tab-tasks__state-loading.dark.png` |
| platform=web, tab=tasks, state=loading | light | `DeskTaskList/platform-web__tab-tasks__state-loading.light.png` |
| platform=web, tab=tasks, state=unavailable | dark | `DeskTaskList/platform-web__tab-tasks__state-unavailable.dark.png` |
| platform=web, tab=tasks, state=unavailable | light | `DeskTaskList/platform-web__tab-tasks__state-unavailable.light.png` |
| platform=web, tab=tasks, state=offline | dark | `DeskTaskList/platform-web__tab-tasks__state-offline.dark.png` |
| platform=web, tab=tasks, state=offline | light | `DeskTaskList/platform-web__tab-tasks__state-offline.light.png` |
| platform=web, tab=tasks, state=loadError | dark | `DeskTaskList/platform-web__tab-tasks__state-loadError.dark.png` |
| platform=web, tab=tasks, state=loadError | light | `DeskTaskList/platform-web__tab-tasks__state-loadError.light.png` |

## Shared components

- **DeskShell** (theme={{theme}}, platform={{platform}}, bots=populated, boards={{shellBoards}}, boards-active=true)
- **DeskSpaceBar** (theme={{theme}}, platform={{platform}}, tab={{tab}}, menu={{barMenu}}, space={{barSpace}}, primary={{showPrimary}})

## Token

`--accent`, `--danger`, `--elevation-overlay`, `--elevation-rest`, `--fg`, `--fg-bot-`, `--fg-muted`, `--fg-on-accent`, `--fg-on-popover`, `--fg-subtle`, `--fill-faint`, `--fill-regular`, `--fill-segment-on`, `--fill-selected`, `--fill-strong`, `--fill-switch-off`, `--fill-switch-on`, `--fill-switch-thumb`, `--font-sans`, `--label-blue`, `--label-green`, `--label-orange`, `--label-red`, `--label-teal`, `--label-violet`, `--line-control`, `--line-hair`, `--line-overlay`, `--radius-capsule`, `--radius-card`, `--radius-inner`, `--radius-panel`, `--radius-row`, `--status-active`, `--status-attention`, `--status-done`, `--surface-card`, `--surface-ground`, `--surface-popover`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- component **DeskShell**
- if `{{showSpaceBar}}`
  - component **DeskSpaceBar**
- if `{{isStatus}}`
  - header
    - if `{{statusSwitcher}}`
      - button aria-label=“Spaces, switch Space” aria-expanded=“false” type=“button”
        - “Spaces”
        - svg
    - if `{{statusPlainTitle}}`
      - h1 “Spaces”
- main aria-label=“{{boardName}} {{tabName}}”
  - if `{{hasTasks}}`
    - header
      - div role=“radiogroup” aria-label=“View”
        - button role=“radio” aria-checked=“{{mineChecked}}” type=“button” “My tasks”
        - button role=“radio” aria-checked=“{{allChecked}}” type=“button” “All tasks”
      - div role=“radiogroup” aria-label=“Layout”
        - button role=“radio” aria-label=“List” aria-checked=“{{listChecked}}” type=“button” title=“List”
          - svg
        - button role=“radio” aria-label=“Kanban” aria-checked=“{{boardChecked}}” type=“button” title=“Kanban”
          - svg
  - if `{{hasTasks}}`
    - div role=“toolbar” aria-label=“Filters”
      - each `{{filters}}` as `f`
        - button aria-expanded=“{{f.expanded}}” type=“button”
          - “{{f.label}}”
          - svg
      - button aria-expanded=“false” type=“button”
        - svg
        - “Filter”
      - “{{openCount}}”
      - button aria-expanded=“{{displayExpanded}}” type=“button”
        - svg
        - “Display”
  - if `{{isList}}`
    - section aria-label=“Task groups”
      - each `{{groups}}` as `g`
        - section aria-label=“{{g.label}}”
          - h2
            - svg
            - “{{g.label}}”
            - “{{g.count}}”
          - ul
            - each `{{g.rows}}` as `r`
              - li
                - a aria-label=“{{r.aria}}”
                  - if `{{bulk}}`
                    - span role=“checkbox” aria-label=“Select {{r.num}}” aria-checked=“{{r.checked}}”
                      - if `{{r.selected}}`
                        - svg
                  - span role=“img” aria-label=“{{r.p.label}}” title=“{{r.p.label}}”
                    - svg
                  - “{{r.num}}”
                  - svg
                  - if `{{r.hasParent}}` “{{r.parent}} ›”
                  - “{{r.title}}”
                  - each `{{r.labels}}` as `l` “{{l.name}}”
                  - if `{{r.hasMore}}` “{{r.more}}”
                  - if `{{r.isBlocked}}`
                    - span role=“img” aria-label=“{{r.blockedLabel}}” title=“{{r.blockedLabel}}”
                      - svg
                      - “{{r.blocked}}”
                  - if `{{r.hasSubs}}`
                    - span role=“img” aria-label=“Sub-tasks {{r.subs}} accepted” title=“Sub-tasks”
                      - svg
                      - “{{r.subs}}”
                  - if `{{r.hasDue}}`
                    - svg
                    - “{{r.due}}”
                  - span role=“img” aria-label=“{{r.ownerLabel}}” title=“{{r.ownerLabel}}” “{{r.ownerLetter}}”
                  - if `{{r.hasBot}}`
                    - svg role=“img” aria-label=“{{r.botLabel}}”
                  - “{{r.time}}”
      - each `{{folded}}` as `z`
        - button aria-expanded=“false” type=“button”
          - svg
          - “{{z.label}}”
          - “{{z.count}}”
          - svg
  - if `{{isBoard}}`
    - section aria-label=“Kanban”
      - each `{{columns}}` as `c`
        - section aria-label=“{{c.label}}”
          - h2
            - svg
            - “{{c.label}}”
            - “{{c.count}}”
            - button aria-label=“New Task in {{c.label}}” type=“button”
              - svg
          - ul
            - each `{{c.cards}}` as `r`
              - li
                - a aria-label=“{{r.aria}}”
                  - “{{r.num}}”
                  - if `{{r.hasParent}}` “› {{r.parentTitle}}”
                  - if `{{r.hasBot}}`
                    - svg role=“img” aria-label=“{{r.botLabel}}”
                  - span role=“img” aria-label=“{{r.ownerLabel}}” title=“{{r.ownerLabel}}” “{{r.ownerLetter}}”
                  - “{{r.title}}”
                  - span role=“img” aria-label=“{{r.p.label}}” title=“{{r.p.label}}”
                    - svg
                  - if `{{r.isBlocked}}`
                    - span role=“img” aria-label=“{{r.blockedLabel}}”
                      - svg
                      - “{{r.blocked}}”
                  - each `{{r.labels}}` as `l` “{{l.name}}”
                  - if `{{r.hasMore}}` “{{r.more}}”
                  - if `{{r.hasSubs}}`
                    - span role=“img” aria-label=“Sub-tasks {{r.subs}} accepted”
                      - svg
                      - “{{r.subs}}”
                  - if `{{r.hasDue}}`
                    - svg
                    - “{{r.due}}”
      - section aria-label=“Hidden columns”
        - h2 “Hidden columns”
        - each `{{folded}}` as `z`
          - button type=“button”
            - svg
            - “{{z.label}}”
            - “{{z.count}}”
  - if `{{displayOpen}}`
    - div role=“dialog” aria-label=“Display options”
      - div role=“radiogroup” aria-label=“Layout”
        - button role=“radio” aria-checked=“{{listChecked}}” type=“button” “List”
        - button role=“radio” aria-checked=“{{boardChecked}}” type=“button” “Kanban”
      - each `{{displayRows}}` as `d`
        - “{{d.label}}”
        - if `{{d.isMenu}}`
          - button aria-label=“{{d.label}}: {{d.value}}” type=“button”
            - “{{d.value}}”
            - svg
        - if `{{d.isSwitch}}`
          - button role=“switch” aria-label=“{{d.label}}” aria-checked=“{{d.on}}” type=“button”
      - div role=“separator”
      - “Display properties”
      - div role=“group” aria-label=“Display properties”
        - each `{{displayProps}}` as `q`
          - button aria-pressed=“{{q.on}}” type=“button” “{{q.label}}”
  - if `{{bulk}}`
    - div role=“toolbar” aria-label=“Selected Tasks”
      - “3 selected”
      - button aria-label=“Clear selection” type=“button”
        - svg
      - each `{{bulkActions}}` as `b`
        - button type=“button” “{{b.label}}”
  - if `{{isPlaceholder}}`
    - section aria-label=“{{placeholderTitle}}”
      - h2 “{{placeholderTitle}}”
      - p “{{placeholderHint}}”
  - if `{{isEmpty}}`
    - section aria-label=“No Tasks”
      - svg
      - h2 “No Tasks in {{boardName}} yet”
      - p “Only you can see this Space. Capture the work and delegate it to your Bots. Invite people when you want to share it.”
      - button type=“button” “Import GitHub Issue”
      - button type=“button” “New Task”
  - if `{{isLoading}}`
    - section aria-label=“Loading Spaces”
      - each `{{skeletonRows}}` as `k`
  - if `{{hasStatusMessage}}`
    - section aria-label=“{{statusTitle}}”
      - if `{{iconLayers}}`
        - svg
      - if `{{iconOffline}}`
        - svg
      - if `{{iconAlert}}`
        - svg
      - h2 “{{statusTitle}}”
      - p “{{statusHint}}”
      - if `{{hasStatusAction}}`
        - button type=“button” “{{statusAction}}”

## Copy

### Template

- “Spaces, switch Space”
- “Spaces”
- “View”
- “My tasks”
- “All tasks”
- “Layout”
- “List”
- “Kanban”
- “Filters”
- “Filter”
- “Display”
- “Task groups”
- “Select {{r.num}}”
- “{{r.parent}} ›”
- “Sub-tasks {{r.subs}} accepted”
- “Sub-tasks”
- “Due date”
- “New Task in {{c.label}}”
- “› {{r.parentTitle}}”
- “Hidden columns”
- “Display options”
- “{{d.label}}: {{d.value}}”
- “Display properties”
- “Selected Tasks”
- “3 selected”
- “Clear selection”
- “No Tasks”
- “No Tasks in {{boardName}} yet”
- “Only you can see this Space. Capture the work and delegate it to your Bots. Invite people when you want to share it.”
- “Import GitHub Issue”
- “New Task”
- “Loading Spaces”

### Script (default data and state-switched copy)

- “Create your first Space”
- “A Space holds the Tasks, Pages and Designs you share with people and Bots. Only you can see it until you invite someone.”
- “New Space”
- “Spaces are not available on this Service”
- “This Service does not offer Spaces yet. Bots, Projects and Inbox work as usual.”
- “You are offline”
- “Spaces load again when your connection is back.”
- “Try again”
- “Could not load Spaces”
- “Something went wrong on the Service. Try again in a moment.”
- “M”
- “PR acceptance”
- “Personal”
- “ZIO”
- “Payments”
- “PAY”
- “0Z”
- “M8 8L8”
- “A”
- “Z”
- “M5.2 8.3l1.9 1.9 3.7-4.1”
- “M5.9 5.9l4.2 4.2M10.1 5.9l-4.2 4.2”
- “Backlog”
- “Planned”
- “In progress”
- “In review”
- “Changes requested”
- “Accepted”
- “Canceled”
- “Duplicate”
- “Urgent”
- “High”
- “Medium”
- “Low”
- “No priority”
- “Safari checkout fixes”
- “L”
- “Blocked by”
- “open Task”
- “Unassigned”
- “, waiting for its owner to accept”
- “You”
- “Fix Safari pay click”
- “Mei”
- “Ada”
- “Bug”
- “Safari”
- “Retry webhook deliveries with backoff”
- “Infra”
- “Update pricing copy”
- “Copy”
- “Dec 5”
- “Checkout”
- “Refund flow for partial captures”
- “Leen”
- “Move invoices to the new PDF renderer”
- “Safari 16 Apple Pay sheet fallback”
- “Apple Pay on web checkout”
- “Dec 8”
- “Reconcile failed payouts”
- “Iris”
- “Payouts”
- “Remove the legacy coupon table”
- “Saved cards for returning customers”
- “Audit payout CSV export”
- “Canceled and Duplicate”
- “Owner”
- “Bot”
- “Status”
- “Priority”
- “Labels”
- “Grouping”
- “Ordering”
- “Show sub-tasks”
- “Completed Tasks”
- “All”
- “Due date”
- “Sub-task progress”
- “Links”
- “Updated”
- “S”
- “P”
- “Move to another Space”
- “Delete”
- “Meta+Backspace”
- “Tasks”
- “Pages”
- “Designs”
- “No Pages yet”
- “No Designs yet”
- “Pages are shared notes your Bots can read.”
- “Designs are generated by Bots and refined by members.”
