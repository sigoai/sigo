<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · Task list (DeskTaskList)

- Source: [DeskTaskList.dc.html](../DeskTaskList.dc.html)
- Source hash: `sha256:79ed0ac8e62e3681`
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
| `tab` | enum | tasks / documents / designs | "tasks" |
| `state` | enum | mine / all / empty / members / switcher / switcherDeleted / board / display / bulk / noWorkspaces / loading / unavailable / offline / loadError / pending-number / offline-pending / undo-toast / guest / first-load / project-filter / project-group / nested / flat / hidden / parent-filtered / progress-tip / sub-tasks-board / sub-tasks-display / parent-deleted | "all" |
| `width` | enum | wide / narrow | "wide" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| tab=tasks, state=project-filter / project-group, platform=desktop | desktop | partial | 0 |
| tab=tasks, state=project-filter / project-group, platform=web | web | partial | 0 |
| tab=tasks, state=mine / all / empty, platform=desktop | desktop | partial | 1 |
| tab=tasks, state=mine / all / empty, platform=web | web | partial | 1 |
| tab=tasks, state=members / switcher / switcherDeleted / board / display / bulk, platform=desktop | desktop | not-started | 0 |
| tab=tasks, state=members / switcher / switcherDeleted / board / display / bulk, platform=web | web | not-started | 0 |
| tab=documents / designs, state=mine / all / empty / members / switcher / switcherDeleted / board / display / bulk, platform=desktop | desktop | not-started | 0 |
| tab=documents / designs, state=mine / all / empty / members / switcher / switcherDeleted / board / display / bulk, platform=web | web | not-started | 0 |
| tab=tasks, state=noWorkspaces / loading / unavailable / offline / loadError, platform=desktop | desktop | implemented | 0 |
| tab=tasks, state=noWorkspaces / loading / unavailable / offline / loadError, platform=web | web | implemented | 0 |
| tab=tasks, state=pending-number / offline-pending / undo-toast / guest / first-load, platform=desktop | desktop | partial | 1 |
| tab=tasks, state=pending-number / offline-pending / undo-toast / guest / first-load, platform=web | web | partial | 1 |
| tab=tasks, state=nested / flat / hidden / parent-filtered / progress-tip / sub-tasks-board / sub-tasks-display, width=wide / narrow, platform=desktop | desktop | not-started | 0 |
| tab=tasks, state=parent-deleted, width=wide / narrow, platform=desktop | desktop | partial | 0 |
| tab=tasks, state=nested / flat / hidden / parent-filtered / progress-tip / sub-tasks-board / sub-tasks-display, width=wide / narrow, platform=web | web | not-started | 0 |
| tab=tasks, state=parent-deleted, width=wide / narrow, platform=web | web | partial | 0 |

