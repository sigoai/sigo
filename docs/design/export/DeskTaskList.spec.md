<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · Task list (DeskTaskList)

- Source: [DeskTaskList.dc.html](../DeskTaskList.dc.html)
- Source hash: `sha256:fb768d79d36c0236`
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
| `state` | enum | all / mine / updates / updates-empty / empty / first-load / loading / loadError / update-required / update-downloading / update-ready / server-behind / offline / offline-pending / unavailable / noWorkspaces / guest / pending-number / undo-toast / members / switcher / switcherDeleted / row / filter-menu / status-filter / assignee-filter / filter-any / filter-closed / filter-empty / filter-sub-tasks / project-filter / project-group / label-group / nested / long-numbers / progress-tip / parent-deleted / scrolled-end / label-picker / assignee-picker / labels-more / label-not-added / labels-undo-refused / bulk / bulk-labels / bulk-assign / bulk-confirm / display / sub-tasks-display / list-drag / board / board-scrolled / display-board / swimlanes / label-board / label-board-drag / drag-manual / drag-sorted / drag-multi / drag-denied / keyboard-lift / keyboard-moved / move-menu / view / view-changed / view-menu / view-more / view-new / view-label-gone / view-gone / find / find-results / find-descriptions / find-only-descriptions / find-number / find-elsewhere / find-none / find-board / find-board-results / find-board-descriptions / find-board-only-descriptions / find-board-number / find-board-elsewhere / find-board-none | "all" |
| `width` | enum | wide / narrow / small | "wide" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| state=project-filter, platform=desktop, width=wide / narrow | desktop | partial | 2 |
| state=project-group, platform=desktop | desktop | partial | 1 |
| state=project-filter, platform=web, width=wide / narrow | web | partial | 2 |
| state=project-group, platform=web | web | partial | 1 |
| state=mine / all / empty, platform=desktop | desktop | partial | 3 |
| state=mine / all / empty, platform=web | web | partial | 3 |
| state=board, platform=desktop, width=wide / narrow | desktop | partial | 2 |
| state=members / switcher / switcherDeleted / display, platform=desktop | desktop | not-started | 0 |
| state=bulk, platform=desktop | desktop | partial | 1 |
| state=board, platform=web, width=wide / narrow | web | partial | 2 |
| state=members / switcher / switcherDeleted / display, platform=web | web | not-started | 0 |
| state=bulk, platform=web | web | partial | 1 |
| state=mine / all / empty / members / switcher / switcherDeleted / board / display / bulk, platform=desktop | desktop | not-started | 0 |
| state=mine / all / empty / members / switcher / switcherDeleted / board / display / bulk, platform=web | web | not-started | 0 |
| state=noWorkspaces / loading / unavailable / offline / loadError, platform=desktop | desktop | implemented | 0 |
| state=noWorkspaces / loading / unavailable / offline / loadError, platform=web | web | implemented | 0 |
| state=pending-number / offline-pending / undo-toast / guest / first-load, platform=desktop | desktop | partial | 2 |
| state=pending-number / offline-pending / undo-toast / guest / first-load, platform=web | web | partial | 2 |
| state=nested / long-numbers / progress-tip, width=wide / narrow, platform=desktop | desktop | partial | 2 |
| state=parent-deleted, width=wide / narrow, platform=desktop | desktop | partial | 1 |
| state=nested / long-numbers / progress-tip, width=wide / narrow, platform=web | web | partial | 2 |
| state=parent-deleted, width=wide / narrow, platform=web | web | partial | 1 |
| state=filter-any, width=wide / narrow, platform=desktop | desktop | partial | 1 |
| state=label-group / label-board / label-board-drag, width=wide / narrow, platform=desktop | desktop | partial | 1 |
| state=label-picker / labels-more / label-not-added / labels-undo-refused / filter-closed / filter-empty, width=wide / narrow, platform=desktop | desktop | not-started | 0 |
| state=status-filter / scrolled-end / board-scrolled, width=wide / narrow, platform=desktop | desktop | partial | 2 |
| state=filter-any, width=wide / narrow, platform=web | web | partial | 1 |
| state=label-not-added, width=wide / narrow, platform=web | web | partial | 2 |
| state=label-group / label-board / label-board-drag, width=wide / narrow, platform=web | web | partial | 1 |
| state=label-picker / labels-more / labels-undo-refused / filter-closed / filter-empty, width=wide / narrow, platform=web | web | not-started | 0 |
| state=status-filter / scrolled-end / board-scrolled, width=wide / narrow, platform=web | web | partial | 2 |
| state=label-picker, platform=web, width=wide | web | partial | 2 |
| state=bulk-labels, width=wide / narrow, platform=web | web | partial | 1 |
| state=label-picker, platform=desktop, width=wide | desktop | partial | 2 |
| state=bulk-labels, width=wide / narrow, platform=desktop | desktop | partial | 1 |
| state=drag-manual / drag-sorted, width=wide, platform=desktop | desktop | partial | 1 |
| state=drag-denied, width=wide, platform=desktop | desktop | partial | 1 |
| state=list-drag, width=wide, platform=desktop | desktop | partial | 1 |
| state=keyboard-lift / keyboard-moved, width=wide, platform=desktop | desktop | partial | 1 |
| state=drag-multi, width=wide, platform=desktop | desktop | partial | 1 |
| state=display-board, width=wide, platform=desktop | desktop | partial | 2 |
| state=move-menu, width=wide, platform=desktop | desktop | partial | 2 |
| state=drag-manual / drag-sorted, width=wide, platform=web | web | partial | 1 |
| state=drag-denied, width=wide, platform=web | web | partial | 1 |
| state=list-drag, width=wide, platform=web | web | partial | 1 |
| state=keyboard-lift / keyboard-moved, width=wide, platform=web | web | partial | 1 |
| state=drag-multi, width=wide, platform=web | web | partial | 1 |
| state=display-board, width=wide, platform=web | web | partial | 2 |
| state=move-menu, width=wide, platform=web | web | partial | 2 |
| state=row / filter-menu, platform=desktop, width=wide | desktop | not-started | 0 |
| state=row / filter-menu, platform=web, width=wide | web | not-started | 0 |
| state=sub-tasks-display / swimlanes, platform=desktop, width=wide | desktop | not-started | 0 |
| state=sub-tasks-display / swimlanes, platform=web, width=wide | web | not-started | 0 |
| state=all / board, platform=desktop, width=small | desktop | not-started | 0 |
| state=all / board, platform=web, width=small | web | not-started | 0 |
| state=updates / updates-empty, platform=desktop, width=wide | desktop | partial | 4 |
| state=updates / updates-empty, platform=web, width=wide | web | partial | 4 |
| state=view / view-changed, platform=desktop, width=wide / narrow | desktop | partial | 1 |
| state=view-menu / view-new / view-gone / view-label-gone, platform=desktop, width=wide | desktop | partial | 1 |
| state=view-more, platform=desktop, width=narrow | desktop | partial | 1 |
| state=view / view-changed, platform=web, width=wide / narrow | web | partial | 1 |
| state=view-menu / view-new / view-gone / view-label-gone, platform=web, width=wide | web | partial | 1 |
| state=view-more, platform=web, width=narrow | web | partial | 1 |
| state=assignee-filter / assignee-picker / bulk-assign, platform=desktop | desktop | partial | 2 |
| state=bulk-confirm, platform=desktop | desktop | partial | 2 |
| state=assignee-filter / assignee-picker / bulk-assign, platform=web | web | partial | 2 |
| state=bulk-confirm, platform=web | web | partial | 2 |
| state=update-required / update-downloading / update-ready / server-behind, platform=desktop | desktop | implemented | 0 |
| state=update-required / server-behind, platform=web | web | implemented | 0 |
| state=filter-sub-tasks, platform=desktop, width=wide / narrow | desktop | partial | 1 |
| state=filter-sub-tasks, platform=web, width=wide / narrow | web | partial | 1 |
| state=find / find-results / find-descriptions / find-only-descriptions / find-number / find-elsewhere / find-none / find-board / find-board-results / find-board-descriptions / find-board-only-descriptions / find-board-number / find-board-elsewhere / find-board-none, platform=desktop, width=wide / narrow / small | desktop | not-started | 0 |
| state=find / find-results / find-descriptions / find-only-descriptions / find-number / find-elsewhere / find-none / find-board / find-board-results / find-board-descriptions / find-board-only-descriptions / find-board-number / find-board-elsewhere / find-board-none, platform=web, width=wide / narrow / small | web | not-started | 0 |

