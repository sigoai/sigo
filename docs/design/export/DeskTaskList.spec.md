<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · Task list (DeskTaskList)

- Source: [DeskTaskList.dc.html](../DeskTaskList.dc.html)
- Source hash: `sha256:ed845114307cecea`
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
| `state` | enum | mine / all / empty / members / switcher / switcherDeleted / board / display / bulk / noWorkspaces / loading / unavailable / offline / loadError / pending-number / offline-pending / undo-toast / guest / first-load / project-filter / project-group / nested / flat / hidden / parent-filtered / progress-tip / sub-tasks-board / sub-tasks-display / parent-deleted / label-picker / labels-more / labels-more-focus / labels-more-card / labels-changed / labels-changed-many / label-not-added / labels-undo-refused / filter-any / filter-all / filter-none / filter-combined / filter-group / filter-no-labels / filter-search / filter-closed / filter-empty / label-group / label-group-type / label-display / label-board / label-board-drag / label-board-drag-on / label-board-drag-off / bulk-labels / status-filter / scrolled-end / board-scrolled / drag-manual / drag-sorted / drag-multi / drag-denied / swimlanes / keyboard-lift / keyboard-moved / list-drag / display-board / move-menu | "all" |
| `width` | enum | wide / narrow | "wide" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| tab=tasks, state=project-filter, platform=desktop, width=wide / narrow | desktop | partial | 1 |
| tab=tasks, state=project-group, platform=desktop | desktop | partial | 0 |
| tab=tasks, state=project-filter, platform=web, width=wide / narrow | web | partial | 1 |
| tab=tasks, state=project-group, platform=web | web | partial | 0 |
| tab=tasks, state=mine / all / empty, platform=desktop | desktop | partial | 1 |
| tab=tasks, state=mine / all / empty, platform=web | web | partial | 1 |
| tab=tasks, state=board, platform=desktop, width=wide / narrow | desktop | partial | 1 |
| tab=tasks, state=members / switcher / switcherDeleted / display, platform=desktop | desktop | not-started | 0 |
| tab=tasks, state=bulk, platform=desktop | desktop | partial | 0 |
| tab=tasks, state=board, platform=web, width=wide / narrow | web | partial | 1 |
| tab=tasks, state=members / switcher / switcherDeleted / display, platform=web | web | not-started | 0 |
| tab=tasks, state=bulk, platform=web | web | partial | 0 |
| tab=documents / designs, state=mine / all / empty / members / switcher / switcherDeleted / board / display / bulk, platform=desktop | desktop | not-started | 0 |
| tab=documents / designs, state=mine / all / empty / members / switcher / switcherDeleted / board / display / bulk, platform=web | web | not-started | 0 |
| tab=tasks, state=noWorkspaces / loading / unavailable / offline / loadError, platform=desktop | desktop | implemented | 0 |
| tab=tasks, state=noWorkspaces / loading / unavailable / offline / loadError, platform=web | web | implemented | 0 |
| tab=tasks, state=pending-number / offline-pending / undo-toast / guest / first-load, platform=desktop | desktop | partial | 1 |
| tab=tasks, state=pending-number / offline-pending / undo-toast / guest / first-load, platform=web | web | partial | 1 |
| tab=tasks, state=nested / flat / hidden / parent-filtered / progress-tip / sub-tasks-board / sub-tasks-display, width=wide / narrow, platform=desktop | desktop | partial | 2 |
| tab=tasks, state=parent-deleted, width=wide / narrow, platform=desktop | desktop | partial | 0 |
| tab=tasks, state=nested / flat / hidden / parent-filtered / progress-tip / sub-tasks-board / sub-tasks-display, width=wide / narrow, platform=web | web | partial | 2 |
| tab=tasks, state=parent-deleted, width=wide / narrow, platform=web | web | partial | 0 |
| tab=tasks, state=filter-any, width=wide / narrow, platform=desktop | desktop | partial | 0 |
| tab=tasks, state=label-group / label-group-type / label-display / label-board / label-board-drag / label-board-drag-on / label-board-drag-off, width=wide / narrow, platform=desktop | desktop | partial | 1 |
| tab=tasks, state=label-picker / labels-more / labels-more-focus / labels-more-card / labels-changed / label-not-added / labels-undo-refused / filter-all / filter-none / filter-combined / filter-group / filter-no-labels / filter-search / filter-closed / filter-empty, width=wide / narrow, platform=desktop | desktop | not-started | 0 |
| tab=tasks, state=status-filter / scrolled-end / board-scrolled, width=wide / narrow, platform=desktop | desktop | partial | 1 |
| tab=tasks, state=filter-any, width=wide / narrow, platform=web | web | partial | 0 |
| tab=tasks, state=label-not-added, width=wide / narrow, platform=web | web | partial | 1 |
| tab=tasks, state=label-group / label-group-type / label-display / label-board / label-board-drag / label-board-drag-on / label-board-drag-off, width=wide / narrow, platform=web | web | partial | 1 |
| tab=tasks, state=label-picker / labels-more / labels-more-focus / labels-more-card / labels-changed / labels-undo-refused / filter-all / filter-none / filter-combined / filter-group / filter-no-labels / filter-search / filter-closed / filter-empty, width=wide / narrow, platform=web | web | not-started | 0 |
| tab=tasks, state=status-filter / scrolled-end / board-scrolled, width=wide / narrow, platform=web | web | partial | 1 |
| tab=tasks, state=label-picker / labels-more-focus, platform=web, width=wide | web | partial | 1 |
| tab=tasks, state=bulk-labels / labels-changed-many, width=wide / narrow, platform=web | web | partial | 0 |
| tab=tasks, state=label-picker / labels-more-focus, platform=desktop, width=wide | desktop | partial | 1 |
| tab=tasks, state=bulk-labels / labels-changed-many, width=wide / narrow, platform=desktop | desktop | partial | 0 |
| tab=tasks, state=drag-manual / drag-sorted, width=wide, platform=desktop | desktop | partial | 0 |
| tab=tasks, state=drag-denied, width=wide, platform=desktop | desktop | partial | 0 |
| tab=tasks, state=swimlanes, width=wide, platform=desktop | desktop | partial | 1 |
| tab=tasks, state=list-drag, width=wide, platform=desktop | desktop | partial | 0 |
| tab=tasks, state=keyboard-lift / keyboard-moved, width=wide, platform=desktop | desktop | partial | 0 |
| tab=tasks, state=drag-multi, width=wide, platform=desktop | desktop | partial | 0 |
| tab=tasks, state=display-board, width=wide, platform=desktop | desktop | partial | 1 |
| tab=tasks, state=move-menu, width=wide, platform=desktop | desktop | partial | 1 |
| tab=tasks, state=drag-manual / drag-sorted, width=wide, platform=web | web | partial | 0 |
| tab=tasks, state=drag-denied, width=wide, platform=web | web | partial | 0 |
| tab=tasks, state=swimlanes, width=wide, platform=web | web | partial | 1 |
| tab=tasks, state=list-drag, width=wide, platform=web | web | partial | 0 |
| tab=tasks, state=keyboard-lift / keyboard-moved, width=wide, platform=web | web | partial | 0 |
| tab=tasks, state=drag-multi, width=wide, platform=web | web | partial | 0 |
| tab=tasks, state=display-board, width=wide, platform=web | web | partial | 1 |
| tab=tasks, state=move-menu, width=wide, platform=web | web | partial | 1 |