State screenshots (run `pnpm design:render DeskTaskList` into `docs/design/export/DeskTaskList/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| platform=desktop, tab=tasks, state=project-filter | dark | `DeskTaskList/platform-desktop__tab-tasks__state-project-filter.dark.png` |
| platform=desktop, tab=tasks, state=project-filter | light | `DeskTaskList/platform-desktop__tab-tasks__state-project-filter.light.png` |
| platform=desktop, tab=tasks, state=project-group | dark | `DeskTaskList/platform-desktop__tab-tasks__state-project-group.dark.png` |
| platform=desktop, tab=tasks, state=project-group | light | `DeskTaskList/platform-desktop__tab-tasks__state-project-group.light.png` |
| platform=web, tab=tasks, state=project-filter | dark | `DeskTaskList/platform-web__tab-tasks__state-project-filter.dark.png` |
| platform=web, tab=tasks, state=project-filter | light | `DeskTaskList/platform-web__tab-tasks__state-project-filter.light.png` |
| platform=web, tab=tasks, state=project-group | dark | `DeskTaskList/platform-web__tab-tasks__state-project-group.dark.png` |
| platform=web, tab=tasks, state=project-group | light | `DeskTaskList/platform-web__tab-tasks__state-project-group.light.png` |
| platform=desktop, tab=tasks, state=mine | dark | `DeskTaskList/platform-desktop__tab-tasks__state-mine.dark.png` |
| platform=desktop, tab=tasks, state=mine | light | `DeskTaskList/platform-desktop__tab-tasks__state-mine.light.png` |
| platform=desktop, tab=tasks, state=all | dark | `DeskTaskList/platform-desktop__tab-tasks__state-all.dark.png` |
| platform=desktop, tab=tasks, state=all | light | `DeskTaskList/platform-desktop__tab-tasks__state-all.light.png` |
| platform=desktop, tab=tasks, state=empty | dark | `DeskTaskList/platform-desktop__tab-tasks__state-empty.dark.png` |
| platform=desktop, tab=tasks, state=empty | light | `DeskTaskList/platform-desktop__tab-tasks__state-empty.light.png` |
| platform=web, tab=tasks, state=mine | dark | `DeskTaskList/platform-web__tab-tasks__state-mine.dark.png` |
| platform=web, tab=tasks, state=mine | light | `DeskTaskList/platform-web__tab-tasks__state-mine.light.png` |
| platform=web, tab=tasks, state=all | dark | `DeskTaskList/platform-web__tab-tasks__state-all.dark.png` |
| platform=web, tab=tasks, state=all | light | `DeskTaskList/platform-web__tab-tasks__state-all.light.png` |
| platform=web, tab=tasks, state=empty | dark | `DeskTaskList/platform-web__tab-tasks__state-empty.dark.png` |
| platform=web, tab=tasks, state=empty | light | `DeskTaskList/platform-web__tab-tasks__state-empty.light.png` |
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
| platform=desktop, tab=documents, state=mine | dark | `DeskTaskList/platform-desktop__tab-documents__state-mine.dark.png` |
| platform=desktop, tab=documents, state=mine | light | `DeskTaskList/platform-desktop__tab-documents__state-mine.light.png` |
| platform=desktop, tab=documents, state=all | dark | `DeskTaskList/platform-desktop__tab-documents__state-all.dark.png` |
| platform=desktop, tab=documents, state=all | light | `DeskTaskList/platform-desktop__tab-documents__state-all.light.png` |
| platform=desktop, tab=documents, state=empty | dark | `DeskTaskList/platform-desktop__tab-documents__state-empty.dark.png` |
| platform=desktop, tab=documents, state=empty | light | `DeskTaskList/platform-desktop__tab-documents__state-empty.light.png` |
| platform=desktop, tab=documents, state=members | dark | `DeskTaskList/platform-desktop__tab-documents__state-members.dark.png` |
| platform=desktop, tab=documents, state=members | light | `DeskTaskList/platform-desktop__tab-documents__state-members.light.png` |
| platform=desktop, tab=documents, state=switcher | dark | `DeskTaskList/platform-desktop__tab-documents__state-switcher.dark.png` |
| platform=desktop, tab=documents, state=switcher | light | `DeskTaskList/platform-desktop__tab-documents__state-switcher.light.png` |
| platform=desktop, tab=documents, state=switcherDeleted | dark | `DeskTaskList/platform-desktop__tab-documents__state-switcherDeleted.dark.png` |
| platform=desktop, tab=documents, state=switcherDeleted | light | `DeskTaskList/platform-desktop__tab-documents__state-switcherDeleted.light.png` |
| platform=desktop, tab=documents, state=board | dark | `DeskTaskList/platform-desktop__tab-documents__state-board.dark.png` |
| platform=desktop, tab=documents, state=board | light | `DeskTaskList/platform-desktop__tab-documents__state-board.light.png` |
| platform=desktop, tab=documents, state=display | dark | `DeskTaskList/platform-desktop__tab-documents__state-display.dark.png` |
| platform=desktop, tab=documents, state=display | light | `DeskTaskList/platform-desktop__tab-documents__state-display.light.png` |
| platform=desktop, tab=documents, state=bulk | dark | `DeskTaskList/platform-desktop__tab-documents__state-bulk.dark.png` |
| platform=desktop, tab=documents, state=bulk | light | `DeskTaskList/platform-desktop__tab-documents__state-bulk.light.png` |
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
| platform=web, tab=documents, state=mine | dark | `DeskTaskList/platform-web__tab-documents__state-mine.dark.png` |
| platform=web, tab=documents, state=mine | light | `DeskTaskList/platform-web__tab-documents__state-mine.light.png` |
| platform=web, tab=documents, state=all | dark | `DeskTaskList/platform-web__tab-documents__state-all.dark.png` |
| platform=web, tab=documents, state=all | light | `DeskTaskList/platform-web__tab-documents__state-all.light.png` |
| platform=web, tab=documents, state=empty | dark | `DeskTaskList/platform-web__tab-documents__state-empty.dark.png` |
| platform=web, tab=documents, state=empty | light | `DeskTaskList/platform-web__tab-documents__state-empty.light.png` |
| platform=web, tab=documents, state=members | dark | `DeskTaskList/platform-web__tab-documents__state-members.dark.png` |
| platform=web, tab=documents, state=members | light | `DeskTaskList/platform-web__tab-documents__state-members.light.png` |
| platform=web, tab=documents, state=switcher | dark | `DeskTaskList/platform-web__tab-documents__state-switcher.dark.png` |
| platform=web, tab=documents, state=switcher | light | `DeskTaskList/platform-web__tab-documents__state-switcher.light.png` |
| platform=web, tab=documents, state=switcherDeleted | dark | `DeskTaskList/platform-web__tab-documents__state-switcherDeleted.dark.png` |
| platform=web, tab=documents, state=switcherDeleted | light | `DeskTaskList/platform-web__tab-documents__state-switcherDeleted.light.png` |
| platform=web, tab=documents, state=board | dark | `DeskTaskList/platform-web__tab-documents__state-board.dark.png` |
| platform=web, tab=documents, state=board | light | `DeskTaskList/platform-web__tab-documents__state-board.light.png` |
| platform=web, tab=documents, state=display | dark | `DeskTaskList/platform-web__tab-documents__state-display.dark.png` |
| platform=web, tab=documents, state=display | light | `DeskTaskList/platform-web__tab-documents__state-display.light.png` |
| platform=web, tab=documents, state=bulk | dark | `DeskTaskList/platform-web__tab-documents__state-bulk.dark.png` |
| platform=web, tab=documents, state=bulk | light | `DeskTaskList/platform-web__tab-documents__state-bulk.light.png` |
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
| platform=desktop, tab=tasks, state=noWorkspaces | dark | `DeskTaskList/platform-desktop__tab-tasks__state-noWorkspaces.dark.png` |
| platform=desktop, tab=tasks, state=noWorkspaces | light | `DeskTaskList/platform-desktop__tab-tasks__state-noWorkspaces.light.png` |
| platform=desktop, tab=tasks, state=loading | dark | `DeskTaskList/platform-desktop__tab-tasks__state-loading.dark.png` |
| platform=desktop, tab=tasks, state=loading | light | `DeskTaskList/platform-desktop__tab-tasks__state-loading.light.png` |
| platform=desktop, tab=tasks, state=unavailable | dark | `DeskTaskList/platform-desktop__tab-tasks__state-unavailable.dark.png` |
| platform=desktop, tab=tasks, state=unavailable | light | `DeskTaskList/platform-desktop__tab-tasks__state-unavailable.light.png` |
| platform=desktop, tab=tasks, state=offline | dark | `DeskTaskList/platform-desktop__tab-tasks__state-offline.dark.png` |
| platform=desktop, tab=tasks, state=offline | light | `DeskTaskList/platform-desktop__tab-tasks__state-offline.light.png` |
| platform=desktop, tab=tasks, state=loadError | dark | `DeskTaskList/platform-desktop__tab-tasks__state-loadError.dark.png` |
| platform=desktop, tab=tasks, state=loadError | light | `DeskTaskList/platform-desktop__tab-tasks__state-loadError.light.png` |
| platform=web, tab=tasks, state=noWorkspaces | dark | `DeskTaskList/platform-web__tab-tasks__state-noWorkspaces.dark.png` |
| platform=web, tab=tasks, state=noWorkspaces | light | `DeskTaskList/platform-web__tab-tasks__state-noWorkspaces.light.png` |
| platform=web, tab=tasks, state=loading | dark | `DeskTaskList/platform-web__tab-tasks__state-loading.dark.png` |
| platform=web, tab=tasks, state=loading | light | `DeskTaskList/platform-web__tab-tasks__state-loading.light.png` |
| platform=web, tab=tasks, state=unavailable | dark | `DeskTaskList/platform-web__tab-tasks__state-unavailable.dark.png` |
| platform=web, tab=tasks, state=unavailable | light | `DeskTaskList/platform-web__tab-tasks__state-unavailable.light.png` |
| platform=web, tab=tasks, state=offline | dark | `DeskTaskList/platform-web__tab-tasks__state-offline.dark.png` |
| platform=web, tab=tasks, state=offline | light | `DeskTaskList/platform-web__tab-tasks__state-offline.light.png` |
| platform=web, tab=tasks, state=loadError | dark | `DeskTaskList/platform-web__tab-tasks__state-loadError.dark.png` |
| platform=web, tab=tasks, state=loadError | light | `DeskTaskList/platform-web__tab-tasks__state-loadError.light.png` |
| platform=desktop, tab=tasks, state=pending-number | dark | `DeskTaskList/platform-desktop__tab-tasks__state-pending-number.dark.png` |
| platform=desktop, tab=tasks, state=pending-number | light | `DeskTaskList/platform-desktop__tab-tasks__state-pending-number.light.png` |
| platform=desktop, tab=tasks, state=offline-pending | dark | `DeskTaskList/platform-desktop__tab-tasks__state-offline-pending.dark.png` |
| platform=desktop, tab=tasks, state=offline-pending | light | `DeskTaskList/platform-desktop__tab-tasks__state-offline-pending.light.png` |
| platform=desktop, tab=tasks, state=undo-toast | dark | `DeskTaskList/platform-desktop__tab-tasks__state-undo-toast.dark.png` |
| platform=desktop, tab=tasks, state=undo-toast | light | `DeskTaskList/platform-desktop__tab-tasks__state-undo-toast.light.png` |
| platform=desktop, tab=tasks, state=guest | dark | `DeskTaskList/platform-desktop__tab-tasks__state-guest.dark.png` |
| platform=desktop, tab=tasks, state=guest | light | `DeskTaskList/platform-desktop__tab-tasks__state-guest.light.png` |
| platform=desktop, tab=tasks, state=first-load | dark | `DeskTaskList/platform-desktop__tab-tasks__state-first-load.dark.png` |
| platform=desktop, tab=tasks, state=first-load | light | `DeskTaskList/platform-desktop__tab-tasks__state-first-load.light.png` |
| platform=web, tab=tasks, state=pending-number | dark | `DeskTaskList/platform-web__tab-tasks__state-pending-number.dark.png` |
| platform=web, tab=tasks, state=pending-number | light | `DeskTaskList/platform-web__tab-tasks__state-pending-number.light.png` |
| platform=web, tab=tasks, state=offline-pending | dark | `DeskTaskList/platform-web__tab-tasks__state-offline-pending.dark.png` |
| platform=web, tab=tasks, state=offline-pending | light | `DeskTaskList/platform-web__tab-tasks__state-offline-pending.light.png` |
| platform=web, tab=tasks, state=undo-toast | dark | `DeskTaskList/platform-web__tab-tasks__state-undo-toast.dark.png` |
| platform=web, tab=tasks, state=undo-toast | light | `DeskTaskList/platform-web__tab-tasks__state-undo-toast.light.png` |
| platform=web, tab=tasks, state=guest | dark | `DeskTaskList/platform-web__tab-tasks__state-guest.dark.png` |
| platform=web, tab=tasks, state=guest | light | `DeskTaskList/platform-web__tab-tasks__state-guest.light.png` |
| platform=web, tab=tasks, state=first-load | dark | `DeskTaskList/platform-web__tab-tasks__state-first-load.dark.png` |
| platform=web, tab=tasks, state=first-load | light | `DeskTaskList/platform-web__tab-tasks__state-first-load.light.png` |
| platform=desktop, tab=tasks, state=nested, width=wide | dark | `DeskTaskList/platform-desktop__tab-tasks__state-nested__width-wide.dark.png` |
| platform=desktop, tab=tasks, state=nested, width=wide | light | `DeskTaskList/platform-desktop__tab-tasks__state-nested__width-wide.light.png` |
| platform=desktop, tab=tasks, state=nested, width=narrow | dark | `DeskTaskList/platform-desktop__tab-tasks__state-nested__width-narrow.dark.png` |
| platform=desktop, tab=tasks, state=nested, width=narrow | light | `DeskTaskList/platform-desktop__tab-tasks__state-nested__width-narrow.light.png` |
| platform=desktop, tab=tasks, state=flat, width=wide | dark | `DeskTaskList/platform-desktop__tab-tasks__state-flat__width-wide.dark.png` |
| platform=desktop, tab=tasks, state=flat, width=wide | light | `DeskTaskList/platform-desktop__tab-tasks__state-flat__width-wide.light.png` |
| platform=desktop, tab=tasks, state=flat, width=narrow | dark | `DeskTaskList/platform-desktop__tab-tasks__state-flat__width-narrow.dark.png` |
| platform=desktop, tab=tasks, state=flat, width=narrow | light | `DeskTaskList/platform-desktop__tab-tasks__state-flat__width-narrow.light.png` |
| platform=desktop, tab=tasks, state=hidden, width=wide | dark | `DeskTaskList/platform-desktop__tab-tasks__state-hidden__width-wide.dark.png` |
| platform=desktop, tab=tasks, state=hidden, width=wide | light | `DeskTaskList/platform-desktop__tab-tasks__state-hidden__width-wide.light.png` |
| platform=desktop, tab=tasks, state=hidden, width=narrow | dark | `DeskTaskList/platform-desktop__tab-tasks__state-hidden__width-narrow.dark.png` |
| platform=desktop, tab=tasks, state=hidden, width=narrow | light | `DeskTaskList/platform-desktop__tab-tasks__state-hidden__width-narrow.light.png` |
| platform=desktop, tab=tasks, state=parent-filtered, width=wide | dark | `DeskTaskList/platform-desktop__tab-tasks__state-parent-filtered__width-wide.dark.png` |
| platform=desktop, tab=tasks, state=parent-filtered, width=wide | light | `DeskTaskList/platform-desktop__tab-tasks__state-parent-filtered__width-wide.light.png` |
| platform=desktop, tab=tasks, state=parent-filtered, width=narrow | dark | `DeskTaskList/platform-desktop__tab-tasks__state-parent-filtered__width-narrow.dark.png` |
| platform=desktop, tab=tasks, state=parent-filtered, width=narrow | light | `DeskTaskList/platform-desktop__tab-tasks__state-parent-filtered__width-narrow.light.png` |
| platform=desktop, tab=tasks, state=progress-tip, width=wide | dark | `DeskTaskList/platform-desktop__tab-tasks__state-progress-tip__width-wide.dark.png` |
| platform=desktop, tab=tasks, state=progress-tip, width=wide | light | `DeskTaskList/platform-desktop__tab-tasks__state-progress-tip__width-wide.light.png` |
| platform=desktop, tab=tasks, state=progress-tip, width=narrow | dark | `DeskTaskList/platform-desktop__tab-tasks__state-progress-tip__width-narrow.dark.png` |
| platform=desktop, tab=tasks, state=progress-tip, width=narrow | light | `DeskTaskList/platform-desktop__tab-tasks__state-progress-tip__width-narrow.light.png` |
| platform=desktop, tab=tasks, state=sub-tasks-board, width=wide | dark | `DeskTaskList/platform-desktop__tab-tasks__state-sub-tasks-board__width-wide.dark.png` |
| platform=desktop, tab=tasks, state=sub-tasks-board, width=wide | light | `DeskTaskList/platform-desktop__tab-tasks__state-sub-tasks-board__width-wide.light.png` |
| platform=desktop, tab=tasks, state=sub-tasks-board, width=narrow | dark | `DeskTaskList/platform-desktop__tab-tasks__state-sub-tasks-board__width-narrow.dark.png` |
| platform=desktop, tab=tasks, state=sub-tasks-board, width=narrow | light | `DeskTaskList/platform-desktop__tab-tasks__state-sub-tasks-board__width-narrow.light.png` |
| platform=desktop, tab=tasks, state=sub-tasks-display, width=wide | dark | `DeskTaskList/platform-desktop__tab-tasks__state-sub-tasks-display__width-wide.dark.png` |
| platform=desktop, tab=tasks, state=sub-tasks-display, width=wide | light | `DeskTaskList/platform-desktop__tab-tasks__state-sub-tasks-display__width-wide.light.png` |
| platform=desktop, tab=tasks, state=sub-tasks-display, width=narrow | dark | `DeskTaskList/platform-desktop__tab-tasks__state-sub-tasks-display__width-narrow.dark.png` |
| platform=desktop, tab=tasks, state=sub-tasks-display, width=narrow | light | `DeskTaskList/platform-desktop__tab-tasks__state-sub-tasks-display__width-narrow.light.png` |
| platform=desktop, tab=tasks, state=parent-deleted, width=wide | dark | `DeskTaskList/platform-desktop__tab-tasks__state-parent-deleted__width-wide.dark.png` |
| platform=desktop, tab=tasks, state=parent-deleted, width=wide | light | `DeskTaskList/platform-desktop__tab-tasks__state-parent-deleted__width-wide.light.png` |
| platform=desktop, tab=tasks, state=parent-deleted, width=narrow | dark | `DeskTaskList/platform-desktop__tab-tasks__state-parent-deleted__width-narrow.dark.png` |
| platform=desktop, tab=tasks, state=parent-deleted, width=narrow | light | `DeskTaskList/platform-desktop__tab-tasks__state-parent-deleted__width-narrow.light.png` |
| platform=web, tab=tasks, state=nested, width=wide | dark | `DeskTaskList/platform-web__tab-tasks__state-nested__width-wide.dark.png` |
| platform=web, tab=tasks, state=nested, width=wide | light | `DeskTaskList/platform-web__tab-tasks__state-nested__width-wide.light.png` |
| platform=web, tab=tasks, state=nested, width=narrow | dark | `DeskTaskList/platform-web__tab-tasks__state-nested__width-narrow.dark.png` |
| platform=web, tab=tasks, state=nested, width=narrow | light | `DeskTaskList/platform-web__tab-tasks__state-nested__width-narrow.light.png` |
| platform=web, tab=tasks, state=flat, width=wide | dark | `DeskTaskList/platform-web__tab-tasks__state-flat__width-wide.dark.png` |
| platform=web, tab=tasks, state=flat, width=wide | light | `DeskTaskList/platform-web__tab-tasks__state-flat__width-wide.light.png` |
| platform=web, tab=tasks, state=flat, width=narrow | dark | `DeskTaskList/platform-web__tab-tasks__state-flat__width-narrow.dark.png` |
| platform=web, tab=tasks, state=flat, width=narrow | light | `DeskTaskList/platform-web__tab-tasks__state-flat__width-narrow.light.png` |
| platform=web, tab=tasks, state=hidden, width=wide | dark | `DeskTaskList/platform-web__tab-tasks__state-hidden__width-wide.dark.png` |
| platform=web, tab=tasks, state=hidden, width=wide | light | `DeskTaskList/platform-web__tab-tasks__state-hidden__width-wide.light.png` |
| platform=web, tab=tasks, state=hidden, width=narrow | dark | `DeskTaskList/platform-web__tab-tasks__state-hidden__width-narrow.dark.png` |
| platform=web, tab=tasks, state=hidden, width=narrow | light | `DeskTaskList/platform-web__tab-tasks__state-hidden__width-narrow.light.png` |
| platform=web, tab=tasks, state=parent-filtered, width=wide | dark | `DeskTaskList/platform-web__tab-tasks__state-parent-filtered__width-wide.dark.png` |
| platform=web, tab=tasks, state=parent-filtered, width=wide | light | `DeskTaskList/platform-web__tab-tasks__state-parent-filtered__width-wide.light.png` |
| platform=web, tab=tasks, state=parent-filtered, width=narrow | dark | `DeskTaskList/platform-web__tab-tasks__state-parent-filtered__width-narrow.dark.png` |
| platform=web, tab=tasks, state=parent-filtered, width=narrow | light | `DeskTaskList/platform-web__tab-tasks__state-parent-filtered__width-narrow.light.png` |
| platform=web, tab=tasks, state=progress-tip, width=wide | dark | `DeskTaskList/platform-web__tab-tasks__state-progress-tip__width-wide.dark.png` |
| platform=web, tab=tasks, state=progress-tip, width=wide | light | `DeskTaskList/platform-web__tab-tasks__state-progress-tip__width-wide.light.png` |
| platform=web, tab=tasks, state=progress-tip, width=narrow | dark | `DeskTaskList/platform-web__tab-tasks__state-progress-tip__width-narrow.dark.png` |
| platform=web, tab=tasks, state=progress-tip, width=narrow | light | `DeskTaskList/platform-web__tab-tasks__state-progress-tip__width-narrow.light.png` |
| platform=web, tab=tasks, state=sub-tasks-board, width=wide | dark | `DeskTaskList/platform-web__tab-tasks__state-sub-tasks-board__width-wide.dark.png` |
| platform=web, tab=tasks, state=sub-tasks-board, width=wide | light | `DeskTaskList/platform-web__tab-tasks__state-sub-tasks-board__width-wide.light.png` |
| platform=web, tab=tasks, state=sub-tasks-board, width=narrow | dark | `DeskTaskList/platform-web__tab-tasks__state-sub-tasks-board__width-narrow.dark.png` |
| platform=web, tab=tasks, state=sub-tasks-board, width=narrow | light | `DeskTaskList/platform-web__tab-tasks__state-sub-tasks-board__width-narrow.light.png` |
| platform=web, tab=tasks, state=sub-tasks-display, width=wide | dark | `DeskTaskList/platform-web__tab-tasks__state-sub-tasks-display__width-wide.dark.png` |
| platform=web, tab=tasks, state=sub-tasks-display, width=wide | light | `DeskTaskList/platform-web__tab-tasks__state-sub-tasks-display__width-wide.light.png` |
| platform=web, tab=tasks, state=sub-tasks-display, width=narrow | dark | `DeskTaskList/platform-web__tab-tasks__state-sub-tasks-display__width-narrow.dark.png` |
| platform=web, tab=tasks, state=sub-tasks-display, width=narrow | light | `DeskTaskList/platform-web__tab-tasks__state-sub-tasks-display__width-narrow.light.png` |
| platform=web, tab=tasks, state=parent-deleted, width=wide | dark | `DeskTaskList/platform-web__tab-tasks__state-parent-deleted__width-wide.dark.png` |
| platform=web, tab=tasks, state=parent-deleted, width=wide | light | `DeskTaskList/platform-web__tab-tasks__state-parent-deleted__width-wide.light.png` |
| platform=web, tab=tasks, state=parent-deleted, width=narrow | dark | `DeskTaskList/platform-web__tab-tasks__state-parent-deleted__width-narrow.dark.png` |
| platform=web, tab=tasks, state=parent-deleted, width=narrow | light | `DeskTaskList/platform-web__tab-tasks__state-parent-deleted__width-narrow.light.png` |

## Shared components

- **DeskShell** (theme={{theme}}, platform={{platform}}, bots=populated, workspaces={{shellWorkspaces}}, workspaces-active=true)
- **DeskWorkspaceBar** (theme={{theme}}, platform={{platform}}, tab={{tab}}, menu={{barMenu}}, workspace={{barWorkspace}}, primary={{showPrimary}}, offline={{barOffline}}, guest={{barGuest}})

## Token

`--accent`, `--danger`, `--elevation-modal`, `--elevation-overlay`, `--elevation-rest`, `--fg`, `--fg-bot-`, `--fg-disabled`, `--fg-muted`, `--fg-on-accent`, `--fg-on-popover`, `--fg-on-tile-1`, `--fg-on-tile-3`, `--fg-subtle`, `--fill-faint`, `--fill-hover`, `--fill-regular`, `--fill-segment-on`, `--fill-selected`, `--fill-strong`, `--font-sans`, `--label-blue`, `--label-green`, `--label-orange`, `--label-red`, `--label-teal`, `--label-violet`, `--line-control`, `--line-hair`, `--line-overlay`, `--radius-capsule`, `--radius-card`, `--radius-inner`, `--radius-panel`, `--radius-row`, `--status-active`, `--status-attention`, `--status-done`, `--surface-card`, `--surface-float`, `--surface-ground`, `--surface-popover`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- component **DeskShell**
- if `{{showWorkspaceBar}}`
  - component **DeskWorkspaceBar**
- if `{{isStatus}}`
  - header
    - if `{{statusSwitcher}}`
      - button aria-label=“Workspaces, switch Workspace” aria-expanded=“false” type=“button”
        - “Workspaces”
        - svg
    - if `{{statusPlainTitle}}`
      - h1 “Workspaces”
- main aria-label=“{{workspaceName}} {{tabName}}”
  - if `{{hasTasks}}`
    - header
      - if `{{showViewSwitch}}`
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
        - button aria-label=“{{f.aria}}” aria-expanded=“{{f.expanded}}” type=“button”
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
            - if `{{g.hasStatus}}`
              - svg
            - if `{{g.hasProject}}`
              - svg
            - “{{g.label}}”
            - “{{g.count}}”
          - ul
            - each `{{g.rows}}` as `r`
              - li
                - a aria-label=“{{r.aria}}”
                  - if `{{r.canExpand}}`
                    - span role=“button” aria-label=“{{r.toggleLabel}}” aria-expanded=“{{r.expanded}}”
                      - svg
                  - if `{{bulk}}`
                    - span role=“checkbox” aria-label=“Select {{r.num}}” aria-checked=“{{r.checked}}”
                      - if `{{r.selected}}`
                        - svg
                  - span role=“img” aria-label=“{{r.p.label}}” title=“{{r.p.label}}”
                    - svg
                  - span aria-label=“{{r.numLabel}}” “{{r.num}}”
                  - svg
                  - if `{{r.hasParent}}`
                    - “{{r.parentTitle}}”
                    - “›”
                  - “{{r.title}}”
                  - each `{{r.labels}}` as `l` “{{l.name}}”
                  - if `{{r.hasMore}}` “{{r.more}}”
                  - if `{{r.isBlocked}}`
                    - span role=“img” aria-label=“{{r.blockedLabel}}” title=“{{r.blockedLabel}}”
                      - svg
                      - “{{r.blocked}}”
                  - if `{{r.hasSubs}}`
                    - span role=“img” aria-label=“{{r.ring.label}}”
                      - svg
                      - “{{r.ring.text}}”
                      - if `{{r.tipOpen}}`
                        - span role=“tooltip”
                          - each `{{tipRows}}` as `q`
                            - svg
                            - “{{q.name}}”
                            - “{{q.count}}”
                  - if `{{r.hasDue}}`
                    - svg
                    - “{{r.due}}”
                  - if `{{r.hasProject}}`
                    - svg
                    - “{{r.project}}”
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
                  - span aria-label=“{{r.numLabel}}” “{{r.num}}”
                  - if `{{r.hasBot}}`
                    - svg role=“img” aria-label=“{{r.botLabel}}”
                  - span role=“img” aria-label=“{{r.ownerLabel}}” title=“{{r.ownerLabel}}” “{{r.ownerLetter}}”
                  - if `{{r.hasParent}}` “{{r.parentTitle}}”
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
                    - span role=“img” aria-label=“{{r.ring.label}}”
                      - svg
                      - “{{r.ring.text}}”
                      - if `{{r.tipOpen}}`
                        - span role=“tooltip”
                          - each `{{tipRows}}` as `q`
                            - svg
                            - “{{q.name}}”
                            - “{{q.count}}”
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
        - button aria-label=“{{d.label}}: {{d.value}}” aria-expanded=“{{d.expanded}}” type=“button”
          - “{{d.value}}”
          - svg
      - div role=“separator”
      - “Display properties”
      - div role=“group” aria-label=“Display properties”
        - each `{{displayProps}}` as `q`
          - button aria-pressed=“{{q.on}}” type=“button” “{{q.label}}”
  - if `{{subtaskMenuOpen}}`
    - div role=“menu” aria-label=“Sub-tasks”
      - each `{{subtaskModes}}` as `m`
        - button role=“menuitemradio” aria-checked=“{{m.on}}” type=“button”
          - “{{m.label}}”
          - “{{m.hint}}”
          - if `{{m.isOn}}`
            - svg
  - if `{{bulk}}`
    - div role=“toolbar” aria-label=“Selected Tasks”
      - “3 selected”
      - button aria-label=“Clear selection” type=“button”
        - svg
      - each `{{bulkActions}}` as `b`
        - button type=“button” “{{b.label}}”
  - if `{{hasToast}}`
    - div role=“status”
      - “{{toastText}}”
      - button type=“button”
        - “Undo”
        - kbd “⌘Z”
      - button aria-label=“Dismiss notice” type=“button”
        - svg
  - if `{{isPlaceholder}}`
    - section aria-label=“{{placeholderTitle}}”
      - h2 “{{placeholderTitle}}”
      - p “{{placeholderHint}}”
  - if `{{isEmpty}}`
    - section aria-label=“No Tasks”
      - svg
      - h2 “No Tasks in {{workspaceName}} yet”
      - p “Only you can see this Workspace. Capture the work and delegate it to your Bots. Invite people when you want to share it.”
      - button type=“button” “Import GitHub Issue”
      - button type=“button” “New Task”
  - if `{{isLoading}}`
    - section aria-label=“Loading Workspaces”
      - each `{{skeletonRows}}` as `k`
  - if `{{isFirstLoad}}`
    - section aria-label=“Getting Tasks ready”
      - div role=“progressbar” aria-label=“Tasks downloaded to this device”
        - “Getting Payments ready on this device”
        - “3,412 of 10,000 Tasks”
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

- “Workspaces, switch Workspace”
- “Workspaces”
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
- “›”
- “Due date”
- “New Task in {{c.label}}”
- “Hidden columns”
- “Display options”
- “{{d.label}}: {{d.value}}”
- “Display properties”
- “Sub-tasks”
- “Selected Tasks”
- “3 selected”
- “Clear selection”
- “Undo”
- “⌘Z”
- “Dismiss notice”
- “No Tasks”
- “No Tasks in {{workspaceName}} yet”
- “Only you can see this Workspace. Capture the work and delegate it to your Bots. Invite people when you want to share it.”
- “Import GitHub Issue”
- “New Task”
- “Loading Workspaces”
- “Getting Tasks ready”
- “Tasks downloaded to this device”
- “Getting Payments ready on this device”
- “3,412 of 10,000 Tasks”

### Script (default data and state-switched copy)

- “Create your first Workspace”
- “A Workspace holds the Tasks, Documents and Designs you share with people and Bots. Only you can see it until you invite someone.”
- “New Workspace”
- “Workspaces are not available on this Service”
- “This Service does not offer Workspaces yet. Bots, Spaces and Inbox work as usual.”
- “You are offline”
- “Workspaces load again when your connection is back.”
- “Try again”
- “Could not load Workspaces”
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
- “Fix Safari pay click”
- “Replace the passive click listener on the pay button”
- “Rebind the listener after the pay window closes”
- “Move invoices to the new PDF renderer”
- “Refund flow for partial captures”
- “completed,”
- “L”
- “Payments v2”
- “M2.5 4.5h11v7h-11zM2.5 7h11”
- “Instant payouts”
- “M9 1.75L4 9h4l-1 5.25L12 7H8z”
- “You”
- “Leen”
- “Number pending”
- “Blocked by”
- “open Task”
- “Unassigned”
- “, waiting for its owner to accept”
- “New Task, number pending”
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
- “Safari 16 Apple Pay sheet fallback”
- “Apple Pay on web checkout”
- “Dec 8”
- “Reconcile failed payouts”
- “Iris”
- “Payouts”
- “Remove the legacy coupon table”
- “Saved cards for returning customers”
- “Audit payout CSV export”
- “Cover the rebind with a WebKit test”
- “Refund one line of an order”
- “Keep the old invoice numbers when a PDF is generated again”
- “Add a VoiceOver label with the price”
- “Show the card brand while typing”
- “Started”
- “Unstarted”
- “Collapse”
- “Expand”
- “No Project”
- “Canceled and Duplicate”
- “Owner”
- “Bot”
- “Status”
- “Priority”
- “Labels”
- “Project: Payments v2”
- “Project”
- “Group by”
- “Grouping”
- “Status category”
- “Ordering”
- “Sub-tasks”
- “Nested”
- “Completed Tasks”
- “All”
- “Due date”
- “Sub-task progress”
- “Links”
- “Updated”
- “S”
- “P”
- “Move to another Workspace”
- “Delete”
- “Meta+Backspace”
- “Canceled, not counted”
- “Indented under their parent”
- “Flat”
- “One row each, with the parent's title”
- “Hidden”
- “Only top-level Tasks”
- “PAY-40 and 10 sub-tasks deleted”
- “PAY-38 moved to Accepted”
- “Tasks”
- “Documents”
- “Designs”
- “No Documents yet”
- “No Designs yet”
- “Documents are shared notes your Bots can read.”
- “Designs are generated by Bots and refined by members.”