State screenshots (run `pnpm design:render DeskTaskList` into `docs/design/export/DeskTaskList/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| platform=desktop, state=project-filter, width=wide | dark | `DeskTaskList/platform-desktop__state-project-filter__width-wide.dark.png` |
| platform=desktop, state=project-filter, width=wide | light | `DeskTaskList/platform-desktop__state-project-filter__width-wide.light.png` |
| platform=desktop, state=project-filter, width=narrow | dark | `DeskTaskList/platform-desktop__state-project-filter__width-narrow.dark.png` |
| platform=desktop, state=project-filter, width=narrow | light | `DeskTaskList/platform-desktop__state-project-filter__width-narrow.light.png` |
| platform=desktop, state=project-group | dark | `DeskTaskList/platform-desktop__state-project-group.dark.png` |
| platform=desktop, state=project-group | light | `DeskTaskList/platform-desktop__state-project-group.light.png` |
| platform=web, state=project-filter, width=wide | dark | `DeskTaskList/platform-web__state-project-filter__width-wide.dark.png` |
| platform=web, state=project-filter, width=wide | light | `DeskTaskList/platform-web__state-project-filter__width-wide.light.png` |
| platform=web, state=project-filter, width=narrow | dark | `DeskTaskList/platform-web__state-project-filter__width-narrow.dark.png` |
| platform=web, state=project-filter, width=narrow | light | `DeskTaskList/platform-web__state-project-filter__width-narrow.light.png` |
| platform=web, state=project-group | dark | `DeskTaskList/platform-web__state-project-group.dark.png` |
| platform=web, state=project-group | light | `DeskTaskList/platform-web__state-project-group.light.png` |
| platform=desktop, state=mine | dark | `DeskTaskList/platform-desktop__state-mine.dark.png` |
| platform=desktop, state=mine | light | `DeskTaskList/platform-desktop__state-mine.light.png` |
| platform=desktop, state=all | dark | `DeskTaskList/platform-desktop__state-all.dark.png` |
| platform=desktop, state=all | light | `DeskTaskList/platform-desktop__state-all.light.png` |
| platform=desktop, state=empty | dark | `DeskTaskList/platform-desktop__state-empty.dark.png` |
| platform=desktop, state=empty | light | `DeskTaskList/platform-desktop__state-empty.light.png` |
| platform=web, state=mine | dark | `DeskTaskList/platform-web__state-mine.dark.png` |
| platform=web, state=mine | light | `DeskTaskList/platform-web__state-mine.light.png` |
| platform=web, state=all | dark | `DeskTaskList/platform-web__state-all.dark.png` |
| platform=web, state=all | light | `DeskTaskList/platform-web__state-all.light.png` |
| platform=web, state=empty | dark | `DeskTaskList/platform-web__state-empty.dark.png` |
| platform=web, state=empty | light | `DeskTaskList/platform-web__state-empty.light.png` |
| platform=desktop, state=board, width=wide | dark | `DeskTaskList/platform-desktop__state-board__width-wide.dark.png` |
| platform=desktop, state=board, width=wide | light | `DeskTaskList/platform-desktop__state-board__width-wide.light.png` |
| platform=desktop, state=board, width=narrow | dark | `DeskTaskList/platform-desktop__state-board__width-narrow.dark.png` |
| platform=desktop, state=board, width=narrow | light | `DeskTaskList/platform-desktop__state-board__width-narrow.light.png` |
| platform=desktop, state=members | dark | `DeskTaskList/platform-desktop__state-members.dark.png` |
| platform=desktop, state=members | light | `DeskTaskList/platform-desktop__state-members.light.png` |
| platform=desktop, state=switcher | dark | `DeskTaskList/platform-desktop__state-switcher.dark.png` |
| platform=desktop, state=switcher | light | `DeskTaskList/platform-desktop__state-switcher.light.png` |
| platform=desktop, state=switcherDeleted | dark | `DeskTaskList/platform-desktop__state-switcherDeleted.dark.png` |
| platform=desktop, state=switcherDeleted | light | `DeskTaskList/platform-desktop__state-switcherDeleted.light.png` |
| platform=desktop, state=display | dark | `DeskTaskList/platform-desktop__state-display.dark.png` |
| platform=desktop, state=display | light | `DeskTaskList/platform-desktop__state-display.light.png` |
| platform=desktop, state=bulk | dark | `DeskTaskList/platform-desktop__state-bulk.dark.png` |
| platform=desktop, state=bulk | light | `DeskTaskList/platform-desktop__state-bulk.light.png` |
| platform=web, state=board, width=wide | dark | `DeskTaskList/platform-web__state-board__width-wide.dark.png` |
| platform=web, state=board, width=wide | light | `DeskTaskList/platform-web__state-board__width-wide.light.png` |
| platform=web, state=board, width=narrow | dark | `DeskTaskList/platform-web__state-board__width-narrow.dark.png` |
| platform=web, state=board, width=narrow | light | `DeskTaskList/platform-web__state-board__width-narrow.light.png` |
| platform=web, state=members | dark | `DeskTaskList/platform-web__state-members.dark.png` |
| platform=web, state=members | light | `DeskTaskList/platform-web__state-members.light.png` |
| platform=web, state=switcher | dark | `DeskTaskList/platform-web__state-switcher.dark.png` |
| platform=web, state=switcher | light | `DeskTaskList/platform-web__state-switcher.light.png` |
| platform=web, state=switcherDeleted | dark | `DeskTaskList/platform-web__state-switcherDeleted.dark.png` |
| platform=web, state=switcherDeleted | light | `DeskTaskList/platform-web__state-switcherDeleted.light.png` |
| platform=web, state=display | dark | `DeskTaskList/platform-web__state-display.dark.png` |
| platform=web, state=display | light | `DeskTaskList/platform-web__state-display.light.png` |
| platform=web, state=bulk | dark | `DeskTaskList/platform-web__state-bulk.dark.png` |
| platform=web, state=bulk | light | `DeskTaskList/platform-web__state-bulk.light.png` |
| platform=desktop, state=board | dark | `DeskTaskList/platform-desktop__state-board.dark.png` |
| platform=desktop, state=board | light | `DeskTaskList/platform-desktop__state-board.light.png` |
| platform=web, state=board | dark | `DeskTaskList/platform-web__state-board.dark.png` |
| platform=web, state=board | light | `DeskTaskList/platform-web__state-board.light.png` |
| platform=desktop, state=noWorkspaces | dark | `DeskTaskList/platform-desktop__state-noWorkspaces.dark.png` |
| platform=desktop, state=noWorkspaces | light | `DeskTaskList/platform-desktop__state-noWorkspaces.light.png` |
| platform=desktop, state=loading | dark | `DeskTaskList/platform-desktop__state-loading.dark.png` |
| platform=desktop, state=loading | light | `DeskTaskList/platform-desktop__state-loading.light.png` |
| platform=desktop, state=unavailable | dark | `DeskTaskList/platform-desktop__state-unavailable.dark.png` |
| platform=desktop, state=unavailable | light | `DeskTaskList/platform-desktop__state-unavailable.light.png` |
| platform=desktop, state=offline | dark | `DeskTaskList/platform-desktop__state-offline.dark.png` |
| platform=desktop, state=offline | light | `DeskTaskList/platform-desktop__state-offline.light.png` |
| platform=desktop, state=loadError | dark | `DeskTaskList/platform-desktop__state-loadError.dark.png` |
| platform=desktop, state=loadError | light | `DeskTaskList/platform-desktop__state-loadError.light.png` |
| platform=web, state=noWorkspaces | dark | `DeskTaskList/platform-web__state-noWorkspaces.dark.png` |
| platform=web, state=noWorkspaces | light | `DeskTaskList/platform-web__state-noWorkspaces.light.png` |
| platform=web, state=loading | dark | `DeskTaskList/platform-web__state-loading.dark.png` |
| platform=web, state=loading | light | `DeskTaskList/platform-web__state-loading.light.png` |
| platform=web, state=unavailable | dark | `DeskTaskList/platform-web__state-unavailable.dark.png` |
| platform=web, state=unavailable | light | `DeskTaskList/platform-web__state-unavailable.light.png` |
| platform=web, state=offline | dark | `DeskTaskList/platform-web__state-offline.dark.png` |
| platform=web, state=offline | light | `DeskTaskList/platform-web__state-offline.light.png` |
| platform=web, state=loadError | dark | `DeskTaskList/platform-web__state-loadError.dark.png` |
| platform=web, state=loadError | light | `DeskTaskList/platform-web__state-loadError.light.png` |
| platform=desktop, state=pending-number | dark | `DeskTaskList/platform-desktop__state-pending-number.dark.png` |
| platform=desktop, state=pending-number | light | `DeskTaskList/platform-desktop__state-pending-number.light.png` |
| platform=desktop, state=offline-pending | dark | `DeskTaskList/platform-desktop__state-offline-pending.dark.png` |
| platform=desktop, state=offline-pending | light | `DeskTaskList/platform-desktop__state-offline-pending.light.png` |
| platform=desktop, state=undo-toast | dark | `DeskTaskList/platform-desktop__state-undo-toast.dark.png` |
| platform=desktop, state=undo-toast | light | `DeskTaskList/platform-desktop__state-undo-toast.light.png` |
| platform=desktop, state=guest | dark | `DeskTaskList/platform-desktop__state-guest.dark.png` |
| platform=desktop, state=guest | light | `DeskTaskList/platform-desktop__state-guest.light.png` |
| platform=desktop, state=first-load | dark | `DeskTaskList/platform-desktop__state-first-load.dark.png` |
| platform=desktop, state=first-load | light | `DeskTaskList/platform-desktop__state-first-load.light.png` |
| platform=web, state=pending-number | dark | `DeskTaskList/platform-web__state-pending-number.dark.png` |
| platform=web, state=pending-number | light | `DeskTaskList/platform-web__state-pending-number.light.png` |
| platform=web, state=offline-pending | dark | `DeskTaskList/platform-web__state-offline-pending.dark.png` |
| platform=web, state=offline-pending | light | `DeskTaskList/platform-web__state-offline-pending.light.png` |
| platform=web, state=undo-toast | dark | `DeskTaskList/platform-web__state-undo-toast.dark.png` |
| platform=web, state=undo-toast | light | `DeskTaskList/platform-web__state-undo-toast.light.png` |
| platform=web, state=guest | dark | `DeskTaskList/platform-web__state-guest.dark.png` |
| platform=web, state=guest | light | `DeskTaskList/platform-web__state-guest.light.png` |
| platform=web, state=first-load | dark | `DeskTaskList/platform-web__state-first-load.dark.png` |
| platform=web, state=first-load | light | `DeskTaskList/platform-web__state-first-load.light.png` |
| platform=desktop, state=nested, width=wide | dark | `DeskTaskList/platform-desktop__state-nested__width-wide.dark.png` |
| platform=desktop, state=nested, width=wide | light | `DeskTaskList/platform-desktop__state-nested__width-wide.light.png` |
| platform=desktop, state=nested, width=narrow | dark | `DeskTaskList/platform-desktop__state-nested__width-narrow.dark.png` |
| platform=desktop, state=nested, width=narrow | light | `DeskTaskList/platform-desktop__state-nested__width-narrow.light.png` |
| platform=desktop, state=long-numbers, width=wide | dark | `DeskTaskList/platform-desktop__state-long-numbers__width-wide.dark.png` |
| platform=desktop, state=long-numbers, width=wide | light | `DeskTaskList/platform-desktop__state-long-numbers__width-wide.light.png` |
| platform=desktop, state=long-numbers, width=narrow | dark | `DeskTaskList/platform-desktop__state-long-numbers__width-narrow.dark.png` |
| platform=desktop, state=long-numbers, width=narrow | light | `DeskTaskList/platform-desktop__state-long-numbers__width-narrow.light.png` |
| platform=desktop, state=progress-tip, width=wide | dark | `DeskTaskList/platform-desktop__state-progress-tip__width-wide.dark.png` |
| platform=desktop, state=progress-tip, width=wide | light | `DeskTaskList/platform-desktop__state-progress-tip__width-wide.light.png` |
| platform=desktop, state=progress-tip, width=narrow | dark | `DeskTaskList/platform-desktop__state-progress-tip__width-narrow.dark.png` |
| platform=desktop, state=progress-tip, width=narrow | light | `DeskTaskList/platform-desktop__state-progress-tip__width-narrow.light.png` |
| platform=desktop, state=parent-deleted, width=wide | dark | `DeskTaskList/platform-desktop__state-parent-deleted__width-wide.dark.png` |
| platform=desktop, state=parent-deleted, width=wide | light | `DeskTaskList/platform-desktop__state-parent-deleted__width-wide.light.png` |
| platform=desktop, state=parent-deleted, width=narrow | dark | `DeskTaskList/platform-desktop__state-parent-deleted__width-narrow.dark.png` |
| platform=desktop, state=parent-deleted, width=narrow | light | `DeskTaskList/platform-desktop__state-parent-deleted__width-narrow.light.png` |
| platform=web, state=nested, width=wide | dark | `DeskTaskList/platform-web__state-nested__width-wide.dark.png` |
| platform=web, state=nested, width=wide | light | `DeskTaskList/platform-web__state-nested__width-wide.light.png` |
| platform=web, state=nested, width=narrow | dark | `DeskTaskList/platform-web__state-nested__width-narrow.dark.png` |
| platform=web, state=nested, width=narrow | light | `DeskTaskList/platform-web__state-nested__width-narrow.light.png` |
| platform=web, state=long-numbers, width=wide | dark | `DeskTaskList/platform-web__state-long-numbers__width-wide.dark.png` |
| platform=web, state=long-numbers, width=wide | light | `DeskTaskList/platform-web__state-long-numbers__width-wide.light.png` |
| platform=web, state=long-numbers, width=narrow | dark | `DeskTaskList/platform-web__state-long-numbers__width-narrow.dark.png` |
| platform=web, state=long-numbers, width=narrow | light | `DeskTaskList/platform-web__state-long-numbers__width-narrow.light.png` |
| platform=web, state=progress-tip, width=wide | dark | `DeskTaskList/platform-web__state-progress-tip__width-wide.dark.png` |
| platform=web, state=progress-tip, width=wide | light | `DeskTaskList/platform-web__state-progress-tip__width-wide.light.png` |
| platform=web, state=progress-tip, width=narrow | dark | `DeskTaskList/platform-web__state-progress-tip__width-narrow.dark.png` |
| platform=web, state=progress-tip, width=narrow | light | `DeskTaskList/platform-web__state-progress-tip__width-narrow.light.png` |
| platform=web, state=parent-deleted, width=wide | dark | `DeskTaskList/platform-web__state-parent-deleted__width-wide.dark.png` |
| platform=web, state=parent-deleted, width=wide | light | `DeskTaskList/platform-web__state-parent-deleted__width-wide.light.png` |
| platform=web, state=parent-deleted, width=narrow | dark | `DeskTaskList/platform-web__state-parent-deleted__width-narrow.dark.png` |
| platform=web, state=parent-deleted, width=narrow | light | `DeskTaskList/platform-web__state-parent-deleted__width-narrow.light.png` |
| platform=desktop, state=filter-any, width=wide | dark | `DeskTaskList/platform-desktop__state-filter-any__width-wide.dark.png` |
| platform=desktop, state=filter-any, width=wide | light | `DeskTaskList/platform-desktop__state-filter-any__width-wide.light.png` |
| platform=desktop, state=filter-any, width=narrow | dark | `DeskTaskList/platform-desktop__state-filter-any__width-narrow.dark.png` |
| platform=desktop, state=filter-any, width=narrow | light | `DeskTaskList/platform-desktop__state-filter-any__width-narrow.light.png` |
| platform=desktop, state=label-group, width=wide | dark | `DeskTaskList/platform-desktop__state-label-group__width-wide.dark.png` |
| platform=desktop, state=label-group, width=wide | light | `DeskTaskList/platform-desktop__state-label-group__width-wide.light.png` |
| platform=desktop, state=label-group, width=narrow | dark | `DeskTaskList/platform-desktop__state-label-group__width-narrow.dark.png` |
| platform=desktop, state=label-group, width=narrow | light | `DeskTaskList/platform-desktop__state-label-group__width-narrow.light.png` |
| platform=desktop, state=label-board, width=wide | dark | `DeskTaskList/platform-desktop__state-label-board__width-wide.dark.png` |
| platform=desktop, state=label-board, width=wide | light | `DeskTaskList/platform-desktop__state-label-board__width-wide.light.png` |
| platform=desktop, state=label-board, width=narrow | dark | `DeskTaskList/platform-desktop__state-label-board__width-narrow.dark.png` |
| platform=desktop, state=label-board, width=narrow | light | `DeskTaskList/platform-desktop__state-label-board__width-narrow.light.png` |
| platform=desktop, state=label-board-drag, width=wide | dark | `DeskTaskList/platform-desktop__state-label-board-drag__width-wide.dark.png` |
| platform=desktop, state=label-board-drag, width=wide | light | `DeskTaskList/platform-desktop__state-label-board-drag__width-wide.light.png` |
| platform=desktop, state=label-board-drag, width=narrow | dark | `DeskTaskList/platform-desktop__state-label-board-drag__width-narrow.dark.png` |
| platform=desktop, state=label-board-drag, width=narrow | light | `DeskTaskList/platform-desktop__state-label-board-drag__width-narrow.light.png` |
| platform=desktop, state=label-picker, width=wide | dark | `DeskTaskList/platform-desktop__state-label-picker__width-wide.dark.png` |
| platform=desktop, state=label-picker, width=wide | light | `DeskTaskList/platform-desktop__state-label-picker__width-wide.light.png` |
| platform=desktop, state=label-picker, width=narrow | dark | `DeskTaskList/platform-desktop__state-label-picker__width-narrow.dark.png` |
| platform=desktop, state=label-picker, width=narrow | light | `DeskTaskList/platform-desktop__state-label-picker__width-narrow.light.png` |
| platform=desktop, state=labels-more, width=wide | dark | `DeskTaskList/platform-desktop__state-labels-more__width-wide.dark.png` |
| platform=desktop, state=labels-more, width=wide | light | `DeskTaskList/platform-desktop__state-labels-more__width-wide.light.png` |
| platform=desktop, state=labels-more, width=narrow | dark | `DeskTaskList/platform-desktop__state-labels-more__width-narrow.dark.png` |
| platform=desktop, state=labels-more, width=narrow | light | `DeskTaskList/platform-desktop__state-labels-more__width-narrow.light.png` |
| platform=desktop, state=label-not-added, width=wide | dark | `DeskTaskList/platform-desktop__state-label-not-added__width-wide.dark.png` |
| platform=desktop, state=label-not-added, width=wide | light | `DeskTaskList/platform-desktop__state-label-not-added__width-wide.light.png` |
| platform=desktop, state=label-not-added, width=narrow | dark | `DeskTaskList/platform-desktop__state-label-not-added__width-narrow.dark.png` |
| platform=desktop, state=label-not-added, width=narrow | light | `DeskTaskList/platform-desktop__state-label-not-added__width-narrow.light.png` |
| platform=desktop, state=labels-undo-refused, width=wide | dark | `DeskTaskList/platform-desktop__state-labels-undo-refused__width-wide.dark.png` |
| platform=desktop, state=labels-undo-refused, width=wide | light | `DeskTaskList/platform-desktop__state-labels-undo-refused__width-wide.light.png` |
| platform=desktop, state=labels-undo-refused, width=narrow | dark | `DeskTaskList/platform-desktop__state-labels-undo-refused__width-narrow.dark.png` |
| platform=desktop, state=labels-undo-refused, width=narrow | light | `DeskTaskList/platform-desktop__state-labels-undo-refused__width-narrow.light.png` |
| platform=desktop, state=filter-closed, width=wide | dark | `DeskTaskList/platform-desktop__state-filter-closed__width-wide.dark.png` |
| platform=desktop, state=filter-closed, width=wide | light | `DeskTaskList/platform-desktop__state-filter-closed__width-wide.light.png` |
| platform=desktop, state=filter-closed, width=narrow | dark | `DeskTaskList/platform-desktop__state-filter-closed__width-narrow.dark.png` |
| platform=desktop, state=filter-closed, width=narrow | light | `DeskTaskList/platform-desktop__state-filter-closed__width-narrow.light.png` |
| platform=desktop, state=filter-empty, width=wide | dark | `DeskTaskList/platform-desktop__state-filter-empty__width-wide.dark.png` |
| platform=desktop, state=filter-empty, width=wide | light | `DeskTaskList/platform-desktop__state-filter-empty__width-wide.light.png` |
| platform=desktop, state=filter-empty, width=narrow | dark | `DeskTaskList/platform-desktop__state-filter-empty__width-narrow.dark.png` |
| platform=desktop, state=filter-empty, width=narrow | light | `DeskTaskList/platform-desktop__state-filter-empty__width-narrow.light.png` |
| platform=desktop, state=status-filter, width=wide | dark | `DeskTaskList/platform-desktop__state-status-filter__width-wide.dark.png` |
| platform=desktop, state=status-filter, width=wide | light | `DeskTaskList/platform-desktop__state-status-filter__width-wide.light.png` |
| platform=desktop, state=status-filter, width=narrow | dark | `DeskTaskList/platform-desktop__state-status-filter__width-narrow.dark.png` |
| platform=desktop, state=status-filter, width=narrow | light | `DeskTaskList/platform-desktop__state-status-filter__width-narrow.light.png` |
| platform=desktop, state=scrolled-end, width=wide | dark | `DeskTaskList/platform-desktop__state-scrolled-end__width-wide.dark.png` |
| platform=desktop, state=scrolled-end, width=wide | light | `DeskTaskList/platform-desktop__state-scrolled-end__width-wide.light.png` |
| platform=desktop, state=scrolled-end, width=narrow | dark | `DeskTaskList/platform-desktop__state-scrolled-end__width-narrow.dark.png` |
| platform=desktop, state=scrolled-end, width=narrow | light | `DeskTaskList/platform-desktop__state-scrolled-end__width-narrow.light.png` |
| platform=desktop, state=board-scrolled, width=wide | dark | `DeskTaskList/platform-desktop__state-board-scrolled__width-wide.dark.png` |
| platform=desktop, state=board-scrolled, width=wide | light | `DeskTaskList/platform-desktop__state-board-scrolled__width-wide.light.png` |
| platform=desktop, state=board-scrolled, width=narrow | dark | `DeskTaskList/platform-desktop__state-board-scrolled__width-narrow.dark.png` |
| platform=desktop, state=board-scrolled, width=narrow | light | `DeskTaskList/platform-desktop__state-board-scrolled__width-narrow.light.png` |
| platform=web, state=filter-any, width=wide | dark | `DeskTaskList/platform-web__state-filter-any__width-wide.dark.png` |
| platform=web, state=filter-any, width=wide | light | `DeskTaskList/platform-web__state-filter-any__width-wide.light.png` |
| platform=web, state=filter-any, width=narrow | dark | `DeskTaskList/platform-web__state-filter-any__width-narrow.dark.png` |
| platform=web, state=filter-any, width=narrow | light | `DeskTaskList/platform-web__state-filter-any__width-narrow.light.png` |
| platform=web, state=label-not-added, width=wide | dark | `DeskTaskList/platform-web__state-label-not-added__width-wide.dark.png` |
| platform=web, state=label-not-added, width=wide | light | `DeskTaskList/platform-web__state-label-not-added__width-wide.light.png` |
| platform=web, state=label-not-added, width=narrow | dark | `DeskTaskList/platform-web__state-label-not-added__width-narrow.dark.png` |
| platform=web, state=label-not-added, width=narrow | light | `DeskTaskList/platform-web__state-label-not-added__width-narrow.light.png` |
| platform=web, state=label-group, width=wide | dark | `DeskTaskList/platform-web__state-label-group__width-wide.dark.png` |
| platform=web, state=label-group, width=wide | light | `DeskTaskList/platform-web__state-label-group__width-wide.light.png` |
| platform=web, state=label-group, width=narrow | dark | `DeskTaskList/platform-web__state-label-group__width-narrow.dark.png` |
| platform=web, state=label-group, width=narrow | light | `DeskTaskList/platform-web__state-label-group__width-narrow.light.png` |
| platform=web, state=label-board, width=wide | dark | `DeskTaskList/platform-web__state-label-board__width-wide.dark.png` |
| platform=web, state=label-board, width=wide | light | `DeskTaskList/platform-web__state-label-board__width-wide.light.png` |
| platform=web, state=label-board, width=narrow | dark | `DeskTaskList/platform-web__state-label-board__width-narrow.dark.png` |
| platform=web, state=label-board, width=narrow | light | `DeskTaskList/platform-web__state-label-board__width-narrow.light.png` |
| platform=web, state=label-board-drag, width=wide | dark | `DeskTaskList/platform-web__state-label-board-drag__width-wide.dark.png` |
| platform=web, state=label-board-drag, width=wide | light | `DeskTaskList/platform-web__state-label-board-drag__width-wide.light.png` |
| platform=web, state=label-board-drag, width=narrow | dark | `DeskTaskList/platform-web__state-label-board-drag__width-narrow.dark.png` |
| platform=web, state=label-board-drag, width=narrow | light | `DeskTaskList/platform-web__state-label-board-drag__width-narrow.light.png` |
| platform=web, state=label-picker, width=wide | dark | `DeskTaskList/platform-web__state-label-picker__width-wide.dark.png` |
| platform=web, state=label-picker, width=wide | light | `DeskTaskList/platform-web__state-label-picker__width-wide.light.png` |
| platform=web, state=label-picker, width=narrow | dark | `DeskTaskList/platform-web__state-label-picker__width-narrow.dark.png` |
| platform=web, state=label-picker, width=narrow | light | `DeskTaskList/platform-web__state-label-picker__width-narrow.light.png` |
| platform=web, state=labels-more, width=wide | dark | `DeskTaskList/platform-web__state-labels-more__width-wide.dark.png` |
| platform=web, state=labels-more, width=wide | light | `DeskTaskList/platform-web__state-labels-more__width-wide.light.png` |
| platform=web, state=labels-more, width=narrow | dark | `DeskTaskList/platform-web__state-labels-more__width-narrow.dark.png` |
| platform=web, state=labels-more, width=narrow | light | `DeskTaskList/platform-web__state-labels-more__width-narrow.light.png` |
| platform=web, state=labels-undo-refused, width=wide | dark | `DeskTaskList/platform-web__state-labels-undo-refused__width-wide.dark.png` |
| platform=web, state=labels-undo-refused, width=wide | light | `DeskTaskList/platform-web__state-labels-undo-refused__width-wide.light.png` |
| platform=web, state=labels-undo-refused, width=narrow | dark | `DeskTaskList/platform-web__state-labels-undo-refused__width-narrow.dark.png` |
| platform=web, state=labels-undo-refused, width=narrow | light | `DeskTaskList/platform-web__state-labels-undo-refused__width-narrow.light.png` |
| platform=web, state=filter-closed, width=wide | dark | `DeskTaskList/platform-web__state-filter-closed__width-wide.dark.png` |
| platform=web, state=filter-closed, width=wide | light | `DeskTaskList/platform-web__state-filter-closed__width-wide.light.png` |
| platform=web, state=filter-closed, width=narrow | dark | `DeskTaskList/platform-web__state-filter-closed__width-narrow.dark.png` |
| platform=web, state=filter-closed, width=narrow | light | `DeskTaskList/platform-web__state-filter-closed__width-narrow.light.png` |
| platform=web, state=filter-empty, width=wide | dark | `DeskTaskList/platform-web__state-filter-empty__width-wide.dark.png` |
| platform=web, state=filter-empty, width=wide | light | `DeskTaskList/platform-web__state-filter-empty__width-wide.light.png` |
| platform=web, state=filter-empty, width=narrow | dark | `DeskTaskList/platform-web__state-filter-empty__width-narrow.dark.png` |
| platform=web, state=filter-empty, width=narrow | light | `DeskTaskList/platform-web__state-filter-empty__width-narrow.light.png` |
| platform=web, state=status-filter, width=wide | dark | `DeskTaskList/platform-web__state-status-filter__width-wide.dark.png` |
| platform=web, state=status-filter, width=wide | light | `DeskTaskList/platform-web__state-status-filter__width-wide.light.png` |
| platform=web, state=status-filter, width=narrow | dark | `DeskTaskList/platform-web__state-status-filter__width-narrow.dark.png` |
| platform=web, state=status-filter, width=narrow | light | `DeskTaskList/platform-web__state-status-filter__width-narrow.light.png` |
| platform=web, state=scrolled-end, width=wide | dark | `DeskTaskList/platform-web__state-scrolled-end__width-wide.dark.png` |
| platform=web, state=scrolled-end, width=wide | light | `DeskTaskList/platform-web__state-scrolled-end__width-wide.light.png` |
| platform=web, state=scrolled-end, width=narrow | dark | `DeskTaskList/platform-web__state-scrolled-end__width-narrow.dark.png` |
| platform=web, state=scrolled-end, width=narrow | light | `DeskTaskList/platform-web__state-scrolled-end__width-narrow.light.png` |
| platform=web, state=board-scrolled, width=wide | dark | `DeskTaskList/platform-web__state-board-scrolled__width-wide.dark.png` |
| platform=web, state=board-scrolled, width=wide | light | `DeskTaskList/platform-web__state-board-scrolled__width-wide.light.png` |
| platform=web, state=board-scrolled, width=narrow | dark | `DeskTaskList/platform-web__state-board-scrolled__width-narrow.dark.png` |
| platform=web, state=board-scrolled, width=narrow | light | `DeskTaskList/platform-web__state-board-scrolled__width-narrow.light.png` |
| platform=web, state=bulk-labels, width=wide | dark | `DeskTaskList/platform-web__state-bulk-labels__width-wide.dark.png` |
| platform=web, state=bulk-labels, width=wide | light | `DeskTaskList/platform-web__state-bulk-labels__width-wide.light.png` |
| platform=web, state=bulk-labels, width=narrow | dark | `DeskTaskList/platform-web__state-bulk-labels__width-narrow.dark.png` |
| platform=web, state=bulk-labels, width=narrow | light | `DeskTaskList/platform-web__state-bulk-labels__width-narrow.light.png` |
| platform=desktop, state=bulk-labels, width=wide | dark | `DeskTaskList/platform-desktop__state-bulk-labels__width-wide.dark.png` |
| platform=desktop, state=bulk-labels, width=wide | light | `DeskTaskList/platform-desktop__state-bulk-labels__width-wide.light.png` |
| platform=desktop, state=bulk-labels, width=narrow | dark | `DeskTaskList/platform-desktop__state-bulk-labels__width-narrow.dark.png` |
| platform=desktop, state=bulk-labels, width=narrow | light | `DeskTaskList/platform-desktop__state-bulk-labels__width-narrow.light.png` |
| platform=desktop, state=drag-manual, width=wide | dark | `DeskTaskList/platform-desktop__state-drag-manual__width-wide.dark.png` |
| platform=desktop, state=drag-manual, width=wide | light | `DeskTaskList/platform-desktop__state-drag-manual__width-wide.light.png` |
| platform=desktop, state=drag-sorted, width=wide | dark | `DeskTaskList/platform-desktop__state-drag-sorted__width-wide.dark.png` |
| platform=desktop, state=drag-sorted, width=wide | light | `DeskTaskList/platform-desktop__state-drag-sorted__width-wide.light.png` |
| platform=desktop, state=drag-denied, width=wide | dark | `DeskTaskList/platform-desktop__state-drag-denied__width-wide.dark.png` |
| platform=desktop, state=drag-denied, width=wide | light | `DeskTaskList/platform-desktop__state-drag-denied__width-wide.light.png` |
| platform=desktop, state=list-drag, width=wide | dark | `DeskTaskList/platform-desktop__state-list-drag__width-wide.dark.png` |
| platform=desktop, state=list-drag, width=wide | light | `DeskTaskList/platform-desktop__state-list-drag__width-wide.light.png` |
| platform=desktop, state=keyboard-lift, width=wide | dark | `DeskTaskList/platform-desktop__state-keyboard-lift__width-wide.dark.png` |
| platform=desktop, state=keyboard-lift, width=wide | light | `DeskTaskList/platform-desktop__state-keyboard-lift__width-wide.light.png` |
| platform=desktop, state=keyboard-moved, width=wide | dark | `DeskTaskList/platform-desktop__state-keyboard-moved__width-wide.dark.png` |
| platform=desktop, state=keyboard-moved, width=wide | light | `DeskTaskList/platform-desktop__state-keyboard-moved__width-wide.light.png` |
| platform=desktop, state=drag-multi, width=wide | dark | `DeskTaskList/platform-desktop__state-drag-multi__width-wide.dark.png` |
| platform=desktop, state=drag-multi, width=wide | light | `DeskTaskList/platform-desktop__state-drag-multi__width-wide.light.png` |
| platform=desktop, state=display-board, width=wide | dark | `DeskTaskList/platform-desktop__state-display-board__width-wide.dark.png` |
| platform=desktop, state=display-board, width=wide | light | `DeskTaskList/platform-desktop__state-display-board__width-wide.light.png` |
| platform=desktop, state=move-menu, width=wide | dark | `DeskTaskList/platform-desktop__state-move-menu__width-wide.dark.png` |
| platform=desktop, state=move-menu, width=wide | light | `DeskTaskList/platform-desktop__state-move-menu__width-wide.light.png` |
| platform=web, state=drag-manual, width=wide | dark | `DeskTaskList/platform-web__state-drag-manual__width-wide.dark.png` |
| platform=web, state=drag-manual, width=wide | light | `DeskTaskList/platform-web__state-drag-manual__width-wide.light.png` |
| platform=web, state=drag-sorted, width=wide | dark | `DeskTaskList/platform-web__state-drag-sorted__width-wide.dark.png` |
| platform=web, state=drag-sorted, width=wide | light | `DeskTaskList/platform-web__state-drag-sorted__width-wide.light.png` |
| platform=web, state=drag-denied, width=wide | dark | `DeskTaskList/platform-web__state-drag-denied__width-wide.dark.png` |
| platform=web, state=drag-denied, width=wide | light | `DeskTaskList/platform-web__state-drag-denied__width-wide.light.png` |
| platform=web, state=list-drag, width=wide | dark | `DeskTaskList/platform-web__state-list-drag__width-wide.dark.png` |
| platform=web, state=list-drag, width=wide | light | `DeskTaskList/platform-web__state-list-drag__width-wide.light.png` |
| platform=web, state=keyboard-lift, width=wide | dark | `DeskTaskList/platform-web__state-keyboard-lift__width-wide.dark.png` |
| platform=web, state=keyboard-lift, width=wide | light | `DeskTaskList/platform-web__state-keyboard-lift__width-wide.light.png` |
| platform=web, state=keyboard-moved, width=wide | dark | `DeskTaskList/platform-web__state-keyboard-moved__width-wide.dark.png` |
| platform=web, state=keyboard-moved, width=wide | light | `DeskTaskList/platform-web__state-keyboard-moved__width-wide.light.png` |
| platform=web, state=drag-multi, width=wide | dark | `DeskTaskList/platform-web__state-drag-multi__width-wide.dark.png` |
| platform=web, state=drag-multi, width=wide | light | `DeskTaskList/platform-web__state-drag-multi__width-wide.light.png` |
| platform=web, state=display-board, width=wide | dark | `DeskTaskList/platform-web__state-display-board__width-wide.dark.png` |
| platform=web, state=display-board, width=wide | light | `DeskTaskList/platform-web__state-display-board__width-wide.light.png` |
| platform=web, state=move-menu, width=wide | dark | `DeskTaskList/platform-web__state-move-menu__width-wide.dark.png` |
| platform=web, state=move-menu, width=wide | light | `DeskTaskList/platform-web__state-move-menu__width-wide.light.png` |
| platform=desktop, state=row, width=wide | dark | `DeskTaskList/platform-desktop__state-row__width-wide.dark.png` |
| platform=desktop, state=row, width=wide | light | `DeskTaskList/platform-desktop__state-row__width-wide.light.png` |
| platform=desktop, state=filter-menu, width=wide | dark | `DeskTaskList/platform-desktop__state-filter-menu__width-wide.dark.png` |
| platform=desktop, state=filter-menu, width=wide | light | `DeskTaskList/platform-desktop__state-filter-menu__width-wide.light.png` |
| platform=web, state=row, width=wide | dark | `DeskTaskList/platform-web__state-row__width-wide.dark.png` |
| platform=web, state=row, width=wide | light | `DeskTaskList/platform-web__state-row__width-wide.light.png` |
| platform=web, state=filter-menu, width=wide | dark | `DeskTaskList/platform-web__state-filter-menu__width-wide.dark.png` |
| platform=web, state=filter-menu, width=wide | light | `DeskTaskList/platform-web__state-filter-menu__width-wide.light.png` |
| platform=desktop, state=sub-tasks-display, width=wide | dark | `DeskTaskList/platform-desktop__state-sub-tasks-display__width-wide.dark.png` |
| platform=desktop, state=sub-tasks-display, width=wide | light | `DeskTaskList/platform-desktop__state-sub-tasks-display__width-wide.light.png` |
| platform=desktop, state=swimlanes, width=wide | dark | `DeskTaskList/platform-desktop__state-swimlanes__width-wide.dark.png` |
| platform=desktop, state=swimlanes, width=wide | light | `DeskTaskList/platform-desktop__state-swimlanes__width-wide.light.png` |
| platform=web, state=sub-tasks-display, width=wide | dark | `DeskTaskList/platform-web__state-sub-tasks-display__width-wide.dark.png` |
| platform=web, state=sub-tasks-display, width=wide | light | `DeskTaskList/platform-web__state-sub-tasks-display__width-wide.light.png` |
| platform=web, state=swimlanes, width=wide | dark | `DeskTaskList/platform-web__state-swimlanes__width-wide.dark.png` |
| platform=web, state=swimlanes, width=wide | light | `DeskTaskList/platform-web__state-swimlanes__width-wide.light.png` |
| platform=desktop, state=all, width=small | dark | `DeskTaskList/platform-desktop__state-all__width-small.dark.png` |
| platform=desktop, state=all, width=small | light | `DeskTaskList/platform-desktop__state-all__width-small.light.png` |
| platform=desktop, state=board, width=small | dark | `DeskTaskList/platform-desktop__state-board__width-small.dark.png` |
| platform=desktop, state=board, width=small | light | `DeskTaskList/platform-desktop__state-board__width-small.light.png` |
| platform=web, state=all, width=small | dark | `DeskTaskList/platform-web__state-all__width-small.dark.png` |
| platform=web, state=all, width=small | light | `DeskTaskList/platform-web__state-all__width-small.light.png` |
| platform=web, state=board, width=small | dark | `DeskTaskList/platform-web__state-board__width-small.dark.png` |
| platform=web, state=board, width=small | light | `DeskTaskList/platform-web__state-board__width-small.light.png` |
| platform=desktop, state=updates, width=wide | dark | `DeskTaskList/platform-desktop__state-updates__width-wide.dark.png` |
| platform=desktop, state=updates, width=wide | light | `DeskTaskList/platform-desktop__state-updates__width-wide.light.png` |
| platform=desktop, state=updates-empty, width=wide | dark | `DeskTaskList/platform-desktop__state-updates-empty__width-wide.dark.png` |
| platform=desktop, state=updates-empty, width=wide | light | `DeskTaskList/platform-desktop__state-updates-empty__width-wide.light.png` |
| platform=web, state=updates, width=wide | dark | `DeskTaskList/platform-web__state-updates__width-wide.dark.png` |
| platform=web, state=updates, width=wide | light | `DeskTaskList/platform-web__state-updates__width-wide.light.png` |
| platform=web, state=updates-empty, width=wide | dark | `DeskTaskList/platform-web__state-updates-empty__width-wide.dark.png` |
| platform=web, state=updates-empty, width=wide | light | `DeskTaskList/platform-web__state-updates-empty__width-wide.light.png` |
| platform=desktop, state=view, width=wide | dark | `DeskTaskList/platform-desktop__state-view__width-wide.dark.png` |
| platform=desktop, state=view, width=wide | light | `DeskTaskList/platform-desktop__state-view__width-wide.light.png` |
| platform=desktop, state=view, width=narrow | dark | `DeskTaskList/platform-desktop__state-view__width-narrow.dark.png` |
| platform=desktop, state=view, width=narrow | light | `DeskTaskList/platform-desktop__state-view__width-narrow.light.png` |
| platform=desktop, state=view-changed, width=wide | dark | `DeskTaskList/platform-desktop__state-view-changed__width-wide.dark.png` |
| platform=desktop, state=view-changed, width=wide | light | `DeskTaskList/platform-desktop__state-view-changed__width-wide.light.png` |
| platform=desktop, state=view-changed, width=narrow | dark | `DeskTaskList/platform-desktop__state-view-changed__width-narrow.dark.png` |
| platform=desktop, state=view-changed, width=narrow | light | `DeskTaskList/platform-desktop__state-view-changed__width-narrow.light.png` |
| platform=desktop, state=view-menu, width=wide | dark | `DeskTaskList/platform-desktop__state-view-menu__width-wide.dark.png` |
| platform=desktop, state=view-menu, width=wide | light | `DeskTaskList/platform-desktop__state-view-menu__width-wide.light.png` |
| platform=desktop, state=view-new, width=wide | dark | `DeskTaskList/platform-desktop__state-view-new__width-wide.dark.png` |
| platform=desktop, state=view-new, width=wide | light | `DeskTaskList/platform-desktop__state-view-new__width-wide.light.png` |
| platform=desktop, state=view-gone, width=wide | dark | `DeskTaskList/platform-desktop__state-view-gone__width-wide.dark.png` |
| platform=desktop, state=view-gone, width=wide | light | `DeskTaskList/platform-desktop__state-view-gone__width-wide.light.png` |
| platform=desktop, state=view-label-gone, width=wide | dark | `DeskTaskList/platform-desktop__state-view-label-gone__width-wide.dark.png` |
| platform=desktop, state=view-label-gone, width=wide | light | `DeskTaskList/platform-desktop__state-view-label-gone__width-wide.light.png` |
| platform=desktop, state=view-more, width=narrow | dark | `DeskTaskList/platform-desktop__state-view-more__width-narrow.dark.png` |
| platform=desktop, state=view-more, width=narrow | light | `DeskTaskList/platform-desktop__state-view-more__width-narrow.light.png` |
| platform=web, state=view, width=wide | dark | `DeskTaskList/platform-web__state-view__width-wide.dark.png` |
| platform=web, state=view, width=wide | light | `DeskTaskList/platform-web__state-view__width-wide.light.png` |
| platform=web, state=view, width=narrow | dark | `DeskTaskList/platform-web__state-view__width-narrow.dark.png` |
| platform=web, state=view, width=narrow | light | `DeskTaskList/platform-web__state-view__width-narrow.light.png` |
| platform=web, state=view-changed, width=wide | dark | `DeskTaskList/platform-web__state-view-changed__width-wide.dark.png` |
| platform=web, state=view-changed, width=wide | light | `DeskTaskList/platform-web__state-view-changed__width-wide.light.png` |
| platform=web, state=view-changed, width=narrow | dark | `DeskTaskList/platform-web__state-view-changed__width-narrow.dark.png` |
| platform=web, state=view-changed, width=narrow | light | `DeskTaskList/platform-web__state-view-changed__width-narrow.light.png` |
| platform=web, state=view-menu, width=wide | dark | `DeskTaskList/platform-web__state-view-menu__width-wide.dark.png` |
| platform=web, state=view-menu, width=wide | light | `DeskTaskList/platform-web__state-view-menu__width-wide.light.png` |
| platform=web, state=view-new, width=wide | dark | `DeskTaskList/platform-web__state-view-new__width-wide.dark.png` |
| platform=web, state=view-new, width=wide | light | `DeskTaskList/platform-web__state-view-new__width-wide.light.png` |
| platform=web, state=view-gone, width=wide | dark | `DeskTaskList/platform-web__state-view-gone__width-wide.dark.png` |
| platform=web, state=view-gone, width=wide | light | `DeskTaskList/platform-web__state-view-gone__width-wide.light.png` |
| platform=web, state=view-label-gone, width=wide | dark | `DeskTaskList/platform-web__state-view-label-gone__width-wide.dark.png` |
| platform=web, state=view-label-gone, width=wide | light | `DeskTaskList/platform-web__state-view-label-gone__width-wide.light.png` |
| platform=web, state=view-more, width=narrow | dark | `DeskTaskList/platform-web__state-view-more__width-narrow.dark.png` |
| platform=web, state=view-more, width=narrow | light | `DeskTaskList/platform-web__state-view-more__width-narrow.light.png` |
| platform=desktop, state=assignee-filter | dark | `DeskTaskList/platform-desktop__state-assignee-filter.dark.png` |
| platform=desktop, state=assignee-filter | light | `DeskTaskList/platform-desktop__state-assignee-filter.light.png` |
| platform=desktop, state=assignee-picker | dark | `DeskTaskList/platform-desktop__state-assignee-picker.dark.png` |
| platform=desktop, state=assignee-picker | light | `DeskTaskList/platform-desktop__state-assignee-picker.light.png` |
| platform=desktop, state=bulk-assign | dark | `DeskTaskList/platform-desktop__state-bulk-assign.dark.png` |
| platform=desktop, state=bulk-assign | light | `DeskTaskList/platform-desktop__state-bulk-assign.light.png` |
| platform=desktop, state=bulk-confirm | dark | `DeskTaskList/platform-desktop__state-bulk-confirm.dark.png` |
| platform=desktop, state=bulk-confirm | light | `DeskTaskList/platform-desktop__state-bulk-confirm.light.png` |
| platform=web, state=assignee-filter | dark | `DeskTaskList/platform-web__state-assignee-filter.dark.png` |
| platform=web, state=assignee-filter | light | `DeskTaskList/platform-web__state-assignee-filter.light.png` |
| platform=web, state=assignee-picker | dark | `DeskTaskList/platform-web__state-assignee-picker.dark.png` |
| platform=web, state=assignee-picker | light | `DeskTaskList/platform-web__state-assignee-picker.light.png` |
| platform=web, state=bulk-assign | dark | `DeskTaskList/platform-web__state-bulk-assign.dark.png` |
| platform=web, state=bulk-assign | light | `DeskTaskList/platform-web__state-bulk-assign.light.png` |
| platform=web, state=bulk-confirm | dark | `DeskTaskList/platform-web__state-bulk-confirm.dark.png` |
| platform=web, state=bulk-confirm | light | `DeskTaskList/platform-web__state-bulk-confirm.light.png` |
| platform=desktop, state=update-required | dark | `DeskTaskList/platform-desktop__state-update-required.dark.png` |
| platform=desktop, state=update-required | light | `DeskTaskList/platform-desktop__state-update-required.light.png` |
| platform=desktop, state=update-downloading | dark | `DeskTaskList/platform-desktop__state-update-downloading.dark.png` |
| platform=desktop, state=update-downloading | light | `DeskTaskList/platform-desktop__state-update-downloading.light.png` |
| platform=desktop, state=update-ready | dark | `DeskTaskList/platform-desktop__state-update-ready.dark.png` |
| platform=desktop, state=update-ready | light | `DeskTaskList/platform-desktop__state-update-ready.light.png` |
| platform=desktop, state=server-behind | dark | `DeskTaskList/platform-desktop__state-server-behind.dark.png` |
| platform=desktop, state=server-behind | light | `DeskTaskList/platform-desktop__state-server-behind.light.png` |
| platform=web, state=update-required | dark | `DeskTaskList/platform-web__state-update-required.dark.png` |
| platform=web, state=update-required | light | `DeskTaskList/platform-web__state-update-required.light.png` |
| platform=web, state=server-behind | dark | `DeskTaskList/platform-web__state-server-behind.dark.png` |
| platform=web, state=server-behind | light | `DeskTaskList/platform-web__state-server-behind.light.png` |
| platform=desktop, state=filter-sub-tasks, width=wide | dark | `DeskTaskList/platform-desktop__state-filter-sub-tasks__width-wide.dark.png` |
| platform=desktop, state=filter-sub-tasks, width=wide | light | `DeskTaskList/platform-desktop__state-filter-sub-tasks__width-wide.light.png` |
| platform=desktop, state=filter-sub-tasks, width=narrow | dark | `DeskTaskList/platform-desktop__state-filter-sub-tasks__width-narrow.dark.png` |
| platform=desktop, state=filter-sub-tasks, width=narrow | light | `DeskTaskList/platform-desktop__state-filter-sub-tasks__width-narrow.light.png` |
| platform=web, state=filter-sub-tasks, width=wide | dark | `DeskTaskList/platform-web__state-filter-sub-tasks__width-wide.dark.png` |
| platform=web, state=filter-sub-tasks, width=wide | light | `DeskTaskList/platform-web__state-filter-sub-tasks__width-wide.light.png` |
| platform=web, state=filter-sub-tasks, width=narrow | dark | `DeskTaskList/platform-web__state-filter-sub-tasks__width-narrow.dark.png` |
| platform=web, state=filter-sub-tasks, width=narrow | light | `DeskTaskList/platform-web__state-filter-sub-tasks__width-narrow.light.png` |
| platform=desktop, state=find, width=wide | dark | `DeskTaskList/platform-desktop__state-find__width-wide.dark.png` |
| platform=desktop, state=find, width=wide | light | `DeskTaskList/platform-desktop__state-find__width-wide.light.png` |
| platform=desktop, state=find, width=narrow | dark | `DeskTaskList/platform-desktop__state-find__width-narrow.dark.png` |
| platform=desktop, state=find, width=narrow | light | `DeskTaskList/platform-desktop__state-find__width-narrow.light.png` |
| platform=desktop, state=find, width=small | dark | `DeskTaskList/platform-desktop__state-find__width-small.dark.png` |
| platform=desktop, state=find, width=small | light | `DeskTaskList/platform-desktop__state-find__width-small.light.png` |
| platform=desktop, state=find-results, width=wide | dark | `DeskTaskList/platform-desktop__state-find-results__width-wide.dark.png` |
| platform=desktop, state=find-results, width=wide | light | `DeskTaskList/platform-desktop__state-find-results__width-wide.light.png` |
| platform=desktop, state=find-results, width=narrow | dark | `DeskTaskList/platform-desktop__state-find-results__width-narrow.dark.png` |
| platform=desktop, state=find-results, width=narrow | light | `DeskTaskList/platform-desktop__state-find-results__width-narrow.light.png` |
| platform=desktop, state=find-results, width=small | dark | `DeskTaskList/platform-desktop__state-find-results__width-small.dark.png` |
| platform=desktop, state=find-results, width=small | light | `DeskTaskList/platform-desktop__state-find-results__width-small.light.png` |
| platform=desktop, state=find-descriptions, width=wide | dark | `DeskTaskList/platform-desktop__state-find-descriptions__width-wide.dark.png` |
| platform=desktop, state=find-descriptions, width=wide | light | `DeskTaskList/platform-desktop__state-find-descriptions__width-wide.light.png` |
| platform=desktop, state=find-descriptions, width=narrow | dark | `DeskTaskList/platform-desktop__state-find-descriptions__width-narrow.dark.png` |
| platform=desktop, state=find-descriptions, width=narrow | light | `DeskTaskList/platform-desktop__state-find-descriptions__width-narrow.light.png` |
| platform=desktop, state=find-descriptions, width=small | dark | `DeskTaskList/platform-desktop__state-find-descriptions__width-small.dark.png` |
| platform=desktop, state=find-descriptions, width=small | light | `DeskTaskList/platform-desktop__state-find-descriptions__width-small.light.png` |
| platform=desktop, state=find-only-descriptions, width=wide | dark | `DeskTaskList/platform-desktop__state-find-only-descriptions__width-wide.dark.png` |
| platform=desktop, state=find-only-descriptions, width=wide | light | `DeskTaskList/platform-desktop__state-find-only-descriptions__width-wide.light.png` |
| platform=desktop, state=find-only-descriptions, width=narrow | dark | `DeskTaskList/platform-desktop__state-find-only-descriptions__width-narrow.dark.png` |
| platform=desktop, state=find-only-descriptions, width=narrow | light | `DeskTaskList/platform-desktop__state-find-only-descriptions__width-narrow.light.png` |
| platform=desktop, state=find-only-descriptions, width=small | dark | `DeskTaskList/platform-desktop__state-find-only-descriptions__width-small.dark.png` |
| platform=desktop, state=find-only-descriptions, width=small | light | `DeskTaskList/platform-desktop__state-find-only-descriptions__width-small.light.png` |
| platform=desktop, state=find-number, width=wide | dark | `DeskTaskList/platform-desktop__state-find-number__width-wide.dark.png` |
| platform=desktop, state=find-number, width=wide | light | `DeskTaskList/platform-desktop__state-find-number__width-wide.light.png` |
| platform=desktop, state=find-number, width=narrow | dark | `DeskTaskList/platform-desktop__state-find-number__width-narrow.dark.png` |
| platform=desktop, state=find-number, width=narrow | light | `DeskTaskList/platform-desktop__state-find-number__width-narrow.light.png` |
| platform=desktop, state=find-number, width=small | dark | `DeskTaskList/platform-desktop__state-find-number__width-small.dark.png` |
| platform=desktop, state=find-number, width=small | light | `DeskTaskList/platform-desktop__state-find-number__width-small.light.png` |
| platform=desktop, state=find-elsewhere, width=wide | dark | `DeskTaskList/platform-desktop__state-find-elsewhere__width-wide.dark.png` |
| platform=desktop, state=find-elsewhere, width=wide | light | `DeskTaskList/platform-desktop__state-find-elsewhere__width-wide.light.png` |
| platform=desktop, state=find-elsewhere, width=narrow | dark | `DeskTaskList/platform-desktop__state-find-elsewhere__width-narrow.dark.png` |
| platform=desktop, state=find-elsewhere, width=narrow | light | `DeskTaskList/platform-desktop__state-find-elsewhere__width-narrow.light.png` |
| platform=desktop, state=find-elsewhere, width=small | dark | `DeskTaskList/platform-desktop__state-find-elsewhere__width-small.dark.png` |
| platform=desktop, state=find-elsewhere, width=small | light | `DeskTaskList/platform-desktop__state-find-elsewhere__width-small.light.png` |
| platform=desktop, state=find-none, width=wide | dark | `DeskTaskList/platform-desktop__state-find-none__width-wide.dark.png` |
| platform=desktop, state=find-none, width=wide | light | `DeskTaskList/platform-desktop__state-find-none__width-wide.light.png` |
| platform=desktop, state=find-none, width=narrow | dark | `DeskTaskList/platform-desktop__state-find-none__width-narrow.dark.png` |
| platform=desktop, state=find-none, width=narrow | light | `DeskTaskList/platform-desktop__state-find-none__width-narrow.light.png` |
| platform=desktop, state=find-none, width=small | dark | `DeskTaskList/platform-desktop__state-find-none__width-small.dark.png` |
| platform=desktop, state=find-none, width=small | light | `DeskTaskList/platform-desktop__state-find-none__width-small.light.png` |
| platform=desktop, state=find-board, width=wide | dark | `DeskTaskList/platform-desktop__state-find-board__width-wide.dark.png` |
| platform=desktop, state=find-board, width=wide | light | `DeskTaskList/platform-desktop__state-find-board__width-wide.light.png` |
| platform=desktop, state=find-board, width=narrow | dark | `DeskTaskList/platform-desktop__state-find-board__width-narrow.dark.png` |
| platform=desktop, state=find-board, width=narrow | light | `DeskTaskList/platform-desktop__state-find-board__width-narrow.light.png` |
| platform=desktop, state=find-board, width=small | dark | `DeskTaskList/platform-desktop__state-find-board__width-small.dark.png` |
| platform=desktop, state=find-board, width=small | light | `DeskTaskList/platform-desktop__state-find-board__width-small.light.png` |
| platform=desktop, state=find-board-results, width=wide | dark | `DeskTaskList/platform-desktop__state-find-board-results__width-wide.dark.png` |
| platform=desktop, state=find-board-results, width=wide | light | `DeskTaskList/platform-desktop__state-find-board-results__width-wide.light.png` |
| platform=desktop, state=find-board-results, width=narrow | dark | `DeskTaskList/platform-desktop__state-find-board-results__width-narrow.dark.png` |
| platform=desktop, state=find-board-results, width=narrow | light | `DeskTaskList/platform-desktop__state-find-board-results__width-narrow.light.png` |
| platform=desktop, state=find-board-results, width=small | dark | `DeskTaskList/platform-desktop__state-find-board-results__width-small.dark.png` |
| platform=desktop, state=find-board-results, width=small | light | `DeskTaskList/platform-desktop__state-find-board-results__width-small.light.png` |
| platform=desktop, state=find-board-descriptions, width=wide | dark | `DeskTaskList/platform-desktop__state-find-board-descriptions__width-wide.dark.png` |
| platform=desktop, state=find-board-descriptions, width=wide | light | `DeskTaskList/platform-desktop__state-find-board-descriptions__width-wide.light.png` |
| platform=desktop, state=find-board-descriptions, width=narrow | dark | `DeskTaskList/platform-desktop__state-find-board-descriptions__width-narrow.dark.png` |
| platform=desktop, state=find-board-descriptions, width=narrow | light | `DeskTaskList/platform-desktop__state-find-board-descriptions__width-narrow.light.png` |
| platform=desktop, state=find-board-descriptions, width=small | dark | `DeskTaskList/platform-desktop__state-find-board-descriptions__width-small.dark.png` |
| platform=desktop, state=find-board-descriptions, width=small | light | `DeskTaskList/platform-desktop__state-find-board-descriptions__width-small.light.png` |
| platform=desktop, state=find-board-only-descriptions, width=wide | dark | `DeskTaskList/platform-desktop__state-find-board-only-descriptions__width-wide.dark.png` |
| platform=desktop, state=find-board-only-descriptions, width=wide | light | `DeskTaskList/platform-desktop__state-find-board-only-descriptions__width-wide.light.png` |
| platform=desktop, state=find-board-only-descriptions, width=narrow | dark | `DeskTaskList/platform-desktop__state-find-board-only-descriptions__width-narrow.dark.png` |
| platform=desktop, state=find-board-only-descriptions, width=narrow | light | `DeskTaskList/platform-desktop__state-find-board-only-descriptions__width-narrow.light.png` |
| platform=desktop, state=find-board-only-descriptions, width=small | dark | `DeskTaskList/platform-desktop__state-find-board-only-descriptions__width-small.dark.png` |
| platform=desktop, state=find-board-only-descriptions, width=small | light | `DeskTaskList/platform-desktop__state-find-board-only-descriptions__width-small.light.png` |
| platform=desktop, state=find-board-number, width=wide | dark | `DeskTaskList/platform-desktop__state-find-board-number__width-wide.dark.png` |
| platform=desktop, state=find-board-number, width=wide | light | `DeskTaskList/platform-desktop__state-find-board-number__width-wide.light.png` |
| platform=desktop, state=find-board-number, width=narrow | dark | `DeskTaskList/platform-desktop__state-find-board-number__width-narrow.dark.png` |
| platform=desktop, state=find-board-number, width=narrow | light | `DeskTaskList/platform-desktop__state-find-board-number__width-narrow.light.png` |
| platform=desktop, state=find-board-number, width=small | dark | `DeskTaskList/platform-desktop__state-find-board-number__width-small.dark.png` |
| platform=desktop, state=find-board-number, width=small | light | `DeskTaskList/platform-desktop__state-find-board-number__width-small.light.png` |
| platform=desktop, state=find-board-elsewhere, width=wide | dark | `DeskTaskList/platform-desktop__state-find-board-elsewhere__width-wide.dark.png` |
| platform=desktop, state=find-board-elsewhere, width=wide | light | `DeskTaskList/platform-desktop__state-find-board-elsewhere__width-wide.light.png` |
| platform=desktop, state=find-board-elsewhere, width=narrow | dark | `DeskTaskList/platform-desktop__state-find-board-elsewhere__width-narrow.dark.png` |
| platform=desktop, state=find-board-elsewhere, width=narrow | light | `DeskTaskList/platform-desktop__state-find-board-elsewhere__width-narrow.light.png` |
| platform=desktop, state=find-board-elsewhere, width=small | dark | `DeskTaskList/platform-desktop__state-find-board-elsewhere__width-small.dark.png` |
| platform=desktop, state=find-board-elsewhere, width=small | light | `DeskTaskList/platform-desktop__state-find-board-elsewhere__width-small.light.png` |
| platform=desktop, state=find-board-none, width=wide | dark | `DeskTaskList/platform-desktop__state-find-board-none__width-wide.dark.png` |
| platform=desktop, state=find-board-none, width=wide | light | `DeskTaskList/platform-desktop__state-find-board-none__width-wide.light.png` |
| platform=desktop, state=find-board-none, width=narrow | dark | `DeskTaskList/platform-desktop__state-find-board-none__width-narrow.dark.png` |
| platform=desktop, state=find-board-none, width=narrow | light | `DeskTaskList/platform-desktop__state-find-board-none__width-narrow.light.png` |
| platform=desktop, state=find-board-none, width=small | dark | `DeskTaskList/platform-desktop__state-find-board-none__width-small.dark.png` |
| platform=desktop, state=find-board-none, width=small | light | `DeskTaskList/platform-desktop__state-find-board-none__width-small.light.png` |
| platform=web, state=find, width=wide | dark | `DeskTaskList/platform-web__state-find__width-wide.dark.png` |
| platform=web, state=find, width=wide | light | `DeskTaskList/platform-web__state-find__width-wide.light.png` |
| platform=web, state=find, width=narrow | dark | `DeskTaskList/platform-web__state-find__width-narrow.dark.png` |
| platform=web, state=find, width=narrow | light | `DeskTaskList/platform-web__state-find__width-narrow.light.png` |
| platform=web, state=find, width=small | dark | `DeskTaskList/platform-web__state-find__width-small.dark.png` |
| platform=web, state=find, width=small | light | `DeskTaskList/platform-web__state-find__width-small.light.png` |
| platform=web, state=find-results, width=wide | dark | `DeskTaskList/platform-web__state-find-results__width-wide.dark.png` |
| platform=web, state=find-results, width=wide | light | `DeskTaskList/platform-web__state-find-results__width-wide.light.png` |
| platform=web, state=find-results, width=narrow | dark | `DeskTaskList/platform-web__state-find-results__width-narrow.dark.png` |
| platform=web, state=find-results, width=narrow | light | `DeskTaskList/platform-web__state-find-results__width-narrow.light.png` |
| platform=web, state=find-results, width=small | dark | `DeskTaskList/platform-web__state-find-results__width-small.dark.png` |
| platform=web, state=find-results, width=small | light | `DeskTaskList/platform-web__state-find-results__width-small.light.png` |
| platform=web, state=find-descriptions, width=wide | dark | `DeskTaskList/platform-web__state-find-descriptions__width-wide.dark.png` |
| platform=web, state=find-descriptions, width=wide | light | `DeskTaskList/platform-web__state-find-descriptions__width-wide.light.png` |
| platform=web, state=find-descriptions, width=narrow | dark | `DeskTaskList/platform-web__state-find-descriptions__width-narrow.dark.png` |
| platform=web, state=find-descriptions, width=narrow | light | `DeskTaskList/platform-web__state-find-descriptions__width-narrow.light.png` |
| platform=web, state=find-descriptions, width=small | dark | `DeskTaskList/platform-web__state-find-descriptions__width-small.dark.png` |
| platform=web, state=find-descriptions, width=small | light | `DeskTaskList/platform-web__state-find-descriptions__width-small.light.png` |
| platform=web, state=find-only-descriptions, width=wide | dark | `DeskTaskList/platform-web__state-find-only-descriptions__width-wide.dark.png` |
| platform=web, state=find-only-descriptions, width=wide | light | `DeskTaskList/platform-web__state-find-only-descriptions__width-wide.light.png` |
| platform=web, state=find-only-descriptions, width=narrow | dark | `DeskTaskList/platform-web__state-find-only-descriptions__width-narrow.dark.png` |
| platform=web, state=find-only-descriptions, width=narrow | light | `DeskTaskList/platform-web__state-find-only-descriptions__width-narrow.light.png` |
| platform=web, state=find-only-descriptions, width=small | dark | `DeskTaskList/platform-web__state-find-only-descriptions__width-small.dark.png` |
| platform=web, state=find-only-descriptions, width=small | light | `DeskTaskList/platform-web__state-find-only-descriptions__width-small.light.png` |
| platform=web, state=find-number, width=wide | dark | `DeskTaskList/platform-web__state-find-number__width-wide.dark.png` |
| platform=web, state=find-number, width=wide | light | `DeskTaskList/platform-web__state-find-number__width-wide.light.png` |
| platform=web, state=find-number, width=narrow | dark | `DeskTaskList/platform-web__state-find-number__width-narrow.dark.png` |
| platform=web, state=find-number, width=narrow | light | `DeskTaskList/platform-web__state-find-number__width-narrow.light.png` |
| platform=web, state=find-number, width=small | dark | `DeskTaskList/platform-web__state-find-number__width-small.dark.png` |
| platform=web, state=find-number, width=small | light | `DeskTaskList/platform-web__state-find-number__width-small.light.png` |
| platform=web, state=find-elsewhere, width=wide | dark | `DeskTaskList/platform-web__state-find-elsewhere__width-wide.dark.png` |
| platform=web, state=find-elsewhere, width=wide | light | `DeskTaskList/platform-web__state-find-elsewhere__width-wide.light.png` |
| platform=web, state=find-elsewhere, width=narrow | dark | `DeskTaskList/platform-web__state-find-elsewhere__width-narrow.dark.png` |
| platform=web, state=find-elsewhere, width=narrow | light | `DeskTaskList/platform-web__state-find-elsewhere__width-narrow.light.png` |
| platform=web, state=find-elsewhere, width=small | dark | `DeskTaskList/platform-web__state-find-elsewhere__width-small.dark.png` |
| platform=web, state=find-elsewhere, width=small | light | `DeskTaskList/platform-web__state-find-elsewhere__width-small.light.png` |
| platform=web, state=find-none, width=wide | dark | `DeskTaskList/platform-web__state-find-none__width-wide.dark.png` |
| platform=web, state=find-none, width=wide | light | `DeskTaskList/platform-web__state-find-none__width-wide.light.png` |
| platform=web, state=find-none, width=narrow | dark | `DeskTaskList/platform-web__state-find-none__width-narrow.dark.png` |
| platform=web, state=find-none, width=narrow | light | `DeskTaskList/platform-web__state-find-none__width-narrow.light.png` |
| platform=web, state=find-none, width=small | dark | `DeskTaskList/platform-web__state-find-none__width-small.dark.png` |
| platform=web, state=find-none, width=small | light | `DeskTaskList/platform-web__state-find-none__width-small.light.png` |
| platform=web, state=find-board, width=wide | dark | `DeskTaskList/platform-web__state-find-board__width-wide.dark.png` |
| platform=web, state=find-board, width=wide | light | `DeskTaskList/platform-web__state-find-board__width-wide.light.png` |
| platform=web, state=find-board, width=narrow | dark | `DeskTaskList/platform-web__state-find-board__width-narrow.dark.png` |
| platform=web, state=find-board, width=narrow | light | `DeskTaskList/platform-web__state-find-board__width-narrow.light.png` |
| platform=web, state=find-board, width=small | dark | `DeskTaskList/platform-web__state-find-board__width-small.dark.png` |
| platform=web, state=find-board, width=small | light | `DeskTaskList/platform-web__state-find-board__width-small.light.png` |
| platform=web, state=find-board-results, width=wide | dark | `DeskTaskList/platform-web__state-find-board-results__width-wide.dark.png` |
| platform=web, state=find-board-results, width=wide | light | `DeskTaskList/platform-web__state-find-board-results__width-wide.light.png` |
| platform=web, state=find-board-results, width=narrow | dark | `DeskTaskList/platform-web__state-find-board-results__width-narrow.dark.png` |
| platform=web, state=find-board-results, width=narrow | light | `DeskTaskList/platform-web__state-find-board-results__width-narrow.light.png` |
| platform=web, state=find-board-results, width=small | dark | `DeskTaskList/platform-web__state-find-board-results__width-small.dark.png` |
| platform=web, state=find-board-results, width=small | light | `DeskTaskList/platform-web__state-find-board-results__width-small.light.png` |
| platform=web, state=find-board-descriptions, width=wide | dark | `DeskTaskList/platform-web__state-find-board-descriptions__width-wide.dark.png` |
| platform=web, state=find-board-descriptions, width=wide | light | `DeskTaskList/platform-web__state-find-board-descriptions__width-wide.light.png` |
| platform=web, state=find-board-descriptions, width=narrow | dark | `DeskTaskList/platform-web__state-find-board-descriptions__width-narrow.dark.png` |
| platform=web, state=find-board-descriptions, width=narrow | light | `DeskTaskList/platform-web__state-find-board-descriptions__width-narrow.light.png` |
| platform=web, state=find-board-descriptions, width=small | dark | `DeskTaskList/platform-web__state-find-board-descriptions__width-small.dark.png` |
| platform=web, state=find-board-descriptions, width=small | light | `DeskTaskList/platform-web__state-find-board-descriptions__width-small.light.png` |
| platform=web, state=find-board-only-descriptions, width=wide | dark | `DeskTaskList/platform-web__state-find-board-only-descriptions__width-wide.dark.png` |
| platform=web, state=find-board-only-descriptions, width=wide | light | `DeskTaskList/platform-web__state-find-board-only-descriptions__width-wide.light.png` |
| platform=web, state=find-board-only-descriptions, width=narrow | dark | `DeskTaskList/platform-web__state-find-board-only-descriptions__width-narrow.dark.png` |
| platform=web, state=find-board-only-descriptions, width=narrow | light | `DeskTaskList/platform-web__state-find-board-only-descriptions__width-narrow.light.png` |
| platform=web, state=find-board-only-descriptions, width=small | dark | `DeskTaskList/platform-web__state-find-board-only-descriptions__width-small.dark.png` |
| platform=web, state=find-board-only-descriptions, width=small | light | `DeskTaskList/platform-web__state-find-board-only-descriptions__width-small.light.png` |
| platform=web, state=find-board-number, width=wide | dark | `DeskTaskList/platform-web__state-find-board-number__width-wide.dark.png` |
| platform=web, state=find-board-number, width=wide | light | `DeskTaskList/platform-web__state-find-board-number__width-wide.light.png` |
| platform=web, state=find-board-number, width=narrow | dark | `DeskTaskList/platform-web__state-find-board-number__width-narrow.dark.png` |
| platform=web, state=find-board-number, width=narrow | light | `DeskTaskList/platform-web__state-find-board-number__width-narrow.light.png` |
| platform=web, state=find-board-number, width=small | dark | `DeskTaskList/platform-web__state-find-board-number__width-small.dark.png` |
| platform=web, state=find-board-number, width=small | light | `DeskTaskList/platform-web__state-find-board-number__width-small.light.png` |
| platform=web, state=find-board-elsewhere, width=wide | dark | `DeskTaskList/platform-web__state-find-board-elsewhere__width-wide.dark.png` |
| platform=web, state=find-board-elsewhere, width=wide | light | `DeskTaskList/platform-web__state-find-board-elsewhere__width-wide.light.png` |
| platform=web, state=find-board-elsewhere, width=narrow | dark | `DeskTaskList/platform-web__state-find-board-elsewhere__width-narrow.dark.png` |
| platform=web, state=find-board-elsewhere, width=narrow | light | `DeskTaskList/platform-web__state-find-board-elsewhere__width-narrow.light.png` |
| platform=web, state=find-board-elsewhere, width=small | dark | `DeskTaskList/platform-web__state-find-board-elsewhere__width-small.dark.png` |
| platform=web, state=find-board-elsewhere, width=small | light | `DeskTaskList/platform-web__state-find-board-elsewhere__width-small.light.png` |
| platform=web, state=find-board-none, width=wide | dark | `DeskTaskList/platform-web__state-find-board-none__width-wide.dark.png` |
| platform=web, state=find-board-none, width=wide | light | `DeskTaskList/platform-web__state-find-board-none__width-wide.light.png` |
| platform=web, state=find-board-none, width=narrow | dark | `DeskTaskList/platform-web__state-find-board-none__width-narrow.dark.png` |
| platform=web, state=find-board-none, width=narrow | light | `DeskTaskList/platform-web__state-find-board-none__width-narrow.light.png` |
| platform=web, state=find-board-none, width=small | dark | `DeskTaskList/platform-web__state-find-board-none__width-small.dark.png` |
| platform=web, state=find-board-none, width=small | light | `DeskTaskList/platform-web__state-find-board-none__width-small.light.png` |

## Shared components

- **DeskShell** (width={{shellWidth}}, theme={{theme}}, platform={{platform}}, bots=populated, workspaces=shared, workspaces-active=true)
- **DeskWorkspaceBar** (width={{shellWidth}}, theme={{theme}}, platform={{platform}}, tab=tasks, menu={{barMenu}}, workspace={{barWorkspace}}, primary={{barPrimary}}, offline={{barOffline}}, sync={{barSync}}, guest={{guest}})
- **StatusPicker** (theme={{theme}}, state=filter, placed=true)
- **AssigneePicker** (theme={{theme}}, state=filter, placed=true)
- **LabelPicker** (theme={{theme}}, state=filter, placed=true)
- **MarkIcon** (theme={{theme}}, platform=desk, who=claude, letter=, size=14)
- **LabelPicker** (theme={{theme}}, state=open, labels=Bug,Safari, toggled=Checkout, suggested=Checkout,Accessibility, placed=true)
- **AssigneePicker** (theme={{theme}}, state=other, placed=true)
- **MarkIcon** (theme={{theme}}, platform=desk, who={{r.assignee.who}}, letter={{r.assignee.letter}}, size=20)
- **MarkIcon** (theme={{theme}}, platform=desk, who={{c.who.who}}, letter={{c.who.letter}}, size=18)
- **MarkIcon** (theme={{theme}}, platform=desk, who={{r.assignee.who}}, letter={{r.assignee.letter}}, size=18)
- **MarkIcon** (theme={{theme}}, platform=desk, who=claude, letter=, size=14)
- **AssigneePicker** (theme={{theme}}, state=several, placed=true)
- **LabelPicker** (theme={{theme}}, state=selection, placed=true)
- **EmptyArt** (theme={{theme}}, shape={{blank.shape}})
- **AssigneePicker** (theme={{theme}}, state=confirm-several, placed=true)

## Token

`--elevation-`, `--elevation-composer-focus`, `--elevation-lift`, `--elevation-modal`, `--elevation-overlay`, `--elevation-rest`, `--fg`, `--fg-muted`, `--fg-on-popover`, `--fg-on-primary`, `--fg-subtle`, `--fill-faint`, `--fill-hover`, `--fill-primary`, `--fill-primary-dim`, `--fill-regular`, `--fill-scrim`, `--fill-scrollbar-hover`, `--fill-segment-on`, `--fill-selected`, `--fill-strong`, `--font-sans`, `--label-blue`, `--label-gray`, `--label-green`, `--label-orange`, `--label-red`, `--label-teal`, `--label-violet`, `--label-yellow`, `--line`, `--line-control`, `--line-focus`, `--line-hair`, `--line-overlay`, `--line-overlay-divider`, `--radius-capsule`, `--radius-card`, `--radius-inner`, `--radius-panel`, `--radius-row`, `--status-attention`, `--surface-float`, `--surface-ground`, `--surface-pane`, `--surface-popover`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- component **DeskShell**
- if `{{showBar}}`
  - component **DeskWorkspaceBar**
- if `{{message}}`
  - header
    - h1 “Workspaces”
- main aria-label=“{{workspaceName}} Tasks”
  - if `{{hasTasks}}`
    - div role=“toolbar” aria-label=“Tasks”
      - nav aria-label=“Views”
        - each `{{views}}` as `v`
          - button aria-current=“{{v.on}}” type=“button”
            - if `{{v.lock}}`
              - span role=“img” aria-label=“Only you”
                - svg
            - “{{v.name}}”
            - if `{{v.count}}` “{{v.count}}”
          - if `{{v.menu}}`
            - button aria-label=“Actions for {{v.name}}” aria-expanded=“{{v.expanded}}” type=“button”
              - svg
          - if `{{v.actions}}`
            - div role=“menu” aria-label=“Actions for {{v.name}}”
              - each `{{v.actions}}` as `m`
                - if `{{m.line}}`
                  - div role=“separator”
                - button role=“menuitem” type=“button” “{{m.name}}”
      - if `{{more}}`
        - button aria-expanded=“{{moreOpen}}” type=“button”
          - “More”
          - svg
        - if `{{moreMenu}}`
          - div role=“menu” aria-label=“More Views”
            - each `{{moreMenu}}` as `m`
              - button role=“menuitem” type=“button”
                - “{{m.name}}”
                - if `{{m.lock}}`
                  - span role=“img” aria-label=“Only you”
                    - svg
      - if `{{canOwn}}`
        - button aria-label=“New View” aria-expanded=“{{formOpen}}” type=“button” title=“New View”
          - svg
        - if `{{form}}`
          - div role=“dialog” aria-label=“New View”
            - h2 “New View”
            - p “Keeps the filters, layout and sorting you see now.”
            - label
              - “Name”
              - “Payout bugs”
            - div role=“radiogroup” aria-label=“Who sees it”
              - “Who sees it”
              - each `{{who}}` as `w`
                - button role=“radio” aria-checked=“{{w.on}}” type=“button”
                  - “{{w.name}}”
                  - if `{{w.check}}`
                    - svg
            - button type=“button” “Cancel”
            - button type=“button” “Create View”
      - if `{{arranges}}`
        - if `{{canFind}}`
          - button aria-label=“Find in view” type=“button” title=“Find in view ⌘F”
            - svg
        - if `{{find}}`
          - div role=“search”
            - svg
            - input aria-label=“Find in view” type=“search” placeholder=“Find in view”
            - button aria-label=“Close Find in view” type=“button”
              - svg
        - button aria-expanded=“{{filterMenuOpen}}” type=“button”
          - svg
          - “Filter”
        - if `{{filterMenu}}`
          - div role=“menu” aria-label=“Filter”
            - each `{{filterMenu}}` as `m`
              - button role=“{{m.role}}” type=“button”
                - svg
                - “{{m.name}}”
                - if `{{m.submenu}}`
                  - svg
        - span role=“status” aria-label=“{{countLabel}}” “{{openCount}}”
        - div role=“radiogroup” aria-label=“Layout”
          - each `{{layouts}}` as `v`
            - button role=“radio” aria-label=“{{v.name}}” aria-checked=“{{v.on}}” type=“button” title=“{{v.name}}”
              - svg
        - button aria-expanded=“{{displayExpanded}}” type=“button” “Display”
      - if `{{readAll}}`
        - button type=“button” “Mark all as read”
    - if `{{secondRow}}`
      - div role=“toolbar” aria-label=“Filters”
        - each `{{filters}}` as `f`
          - div role=“group” aria-label=“{{f.aria}}”
            - if `{{f.toggle}}` “{{f.label}}”
            - if `{{f.valued}}`
              - button aria-expanded=“{{f.expanded}}” type=“button”
                - “{{f.label}}”
                - each `{{f.values}}` as `v`
                  - if `{{v.match}}` “{{v.match}}”
                  - if `{{v.dot}}`
                  - if `{{v.s}}`
                    - svg
                  - “{{v.name}}”
            - button aria-label=“Clear the {{f.label}} filter” type=“button”
              - svg
          - if `{{f.statusOpen}}`
            - component **StatusPicker**
          - if `{{f.assigneeOpen}}`
            - component **AssigneePicker**
          - if `{{f.labelsOpen}}`
            - component **LabelPicker**
        - if `{{changed}}`
          - button type=“button” “Reset”
          - if `{{canOwn}}`
            - button type=“button” “{{saveName}}”
            - if `{{saveMenu}}`
              - button aria-label=“More ways to save” type=“button”
                - svg
    - if `{{findLine}}`
      - div role=“status”
        - if `{{findLine.none}}` “{{findLine.none}}”
        - each `{{findLine.more}}` as `m`
          - button type=“button” “{{m}}”
  - if `{{isList}}`
    - section aria-label=“Tasks”
      - if `{{onlyFinished}}`
        - p “{{onlyFinished}}”
      - each `{{groups}}` as `g`
        - section aria-label=“{{g.name}}”
          - h2
            - if `{{g.check}}`
              - span role=“checkbox” aria-label=“Select all in {{g.name}}” aria-checked=“{{g.checked}}”
                - svg
            - if `{{g.dot}}`
            - if `{{g.s}}`
              - svg
            - if `{{g.icon}}`
              - svg
            - “{{g.name}}”
            - “{{g.count}}”
            - if `{{g.note}}` “{{g.note}}”
          - ul
            - each `{{g.rows}}` as `r`
              - li
                - if `{{r.gap}}`
                - a aria-label=“{{r.aria}}” aria-current=“{{r.current}}”
                - if `{{r.toggle}}`
                  - button aria-label=“Sub-tasks of {{r.title}}” aria-expanded=“{{r.expanded}}” type=“button”
                    - svg
                - if `{{r.check}}`
                  - span role=“checkbox” aria-label=“Select {{r.key}}” aria-checked=“{{r.selected}}”
                    - if `{{r.selected}}`
                      - svg
                - if `{{r.task}}`
                  - span role=“img” aria-label=“{{r.p.label}}” title=“{{r.p.label}}”
                    - svg
                  - span aria-label=“{{r.keyLabel}}”
                    - each `{{r.keyMarks}}` as `h`
                      - “{{h.pre}}”
                      - mark “{{h.hit}}”
                    - “{{r.shownKey}}”
                - if `{{r.icon}}`
                  - svg
                - if `{{r.status}}`
                  - svg
                - if `{{r.parentTitle}}`
                  - “{{r.parentTitle}}”
                  - “›”
                - each `{{r.titleMarks}}` as `h`
                  - “{{h.pre}}”
                  - mark “{{h.hit}}”
                - “{{r.title}}”
                - if `{{r.news}}` “{{r.news}}”
                - if `{{r.about}}`
                  - each `{{r.about.marks}}` as `h`
                    - “{{h.pre}}”
                    - mark “{{h.hit}}”
                  - “{{r.about.tail}}”
                - if `{{r.idle}}`
                  - if `{{r.work}}`
                    - component **MarkIcon**
                    - “{{r.work.text}}”
                  - if `{{r.blocked}}`
                    - span role=“img” aria-label=“{{r.blocked}}” title=“{{r.blocked}}”
                      - svg
                      - “{{r.waits}}”
                  - if `{{r.subs}}`
                    - span aria-label=“Sub-tasks: {{r.subs}}” “{{r.subs}}”
                    - if `{{r.tip}}`
                      - span role=“tooltip”
                        - each `{{r.tip}}` as `q`
                          - svg
                          - “{{q.name}}”
                          - “{{q.count}}”
                  - each `{{r.labels}}` as `l`
                    - each `{{l.marks}}` as `h`
                      - “{{h.pre}}”
                      - mark “{{h.hit}}”
                    - “{{l.text}}”
                  - if `{{r.more}}`
                    - button aria-label=“{{r.moreLabel}}” type=“button” “{{r.more}}”
                    - if `{{r.moreOpen}}`
                      - span role=“tooltip”
                        - each `{{r.rest}}` as `l` “{{l.name}}”
                  - if `{{r.picker}}`
                    - component **LabelPicker**
                  - “{{r.due}}”
                - if `{{r.tagPlace}}`
                  - if `{{r.tag}}`
                    - button aria-label=“Change labels” type=“button”
                      - svg
                - if `{{r.active}}`
                  - button type=“button” “Assign…”
                  - button aria-label=“More” type=“button”
                    - svg
                - if `{{r.people}}`
                  - component **AssigneePicker**
                - if `{{r.assignee}}`
                  - component **MarkIcon**
                - if `{{r.nobody}}`
                  - svg role=“img” aria-label=“Unassigned”
                - if `{{r.asks}}`
                  - span role=“img” aria-label=“Needs you” title=“Needs you”
      - if `{{finished}}`
        - button aria-expanded=“false” type=“button”
          - “{{finished}}”
          - svg
  - if `{{isBoard}}`
    - section aria-label=“Kanban”
      - each `{{lanes}}` as `ln`
        - if `{{ln.name}}`
          - h2
            - button aria-label=“{{ln.name}}” aria-expanded=“true” type=“button”
              - svg
            - if `{{ln.p}}`
              - span role=“img” aria-label=“{{ln.p.label}}” title=“{{ln.p.label}}”
                - svg
            - “{{ln.name}}”
            - “{{ln.count}}”
        - each `{{ln.columns}}` as `c`
          - section aria-label=“{{c.name}}”
            - if `{{c.head}}`
              - h2
                - if `{{c.who}}`
                  - component **MarkIcon**
                - if `{{c.icon}}`
                  - svg
                - if `{{c.s}}`
                  - svg
                - if `{{c.dot}}`
                - “{{c.name}}”
                - “{{c.count}}”
                - if `{{c.add}}`
                  - button aria-label=“New Task in {{c.name}}” type=“button”
                    - svg
            - if `{{c.note}}`
              - p role=“note”
                - “{{c.note}}”
                - if `{{c.fix}}`
                  - button type=“button” “{{c.fix}}”
            - ul
              - each `{{c.cards}}` as `r`
                - li
                  - if `{{r.gap}}`
                  - if `{{r.key}}`
                    - a aria-label=“{{r.aria}}” aria-current=“{{r.current}}”
                    - if `{{r.ranked}}`
                      - span role=“img” aria-label=“{{r.p.label}}” title=“{{r.p.label}}”
                        - svg
                    - each `{{r.keyMarks}}` as `h`
                      - “{{h.pre}}”
                      - mark “{{h.hit}}”
                    - “{{r.shownKey}}”
                    - if `{{r.parentTitle}}`
                      - svg
                      - “{{r.parentTitle}}”
                    - if `{{r.assignee}}`
                      - component **MarkIcon**
                    - if `{{r.nobody}}`
                      - svg role=“img” aria-label=“Unassigned”
                    - if `{{r.live}}`
                      - if `{{r.asks}}`
                        - span role=“img” aria-label=“Needs you” title=“Needs you”
                    - each `{{r.titleMarks}}` as `h`
                      - “{{h.pre}}”
                      - mark “{{h.hit}}”
                    - “{{r.title}}”
                    - if `{{r.about}}`
                      - each `{{r.about.marks}}` as `h`
                        - “{{h.pre}}”
                        - mark “{{h.hit}}”
                      - “{{r.about.tail}}”
                    - if `{{r.hasFacts}}`
                      - each `{{r.labels}}` as `l`
                        - each `{{l.marks}}` as `h`
                          - “{{h.pre}}”
                          - mark “{{h.hit}}”
                        - “{{l.text}}”
                      - if `{{r.more}}`
                        - button aria-label=“{{r.moreLabel}}” type=“button” “{{r.more}}”
                        - if `{{r.moreOpen}}`
                          - span role=“tooltip”
                            - each `{{r.rest}}` as `l` “{{l.name}}”
                      - if `{{r.due}}` “{{r.due}}”
                      - if `{{r.work}}`
                        - component **MarkIcon**
                        - “{{r.work.text}}”
                      - if `{{r.blocked}}`
                        - span role=“img” aria-label=“{{r.blocked}}” title=“{{r.blocked}}”
                          - svg
                          - “{{r.waits}}”
                      - if `{{r.subs}}`
                        - span aria-label=“Sub-tasks: {{r.subs}}” “{{r.subs}}”
                        - if `{{r.tip}}`
                          - span role=“tooltip”
                            - each `{{r.tip}}` as `q`
                              - svg
                              - “{{q.name}}”
                              - “{{q.count}}”
                    - if `{{r.stack}}`
                      - span aria-label=“{{r.stack}} Tasks” “{{r.stack}}”
                  - if `{{r.menu}}`
                    - div role=“menu” aria-label=“{{r.key}}”
                      - each `{{r.menu}}` as `m`
                        - if `{{m.line}}`
                          - div role=“separator”
                        - button role=“menuitem” aria-expanded=“{{m.open}}” type=“button”
                          - “{{m.name}}”
                          - kbd “{{m.key}}”
                          - if `{{m.more}}`
                            - svg
                      - div role=“menu” aria-label=“Move to”
                        - each `{{targets}}` as `m`
                          - if `{{m.line}}`
                            - div role=“separator”
                          - button role=“menuitemradio” aria-checked=“{{m.on}}” type=“button”
                            - svg
                            - “{{m.name}}”
                            - if `{{m.on}}`
                              - svg
      - if `{{thumb}}`
      - if `{{closedColumns}}`
        - div role=“group” aria-label=“Finished”
          - each `{{closedColumns}}` as `z`
            - button aria-label=“{{z.name}}, {{z.count}} Tasks{{z.found}}, show column” aria-expanded=“false” type=“button”
              - svg
              - “{{z.name}}”
              - “{{z.count}}”
  - if `{{display}}`
    - div role=“menu” aria-label=“Display”
      - each `{{display}}` as `d`
        - button role=“menuitem” aria-expanded=“{{d.open}}” type=“button”
          - “{{d.name}}”
          - “{{d.value}}”
          - svg
      - div role=“menu” aria-label=“{{choices.name}}”
        - each `{{choices.items}}` as `m`
          - if `{{m.line}}`
            - div role=“separator”
          - button role=“{{choices.role}}” aria-checked=“{{m.on}}” type=“button”
            - “{{m.name}}”
            - “{{m.note}}”
            - if `{{m.on}}`
              - svg
  - if `{{bulk}}`
    - div role=“toolbar” aria-label=“Selected Tasks”
      - “8 selected”
      - each `{{bulk}}` as `b`
        - button aria-expanded=“{{b.open}}” type=“button”
          - “{{b.name}}”
          - kbd “{{b.key}}”
        - if `{{b.people}}`
          - component **AssigneePicker**
        - if `{{b.labels}}`
          - component **LabelPicker**
      - button aria-label=“Clear selection” type=“button”
        - svg
  - if `{{keyHint}}`
    - “Moving PAY-41”
    - “Arrow keys move it”
    - “↵ drops it”
    - “Esc puts it back”
  - if `{{toast}}`
    - div role=“status”
      - “{{toast.text}}”
      - if `{{toast.detail}}` “{{toast.detail}}”
      - if `{{toast.undo}}`
        - button type=“button”
          - “Undo”
          - kbd “⌘Z”
      - button aria-label=“Close message” type=“button”
        - svg
  - if `{{blank}}`
    - section aria-label=“{{blank.title}}”
      - if `{{blank.shape}}`
        - component **EmptyArt**
      - h2 “{{blank.title}}”
      - p “{{blank.text}}”
      - if `{{blank.note}}`
        - p “{{blank.note}}”
      - if `{{blank.buttons}}`
        - each `{{blank.buttons}}` as `b`
          - button type=“button” “{{b.name}}”
  - if `{{skeleton}}`
    - section aria-label=“Loading Tasks”
      - if `{{slow}}`
        - p role=“status”
          - “Still loading Payments. The connection is slow.”
          - button type=“button” “Try again”
      - if `{{quick}}`
      - each `{{skeleton}}` as `k`
- if `{{ask}}`
  - component **AssigneePicker**

## Copy

### Template

- “Workspaces”
- “{{workspaceName}} Tasks”
- “Tasks”
- “Views”
- “Only you”
- “Actions for {{v.name}}”
- “More”
- “More Views”
- “New View”
- “Keeps the filters, layout and sorting you see now.”
- “Name”
- “Payout bugs”
- “Who sees it”
- “Cancel”
- “Create View”
- “Find in view”
- “Find in view ⌘F”
- “Close Find in view”
- “Filter”
- “Layout”
- “Display”
- “Mark all as read”
- “Filters”
- “Clear the {{f.label}} filter”
- “Reset”
- “More ways to save”
- “Select all in {{g.name}}”
- “Sub-tasks of {{r.title}}”
- “Select {{r.key}}”
- “›”
- “Sub-tasks: {{r.subs}}”
- “Change labels”
- “Assign…”
- “Unassigned”
- “Needs you”
- “Kanban”
- “New Task in {{c.name}}”
- “{{r.stack}} Tasks”
- “Move to”
- “Finished”
- “{{z.name}}, {{z.count}} Tasks{{z.found}}, show column”
- “Selected Tasks”
- “8 selected”
- “Clear selection”
- “Moving PAY-41”
- “Arrow keys move it”
- “↵ drops it”
- “Esc puts it back”
- “Undo”
- “⌘Z”
- “Close message”
- “Loading Tasks”
- “Still loading Payments. The connection is slow.”
- “Try again”

### Script (default data and state-switched copy)

- “One place for your team’s work”
- “A Workspace keeps your Tasks, Documents and Designs together.”
- “New Workspace”
- “Your server has no Workspaces”
- “Ask whoever runs it to update it. Your agents, Bots and Spaces work as before.”
- “You are offline”
- “Your Workspaces come back with the connection. Agents on this computer keep running.”
- “Try again”
- “Your Workspaces did not load”
- “Sigo did not get an answer. Nothing is lost.”
- “This version of Sigo can no longer sync. Changes you made are kept on this device, and you can copy them after the update.”
- “Update Sigo to open Payments”
- “Reload”
- “Update”
- “Downloading Sigo 0.2.0, 45%”
- “Sigo 0.2.0 is ready”
- “Restart”
- “Your server is being updated”
- “This version of Sigo is newer than your server. Payments opens by itself once the server is updated.”
- “provider secret”
- “M”
- “0Z”
- “M8 8L8”
- “A”
- “Z”
- “Backlog”
- “Todo”
- “Next up”
- “In progress”
- “In review”
- “Changes requested”
- “Staging”
- “Done”
- “Canceled”
- “Duplicate”
- “M5.2 8.3l1.9 1.9 3.7-4.1”
- “M5.9 5.9l4.2 4.2M10.1 5.9l-4.2 4.2”
- “Urgent”
- “High”
- “Medium”
- “Low”
- “No priority”
- “You”
- “Sentry on-call”
- “PR acceptance”
- “Needs reproduction on a physical iPhone or iPad”
- “Tech debt”
- “Bug”
- “Feature”
- “Improvement”
- “Refund flow for partial captures”
- “Safari checkout fixes”
- “Move invoices to the new PDF renderer”
- “Refund one line of an order”
- “SIGO-”
- “PAY-”
- “Checkout”
- “Leen”
- “Overdue”
- “Assigned to”
- “, your Bot”
- “Unassigned”
- “Claude Code on”
- “, started”
- “Gets its number when you are online”
- “Waiting on”
- “, needs you”
- “Mei”
- “Infra”
- “Rotate webhook signing secrets”
- “Send payout receipts in the merchant’s language”
- “Instant payouts”
- “Show 3-D Secure errors next to the card field”
- “Payments v2”
- “Update pricing copy”
- “Dec 18”
- “Copy”
- “Retry webhook deliveries with backoff”
- “Fix Safari pay click”
- “Iris”
- “Dec 29”
- “Safari”
- “Leen’s MacBook”
- “Payouts”
- “Refund”
- “Apple Pay on web checkout”
- “Jan 8”
- “Safari 16 Apple Pay sheet fallback”
- “Reconcile failed payouts”
- “PAY-39”
- “Remove the legacy coupon table”
- “Saved cards for returning customers”
- “Audit payout CSV export”
- “PAY-44”
- “Show the card brand while typing”
- “Show how much is left to refund”
- “Keep the old invoice numbers when a PDF is made again”
- “Checkout button redesign”
- “Accessibility”
- “Triage”
- “Check the pay window with pop-ups blocked”
- “Reproduce the reports on Safari 16 and 17”
- “Reproduce in Safari 17 with a WebKit trace”
- “Refund a whole order”
- “Read the saved card aloud in the card menu”
- “Move webhooks to the new queue”
- “Webhook queue”
- “Download the payout report by month”
- “Pay button text wraps in German”
- “Bugs”
- “Receipts arrive twice after a webhook retry”
- “Remove the old deploy script”
- “Archive the 2024 invoices”
- “Support Safari 15”
- “Try the headless browser renderer”
- “Keep both renderers behind a switch”
- “Refund fails when two cards paid”
- “Any started”
- “Each provider signs its events with a key of its own.”
- “… no payout has used it since March.”
- “… as soon as a payout fails at the bank, and again an hour later.”
- “… the second refund is taken from the next payout.”
- “No Tasks match “”
- “more in descriptions”
- “more in All tasks”
- “Search all Workspaces”
- “M2.5 4.5h11v7h-11zM2.5 7h11”
- “M9 1.75L4 9h4l-1 5.25L12 7H8z”
- “M3 4h10M3 8h10M3 12h10”
- “No labels”
- “Checkout runbook”
- “M3 2.500h7.500a2 2 0 0 1 2 2v9H5a2 2 0 0 1-2-2zM3 11.500a2 2 0 0 1 2-2h7.500”
- “Incident log”
- “M4 1.750h5l3 3v9.500H4zM9 1.750v3h3”
- “, Document,”
- “Needs you”
- “Mei gave it to you”
- “Claude Code delivered a result for your review”
- “Mei: @zio-314 can you check this in Safari 17.2?”
- “New”
- “Leen via Codex: Partial refunds now keep the original fee.”
- “Ana: The second outage of Dec 9 is missing.”
- “Ana: The new prices start on January 1, not December 31.”
- “No Project”
- “M3.5 8.5 6.5 11.5 12.5 4.5”
- “M4 8h8”
- “Moves to Next up”
- “Move to”
- “Priority”
- “P”
- “Assignee”
- “Labels”
- “L”
- “Due date”
- “D”
- “Project”
- “Copy link”
- “⌘L”
- “Make a copy”
- “Earlier versions”
- “Delete”
- “Moves to In review”
- “Sorted by priority”
- “Sort by hand”
- “Moves to In progress”
- “Assigns 3 Tasks to Leen”
- “This Project is finished”
- “Moves to Instant payouts”
- “Swaps Bug for Improvement”
- “Status”
- “Me”
- “any of”
- “none of”
- “Deleted label”
- “Has sub-tasks”
- “M8 2.250a5.750 5.750 0 1 0 0 11.500a5.750 5.750 0 0 0 0-11.500M8 5v3l2 1.500”
- “M8 3a2.600 2.600 0 1 1 0 5.200A2.600 2.600 0 0 1 8 3zM3.200 13.500a4.800 4.800 0 0 1 9.600 0”
- “M2.500 3.500v4l6 6 5-5-6-6h-4z”
- “M2.500 4.500h11v7h-11zM2.500 7h11”
- “M3 13v-3M8 13V7M13 13V3”
- “M3.500 3.500h9a1 1 0 0 1 1 1v8a1 1 0 0 1-1 1h-9a1 1 0 0 1-1-1v-8a1 1 0 0 1 1-1zM2.500 7h11M5.500 2v3M10.500 2v3”
- “M3 3.500h10M5.500 3.500v9M5.500 8h7.500M5.500 12.500h7.500”
- “Facts”
- “Sub-tasks”
- “Sort by”
- “Columns”
- “Swimlanes”
- “None”
- “Group by”
- “By hand”
- “Nested”
- “Finished”
- “Folded”
- “Sub-tasks done”
- “Blocked”
- “Agent”
- “Links”
- “Last change”
- “under their parent”
- “Flat”
- “one row each”
- “Hidden”
- “Created”
- “All tasks”
- “My tasks”
- “Active”
- “Updates”
- “Open bugs”
- “Checkout launch”
- “My week”
- “PAY-38 moved to Done”
- “PAY-41 moved to In progress”
- “That View is not available”
- “It was deleted, or only its creator can see it.”
- “PAY-40 and 5 sub-tasks deleted”
- “Triage was not added to PAY-41”
- “Mei deleted that label. Your other changes were saved.”
- “Not undone”
- “Mei changed the labels of PAY-41 after you did.”
- “What needs to be done?”
- “Write it down, then assign it to someone or to a Bot.”
- “New Task”
- “Import from GitHub…”
- “Nothing new”
- “What is new on Tasks and Documents you follow shows up here.”
- “No Tasks match”
- “Nothing in Staging has the label Bug.”
- “Clear filters”
- “This View looks for a deleted label”
- “Pick another label, or clear the filter.”
- “Design Crit”
- “Payments”
- “Edit View…”
- “Move left”
- “Move right”
- “Delete View”
- “Only me”
- “Everyone in Payments”
- “Save as View…”
- “Save”
- “List”
- “Kanban”
- “M3 2.750h2v10.500H3zM7 2.750h2v7H7zM11 2.750h2v9h-2z”
- “Tasks”
- “No open Task has Triage. These are finished.”
- “Show”
- “Assign…”
- “S”
- “Meta+Backspace”