State screenshots (run `pnpm design:render DeskTaskList` into `docs/design/export/DeskTaskList/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| platform=desktop, tab=tasks, state=project-filter, width=wide | dark | `DeskTaskList/platform-desktop__tab-tasks__state-project-filter__width-wide.dark.png` |
| platform=desktop, tab=tasks, state=project-filter, width=wide | light | `DeskTaskList/platform-desktop__tab-tasks__state-project-filter__width-wide.light.png` |
| platform=desktop, tab=tasks, state=project-filter, width=narrow | dark | `DeskTaskList/platform-desktop__tab-tasks__state-project-filter__width-narrow.dark.png` |
| platform=desktop, tab=tasks, state=project-filter, width=narrow | light | `DeskTaskList/platform-desktop__tab-tasks__state-project-filter__width-narrow.light.png` |
| platform=desktop, tab=tasks, state=project-group | dark | `DeskTaskList/platform-desktop__tab-tasks__state-project-group.dark.png` |
| platform=desktop, tab=tasks, state=project-group | light | `DeskTaskList/platform-desktop__tab-tasks__state-project-group.light.png` |
| platform=web, tab=tasks, state=project-filter, width=wide | dark | `DeskTaskList/platform-web__tab-tasks__state-project-filter__width-wide.dark.png` |
| platform=web, tab=tasks, state=project-filter, width=wide | light | `DeskTaskList/platform-web__tab-tasks__state-project-filter__width-wide.light.png` |
| platform=web, tab=tasks, state=project-filter, width=narrow | dark | `DeskTaskList/platform-web__tab-tasks__state-project-filter__width-narrow.dark.png` |
| platform=web, tab=tasks, state=project-filter, width=narrow | light | `DeskTaskList/platform-web__tab-tasks__state-project-filter__width-narrow.light.png` |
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
| platform=desktop, tab=tasks, state=board, width=wide | dark | `DeskTaskList/platform-desktop__tab-tasks__state-board__width-wide.dark.png` |
| platform=desktop, tab=tasks, state=board, width=wide | light | `DeskTaskList/platform-desktop__tab-tasks__state-board__width-wide.light.png` |
| platform=desktop, tab=tasks, state=board, width=narrow | dark | `DeskTaskList/platform-desktop__tab-tasks__state-board__width-narrow.dark.png` |
| platform=desktop, tab=tasks, state=board, width=narrow | light | `DeskTaskList/platform-desktop__tab-tasks__state-board__width-narrow.light.png` |
| platform=desktop, tab=tasks, state=members | dark | `DeskTaskList/platform-desktop__tab-tasks__state-members.dark.png` |
| platform=desktop, tab=tasks, state=members | light | `DeskTaskList/platform-desktop__tab-tasks__state-members.light.png` |
| platform=desktop, tab=tasks, state=switcher | dark | `DeskTaskList/platform-desktop__tab-tasks__state-switcher.dark.png` |
| platform=desktop, tab=tasks, state=switcher | light | `DeskTaskList/platform-desktop__tab-tasks__state-switcher.light.png` |
| platform=desktop, tab=tasks, state=switcherDeleted | dark | `DeskTaskList/platform-desktop__tab-tasks__state-switcherDeleted.dark.png` |
| platform=desktop, tab=tasks, state=switcherDeleted | light | `DeskTaskList/platform-desktop__tab-tasks__state-switcherDeleted.light.png` |
| platform=desktop, tab=tasks, state=display | dark | `DeskTaskList/platform-desktop__tab-tasks__state-display.dark.png` |
| platform=desktop, tab=tasks, state=display | light | `DeskTaskList/platform-desktop__tab-tasks__state-display.light.png` |
| platform=desktop, tab=tasks, state=bulk | dark | `DeskTaskList/platform-desktop__tab-tasks__state-bulk.dark.png` |
| platform=desktop, tab=tasks, state=bulk | light | `DeskTaskList/platform-desktop__tab-tasks__state-bulk.light.png` |
| platform=web, tab=tasks, state=board, width=wide | dark | `DeskTaskList/platform-web__tab-tasks__state-board__width-wide.dark.png` |
| platform=web, tab=tasks, state=board, width=wide | light | `DeskTaskList/platform-web__tab-tasks__state-board__width-wide.light.png` |
| platform=web, tab=tasks, state=board, width=narrow | dark | `DeskTaskList/platform-web__tab-tasks__state-board__width-narrow.dark.png` |
| platform=web, tab=tasks, state=board, width=narrow | light | `DeskTaskList/platform-web__tab-tasks__state-board__width-narrow.light.png` |
| platform=web, tab=tasks, state=members | dark | `DeskTaskList/platform-web__tab-tasks__state-members.dark.png` |
| platform=web, tab=tasks, state=members | light | `DeskTaskList/platform-web__tab-tasks__state-members.light.png` |
| platform=web, tab=tasks, state=switcher | dark | `DeskTaskList/platform-web__tab-tasks__state-switcher.dark.png` |
| platform=web, tab=tasks, state=switcher | light | `DeskTaskList/platform-web__tab-tasks__state-switcher.light.png` |
| platform=web, tab=tasks, state=switcherDeleted | dark | `DeskTaskList/platform-web__tab-tasks__state-switcherDeleted.dark.png` |
| platform=web, tab=tasks, state=switcherDeleted | light | `DeskTaskList/platform-web__tab-tasks__state-switcherDeleted.light.png` |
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
| platform=desktop, tab=tasks, state=filter-any, width=wide | dark | `DeskTaskList/platform-desktop__tab-tasks__state-filter-any__width-wide.dark.png` |
| platform=desktop, tab=tasks, state=filter-any, width=wide | light | `DeskTaskList/platform-desktop__tab-tasks__state-filter-any__width-wide.light.png` |
| platform=desktop, tab=tasks, state=filter-any, width=narrow | dark | `DeskTaskList/platform-desktop__tab-tasks__state-filter-any__width-narrow.dark.png` |
| platform=desktop, tab=tasks, state=filter-any, width=narrow | light | `DeskTaskList/platform-desktop__tab-tasks__state-filter-any__width-narrow.light.png` |
| platform=desktop, tab=tasks, state=label-group, width=wide | dark | `DeskTaskList/platform-desktop__tab-tasks__state-label-group__width-wide.dark.png` |
| platform=desktop, tab=tasks, state=label-group, width=wide | light | `DeskTaskList/platform-desktop__tab-tasks__state-label-group__width-wide.light.png` |
| platform=desktop, tab=tasks, state=label-group, width=narrow | dark | `DeskTaskList/platform-desktop__tab-tasks__state-label-group__width-narrow.dark.png` |
| platform=desktop, tab=tasks, state=label-group, width=narrow | light | `DeskTaskList/platform-desktop__tab-tasks__state-label-group__width-narrow.light.png` |
| platform=desktop, tab=tasks, state=label-group-type, width=wide | dark | `DeskTaskList/platform-desktop__tab-tasks__state-label-group-type__width-wide.dark.png` |
| platform=desktop, tab=tasks, state=label-group-type, width=wide | light | `DeskTaskList/platform-desktop__tab-tasks__state-label-group-type__width-wide.light.png` |
| platform=desktop, tab=tasks, state=label-group-type, width=narrow | dark | `DeskTaskList/platform-desktop__tab-tasks__state-label-group-type__width-narrow.dark.png` |
| platform=desktop, tab=tasks, state=label-group-type, width=narrow | light | `DeskTaskList/platform-desktop__tab-tasks__state-label-group-type__width-narrow.light.png` |
| platform=desktop, tab=tasks, state=label-display, width=wide | dark | `DeskTaskList/platform-desktop__tab-tasks__state-label-display__width-wide.dark.png` |
| platform=desktop, tab=tasks, state=label-display, width=wide | light | `DeskTaskList/platform-desktop__tab-tasks__state-label-display__width-wide.light.png` |
| platform=desktop, tab=tasks, state=label-display, width=narrow | dark | `DeskTaskList/platform-desktop__tab-tasks__state-label-display__width-narrow.dark.png` |
| platform=desktop, tab=tasks, state=label-display, width=narrow | light | `DeskTaskList/platform-desktop__tab-tasks__state-label-display__width-narrow.light.png` |
| platform=desktop, tab=tasks, state=label-board, width=wide | dark | `DeskTaskList/platform-desktop__tab-tasks__state-label-board__width-wide.dark.png` |
| platform=desktop, tab=tasks, state=label-board, width=wide | light | `DeskTaskList/platform-desktop__tab-tasks__state-label-board__width-wide.light.png` |
| platform=desktop, tab=tasks, state=label-board, width=narrow | dark | `DeskTaskList/platform-desktop__tab-tasks__state-label-board__width-narrow.dark.png` |
| platform=desktop, tab=tasks, state=label-board, width=narrow | light | `DeskTaskList/platform-desktop__tab-tasks__state-label-board__width-narrow.light.png` |
| platform=desktop, tab=tasks, state=label-board-drag, width=wide | dark | `DeskTaskList/platform-desktop__tab-tasks__state-label-board-drag__width-wide.dark.png` |
| platform=desktop, tab=tasks, state=label-board-drag, width=wide | light | `DeskTaskList/platform-desktop__tab-tasks__state-label-board-drag__width-wide.light.png` |
| platform=desktop, tab=tasks, state=label-board-drag, width=narrow | dark | `DeskTaskList/platform-desktop__tab-tasks__state-label-board-drag__width-narrow.dark.png` |
| platform=desktop, tab=tasks, state=label-board-drag, width=narrow | light | `DeskTaskList/platform-desktop__tab-tasks__state-label-board-drag__width-narrow.light.png` |
| platform=desktop, tab=tasks, state=label-board-drag-on, width=wide | dark | `DeskTaskList/platform-desktop__tab-tasks__state-label-board-drag-on__width-wide.dark.png` |
| platform=desktop, tab=tasks, state=label-board-drag-on, width=wide | light | `DeskTaskList/platform-desktop__tab-tasks__state-label-board-drag-on__width-wide.light.png` |
| platform=desktop, tab=tasks, state=label-board-drag-on, width=narrow | dark | `DeskTaskList/platform-desktop__tab-tasks__state-label-board-drag-on__width-narrow.dark.png` |
| platform=desktop, tab=tasks, state=label-board-drag-on, width=narrow | light | `DeskTaskList/platform-desktop__tab-tasks__state-label-board-drag-on__width-narrow.light.png` |
| platform=desktop, tab=tasks, state=label-board-drag-off, width=wide | dark | `DeskTaskList/platform-desktop__tab-tasks__state-label-board-drag-off__width-wide.dark.png` |
| platform=desktop, tab=tasks, state=label-board-drag-off, width=wide | light | `DeskTaskList/platform-desktop__tab-tasks__state-label-board-drag-off__width-wide.light.png` |
| platform=desktop, tab=tasks, state=label-board-drag-off, width=narrow | dark | `DeskTaskList/platform-desktop__tab-tasks__state-label-board-drag-off__width-narrow.dark.png` |
| platform=desktop, tab=tasks, state=label-board-drag-off, width=narrow | light | `DeskTaskList/platform-desktop__tab-tasks__state-label-board-drag-off__width-narrow.light.png` |
| platform=desktop, tab=tasks, state=label-picker, width=wide | dark | `DeskTaskList/platform-desktop__tab-tasks__state-label-picker__width-wide.dark.png` |
| platform=desktop, tab=tasks, state=label-picker, width=wide | light | `DeskTaskList/platform-desktop__tab-tasks__state-label-picker__width-wide.light.png` |
| platform=desktop, tab=tasks, state=label-picker, width=narrow | dark | `DeskTaskList/platform-desktop__tab-tasks__state-label-picker__width-narrow.dark.png` |
| platform=desktop, tab=tasks, state=label-picker, width=narrow | light | `DeskTaskList/platform-desktop__tab-tasks__state-label-picker__width-narrow.light.png` |
| platform=desktop, tab=tasks, state=labels-more, width=wide | dark | `DeskTaskList/platform-desktop__tab-tasks__state-labels-more__width-wide.dark.png` |
| platform=desktop, tab=tasks, state=labels-more, width=wide | light | `DeskTaskList/platform-desktop__tab-tasks__state-labels-more__width-wide.light.png` |
| platform=desktop, tab=tasks, state=labels-more, width=narrow | dark | `DeskTaskList/platform-desktop__tab-tasks__state-labels-more__width-narrow.dark.png` |
| platform=desktop, tab=tasks, state=labels-more, width=narrow | light | `DeskTaskList/platform-desktop__tab-tasks__state-labels-more__width-narrow.light.png` |
| platform=desktop, tab=tasks, state=labels-more-focus, width=wide | dark | `DeskTaskList/platform-desktop__tab-tasks__state-labels-more-focus__width-wide.dark.png` |
| platform=desktop, tab=tasks, state=labels-more-focus, width=wide | light | `DeskTaskList/platform-desktop__tab-tasks__state-labels-more-focus__width-wide.light.png` |
| platform=desktop, tab=tasks, state=labels-more-focus, width=narrow | dark | `DeskTaskList/platform-desktop__tab-tasks__state-labels-more-focus__width-narrow.dark.png` |
| platform=desktop, tab=tasks, state=labels-more-focus, width=narrow | light | `DeskTaskList/platform-desktop__tab-tasks__state-labels-more-focus__width-narrow.light.png` |
| platform=desktop, tab=tasks, state=labels-more-card, width=wide | dark | `DeskTaskList/platform-desktop__tab-tasks__state-labels-more-card__width-wide.dark.png` |
| platform=desktop, tab=tasks, state=labels-more-card, width=wide | light | `DeskTaskList/platform-desktop__tab-tasks__state-labels-more-card__width-wide.light.png` |
| platform=desktop, tab=tasks, state=labels-more-card, width=narrow | dark | `DeskTaskList/platform-desktop__tab-tasks__state-labels-more-card__width-narrow.dark.png` |
| platform=desktop, tab=tasks, state=labels-more-card, width=narrow | light | `DeskTaskList/platform-desktop__tab-tasks__state-labels-more-card__width-narrow.light.png` |
| platform=desktop, tab=tasks, state=labels-changed, width=wide | dark | `DeskTaskList/platform-desktop__tab-tasks__state-labels-changed__width-wide.dark.png` |
| platform=desktop, tab=tasks, state=labels-changed, width=wide | light | `DeskTaskList/platform-desktop__tab-tasks__state-labels-changed__width-wide.light.png` |
| platform=desktop, tab=tasks, state=labels-changed, width=narrow | dark | `DeskTaskList/platform-desktop__tab-tasks__state-labels-changed__width-narrow.dark.png` |
| platform=desktop, tab=tasks, state=labels-changed, width=narrow | light | `DeskTaskList/platform-desktop__tab-tasks__state-labels-changed__width-narrow.light.png` |
| platform=desktop, tab=tasks, state=label-not-added, width=wide | dark | `DeskTaskList/platform-desktop__tab-tasks__state-label-not-added__width-wide.dark.png` |
| platform=desktop, tab=tasks, state=label-not-added, width=wide | light | `DeskTaskList/platform-desktop__tab-tasks__state-label-not-added__width-wide.light.png` |
| platform=desktop, tab=tasks, state=label-not-added, width=narrow | dark | `DeskTaskList/platform-desktop__tab-tasks__state-label-not-added__width-narrow.dark.png` |
| platform=desktop, tab=tasks, state=label-not-added, width=narrow | light | `DeskTaskList/platform-desktop__tab-tasks__state-label-not-added__width-narrow.light.png` |
| platform=desktop, tab=tasks, state=labels-undo-refused, width=wide | dark | `DeskTaskList/platform-desktop__tab-tasks__state-labels-undo-refused__width-wide.dark.png` |
| platform=desktop, tab=tasks, state=labels-undo-refused, width=wide | light | `DeskTaskList/platform-desktop__tab-tasks__state-labels-undo-refused__width-wide.light.png` |
| platform=desktop, tab=tasks, state=labels-undo-refused, width=narrow | dark | `DeskTaskList/platform-desktop__tab-tasks__state-labels-undo-refused__width-narrow.dark.png` |
| platform=desktop, tab=tasks, state=labels-undo-refused, width=narrow | light | `DeskTaskList/platform-desktop__tab-tasks__state-labels-undo-refused__width-narrow.light.png` |
| platform=desktop, tab=tasks, state=filter-all, width=wide | dark | `DeskTaskList/platform-desktop__tab-tasks__state-filter-all__width-wide.dark.png` |
| platform=desktop, tab=tasks, state=filter-all, width=wide | light | `DeskTaskList/platform-desktop__tab-tasks__state-filter-all__width-wide.light.png` |
| platform=desktop, tab=tasks, state=filter-all, width=narrow | dark | `DeskTaskList/platform-desktop__tab-tasks__state-filter-all__width-narrow.dark.png` |
| platform=desktop, tab=tasks, state=filter-all, width=narrow | light | `DeskTaskList/platform-desktop__tab-tasks__state-filter-all__width-narrow.light.png` |
| platform=desktop, tab=tasks, state=filter-none, width=wide | dark | `DeskTaskList/platform-desktop__tab-tasks__state-filter-none__width-wide.dark.png` |
| platform=desktop, tab=tasks, state=filter-none, width=wide | light | `DeskTaskList/platform-desktop__tab-tasks__state-filter-none__width-wide.light.png` |
| platform=desktop, tab=tasks, state=filter-none, width=narrow | dark | `DeskTaskList/platform-desktop__tab-tasks__state-filter-none__width-narrow.dark.png` |
| platform=desktop, tab=tasks, state=filter-none, width=narrow | light | `DeskTaskList/platform-desktop__tab-tasks__state-filter-none__width-narrow.light.png` |
| platform=desktop, tab=tasks, state=filter-combined, width=wide | dark | `DeskTaskList/platform-desktop__tab-tasks__state-filter-combined__width-wide.dark.png` |
| platform=desktop, tab=tasks, state=filter-combined, width=wide | light | `DeskTaskList/platform-desktop__tab-tasks__state-filter-combined__width-wide.light.png` |
| platform=desktop, tab=tasks, state=filter-combined, width=narrow | dark | `DeskTaskList/platform-desktop__tab-tasks__state-filter-combined__width-narrow.dark.png` |
| platform=desktop, tab=tasks, state=filter-combined, width=narrow | light | `DeskTaskList/platform-desktop__tab-tasks__state-filter-combined__width-narrow.light.png` |
| platform=desktop, tab=tasks, state=filter-group, width=wide | dark | `DeskTaskList/platform-desktop__tab-tasks__state-filter-group__width-wide.dark.png` |
| platform=desktop, tab=tasks, state=filter-group, width=wide | light | `DeskTaskList/platform-desktop__tab-tasks__state-filter-group__width-wide.light.png` |
| platform=desktop, tab=tasks, state=filter-group, width=narrow | dark | `DeskTaskList/platform-desktop__tab-tasks__state-filter-group__width-narrow.dark.png` |
| platform=desktop, tab=tasks, state=filter-group, width=narrow | light | `DeskTaskList/platform-desktop__tab-tasks__state-filter-group__width-narrow.light.png` |
| platform=desktop, tab=tasks, state=filter-no-labels, width=wide | dark | `DeskTaskList/platform-desktop__tab-tasks__state-filter-no-labels__width-wide.dark.png` |
| platform=desktop, tab=tasks, state=filter-no-labels, width=wide | light | `DeskTaskList/platform-desktop__tab-tasks__state-filter-no-labels__width-wide.light.png` |
| platform=desktop, tab=tasks, state=filter-no-labels, width=narrow | dark | `DeskTaskList/platform-desktop__tab-tasks__state-filter-no-labels__width-narrow.dark.png` |
| platform=desktop, tab=tasks, state=filter-no-labels, width=narrow | light | `DeskTaskList/platform-desktop__tab-tasks__state-filter-no-labels__width-narrow.light.png` |
| platform=desktop, tab=tasks, state=filter-search, width=wide | dark | `DeskTaskList/platform-desktop__tab-tasks__state-filter-search__width-wide.dark.png` |
| platform=desktop, tab=tasks, state=filter-search, width=wide | light | `DeskTaskList/platform-desktop__tab-tasks__state-filter-search__width-wide.light.png` |
| platform=desktop, tab=tasks, state=filter-search, width=narrow | dark | `DeskTaskList/platform-desktop__tab-tasks__state-filter-search__width-narrow.dark.png` |
| platform=desktop, tab=tasks, state=filter-search, width=narrow | light | `DeskTaskList/platform-desktop__tab-tasks__state-filter-search__width-narrow.light.png` |
| platform=desktop, tab=tasks, state=filter-closed, width=wide | dark | `DeskTaskList/platform-desktop__tab-tasks__state-filter-closed__width-wide.dark.png` |
| platform=desktop, tab=tasks, state=filter-closed, width=wide | light | `DeskTaskList/platform-desktop__tab-tasks__state-filter-closed__width-wide.light.png` |
| platform=desktop, tab=tasks, state=filter-closed, width=narrow | dark | `DeskTaskList/platform-desktop__tab-tasks__state-filter-closed__width-narrow.dark.png` |
| platform=desktop, tab=tasks, state=filter-closed, width=narrow | light | `DeskTaskList/platform-desktop__tab-tasks__state-filter-closed__width-narrow.light.png` |
| platform=desktop, tab=tasks, state=filter-empty, width=wide | dark | `DeskTaskList/platform-desktop__tab-tasks__state-filter-empty__width-wide.dark.png` |
| platform=desktop, tab=tasks, state=filter-empty, width=wide | light | `DeskTaskList/platform-desktop__tab-tasks__state-filter-empty__width-wide.light.png` |
| platform=desktop, tab=tasks, state=filter-empty, width=narrow | dark | `DeskTaskList/platform-desktop__tab-tasks__state-filter-empty__width-narrow.dark.png` |
| platform=desktop, tab=tasks, state=filter-empty, width=narrow | light | `DeskTaskList/platform-desktop__tab-tasks__state-filter-empty__width-narrow.light.png` |
| platform=desktop, tab=tasks, state=status-filter, width=wide | dark | `DeskTaskList/platform-desktop__tab-tasks__state-status-filter__width-wide.dark.png` |
| platform=desktop, tab=tasks, state=status-filter, width=wide | light | `DeskTaskList/platform-desktop__tab-tasks__state-status-filter__width-wide.light.png` |
| platform=desktop, tab=tasks, state=status-filter, width=narrow | dark | `DeskTaskList/platform-desktop__tab-tasks__state-status-filter__width-narrow.dark.png` |
| platform=desktop, tab=tasks, state=status-filter, width=narrow | light | `DeskTaskList/platform-desktop__tab-tasks__state-status-filter__width-narrow.light.png` |
| platform=desktop, tab=tasks, state=scrolled-end, width=wide | dark | `DeskTaskList/platform-desktop__tab-tasks__state-scrolled-end__width-wide.dark.png` |
| platform=desktop, tab=tasks, state=scrolled-end, width=wide | light | `DeskTaskList/platform-desktop__tab-tasks__state-scrolled-end__width-wide.light.png` |
| platform=desktop, tab=tasks, state=scrolled-end, width=narrow | dark | `DeskTaskList/platform-desktop__tab-tasks__state-scrolled-end__width-narrow.dark.png` |
| platform=desktop, tab=tasks, state=scrolled-end, width=narrow | light | `DeskTaskList/platform-desktop__tab-tasks__state-scrolled-end__width-narrow.light.png` |
| platform=desktop, tab=tasks, state=board-scrolled, width=wide | dark | `DeskTaskList/platform-desktop__tab-tasks__state-board-scrolled__width-wide.dark.png` |
| platform=desktop, tab=tasks, state=board-scrolled, width=wide | light | `DeskTaskList/platform-desktop__tab-tasks__state-board-scrolled__width-wide.light.png` |
| platform=desktop, tab=tasks, state=board-scrolled, width=narrow | dark | `DeskTaskList/platform-desktop__tab-tasks__state-board-scrolled__width-narrow.dark.png` |
| platform=desktop, tab=tasks, state=board-scrolled, width=narrow | light | `DeskTaskList/platform-desktop__tab-tasks__state-board-scrolled__width-narrow.light.png` |
| platform=web, tab=tasks, state=filter-any, width=wide | dark | `DeskTaskList/platform-web__tab-tasks__state-filter-any__width-wide.dark.png` |
| platform=web, tab=tasks, state=filter-any, width=wide | light | `DeskTaskList/platform-web__tab-tasks__state-filter-any__width-wide.light.png` |
| platform=web, tab=tasks, state=filter-any, width=narrow | dark | `DeskTaskList/platform-web__tab-tasks__state-filter-any__width-narrow.dark.png` |
| platform=web, tab=tasks, state=filter-any, width=narrow | light | `DeskTaskList/platform-web__tab-tasks__state-filter-any__width-narrow.light.png` |
| platform=web, tab=tasks, state=label-not-added, width=wide | dark | `DeskTaskList/platform-web__tab-tasks__state-label-not-added__width-wide.dark.png` |
| platform=web, tab=tasks, state=label-not-added, width=wide | light | `DeskTaskList/platform-web__tab-tasks__state-label-not-added__width-wide.light.png` |
| platform=web, tab=tasks, state=label-not-added, width=narrow | dark | `DeskTaskList/platform-web__tab-tasks__state-label-not-added__width-narrow.dark.png` |
| platform=web, tab=tasks, state=label-not-added, width=narrow | light | `DeskTaskList/platform-web__tab-tasks__state-label-not-added__width-narrow.light.png` |
| platform=web, tab=tasks, state=label-group, width=wide | dark | `DeskTaskList/platform-web__tab-tasks__state-label-group__width-wide.dark.png` |
| platform=web, tab=tasks, state=label-group, width=wide | light | `DeskTaskList/platform-web__tab-tasks__state-label-group__width-wide.light.png` |
| platform=web, tab=tasks, state=label-group, width=narrow | dark | `DeskTaskList/platform-web__tab-tasks__state-label-group__width-narrow.dark.png` |
| platform=web, tab=tasks, state=label-group, width=narrow | light | `DeskTaskList/platform-web__tab-tasks__state-label-group__width-narrow.light.png` |
| platform=web, tab=tasks, state=label-group-type, width=wide | dark | `DeskTaskList/platform-web__tab-tasks__state-label-group-type__width-wide.dark.png` |
| platform=web, tab=tasks, state=label-group-type, width=wide | light | `DeskTaskList/platform-web__tab-tasks__state-label-group-type__width-wide.light.png` |
| platform=web, tab=tasks, state=label-group-type, width=narrow | dark | `DeskTaskList/platform-web__tab-tasks__state-label-group-type__width-narrow.dark.png` |
| platform=web, tab=tasks, state=label-group-type, width=narrow | light | `DeskTaskList/platform-web__tab-tasks__state-label-group-type__width-narrow.light.png` |
| platform=web, tab=tasks, state=label-display, width=wide | dark | `DeskTaskList/platform-web__tab-tasks__state-label-display__width-wide.dark.png` |
| platform=web, tab=tasks, state=label-display, width=wide | light | `DeskTaskList/platform-web__tab-tasks__state-label-display__width-wide.light.png` |
| platform=web, tab=tasks, state=label-display, width=narrow | dark | `DeskTaskList/platform-web__tab-tasks__state-label-display__width-narrow.dark.png` |
| platform=web, tab=tasks, state=label-display, width=narrow | light | `DeskTaskList/platform-web__tab-tasks__state-label-display__width-narrow.light.png` |
| platform=web, tab=tasks, state=label-board, width=wide | dark | `DeskTaskList/platform-web__tab-tasks__state-label-board__width-wide.dark.png` |
| platform=web, tab=tasks, state=label-board, width=wide | light | `DeskTaskList/platform-web__tab-tasks__state-label-board__width-wide.light.png` |
| platform=web, tab=tasks, state=label-board, width=narrow | dark | `DeskTaskList/platform-web__tab-tasks__state-label-board__width-narrow.dark.png` |
| platform=web, tab=tasks, state=label-board, width=narrow | light | `DeskTaskList/platform-web__tab-tasks__state-label-board__width-narrow.light.png` |
| platform=web, tab=tasks, state=label-board-drag, width=wide | dark | `DeskTaskList/platform-web__tab-tasks__state-label-board-drag__width-wide.dark.png` |
| platform=web, tab=tasks, state=label-board-drag, width=wide | light | `DeskTaskList/platform-web__tab-tasks__state-label-board-drag__width-wide.light.png` |
| platform=web, tab=tasks, state=label-board-drag, width=narrow | dark | `DeskTaskList/platform-web__tab-tasks__state-label-board-drag__width-narrow.dark.png` |
| platform=web, tab=tasks, state=label-board-drag, width=narrow | light | `DeskTaskList/platform-web__tab-tasks__state-label-board-drag__width-narrow.light.png` |
| platform=web, tab=tasks, state=label-board-drag-on, width=wide | dark | `DeskTaskList/platform-web__tab-tasks__state-label-board-drag-on__width-wide.dark.png` |
| platform=web, tab=tasks, state=label-board-drag-on, width=wide | light | `DeskTaskList/platform-web__tab-tasks__state-label-board-drag-on__width-wide.light.png` |
| platform=web, tab=tasks, state=label-board-drag-on, width=narrow | dark | `DeskTaskList/platform-web__tab-tasks__state-label-board-drag-on__width-narrow.dark.png` |
| platform=web, tab=tasks, state=label-board-drag-on, width=narrow | light | `DeskTaskList/platform-web__tab-tasks__state-label-board-drag-on__width-narrow.light.png` |
| platform=web, tab=tasks, state=label-board-drag-off, width=wide | dark | `DeskTaskList/platform-web__tab-tasks__state-label-board-drag-off__width-wide.dark.png` |
| platform=web, tab=tasks, state=label-board-drag-off, width=wide | light | `DeskTaskList/platform-web__tab-tasks__state-label-board-drag-off__width-wide.light.png` |
| platform=web, tab=tasks, state=label-board-drag-off, width=narrow | dark | `DeskTaskList/platform-web__tab-tasks__state-label-board-drag-off__width-narrow.dark.png` |
| platform=web, tab=tasks, state=label-board-drag-off, width=narrow | light | `DeskTaskList/platform-web__tab-tasks__state-label-board-drag-off__width-narrow.light.png` |
| platform=web, tab=tasks, state=label-picker, width=wide | dark | `DeskTaskList/platform-web__tab-tasks__state-label-picker__width-wide.dark.png` |
| platform=web, tab=tasks, state=label-picker, width=wide | light | `DeskTaskList/platform-web__tab-tasks__state-label-picker__width-wide.light.png` |
| platform=web, tab=tasks, state=label-picker, width=narrow | dark | `DeskTaskList/platform-web__tab-tasks__state-label-picker__width-narrow.dark.png` |
| platform=web, tab=tasks, state=label-picker, width=narrow | light | `DeskTaskList/platform-web__tab-tasks__state-label-picker__width-narrow.light.png` |
| platform=web, tab=tasks, state=labels-more, width=wide | dark | `DeskTaskList/platform-web__tab-tasks__state-labels-more__width-wide.dark.png` |
| platform=web, tab=tasks, state=labels-more, width=wide | light | `DeskTaskList/platform-web__tab-tasks__state-labels-more__width-wide.light.png` |
| platform=web, tab=tasks, state=labels-more, width=narrow | dark | `DeskTaskList/platform-web__tab-tasks__state-labels-more__width-narrow.dark.png` |
| platform=web, tab=tasks, state=labels-more, width=narrow | light | `DeskTaskList/platform-web__tab-tasks__state-labels-more__width-narrow.light.png` |
| platform=web, tab=tasks, state=labels-more-focus, width=wide | dark | `DeskTaskList/platform-web__tab-tasks__state-labels-more-focus__width-wide.dark.png` |
| platform=web, tab=tasks, state=labels-more-focus, width=wide | light | `DeskTaskList/platform-web__tab-tasks__state-labels-more-focus__width-wide.light.png` |
| platform=web, tab=tasks, state=labels-more-focus, width=narrow | dark | `DeskTaskList/platform-web__tab-tasks__state-labels-more-focus__width-narrow.dark.png` |
| platform=web, tab=tasks, state=labels-more-focus, width=narrow | light | `DeskTaskList/platform-web__tab-tasks__state-labels-more-focus__width-narrow.light.png` |
| platform=web, tab=tasks, state=labels-more-card, width=wide | dark | `DeskTaskList/platform-web__tab-tasks__state-labels-more-card__width-wide.dark.png` |
| platform=web, tab=tasks, state=labels-more-card, width=wide | light | `DeskTaskList/platform-web__tab-tasks__state-labels-more-card__width-wide.light.png` |
| platform=web, tab=tasks, state=labels-more-card, width=narrow | dark | `DeskTaskList/platform-web__tab-tasks__state-labels-more-card__width-narrow.dark.png` |
| platform=web, tab=tasks, state=labels-more-card, width=narrow | light | `DeskTaskList/platform-web__tab-tasks__state-labels-more-card__width-narrow.light.png` |
| platform=web, tab=tasks, state=labels-changed, width=wide | dark | `DeskTaskList/platform-web__tab-tasks__state-labels-changed__width-wide.dark.png` |
| platform=web, tab=tasks, state=labels-changed, width=wide | light | `DeskTaskList/platform-web__tab-tasks__state-labels-changed__width-wide.light.png` |
| platform=web, tab=tasks, state=labels-changed, width=narrow | dark | `DeskTaskList/platform-web__tab-tasks__state-labels-changed__width-narrow.dark.png` |
| platform=web, tab=tasks, state=labels-changed, width=narrow | light | `DeskTaskList/platform-web__tab-tasks__state-labels-changed__width-narrow.light.png` |
| platform=web, tab=tasks, state=labels-undo-refused, width=wide | dark | `DeskTaskList/platform-web__tab-tasks__state-labels-undo-refused__width-wide.dark.png` |
| platform=web, tab=tasks, state=labels-undo-refused, width=wide | light | `DeskTaskList/platform-web__tab-tasks__state-labels-undo-refused__width-wide.light.png` |
| platform=web, tab=tasks, state=labels-undo-refused, width=narrow | dark | `DeskTaskList/platform-web__tab-tasks__state-labels-undo-refused__width-narrow.dark.png` |
| platform=web, tab=tasks, state=labels-undo-refused, width=narrow | light | `DeskTaskList/platform-web__tab-tasks__state-labels-undo-refused__width-narrow.light.png` |
| platform=web, tab=tasks, state=filter-all, width=wide | dark | `DeskTaskList/platform-web__tab-tasks__state-filter-all__width-wide.dark.png` |
| platform=web, tab=tasks, state=filter-all, width=wide | light | `DeskTaskList/platform-web__tab-tasks__state-filter-all__width-wide.light.png` |
| platform=web, tab=tasks, state=filter-all, width=narrow | dark | `DeskTaskList/platform-web__tab-tasks__state-filter-all__width-narrow.dark.png` |
| platform=web, tab=tasks, state=filter-all, width=narrow | light | `DeskTaskList/platform-web__tab-tasks__state-filter-all__width-narrow.light.png` |
| platform=web, tab=tasks, state=filter-none, width=wide | dark | `DeskTaskList/platform-web__tab-tasks__state-filter-none__width-wide.dark.png` |
| platform=web, tab=tasks, state=filter-none, width=wide | light | `DeskTaskList/platform-web__tab-tasks__state-filter-none__width-wide.light.png` |
| platform=web, tab=tasks, state=filter-none, width=narrow | dark | `DeskTaskList/platform-web__tab-tasks__state-filter-none__width-narrow.dark.png` |
| platform=web, tab=tasks, state=filter-none, width=narrow | light | `DeskTaskList/platform-web__tab-tasks__state-filter-none__width-narrow.light.png` |
| platform=web, tab=tasks, state=filter-combined, width=wide | dark | `DeskTaskList/platform-web__tab-tasks__state-filter-combined__width-wide.dark.png` |
| platform=web, tab=tasks, state=filter-combined, width=wide | light | `DeskTaskList/platform-web__tab-tasks__state-filter-combined__width-wide.light.png` |
| platform=web, tab=tasks, state=filter-combined, width=narrow | dark | `DeskTaskList/platform-web__tab-tasks__state-filter-combined__width-narrow.dark.png` |
| platform=web, tab=tasks, state=filter-combined, width=narrow | light | `DeskTaskList/platform-web__tab-tasks__state-filter-combined__width-narrow.light.png` |
| platform=web, tab=tasks, state=filter-group, width=wide | dark | `DeskTaskList/platform-web__tab-tasks__state-filter-group__width-wide.dark.png` |
| platform=web, tab=tasks, state=filter-group, width=wide | light | `DeskTaskList/platform-web__tab-tasks__state-filter-group__width-wide.light.png` |
| platform=web, tab=tasks, state=filter-group, width=narrow | dark | `DeskTaskList/platform-web__tab-tasks__state-filter-group__width-narrow.dark.png` |
| platform=web, tab=tasks, state=filter-group, width=narrow | light | `DeskTaskList/platform-web__tab-tasks__state-filter-group__width-narrow.light.png` |
| platform=web, tab=tasks, state=filter-no-labels, width=wide | dark | `DeskTaskList/platform-web__tab-tasks__state-filter-no-labels__width-wide.dark.png` |
| platform=web, tab=tasks, state=filter-no-labels, width=wide | light | `DeskTaskList/platform-web__tab-tasks__state-filter-no-labels__width-wide.light.png` |
| platform=web, tab=tasks, state=filter-no-labels, width=narrow | dark | `DeskTaskList/platform-web__tab-tasks__state-filter-no-labels__width-narrow.dark.png` |
| platform=web, tab=tasks, state=filter-no-labels, width=narrow | light | `DeskTaskList/platform-web__tab-tasks__state-filter-no-labels__width-narrow.light.png` |
| platform=web, tab=tasks, state=filter-search, width=wide | dark | `DeskTaskList/platform-web__tab-tasks__state-filter-search__width-wide.dark.png` |
| platform=web, tab=tasks, state=filter-search, width=wide | light | `DeskTaskList/platform-web__tab-tasks__state-filter-search__width-wide.light.png` |
| platform=web, tab=tasks, state=filter-search, width=narrow | dark | `DeskTaskList/platform-web__tab-tasks__state-filter-search__width-narrow.dark.png` |
| platform=web, tab=tasks, state=filter-search, width=narrow | light | `DeskTaskList/platform-web__tab-tasks__state-filter-search__width-narrow.light.png` |
| platform=web, tab=tasks, state=filter-closed, width=wide | dark | `DeskTaskList/platform-web__tab-tasks__state-filter-closed__width-wide.dark.png` |
| platform=web, tab=tasks, state=filter-closed, width=wide | light | `DeskTaskList/platform-web__tab-tasks__state-filter-closed__width-wide.light.png` |
| platform=web, tab=tasks, state=filter-closed, width=narrow | dark | `DeskTaskList/platform-web__tab-tasks__state-filter-closed__width-narrow.dark.png` |
| platform=web, tab=tasks, state=filter-closed, width=narrow | light | `DeskTaskList/platform-web__tab-tasks__state-filter-closed__width-narrow.light.png` |
| platform=web, tab=tasks, state=filter-empty, width=wide | dark | `DeskTaskList/platform-web__tab-tasks__state-filter-empty__width-wide.dark.png` |
| platform=web, tab=tasks, state=filter-empty, width=wide | light | `DeskTaskList/platform-web__tab-tasks__state-filter-empty__width-wide.light.png` |
| platform=web, tab=tasks, state=filter-empty, width=narrow | dark | `DeskTaskList/platform-web__tab-tasks__state-filter-empty__width-narrow.dark.png` |
| platform=web, tab=tasks, state=filter-empty, width=narrow | light | `DeskTaskList/platform-web__tab-tasks__state-filter-empty__width-narrow.light.png` |
| platform=web, tab=tasks, state=status-filter, width=wide | dark | `DeskTaskList/platform-web__tab-tasks__state-status-filter__width-wide.dark.png` |
| platform=web, tab=tasks, state=status-filter, width=wide | light | `DeskTaskList/platform-web__tab-tasks__state-status-filter__width-wide.light.png` |
| platform=web, tab=tasks, state=status-filter, width=narrow | dark | `DeskTaskList/platform-web__tab-tasks__state-status-filter__width-narrow.dark.png` |
| platform=web, tab=tasks, state=status-filter, width=narrow | light | `DeskTaskList/platform-web__tab-tasks__state-status-filter__width-narrow.light.png` |
| platform=web, tab=tasks, state=scrolled-end, width=wide | dark | `DeskTaskList/platform-web__tab-tasks__state-scrolled-end__width-wide.dark.png` |
| platform=web, tab=tasks, state=scrolled-end, width=wide | light | `DeskTaskList/platform-web__tab-tasks__state-scrolled-end__width-wide.light.png` |
| platform=web, tab=tasks, state=scrolled-end, width=narrow | dark | `DeskTaskList/platform-web__tab-tasks__state-scrolled-end__width-narrow.dark.png` |
| platform=web, tab=tasks, state=scrolled-end, width=narrow | light | `DeskTaskList/platform-web__tab-tasks__state-scrolled-end__width-narrow.light.png` |
| platform=web, tab=tasks, state=board-scrolled, width=wide | dark | `DeskTaskList/platform-web__tab-tasks__state-board-scrolled__width-wide.dark.png` |
| platform=web, tab=tasks, state=board-scrolled, width=wide | light | `DeskTaskList/platform-web__tab-tasks__state-board-scrolled__width-wide.light.png` |
| platform=web, tab=tasks, state=board-scrolled, width=narrow | dark | `DeskTaskList/platform-web__tab-tasks__state-board-scrolled__width-narrow.dark.png` |
| platform=web, tab=tasks, state=board-scrolled, width=narrow | light | `DeskTaskList/platform-web__tab-tasks__state-board-scrolled__width-narrow.light.png` |
| platform=web, tab=tasks, state=bulk-labels, width=wide | dark | `DeskTaskList/platform-web__tab-tasks__state-bulk-labels__width-wide.dark.png` |
| platform=web, tab=tasks, state=bulk-labels, width=wide | light | `DeskTaskList/platform-web__tab-tasks__state-bulk-labels__width-wide.light.png` |
| platform=web, tab=tasks, state=bulk-labels, width=narrow | dark | `DeskTaskList/platform-web__tab-tasks__state-bulk-labels__width-narrow.dark.png` |
| platform=web, tab=tasks, state=bulk-labels, width=narrow | light | `DeskTaskList/platform-web__tab-tasks__state-bulk-labels__width-narrow.light.png` |
| platform=web, tab=tasks, state=labels-changed-many, width=wide | dark | `DeskTaskList/platform-web__tab-tasks__state-labels-changed-many__width-wide.dark.png` |
| platform=web, tab=tasks, state=labels-changed-many, width=wide | light | `DeskTaskList/platform-web__tab-tasks__state-labels-changed-many__width-wide.light.png` |
| platform=web, tab=tasks, state=labels-changed-many, width=narrow | dark | `DeskTaskList/platform-web__tab-tasks__state-labels-changed-many__width-narrow.dark.png` |
| platform=web, tab=tasks, state=labels-changed-many, width=narrow | light | `DeskTaskList/platform-web__tab-tasks__state-labels-changed-many__width-narrow.light.png` |
| platform=desktop, tab=tasks, state=bulk-labels, width=wide | dark | `DeskTaskList/platform-desktop__tab-tasks__state-bulk-labels__width-wide.dark.png` |
| platform=desktop, tab=tasks, state=bulk-labels, width=wide | light | `DeskTaskList/platform-desktop__tab-tasks__state-bulk-labels__width-wide.light.png` |
| platform=desktop, tab=tasks, state=bulk-labels, width=narrow | dark | `DeskTaskList/platform-desktop__tab-tasks__state-bulk-labels__width-narrow.dark.png` |
| platform=desktop, tab=tasks, state=bulk-labels, width=narrow | light | `DeskTaskList/platform-desktop__tab-tasks__state-bulk-labels__width-narrow.light.png` |
| platform=desktop, tab=tasks, state=labels-changed-many, width=wide | dark | `DeskTaskList/platform-desktop__tab-tasks__state-labels-changed-many__width-wide.dark.png` |
| platform=desktop, tab=tasks, state=labels-changed-many, width=wide | light | `DeskTaskList/platform-desktop__tab-tasks__state-labels-changed-many__width-wide.light.png` |
| platform=desktop, tab=tasks, state=labels-changed-many, width=narrow | dark | `DeskTaskList/platform-desktop__tab-tasks__state-labels-changed-many__width-narrow.dark.png` |
| platform=desktop, tab=tasks, state=labels-changed-many, width=narrow | light | `DeskTaskList/platform-desktop__tab-tasks__state-labels-changed-many__width-narrow.light.png` |
| platform=desktop, tab=tasks, state=drag-manual, width=wide | dark | `DeskTaskList/platform-desktop__tab-tasks__state-drag-manual__width-wide.dark.png` |
| platform=desktop, tab=tasks, state=drag-manual, width=wide | light | `DeskTaskList/platform-desktop__tab-tasks__state-drag-manual__width-wide.light.png` |
| platform=desktop, tab=tasks, state=drag-sorted, width=wide | dark | `DeskTaskList/platform-desktop__tab-tasks__state-drag-sorted__width-wide.dark.png` |
| platform=desktop, tab=tasks, state=drag-sorted, width=wide | light | `DeskTaskList/platform-desktop__tab-tasks__state-drag-sorted__width-wide.light.png` |
| platform=desktop, tab=tasks, state=drag-denied, width=wide | dark | `DeskTaskList/platform-desktop__tab-tasks__state-drag-denied__width-wide.dark.png` |
| platform=desktop, tab=tasks, state=drag-denied, width=wide | light | `DeskTaskList/platform-desktop__tab-tasks__state-drag-denied__width-wide.light.png` |
| platform=desktop, tab=tasks, state=swimlanes, width=wide | dark | `DeskTaskList/platform-desktop__tab-tasks__state-swimlanes__width-wide.dark.png` |
| platform=desktop, tab=tasks, state=swimlanes, width=wide | light | `DeskTaskList/platform-desktop__tab-tasks__state-swimlanes__width-wide.light.png` |
| platform=desktop, tab=tasks, state=list-drag, width=wide | dark | `DeskTaskList/platform-desktop__tab-tasks__state-list-drag__width-wide.dark.png` |
| platform=desktop, tab=tasks, state=list-drag, width=wide | light | `DeskTaskList/platform-desktop__tab-tasks__state-list-drag__width-wide.light.png` |
| platform=desktop, tab=tasks, state=keyboard-lift, width=wide | dark | `DeskTaskList/platform-desktop__tab-tasks__state-keyboard-lift__width-wide.dark.png` |
| platform=desktop, tab=tasks, state=keyboard-lift, width=wide | light | `DeskTaskList/platform-desktop__tab-tasks__state-keyboard-lift__width-wide.light.png` |
| platform=desktop, tab=tasks, state=keyboard-moved, width=wide | dark | `DeskTaskList/platform-desktop__tab-tasks__state-keyboard-moved__width-wide.dark.png` |
| platform=desktop, tab=tasks, state=keyboard-moved, width=wide | light | `DeskTaskList/platform-desktop__tab-tasks__state-keyboard-moved__width-wide.light.png` |
| platform=desktop, tab=tasks, state=drag-multi, width=wide | dark | `DeskTaskList/platform-desktop__tab-tasks__state-drag-multi__width-wide.dark.png` |
| platform=desktop, tab=tasks, state=drag-multi, width=wide | light | `DeskTaskList/platform-desktop__tab-tasks__state-drag-multi__width-wide.light.png` |
| platform=desktop, tab=tasks, state=display-board, width=wide | dark | `DeskTaskList/platform-desktop__tab-tasks__state-display-board__width-wide.dark.png` |
| platform=desktop, tab=tasks, state=display-board, width=wide | light | `DeskTaskList/platform-desktop__tab-tasks__state-display-board__width-wide.light.png` |
| platform=desktop, tab=tasks, state=move-menu, width=wide | dark | `DeskTaskList/platform-desktop__tab-tasks__state-move-menu__width-wide.dark.png` |
| platform=desktop, tab=tasks, state=move-menu, width=wide | light | `DeskTaskList/platform-desktop__tab-tasks__state-move-menu__width-wide.light.png` |
| platform=web, tab=tasks, state=drag-manual, width=wide | dark | `DeskTaskList/platform-web__tab-tasks__state-drag-manual__width-wide.dark.png` |
| platform=web, tab=tasks, state=drag-manual, width=wide | light | `DeskTaskList/platform-web__tab-tasks__state-drag-manual__width-wide.light.png` |
| platform=web, tab=tasks, state=drag-sorted, width=wide | dark | `DeskTaskList/platform-web__tab-tasks__state-drag-sorted__width-wide.dark.png` |
| platform=web, tab=tasks, state=drag-sorted, width=wide | light | `DeskTaskList/platform-web__tab-tasks__state-drag-sorted__width-wide.light.png` |
| platform=web, tab=tasks, state=drag-denied, width=wide | dark | `DeskTaskList/platform-web__tab-tasks__state-drag-denied__width-wide.dark.png` |
| platform=web, tab=tasks, state=drag-denied, width=wide | light | `DeskTaskList/platform-web__tab-tasks__state-drag-denied__width-wide.light.png` |
| platform=web, tab=tasks, state=swimlanes, width=wide | dark | `DeskTaskList/platform-web__tab-tasks__state-swimlanes__width-wide.dark.png` |
| platform=web, tab=tasks, state=swimlanes, width=wide | light | `DeskTaskList/platform-web__tab-tasks__state-swimlanes__width-wide.light.png` |
| platform=web, tab=tasks, state=list-drag, width=wide | dark | `DeskTaskList/platform-web__tab-tasks__state-list-drag__width-wide.dark.png` |
| platform=web, tab=tasks, state=list-drag, width=wide | light | `DeskTaskList/platform-web__tab-tasks__state-list-drag__width-wide.light.png` |
| platform=web, tab=tasks, state=keyboard-lift, width=wide | dark | `DeskTaskList/platform-web__tab-tasks__state-keyboard-lift__width-wide.dark.png` |
| platform=web, tab=tasks, state=keyboard-lift, width=wide | light | `DeskTaskList/platform-web__tab-tasks__state-keyboard-lift__width-wide.light.png` |
| platform=web, tab=tasks, state=keyboard-moved, width=wide | dark | `DeskTaskList/platform-web__tab-tasks__state-keyboard-moved__width-wide.dark.png` |
| platform=web, tab=tasks, state=keyboard-moved, width=wide | light | `DeskTaskList/platform-web__tab-tasks__state-keyboard-moved__width-wide.light.png` |
| platform=web, tab=tasks, state=drag-multi, width=wide | dark | `DeskTaskList/platform-web__tab-tasks__state-drag-multi__width-wide.dark.png` |
| platform=web, tab=tasks, state=drag-multi, width=wide | light | `DeskTaskList/platform-web__tab-tasks__state-drag-multi__width-wide.light.png` |
| platform=web, tab=tasks, state=display-board, width=wide | dark | `DeskTaskList/platform-web__tab-tasks__state-display-board__width-wide.dark.png` |
| platform=web, tab=tasks, state=display-board, width=wide | light | `DeskTaskList/platform-web__tab-tasks__state-display-board__width-wide.light.png` |
| platform=web, tab=tasks, state=move-menu, width=wide | dark | `DeskTaskList/platform-web__tab-tasks__state-move-menu__width-wide.dark.png` |
| platform=web, tab=tasks, state=move-menu, width=wide | light | `DeskTaskList/platform-web__tab-tasks__state-move-menu__width-wide.light.png` |

## Shared components

- **DeskShell** (theme={{theme}}, platform={{platform}}, bots=populated, workspaces={{shellWorkspaces}}, workspaces-active=true)
- **DeskWorkspaceBar** (theme={{theme}}, platform={{platform}}, tab={{tab}}, menu={{barMenu}}, workspace={{barWorkspace}}, primary={{showPrimary}}, offline={{barOffline}}, guest={{barGuest}})
- **StatusPicker** (theme={{theme}}, state=filter, placed=true)
- **LabelPicker** (theme={{theme}}, state=open, labels=Bug,Safari, toggled=Checkout, suggested=Checkout,Accessibility, placed=true)
- **LabelPicker** (theme={{theme}}, state=selection, placed=true)

## Token

`--accent`, `--accent-dim`, `--danger`, `--elevation-lift`, `--elevation-modal`, `--elevation-overlay`, `--elevation-rest`, `--fg`, `--fg-bot-`, `--fg-disabled`, `--fg-muted`, `--fg-on-accent`, `--fg-on-popover`, `--fg-on-primary`, `--fg-on-tile-1`, `--fg-on-tile-3`, `--fg-subtle`, `--fill-faint`, `--fill-hover`, `--fill-primary`, `--fill-regular`, `--fill-scrollbar-hover`, `--fill-segment-on`, `--fill-selected`, `--fill-strong`, `--fill-switch-off`, `--fill-switch-on`, `--fill-switch-thumb`, `--font-sans`, `--label-blue`, `--label-gray`, `--label-green`, `--label-orange`, `--label-red`, `--label-teal`, `--label-violet`, `--label-yellow`, `--line`, `--line-control`, `--line-focus`, `--line-hair`, `--line-overlay`, `--line-overlay-divider`, `--radius-capsule`, `--radius-card`, `--radius-inner`, `--radius-row`, `--status-attention`, `--surface-card`, `--surface-float`, `--surface-ground`, `--surface-pane`, `--surface-popover`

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
    - div role=“toolbar” aria-label=“Tasks”
      - if `{{showViewSwitch}}`
        - div role=“radiogroup” aria-label=“View”
          - button role=“radio” aria-checked=“{{mineChecked}}” type=“button” “My tasks”
          - button role=“radio” aria-checked=“{{allChecked}}” type=“button” “All tasks”
      - if `{{showViewSwitch}}`
      - each `{{filters}}` as `f`
        - if `{{f.isIdle}}`
          - button aria-expanded=“false” type=“button”
            - “{{f.label}}”
            - svg
        - if `{{f.isOn}}`
          - div role=“group” aria-label=“{{f.aria}}”
            - button aria-label=“{{f.aria}}” aria-expanded=“{{f.expanded}}” type=“button”
              - “{{f.label}}”
              - each `{{f.parts}}` as `q`
                - if `{{q.hasOperator}}` “{{q.operator}}”
                - each `{{q.values}}` as `v`
                  - if `{{v.hasDot}}`
                  - if `{{v.hasGlyph}}`
                    - svg
                  - “{{v.name}}”
                  - “{{v.comma}}”
            - button aria-label=“Clear the {{f.label}} filter” type=“button”
              - svg
          - if `{{f.statusOpen}}`
            - component **StatusPicker**
          - if `{{f.labelsOpen}}`
            - div role=“dialog” aria-label=“Filter by label”
              - div role=“combobox” aria-label=“Filter by label” aria-expanded=“true”
                - “{{filterQuery}}”
                - if `{{noFilterQuery}}` “Filter by label”
              - if `{{hasFilterQuery}}`
                - button aria-label=“Clear search” type=“button”
                  - svg
              - div role=“radiogroup” aria-label=“Match”
                - each `{{operators}}` as `o`
                  - button role=“radio” aria-label=“{{o.aria}}” aria-checked=“{{o.checked}}” type=“button”
                    - “{{o.label}}”
                    - if `{{o.hasCount}}` “{{o.count}}”
              - div role=“listbox” aria-label=“Labels”
                - each `{{filterRows}}` as `r`
                  - if `{{r.isTitle}}` “{{r.name}}”
                  - if `{{r.isRow}}`
                    - div role=“option” aria-label=“{{r.aria}}” aria-checked=“{{r.checked}}”
                      - if `{{r.isOn}}`
                        - svg
                      - if `{{r.hasDot}}`
                      - “{{r.pre}}”
                      - “{{r.hit}}”
                      - “{{r.post}}”
                      - if `{{r.hasMatch}}`
                        - “{{r.matchPre}}”
                        - “{{r.matchHit}}”
                        - “{{r.matchPost}}”
                      - if `{{r.hasHolder}}` “{{r.holder}}”
                      - “{{r.count}}”
              - if `{{filterScrolled}}`
      - button aria-expanded=“false” type=“button”
        - svg
        - “Filter”
      - “{{openCount}}”
      - div role=“radiogroup” aria-label=“Layout”
        - button role=“radio” aria-label=“List” aria-checked=“{{listChecked}}” type=“button” title=“List”
          - svg
        - button role=“radio” aria-label=“Kanban” aria-checked=“{{boardChecked}}” type=“button” title=“Kanban”
          - svg
      - button aria-expanded=“{{displayExpanded}}” type=“button”
        - svg
        - “Display”
  - if `{{isList}}`
    - section aria-label=“Task groups”
      - if `{{onlyClosed}}`
        - p “No open Task has Triage. These are completed or canceled.”
      - each `{{groups}}` as `g`
        - section aria-label=“{{g.label}}”
          - h2
            - if `{{bulk}}`
              - span role=“checkbox” aria-label=“Select all in {{g.label}}” aria-checked=“{{g.checked}}”
                - if `{{g.isChecked}}`
                  - svg
            - if `{{g.hasDot}}`
            - if `{{g.hasStatus}}`
              - svg
            - if `{{g.hasProject}}`
              - svg
            - “{{g.label}}”
            - “{{g.count}}”
            - “{{g.note}}”
          - ul
            - each `{{g.rows}}` as `r`
              - li
                - if `{{r.isGap}}`
                - a aria-label=“{{r.aria}}”
                - if `{{r.canExpand}}`
                  - button aria-label=“{{r.toggleLabel}}” aria-expanded=“{{r.expanded}}” type=“button”
                    - svg
                - if `{{r.hasCheck}}`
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
                - each `{{r.labels}}` as `l` “{{l.name}}”
                - if `{{r.hasMore}}`
                  - button aria-label=“{{r.moreLabel}}” type=“button” “{{r.more}}”
                  - if `{{r.moreOpen}}`
                    - span role=“tooltip”
                      - each `{{r.rest}}` as `l` “{{l.name}}”
                - if `{{r.pickerOpen}}`
                  - component **LabelPicker**
                - if `{{r.hasProject}}`
                  - svg
                  - “{{r.project}}”
                - span role=“img” aria-label=“{{r.ownerLabel}}” title=“{{r.ownerLabel}}” “{{r.ownerLetter}}”
                - if `{{r.hasBot}}`
                  - svg role=“img” aria-label=“{{r.botLabel}}”
                - “{{r.time}}”
      - if `{{closedHidden}}`
        - “16 completed and canceled Tasks are not shown”
        - button type=“button” “Show completed”
      - each `{{folded}}` as `z`
        - button aria-expanded=“false” type=“button”
          - svg
          - “{{z.label}}”
          - “{{z.count}}”
          - svg
  - if `{{isBoard}}`
    - section aria-label=“Kanban”
      - each `{{lanes}}` as `ln`
        - if `{{ln.hasHead}}`
          - h2
            - svg
            - span role=“img” aria-label=“{{ln.p.label}}”
              - svg
            - “{{ln.label}}”
            - “{{ln.count}}”
        - each `{{ln.cells}}` as `c`
          - section aria-label=“{{c.aria}}”
            - if `{{c.hasHead}}`
              - h2
                - if `{{c.hasAvatar}}` “{{c.avatarLetter}}”
                - if `{{c.hasIcon}}`
                  - svg
                - if `{{c.hasStatus}}`
                  - svg
                - if `{{c.hasDot}}`
                - “{{c.label}}”
                - “{{c.count}}”
                - if `{{c.isDenied}}`
                  - svg
                - button aria-label=“New Task in {{c.label}}” type=“button”
                  - svg
            - if `{{c.hasNote}}`
              - p
                - “Sorted by {{c.note}}”
                - button type=“button” “Switch to Manual”
            - if `{{c.isDenied}}`
              - p role=“note” “{{c.denied}}”
            - if `{{c.hasSlot}}`
              - “{{c.slot}}”
              - if `{{c.hasSlotSub}}` “{{c.slotSub}}”
            - ul
              - each `{{c.cards}}` as `r`
                - li
                  - if `{{r.isGap}}`
                  - if `{{r.isCard}}`
                    - a aria-label=“{{r.aria}}”
                    - span role=“img” aria-label=“{{r.p.label}}” title=“{{r.p.label}}”
                      - svg
                    - span aria-label=“{{r.numLabel}}” “{{r.num}}”
                    - if `{{r.hasBot}}`
                      - svg role=“img” aria-label=“{{r.botLabel}}”
                    - span role=“img” aria-label=“{{r.ownerLabel}}” title=“{{r.ownerLabel}}” “{{r.ownerLetter}}”
                    - if `{{r.hasParent}}` “{{r.parentTitle}}”
                    - “{{r.title}}”
                    - if `{{r.hasCardLabels}}`
                      - each `{{r.cardLabels}}` as `l` “{{l.name}}”
                      - if `{{r.cardHasMore}}`
                        - button aria-label=“{{r.cardMoreLabel}}” type=“button” “{{r.cardMore}}”
                        - if `{{r.moreOpen}}`
                          - span role=“tooltip”
                            - each `{{r.cardRest}}` as `l` “{{l.name}}”
                    - if `{{r.hasCardMeta}}`
                      - if `{{r.isBlocked}}`
                        - span role=“img” aria-label=“{{r.blockedLabel}}”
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
                    - if `{{r.hasCount}}`
                      - span aria-label=“{{r.countLabel}}” “{{r.count}}”
                  - if `{{r.menuOpen}}`
                    - div role=“menu” aria-label=“{{r.num}}”
                      - each `{{cardMenu}}` as `m`
                        - if `{{m.isSep}}`
                          - div role=“separator”
                        - if `{{m.isItem}}`
                          - div role=“menuitem” aria-expanded=“{{m.expanded}}”
                            - “{{m.label}}”
                            - kbd “{{m.key}}”
                            - if `{{m.hasSub}}`
                              - svg
                      - div role=“menu” aria-label=“Move to”
                        - “Status”
                        - each `{{moveTargets}}` as `m`
                          - if `{{m.isSep}}`
                            - div role=“separator”
                          - if `{{m.isItem}}`
                            - div role=“menuitem”
                              - if `{{m.hasGlyph}}`
                                - svg
                              - if `{{m.hasArrow}}`
                                - svg
                              - “{{m.label}}”
                              - “{{m.hint}}”
                              - kbd “{{m.key}}”
      - if `{{hasBoardThumb}}`
      - if `{{hasCollapsed}}`
        - div role=“group” aria-label=“Collapsed columns”
          - each `{{collapsed}}` as `z`
            - button aria-label=“{{z.label}}, {{z.count}} Tasks, show column” aria-expanded=“false” type=“button”
              - svg
              - “{{z.label}}”
              - “{{z.count}}”
  - if `{{isNoMatch}}`
    - section aria-label=“No matching Tasks”
      - h2 “No Tasks match these filters”
      - p “No Task has both Bug and Copy, open or closed.”
      - button type=“button” “Clear filters”
  - if `{{displayOpen}}`
    - div role=“dialog” aria-label=“Display options”
      - each `{{displayRows}}` as `d`
        - “{{d.label}}”
        - if `{{d.isMenu}}`
          - button aria-label=“{{d.label}}: {{d.value}}” aria-expanded=“{{d.expanded}}” type=“button”
            - “{{d.value}}”
            - svg
          - if `{{d.isOpen}}`
            - div role=“menu” aria-label=“{{d.label}}”
              - each `{{d.menu}}` as `m`
                - if `{{m.isTitle}}` “{{m.label}}”
                - if `{{m.isItem}}`
                  - button role=“menuitemradio” aria-checked=“{{m.on}}” type=“button”
                    - “{{m.label}}”
                    - if `{{m.hasHint}}` “{{m.hint}}”
                    - if `{{m.isOn}}`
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
      - “8 selected”
      - each `{{bulkActions}}` as `b`
        - button aria-expanded=“{{b.expanded}}” type=“button”
          - svg
          - “{{b.label}}”
          - kbd “{{b.key}}”
        - if `{{b.isOpen}}`
          - component **LabelPicker**
      - button type=“button”
        - svg
        - “Delete”
        - kbd “⌘⌫”
      - button aria-label=“Clear selection” type=“button” title=“Clear selection (Esc)”
        - svg
  - if `{{hasKeyHint}}`
    - “Moving PAY-41”
    - each `{{keyHints}}` as `k`
      - kbd “{{k.key}}”
      - “{{k.label}}”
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
- “Tasks”
- “View”
- “My tasks”
- “All tasks”
- “Clear the {{f.label}} filter”
- “Filter by label”
- “Clear search”
- “Match”
- “Labels”
- “Filter”
- “Layout”
- “List”
- “Kanban”
- “Display”
- “Task groups”
- “No open Task has Triage. These are completed or canceled.”
- “Select all in {{g.label}}”
- “Select {{r.num}}”
- “›”
- “Due date”
- “16 completed and canceled Tasks are not shown”
- “Show completed”
- “New Task in {{c.label}}”
- “Sorted by {{c.note}}”
- “Switch to Manual”
- “Move to”
- “Status”
- “Collapsed columns”
- “{{z.label}}, {{z.count}} Tasks, show column”
- “No matching Tasks”
- “No Tasks match these filters”
- “No Task has both Bug and Copy, open or closed.”
- “Clear filters”
- “Display options”
- “{{d.label}}: {{d.value}}”
- “Display properties”
- “Selected Tasks”
- “8 selected”
- “Delete”
- “⌘⌫”
- “Clear selection”
- “Clear selection (Esc)”
- “Moving PAY-41”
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
- “Label”
- “Type”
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
- “Next up”
- “In progress”
- “In review”
- “Changes requested”
- “Staging”
- “Accepted”
- “Canceled”
- “Duplicate”
- “Urgent”
- “High”
- “Medium”
- “Low”
- “No priority”
- “Needs reproduction on a physical iPhone or iPad”
- “Tech debt”
- “Stripe v2”
- “Checkout”
- “Infra”
- “Payouts”
- “Bug”
- “Feature”
- “Improvement”
- “Refunds”
- “, archived”
- “Copy”
- “Refund”
- “Safari”
- “Triage”
- “Bugs”
- “Accessibility”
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
- “Retry webhook deliveries with backoff”
- “Mei”
- “Ada”
- “Dec 12”
- “Update pricing copy”
- “Dec 5”
- “Rotate webhook signing secrets”
- “Send payout receipts in the merchant's language”
- “Iris”
- “Show 3-D Secure errors next to the card field”
- “Apple Pay on web checkout”
- “Dec 8”
- “Safari 16 Apple Pay sheet fallback”
- “Reconcile failed payouts”
- “Remove the legacy coupon table”
- “Saved cards for returning customers”
- “Audit payout CSV export”
- “Cover the rebind with a WebKit test”
- “Refund one line of an order”
- “Keep the old invoice numbers when a PDF is generated again”
- “Add a VoiceOver label with the price”
- “Checkout button redesign”
- “Check the pay window with pop-ups blocked”
- “Reproduce in Safari 17 with a WebKit trace”
- “Reproduce the reports on Safari 16 and 17”
- “Refund a whole order”
- “Read the saved card aloud in the card menu”
- “Move webhooks to the new queue”
- “Download the payout report by month”
- “Pay button text wraps in German”
- “Receipts arrive twice after a webhook retry”
- “Remove the old deploy script”
- “Archive the 2024 invoices”
- “Support Safari 15”
- “Try the headless browser renderer”
- “Keep both renderers behind a switch”
- “Refund fails when two cards paid”
- “Show the card brand while typing”
- “Collapse”
- “Expand”
- “No labels”
- “No”
- “Archived”
- “No Project”
- “M3.5 8.5 6.5 11.5 12.5 4.5”
- “M4 8h8”
- “Swap Bug for Improvement”
- “Add Bug”
- “Remove Copy”
- “Status → In review”
- “Priority”
- “Status → In progress”
- “Placed by Priority”
- “No owner”
- “Owner → Leen · 3 Tasks”
- “Apple Pay”
- “No project”
- “Project is Completed”
- “Project → Instant payouts”
- “Priority → Urgent”
- “Status → Next up”
- “Status”
- “S”
- “P”
- “Owner”
- “Labels”
- “Move to…”
- “Copy link”
- “Delete”
- “Meta+Backspace”
- “Current”
- “Move to top”
- “Alt+Shift+ArrowUp”
- “M4 3h8M8 13V6M5 9l3-3 3 3”
- “Move to bottom”
- “Alt+Shift+ArrowDown”
- “M4 13h8M8 3v7M5 7l3 3 3-3”
- “Started”
- “any Started status”
- “Bot”
- “Project”
- “Any”
- “, in”
- “open Tasks”
- “The cart, the payment form, and the pay button.”
- “… including the Apple Pay sheet.”
- “Other labels”
- “Manual”
- “Drag to arrange. Shared with everyone”
- “Due date”
- “Last updated”
- “Created”
- “Nested”
- “Indented under their parent”
- “Flat”
- “One row each, with the parent's title”
- “Hidden”
- “Only top-level Tasks”
- “No grouping”
- “One label group”
- “Columns”
- “Swimlanes”
- “None”
- “Ordering”
- “Show empty columns”
- “Grouping”
- “Show completed”
- “Sub-tasks”
- “Completed Tasks”
- “All”
- “Sub-task progress”
- “Links”
- “Updated”
- “M8 4.6a3.4 3.4 0 0 1 0 6.8z”
- “M8 2a6 6 0 1 0 0 12 6 6 0 0 0 0-12z”
- “M0 0”
- “M2 9.500h3v4H2zM6.500 6.500h3v7h-3zM11 3h3v10.500h-3z”
- “M2.5 3.5v4l6 6 5-5-6-6h-4z”
- “M5.500 4.500a1 1 0 1 1 0 2 1 1 0 0 1 0-2z”
- “M8 3a2.600 2.600 0 1 1 0 5.200A2.600 2.600 0 0 1 8 3zM3.200 13.500a4.800 4.800 0 0 1 9.600 0”
- “PAY-38 moved to Accepted”
- “Moved PAY-41 to In progress”
- “PAY-40 and 10 sub-tasks deleted”
- “PAY-41 labels changed”
- “Labels changed on 8 Tasks”
- “Triage was not added to PAY-41”
- “Mei deleted it. Your other changes were saved.”
- “Could not undo”
- “Mei changed labels on PAY-41 after you did. Nothing was changed.”
- “Canceled, not counted”
- “Column”
- “Position”
- “Drop”
- “Esc”
- “Cancel”
- “Tasks”
- “Documents”
- “Designs”
- “No Documents yet”
- “No Designs yet”
- “Documents are shared notes your Bots can read.”
- “Designs are generated by Bots and refined by members.”
