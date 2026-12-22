<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · Task detail (DeskTaskDetail)

- Source: [DeskTaskDetail.dc.html](../DeskTaskDetail.dc.html)
- Source hash: `sha256:4bc001e7cc64a479`
- Page title: Desktop · Task detail
- Group: Desktop / Web
- Preview size: 1440 × 900
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "light" |
| `platform` | enum | desktop / web | "desktop" |
| `state` | enum | planned / blocked / running / parent / failed / reviewer / teammate / changes / accepted / offline / menu / deleted / co-editing / owner-cleared / guest / history / slash / uploading / project / project-menu / sub-task / sub-tasks / hide-completed / progress-tip / all-canceled / direct-done / all-done / composer / composer-first / paste-preview / paste-limit / paste-created / drag-order / drag-nest / closed / canceled / closed-limit / completed-all / sub-task-deleted / undo-conflict / convert / converted / convert-conflict / guest-sub-tasks / siblings / deep / parent-picker / moved-project / deleted-with-parent / deleted-no-restore / offline-top-level / offline-no-project / labels / guest-labels / label-picker / labels-changed / labels-undo-refused / label-not-added / agent-labels / status-menu | "reviewer" |
| `width` | enum | wide / narrow | "wide" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| state=project / project-menu / sub-task, width=wide / narrow, platform=desktop | desktop | partial | 1 |
| state=project / project-menu / sub-task, width=wide / narrow, platform=web | web | partial | 1 |
| state=planned / blocked / running / failed / reviewer / teammate / changes / accepted / offline / menu, platform=desktop, width=wide | desktop | partial | 1 |
| state=planned / blocked / running / failed / reviewer / teammate / changes / accepted / offline / menu, platform=web, width=wide | web | partial | 1 |
| state=deleted / owner-cleared / guest, platform=desktop, width=wide | desktop | partial | 1 |
| state=co-editing / history / slash / uploading, platform=desktop, width=wide | desktop | partial | 1 |
| state=deleted / owner-cleared / guest, platform=web, width=wide | web | partial | 1 |
| state=co-editing / history / slash / uploading, platform=web, width=wide | web | partial | 1 |
| state=reviewer / running / planned, platform=desktop, width=narrow | desktop | partial | 1 |
| state=convert / converted / convert-conflict, width=wide / narrow, platform=desktop | desktop | partial | 1 |
| state=direct-done / all-done / closed / canceled / completed-all, width=wide / narrow, platform=desktop | desktop | partial | 0 |
| state=closed-limit, width=wide / narrow, platform=desktop | desktop | partial | 0 |
| state=paste-preview / paste-limit / paste-created, width=wide / narrow, platform=desktop | desktop | partial | 2 |
| state=drag-order / drag-nest, width=wide / narrow, platform=desktop | desktop | partial | 1 |
| state=parent-picker / moved-project, width=wide / narrow, platform=desktop | desktop | partial | 0 |
| state=undo-conflict, width=wide / narrow, platform=desktop | desktop | partial | 0 |
| state=sub-task-deleted, width=wide / narrow, platform=desktop | desktop | partial | 0 |
| state=deleted-with-parent / deleted-no-restore, width=wide / narrow, platform=desktop | desktop | partial | 0 |
| state=offline-top-level / offline-no-project, width=wide / narrow, platform=desktop | desktop | partial | 0 |
| state=parent / sub-tasks / hide-completed / all-canceled / composer / composer-first / guest-sub-tasks / deep, width=wide / narrow, platform=desktop | desktop | partial | 1 |
| state=progress-tip / siblings, width=wide / narrow, platform=desktop | desktop | partial | 0 |
| state=convert / converted / convert-conflict, width=wide / narrow, platform=web | web | partial | 1 |
| state=direct-done / all-done / closed / canceled / completed-all, width=wide / narrow, platform=web | web | partial | 0 |
| state=closed-limit, width=wide / narrow, platform=web | web | partial | 0 |
| state=paste-preview / paste-limit / paste-created, width=wide / narrow, platform=web | web | partial | 2 |
| state=drag-order / drag-nest, width=wide / narrow, platform=web | web | partial | 1 |
| state=parent-picker / moved-project, width=wide / narrow, platform=web | web | partial | 0 |
| state=undo-conflict, width=wide / narrow, platform=web | web | partial | 0 |
| state=sub-task-deleted, width=wide / narrow, platform=web | web | partial | 0 |
| state=deleted-with-parent / deleted-no-restore, width=wide / narrow, platform=web | web | partial | 0 |
| state=offline-top-level / offline-no-project, width=wide / narrow, platform=web | web | partial | 0 |
| state=parent / sub-tasks / hide-completed / all-canceled / composer / composer-first / guest-sub-tasks / deep, width=wide / narrow, platform=web | web | partial | 1 |
| state=progress-tip / siblings, width=wide / narrow, platform=web | web | partial | 0 |
| state=labels / guest-labels / label-picker / labels-changed / labels-undo-refused / label-not-added, width=wide / narrow, platform=desktop | desktop | not-started | 0 |
| state=status-menu, width=wide / narrow, platform=desktop | desktop | partial | 1 |
| state=agent-labels, width=wide / narrow, platform=desktop | desktop | partial | 0 |
| state=label-not-added, width=wide / narrow, platform=web | web | partial | 1 |
| state=labels / guest-labels / label-picker / labels-changed / labels-undo-refused, width=wide / narrow, platform=web | web | not-started | 0 |
| state=status-menu, width=wide / narrow, platform=web | web | partial | 1 |
| state=agent-labels, width=wide / narrow, platform=web | web | partial | 0 |
| state=labels / guest-labels, platform=web, width=wide / narrow | web | partial | 0 |
| state=label-picker, platform=web, width=wide | web | partial | 0 |
| state=labels, platform=desktop, width=wide / narrow | desktop | partial | 0 |
| state=label-picker, platform=desktop, width=wide | desktop | partial | 0 |

State screenshots (run `pnpm design:render DeskTaskDetail` into `docs/design/export/DeskTaskDetail/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| platform=desktop, state=project, width=wide | dark | `DeskTaskDetail/platform-desktop__state-project__width-wide.dark.png` |
| platform=desktop, state=project, width=wide | light | `DeskTaskDetail/platform-desktop__state-project__width-wide.light.png` |
| platform=desktop, state=project, width=narrow | dark | `DeskTaskDetail/platform-desktop__state-project__width-narrow.dark.png` |
| platform=desktop, state=project, width=narrow | light | `DeskTaskDetail/platform-desktop__state-project__width-narrow.light.png` |
| platform=desktop, state=project-menu, width=wide | dark | `DeskTaskDetail/platform-desktop__state-project-menu__width-wide.dark.png` |
| platform=desktop, state=project-menu, width=wide | light | `DeskTaskDetail/platform-desktop__state-project-menu__width-wide.light.png` |
| platform=desktop, state=project-menu, width=narrow | dark | `DeskTaskDetail/platform-desktop__state-project-menu__width-narrow.dark.png` |
| platform=desktop, state=project-menu, width=narrow | light | `DeskTaskDetail/platform-desktop__state-project-menu__width-narrow.light.png` |
| platform=desktop, state=sub-task, width=wide | dark | `DeskTaskDetail/platform-desktop__state-sub-task__width-wide.dark.png` |
| platform=desktop, state=sub-task, width=wide | light | `DeskTaskDetail/platform-desktop__state-sub-task__width-wide.light.png` |
| platform=desktop, state=sub-task, width=narrow | dark | `DeskTaskDetail/platform-desktop__state-sub-task__width-narrow.dark.png` |
| platform=desktop, state=sub-task, width=narrow | light | `DeskTaskDetail/platform-desktop__state-sub-task__width-narrow.light.png` |
| platform=web, state=project, width=wide | dark | `DeskTaskDetail/platform-web__state-project__width-wide.dark.png` |
| platform=web, state=project, width=wide | light | `DeskTaskDetail/platform-web__state-project__width-wide.light.png` |
| platform=web, state=project, width=narrow | dark | `DeskTaskDetail/platform-web__state-project__width-narrow.dark.png` |
| platform=web, state=project, width=narrow | light | `DeskTaskDetail/platform-web__state-project__width-narrow.light.png` |
| platform=web, state=project-menu, width=wide | dark | `DeskTaskDetail/platform-web__state-project-menu__width-wide.dark.png` |
| platform=web, state=project-menu, width=wide | light | `DeskTaskDetail/platform-web__state-project-menu__width-wide.light.png` |
| platform=web, state=project-menu, width=narrow | dark | `DeskTaskDetail/platform-web__state-project-menu__width-narrow.dark.png` |
| platform=web, state=project-menu, width=narrow | light | `DeskTaskDetail/platform-web__state-project-menu__width-narrow.light.png` |
| platform=web, state=sub-task, width=wide | dark | `DeskTaskDetail/platform-web__state-sub-task__width-wide.dark.png` |
| platform=web, state=sub-task, width=wide | light | `DeskTaskDetail/platform-web__state-sub-task__width-wide.light.png` |
| platform=web, state=sub-task, width=narrow | dark | `DeskTaskDetail/platform-web__state-sub-task__width-narrow.dark.png` |
| platform=web, state=sub-task, width=narrow | light | `DeskTaskDetail/platform-web__state-sub-task__width-narrow.light.png` |
| platform=desktop, state=planned, width=wide | dark | `DeskTaskDetail/platform-desktop__state-planned__width-wide.dark.png` |
| platform=desktop, state=planned, width=wide | light | `DeskTaskDetail/platform-desktop__state-planned__width-wide.light.png` |
| platform=desktop, state=blocked, width=wide | dark | `DeskTaskDetail/platform-desktop__state-blocked__width-wide.dark.png` |
| platform=desktop, state=blocked, width=wide | light | `DeskTaskDetail/platform-desktop__state-blocked__width-wide.light.png` |
| platform=desktop, state=running, width=wide | dark | `DeskTaskDetail/platform-desktop__state-running__width-wide.dark.png` |
| platform=desktop, state=running, width=wide | light | `DeskTaskDetail/platform-desktop__state-running__width-wide.light.png` |
| platform=desktop, state=failed, width=wide | dark | `DeskTaskDetail/platform-desktop__state-failed__width-wide.dark.png` |
| platform=desktop, state=failed, width=wide | light | `DeskTaskDetail/platform-desktop__state-failed__width-wide.light.png` |
| platform=desktop, state=reviewer, width=wide | dark | `DeskTaskDetail/platform-desktop__state-reviewer__width-wide.dark.png` |
| platform=desktop, state=reviewer, width=wide | light | `DeskTaskDetail/platform-desktop__state-reviewer__width-wide.light.png` |
| platform=desktop, state=teammate, width=wide | dark | `DeskTaskDetail/platform-desktop__state-teammate__width-wide.dark.png` |
| platform=desktop, state=teammate, width=wide | light | `DeskTaskDetail/platform-desktop__state-teammate__width-wide.light.png` |
| platform=desktop, state=changes, width=wide | dark | `DeskTaskDetail/platform-desktop__state-changes__width-wide.dark.png` |
| platform=desktop, state=changes, width=wide | light | `DeskTaskDetail/platform-desktop__state-changes__width-wide.light.png` |
| platform=desktop, state=accepted, width=wide | dark | `DeskTaskDetail/platform-desktop__state-accepted__width-wide.dark.png` |
| platform=desktop, state=accepted, width=wide | light | `DeskTaskDetail/platform-desktop__state-accepted__width-wide.light.png` |
| platform=desktop, state=offline, width=wide | dark | `DeskTaskDetail/platform-desktop__state-offline__width-wide.dark.png` |
| platform=desktop, state=offline, width=wide | light | `DeskTaskDetail/platform-desktop__state-offline__width-wide.light.png` |
| platform=desktop, state=menu, width=wide | dark | `DeskTaskDetail/platform-desktop__state-menu__width-wide.dark.png` |
| platform=desktop, state=menu, width=wide | light | `DeskTaskDetail/platform-desktop__state-menu__width-wide.light.png` |
| platform=web, state=planned, width=wide | dark | `DeskTaskDetail/platform-web__state-planned__width-wide.dark.png` |
| platform=web, state=planned, width=wide | light | `DeskTaskDetail/platform-web__state-planned__width-wide.light.png` |
| platform=web, state=blocked, width=wide | dark | `DeskTaskDetail/platform-web__state-blocked__width-wide.dark.png` |
| platform=web, state=blocked, width=wide | light | `DeskTaskDetail/platform-web__state-blocked__width-wide.light.png` |
| platform=web, state=running, width=wide | dark | `DeskTaskDetail/platform-web__state-running__width-wide.dark.png` |
| platform=web, state=running, width=wide | light | `DeskTaskDetail/platform-web__state-running__width-wide.light.png` |
| platform=web, state=failed, width=wide | dark | `DeskTaskDetail/platform-web__state-failed__width-wide.dark.png` |
| platform=web, state=failed, width=wide | light | `DeskTaskDetail/platform-web__state-failed__width-wide.light.png` |
| platform=web, state=reviewer, width=wide | dark | `DeskTaskDetail/platform-web__state-reviewer__width-wide.dark.png` |
| platform=web, state=reviewer, width=wide | light | `DeskTaskDetail/platform-web__state-reviewer__width-wide.light.png` |
| platform=web, state=teammate, width=wide | dark | `DeskTaskDetail/platform-web__state-teammate__width-wide.dark.png` |
| platform=web, state=teammate, width=wide | light | `DeskTaskDetail/platform-web__state-teammate__width-wide.light.png` |
| platform=web, state=changes, width=wide | dark | `DeskTaskDetail/platform-web__state-changes__width-wide.dark.png` |
| platform=web, state=changes, width=wide | light | `DeskTaskDetail/platform-web__state-changes__width-wide.light.png` |
| platform=web, state=accepted, width=wide | dark | `DeskTaskDetail/platform-web__state-accepted__width-wide.dark.png` |
| platform=web, state=accepted, width=wide | light | `DeskTaskDetail/platform-web__state-accepted__width-wide.light.png` |
| platform=web, state=offline, width=wide | dark | `DeskTaskDetail/platform-web__state-offline__width-wide.dark.png` |
| platform=web, state=offline, width=wide | light | `DeskTaskDetail/platform-web__state-offline__width-wide.light.png` |
| platform=web, state=menu, width=wide | dark | `DeskTaskDetail/platform-web__state-menu__width-wide.dark.png` |
| platform=web, state=menu, width=wide | light | `DeskTaskDetail/platform-web__state-menu__width-wide.light.png` |
| platform=desktop, state=deleted, width=wide | dark | `DeskTaskDetail/platform-desktop__state-deleted__width-wide.dark.png` |
| platform=desktop, state=deleted, width=wide | light | `DeskTaskDetail/platform-desktop__state-deleted__width-wide.light.png` |
| platform=desktop, state=owner-cleared, width=wide | dark | `DeskTaskDetail/platform-desktop__state-owner-cleared__width-wide.dark.png` |
| platform=desktop, state=owner-cleared, width=wide | light | `DeskTaskDetail/platform-desktop__state-owner-cleared__width-wide.light.png` |
| platform=desktop, state=guest, width=wide | dark | `DeskTaskDetail/platform-desktop__state-guest__width-wide.dark.png` |
| platform=desktop, state=guest, width=wide | light | `DeskTaskDetail/platform-desktop__state-guest__width-wide.light.png` |
| platform=desktop, state=co-editing, width=wide | dark | `DeskTaskDetail/platform-desktop__state-co-editing__width-wide.dark.png` |
| platform=desktop, state=co-editing, width=wide | light | `DeskTaskDetail/platform-desktop__state-co-editing__width-wide.light.png` |
| platform=desktop, state=history, width=wide | dark | `DeskTaskDetail/platform-desktop__state-history__width-wide.dark.png` |
| platform=desktop, state=history, width=wide | light | `DeskTaskDetail/platform-desktop__state-history__width-wide.light.png` |
| platform=desktop, state=slash, width=wide | dark | `DeskTaskDetail/platform-desktop__state-slash__width-wide.dark.png` |
| platform=desktop, state=slash, width=wide | light | `DeskTaskDetail/platform-desktop__state-slash__width-wide.light.png` |
| platform=desktop, state=uploading, width=wide | dark | `DeskTaskDetail/platform-desktop__state-uploading__width-wide.dark.png` |
| platform=desktop, state=uploading, width=wide | light | `DeskTaskDetail/platform-desktop__state-uploading__width-wide.light.png` |
| platform=web, state=deleted, width=wide | dark | `DeskTaskDetail/platform-web__state-deleted__width-wide.dark.png` |
| platform=web, state=deleted, width=wide | light | `DeskTaskDetail/platform-web__state-deleted__width-wide.light.png` |
| platform=web, state=owner-cleared, width=wide | dark | `DeskTaskDetail/platform-web__state-owner-cleared__width-wide.dark.png` |
| platform=web, state=owner-cleared, width=wide | light | `DeskTaskDetail/platform-web__state-owner-cleared__width-wide.light.png` |
| platform=web, state=guest, width=wide | dark | `DeskTaskDetail/platform-web__state-guest__width-wide.dark.png` |
| platform=web, state=guest, width=wide | light | `DeskTaskDetail/platform-web__state-guest__width-wide.light.png` |
| platform=web, state=co-editing, width=wide | dark | `DeskTaskDetail/platform-web__state-co-editing__width-wide.dark.png` |
| platform=web, state=co-editing, width=wide | light | `DeskTaskDetail/platform-web__state-co-editing__width-wide.light.png` |
| platform=web, state=history, width=wide | dark | `DeskTaskDetail/platform-web__state-history__width-wide.dark.png` |
| platform=web, state=history, width=wide | light | `DeskTaskDetail/platform-web__state-history__width-wide.light.png` |
| platform=web, state=slash, width=wide | dark | `DeskTaskDetail/platform-web__state-slash__width-wide.dark.png` |
| platform=web, state=slash, width=wide | light | `DeskTaskDetail/platform-web__state-slash__width-wide.light.png` |
| platform=web, state=uploading, width=wide | dark | `DeskTaskDetail/platform-web__state-uploading__width-wide.dark.png` |
| platform=web, state=uploading, width=wide | light | `DeskTaskDetail/platform-web__state-uploading__width-wide.light.png` |
| platform=desktop, state=reviewer, width=narrow | dark | `DeskTaskDetail/platform-desktop__state-reviewer__width-narrow.dark.png` |
| platform=desktop, state=reviewer, width=narrow | light | `DeskTaskDetail/platform-desktop__state-reviewer__width-narrow.light.png` |
| platform=desktop, state=running, width=narrow | dark | `DeskTaskDetail/platform-desktop__state-running__width-narrow.dark.png` |
| platform=desktop, state=running, width=narrow | light | `DeskTaskDetail/platform-desktop__state-running__width-narrow.light.png` |
| platform=desktop, state=planned, width=narrow | dark | `DeskTaskDetail/platform-desktop__state-planned__width-narrow.dark.png` |
| platform=desktop, state=planned, width=narrow | light | `DeskTaskDetail/platform-desktop__state-planned__width-narrow.light.png` |
| platform=desktop, state=convert, width=wide | dark | `DeskTaskDetail/platform-desktop__state-convert__width-wide.dark.png` |
| platform=desktop, state=convert, width=wide | light | `DeskTaskDetail/platform-desktop__state-convert__width-wide.light.png` |
| platform=desktop, state=convert, width=narrow | dark | `DeskTaskDetail/platform-desktop__state-convert__width-narrow.dark.png` |
| platform=desktop, state=convert, width=narrow | light | `DeskTaskDetail/platform-desktop__state-convert__width-narrow.light.png` |
| platform=desktop, state=converted, width=wide | dark | `DeskTaskDetail/platform-desktop__state-converted__width-wide.dark.png` |
| platform=desktop, state=converted, width=wide | light | `DeskTaskDetail/platform-desktop__state-converted__width-wide.light.png` |
| platform=desktop, state=converted, width=narrow | dark | `DeskTaskDetail/platform-desktop__state-converted__width-narrow.dark.png` |
| platform=desktop, state=converted, width=narrow | light | `DeskTaskDetail/platform-desktop__state-converted__width-narrow.light.png` |
| platform=desktop, state=convert-conflict, width=wide | dark | `DeskTaskDetail/platform-desktop__state-convert-conflict__width-wide.dark.png` |
| platform=desktop, state=convert-conflict, width=wide | light | `DeskTaskDetail/platform-desktop__state-convert-conflict__width-wide.light.png` |
| platform=desktop, state=convert-conflict, width=narrow | dark | `DeskTaskDetail/platform-desktop__state-convert-conflict__width-narrow.dark.png` |
| platform=desktop, state=convert-conflict, width=narrow | light | `DeskTaskDetail/platform-desktop__state-convert-conflict__width-narrow.light.png` |
| platform=desktop, state=direct-done, width=wide | dark | `DeskTaskDetail/platform-desktop__state-direct-done__width-wide.dark.png` |
| platform=desktop, state=direct-done, width=wide | light | `DeskTaskDetail/platform-desktop__state-direct-done__width-wide.light.png` |
| platform=desktop, state=direct-done, width=narrow | dark | `DeskTaskDetail/platform-desktop__state-direct-done__width-narrow.dark.png` |
| platform=desktop, state=direct-done, width=narrow | light | `DeskTaskDetail/platform-desktop__state-direct-done__width-narrow.light.png` |
| platform=desktop, state=all-done, width=wide | dark | `DeskTaskDetail/platform-desktop__state-all-done__width-wide.dark.png` |
| platform=desktop, state=all-done, width=wide | light | `DeskTaskDetail/platform-desktop__state-all-done__width-wide.light.png` |
| platform=desktop, state=all-done, width=narrow | dark | `DeskTaskDetail/platform-desktop__state-all-done__width-narrow.dark.png` |
| platform=desktop, state=all-done, width=narrow | light | `DeskTaskDetail/platform-desktop__state-all-done__width-narrow.light.png` |
| platform=desktop, state=closed, width=wide | dark | `DeskTaskDetail/platform-desktop__state-closed__width-wide.dark.png` |
| platform=desktop, state=closed, width=wide | light | `DeskTaskDetail/platform-desktop__state-closed__width-wide.light.png` |
| platform=desktop, state=closed, width=narrow | dark | `DeskTaskDetail/platform-desktop__state-closed__width-narrow.dark.png` |
| platform=desktop, state=closed, width=narrow | light | `DeskTaskDetail/platform-desktop__state-closed__width-narrow.light.png` |
| platform=desktop, state=canceled, width=wide | dark | `DeskTaskDetail/platform-desktop__state-canceled__width-wide.dark.png` |
| platform=desktop, state=canceled, width=wide | light | `DeskTaskDetail/platform-desktop__state-canceled__width-wide.light.png` |
| platform=desktop, state=canceled, width=narrow | dark | `DeskTaskDetail/platform-desktop__state-canceled__width-narrow.dark.png` |
| platform=desktop, state=canceled, width=narrow | light | `DeskTaskDetail/platform-desktop__state-canceled__width-narrow.light.png` |
| platform=desktop, state=completed-all, width=wide | dark | `DeskTaskDetail/platform-desktop__state-completed-all__width-wide.dark.png` |
| platform=desktop, state=completed-all, width=wide | light | `DeskTaskDetail/platform-desktop__state-completed-all__width-wide.light.png` |
| platform=desktop, state=completed-all, width=narrow | dark | `DeskTaskDetail/platform-desktop__state-completed-all__width-narrow.dark.png` |
| platform=desktop, state=completed-all, width=narrow | light | `DeskTaskDetail/platform-desktop__state-completed-all__width-narrow.light.png` |
| platform=desktop, state=closed-limit, width=wide | dark | `DeskTaskDetail/platform-desktop__state-closed-limit__width-wide.dark.png` |
| platform=desktop, state=closed-limit, width=wide | light | `DeskTaskDetail/platform-desktop__state-closed-limit__width-wide.light.png` |
| platform=desktop, state=closed-limit, width=narrow | dark | `DeskTaskDetail/platform-desktop__state-closed-limit__width-narrow.dark.png` |
| platform=desktop, state=closed-limit, width=narrow | light | `DeskTaskDetail/platform-desktop__state-closed-limit__width-narrow.light.png` |
| platform=desktop, state=paste-preview, width=wide | dark | `DeskTaskDetail/platform-desktop__state-paste-preview__width-wide.dark.png` |
| platform=desktop, state=paste-preview, width=wide | light | `DeskTaskDetail/platform-desktop__state-paste-preview__width-wide.light.png` |
| platform=desktop, state=paste-preview, width=narrow | dark | `DeskTaskDetail/platform-desktop__state-paste-preview__width-narrow.dark.png` |
| platform=desktop, state=paste-preview, width=narrow | light | `DeskTaskDetail/platform-desktop__state-paste-preview__width-narrow.light.png` |
| platform=desktop, state=paste-limit, width=wide | dark | `DeskTaskDetail/platform-desktop__state-paste-limit__width-wide.dark.png` |
| platform=desktop, state=paste-limit, width=wide | light | `DeskTaskDetail/platform-desktop__state-paste-limit__width-wide.light.png` |
| platform=desktop, state=paste-limit, width=narrow | dark | `DeskTaskDetail/platform-desktop__state-paste-limit__width-narrow.dark.png` |
| platform=desktop, state=paste-limit, width=narrow | light | `DeskTaskDetail/platform-desktop__state-paste-limit__width-narrow.light.png` |
| platform=desktop, state=paste-created, width=wide | dark | `DeskTaskDetail/platform-desktop__state-paste-created__width-wide.dark.png` |
| platform=desktop, state=paste-created, width=wide | light | `DeskTaskDetail/platform-desktop__state-paste-created__width-wide.light.png` |
| platform=desktop, state=paste-created, width=narrow | dark | `DeskTaskDetail/platform-desktop__state-paste-created__width-narrow.dark.png` |
| platform=desktop, state=paste-created, width=narrow | light | `DeskTaskDetail/platform-desktop__state-paste-created__width-narrow.light.png` |
| platform=desktop, state=drag-order, width=wide | dark | `DeskTaskDetail/platform-desktop__state-drag-order__width-wide.dark.png` |
| platform=desktop, state=drag-order, width=wide | light | `DeskTaskDetail/platform-desktop__state-drag-order__width-wide.light.png` |
| platform=desktop, state=drag-order, width=narrow | dark | `DeskTaskDetail/platform-desktop__state-drag-order__width-narrow.dark.png` |
| platform=desktop, state=drag-order, width=narrow | light | `DeskTaskDetail/platform-desktop__state-drag-order__width-narrow.light.png` |
| platform=desktop, state=drag-nest, width=wide | dark | `DeskTaskDetail/platform-desktop__state-drag-nest__width-wide.dark.png` |
| platform=desktop, state=drag-nest, width=wide | light | `DeskTaskDetail/platform-desktop__state-drag-nest__width-wide.light.png` |
| platform=desktop, state=drag-nest, width=narrow | dark | `DeskTaskDetail/platform-desktop__state-drag-nest__width-narrow.dark.png` |
| platform=desktop, state=drag-nest, width=narrow | light | `DeskTaskDetail/platform-desktop__state-drag-nest__width-narrow.light.png` |
| platform=desktop, state=parent-picker, width=wide | dark | `DeskTaskDetail/platform-desktop__state-parent-picker__width-wide.dark.png` |
| platform=desktop, state=parent-picker, width=wide | light | `DeskTaskDetail/platform-desktop__state-parent-picker__width-wide.light.png` |
| platform=desktop, state=parent-picker, width=narrow | dark | `DeskTaskDetail/platform-desktop__state-parent-picker__width-narrow.dark.png` |
| platform=desktop, state=parent-picker, width=narrow | light | `DeskTaskDetail/platform-desktop__state-parent-picker__width-narrow.light.png` |
| platform=desktop, state=moved-project, width=wide | dark | `DeskTaskDetail/platform-desktop__state-moved-project__width-wide.dark.png` |
| platform=desktop, state=moved-project, width=wide | light | `DeskTaskDetail/platform-desktop__state-moved-project__width-wide.light.png` |
| platform=desktop, state=moved-project, width=narrow | dark | `DeskTaskDetail/platform-desktop__state-moved-project__width-narrow.dark.png` |
| platform=desktop, state=moved-project, width=narrow | light | `DeskTaskDetail/platform-desktop__state-moved-project__width-narrow.light.png` |
| platform=desktop, state=undo-conflict, width=wide | dark | `DeskTaskDetail/platform-desktop__state-undo-conflict__width-wide.dark.png` |
| platform=desktop, state=undo-conflict, width=wide | light | `DeskTaskDetail/platform-desktop__state-undo-conflict__width-wide.light.png` |
| platform=desktop, state=undo-conflict, width=narrow | dark | `DeskTaskDetail/platform-desktop__state-undo-conflict__width-narrow.dark.png` |
| platform=desktop, state=undo-conflict, width=narrow | light | `DeskTaskDetail/platform-desktop__state-undo-conflict__width-narrow.light.png` |
| platform=desktop, state=sub-task-deleted, width=wide | dark | `DeskTaskDetail/platform-desktop__state-sub-task-deleted__width-wide.dark.png` |
| platform=desktop, state=sub-task-deleted, width=wide | light | `DeskTaskDetail/platform-desktop__state-sub-task-deleted__width-wide.light.png` |
| platform=desktop, state=sub-task-deleted, width=narrow | dark | `DeskTaskDetail/platform-desktop__state-sub-task-deleted__width-narrow.dark.png` |
| platform=desktop, state=sub-task-deleted, width=narrow | light | `DeskTaskDetail/platform-desktop__state-sub-task-deleted__width-narrow.light.png` |
| platform=desktop, state=deleted-with-parent, width=wide | dark | `DeskTaskDetail/platform-desktop__state-deleted-with-parent__width-wide.dark.png` |
| platform=desktop, state=deleted-with-parent, width=wide | light | `DeskTaskDetail/platform-desktop__state-deleted-with-parent__width-wide.light.png` |
| platform=desktop, state=deleted-with-parent, width=narrow | dark | `DeskTaskDetail/platform-desktop__state-deleted-with-parent__width-narrow.dark.png` |
| platform=desktop, state=deleted-with-parent, width=narrow | light | `DeskTaskDetail/platform-desktop__state-deleted-with-parent__width-narrow.light.png` |
| platform=desktop, state=deleted-no-restore, width=wide | dark | `DeskTaskDetail/platform-desktop__state-deleted-no-restore__width-wide.dark.png` |
| platform=desktop, state=deleted-no-restore, width=wide | light | `DeskTaskDetail/platform-desktop__state-deleted-no-restore__width-wide.light.png` |
| platform=desktop, state=deleted-no-restore, width=narrow | dark | `DeskTaskDetail/platform-desktop__state-deleted-no-restore__width-narrow.dark.png` |
| platform=desktop, state=deleted-no-restore, width=narrow | light | `DeskTaskDetail/platform-desktop__state-deleted-no-restore__width-narrow.light.png` |
| platform=desktop, state=offline-top-level, width=wide | dark | `DeskTaskDetail/platform-desktop__state-offline-top-level__width-wide.dark.png` |
| platform=desktop, state=offline-top-level, width=wide | light | `DeskTaskDetail/platform-desktop__state-offline-top-level__width-wide.light.png` |
| platform=desktop, state=offline-top-level, width=narrow | dark | `DeskTaskDetail/platform-desktop__state-offline-top-level__width-narrow.dark.png` |
| platform=desktop, state=offline-top-level, width=narrow | light | `DeskTaskDetail/platform-desktop__state-offline-top-level__width-narrow.light.png` |
| platform=desktop, state=offline-no-project, width=wide | dark | `DeskTaskDetail/platform-desktop__state-offline-no-project__width-wide.dark.png` |
| platform=desktop, state=offline-no-project, width=wide | light | `DeskTaskDetail/platform-desktop__state-offline-no-project__width-wide.light.png` |
| platform=desktop, state=offline-no-project, width=narrow | dark | `DeskTaskDetail/platform-desktop__state-offline-no-project__width-narrow.dark.png` |
| platform=desktop, state=offline-no-project, width=narrow | light | `DeskTaskDetail/platform-desktop__state-offline-no-project__width-narrow.light.png` |
| platform=desktop, state=parent, width=wide | dark | `DeskTaskDetail/platform-desktop__state-parent__width-wide.dark.png` |
| platform=desktop, state=parent, width=wide | light | `DeskTaskDetail/platform-desktop__state-parent__width-wide.light.png` |
| platform=desktop, state=parent, width=narrow | dark | `DeskTaskDetail/platform-desktop__state-parent__width-narrow.dark.png` |
| platform=desktop, state=parent, width=narrow | light | `DeskTaskDetail/platform-desktop__state-parent__width-narrow.light.png` |
| platform=desktop, state=sub-tasks, width=wide | dark | `DeskTaskDetail/platform-desktop__state-sub-tasks__width-wide.dark.png` |
| platform=desktop, state=sub-tasks, width=wide | light | `DeskTaskDetail/platform-desktop__state-sub-tasks__width-wide.light.png` |
| platform=desktop, state=sub-tasks, width=narrow | dark | `DeskTaskDetail/platform-desktop__state-sub-tasks__width-narrow.dark.png` |
| platform=desktop, state=sub-tasks, width=narrow | light | `DeskTaskDetail/platform-desktop__state-sub-tasks__width-narrow.light.png` |
| platform=desktop, state=hide-completed, width=wide | dark | `DeskTaskDetail/platform-desktop__state-hide-completed__width-wide.dark.png` |
| platform=desktop, state=hide-completed, width=wide | light | `DeskTaskDetail/platform-desktop__state-hide-completed__width-wide.light.png` |
| platform=desktop, state=hide-completed, width=narrow | dark | `DeskTaskDetail/platform-desktop__state-hide-completed__width-narrow.dark.png` |
| platform=desktop, state=hide-completed, width=narrow | light | `DeskTaskDetail/platform-desktop__state-hide-completed__width-narrow.light.png` |
| platform=desktop, state=all-canceled, width=wide | dark | `DeskTaskDetail/platform-desktop__state-all-canceled__width-wide.dark.png` |
| platform=desktop, state=all-canceled, width=wide | light | `DeskTaskDetail/platform-desktop__state-all-canceled__width-wide.light.png` |
| platform=desktop, state=all-canceled, width=narrow | dark | `DeskTaskDetail/platform-desktop__state-all-canceled__width-narrow.dark.png` |
| platform=desktop, state=all-canceled, width=narrow | light | `DeskTaskDetail/platform-desktop__state-all-canceled__width-narrow.light.png` |
| platform=desktop, state=composer, width=wide | dark | `DeskTaskDetail/platform-desktop__state-composer__width-wide.dark.png` |
| platform=desktop, state=composer, width=wide | light | `DeskTaskDetail/platform-desktop__state-composer__width-wide.light.png` |
| platform=desktop, state=composer, width=narrow | dark | `DeskTaskDetail/platform-desktop__state-composer__width-narrow.dark.png` |
| platform=desktop, state=composer, width=narrow | light | `DeskTaskDetail/platform-desktop__state-composer__width-narrow.light.png` |
| platform=desktop, state=composer-first, width=wide | dark | `DeskTaskDetail/platform-desktop__state-composer-first__width-wide.dark.png` |
| platform=desktop, state=composer-first, width=wide | light | `DeskTaskDetail/platform-desktop__state-composer-first__width-wide.light.png` |
| platform=desktop, state=composer-first, width=narrow | dark | `DeskTaskDetail/platform-desktop__state-composer-first__width-narrow.dark.png` |
| platform=desktop, state=composer-first, width=narrow | light | `DeskTaskDetail/platform-desktop__state-composer-first__width-narrow.light.png` |
| platform=desktop, state=guest-sub-tasks, width=wide | dark | `DeskTaskDetail/platform-desktop__state-guest-sub-tasks__width-wide.dark.png` |
| platform=desktop, state=guest-sub-tasks, width=wide | light | `DeskTaskDetail/platform-desktop__state-guest-sub-tasks__width-wide.light.png` |
| platform=desktop, state=guest-sub-tasks, width=narrow | dark | `DeskTaskDetail/platform-desktop__state-guest-sub-tasks__width-narrow.dark.png` |
| platform=desktop, state=guest-sub-tasks, width=narrow | light | `DeskTaskDetail/platform-desktop__state-guest-sub-tasks__width-narrow.light.png` |
| platform=desktop, state=deep, width=wide | dark | `DeskTaskDetail/platform-desktop__state-deep__width-wide.dark.png` |
| platform=desktop, state=deep, width=wide | light | `DeskTaskDetail/platform-desktop__state-deep__width-wide.light.png` |
| platform=desktop, state=deep, width=narrow | dark | `DeskTaskDetail/platform-desktop__state-deep__width-narrow.dark.png` |
| platform=desktop, state=deep, width=narrow | light | `DeskTaskDetail/platform-desktop__state-deep__width-narrow.light.png` |
| platform=desktop, state=progress-tip, width=wide | dark | `DeskTaskDetail/platform-desktop__state-progress-tip__width-wide.dark.png` |
| platform=desktop, state=progress-tip, width=wide | light | `DeskTaskDetail/platform-desktop__state-progress-tip__width-wide.light.png` |
| platform=desktop, state=progress-tip, width=narrow | dark | `DeskTaskDetail/platform-desktop__state-progress-tip__width-narrow.dark.png` |
| platform=desktop, state=progress-tip, width=narrow | light | `DeskTaskDetail/platform-desktop__state-progress-tip__width-narrow.light.png` |
| platform=desktop, state=siblings, width=wide | dark | `DeskTaskDetail/platform-desktop__state-siblings__width-wide.dark.png` |
| platform=desktop, state=siblings, width=wide | light | `DeskTaskDetail/platform-desktop__state-siblings__width-wide.light.png` |
| platform=desktop, state=siblings, width=narrow | dark | `DeskTaskDetail/platform-desktop__state-siblings__width-narrow.dark.png` |
| platform=desktop, state=siblings, width=narrow | light | `DeskTaskDetail/platform-desktop__state-siblings__width-narrow.light.png` |
| platform=web, state=convert, width=wide | dark | `DeskTaskDetail/platform-web__state-convert__width-wide.dark.png` |
| platform=web, state=convert, width=wide | light | `DeskTaskDetail/platform-web__state-convert__width-wide.light.png` |
| platform=web, state=convert, width=narrow | dark | `DeskTaskDetail/platform-web__state-convert__width-narrow.dark.png` |
| platform=web, state=convert, width=narrow | light | `DeskTaskDetail/platform-web__state-convert__width-narrow.light.png` |
| platform=web, state=converted, width=wide | dark | `DeskTaskDetail/platform-web__state-converted__width-wide.dark.png` |
| platform=web, state=converted, width=wide | light | `DeskTaskDetail/platform-web__state-converted__width-wide.light.png` |
| platform=web, state=converted, width=narrow | dark | `DeskTaskDetail/platform-web__state-converted__width-narrow.dark.png` |
| platform=web, state=converted, width=narrow | light | `DeskTaskDetail/platform-web__state-converted__width-narrow.light.png` |
| platform=web, state=convert-conflict, width=wide | dark | `DeskTaskDetail/platform-web__state-convert-conflict__width-wide.dark.png` |
| platform=web, state=convert-conflict, width=wide | light | `DeskTaskDetail/platform-web__state-convert-conflict__width-wide.light.png` |
| platform=web, state=convert-conflict, width=narrow | dark | `DeskTaskDetail/platform-web__state-convert-conflict__width-narrow.dark.png` |
| platform=web, state=convert-conflict, width=narrow | light | `DeskTaskDetail/platform-web__state-convert-conflict__width-narrow.light.png` |
| platform=web, state=direct-done, width=wide | dark | `DeskTaskDetail/platform-web__state-direct-done__width-wide.dark.png` |
| platform=web, state=direct-done, width=wide | light | `DeskTaskDetail/platform-web__state-direct-done__width-wide.light.png` |
| platform=web, state=direct-done, width=narrow | dark | `DeskTaskDetail/platform-web__state-direct-done__width-narrow.dark.png` |
| platform=web, state=direct-done, width=narrow | light | `DeskTaskDetail/platform-web__state-direct-done__width-narrow.light.png` |
| platform=web, state=all-done, width=wide | dark | `DeskTaskDetail/platform-web__state-all-done__width-wide.dark.png` |
| platform=web, state=all-done, width=wide | light | `DeskTaskDetail/platform-web__state-all-done__width-wide.light.png` |
| platform=web, state=all-done, width=narrow | dark | `DeskTaskDetail/platform-web__state-all-done__width-narrow.dark.png` |
| platform=web, state=all-done, width=narrow | light | `DeskTaskDetail/platform-web__state-all-done__width-narrow.light.png` |
| platform=web, state=closed, width=wide | dark | `DeskTaskDetail/platform-web__state-closed__width-wide.dark.png` |
| platform=web, state=closed, width=wide | light | `DeskTaskDetail/platform-web__state-closed__width-wide.light.png` |
| platform=web, state=closed, width=narrow | dark | `DeskTaskDetail/platform-web__state-closed__width-narrow.dark.png` |
| platform=web, state=closed, width=narrow | light | `DeskTaskDetail/platform-web__state-closed__width-narrow.light.png` |
| platform=web, state=canceled, width=wide | dark | `DeskTaskDetail/platform-web__state-canceled__width-wide.dark.png` |
| platform=web, state=canceled, width=wide | light | `DeskTaskDetail/platform-web__state-canceled__width-wide.light.png` |
| platform=web, state=canceled, width=narrow | dark | `DeskTaskDetail/platform-web__state-canceled__width-narrow.dark.png` |
| platform=web, state=canceled, width=narrow | light | `DeskTaskDetail/platform-web__state-canceled__width-narrow.light.png` |
| platform=web, state=completed-all, width=wide | dark | `DeskTaskDetail/platform-web__state-completed-all__width-wide.dark.png` |
| platform=web, state=completed-all, width=wide | light | `DeskTaskDetail/platform-web__state-completed-all__width-wide.light.png` |
| platform=web, state=completed-all, width=narrow | dark | `DeskTaskDetail/platform-web__state-completed-all__width-narrow.dark.png` |
| platform=web, state=completed-all, width=narrow | light | `DeskTaskDetail/platform-web__state-completed-all__width-narrow.light.png` |
| platform=web, state=closed-limit, width=wide | dark | `DeskTaskDetail/platform-web__state-closed-limit__width-wide.dark.png` |
| platform=web, state=closed-limit, width=wide | light | `DeskTaskDetail/platform-web__state-closed-limit__width-wide.light.png` |
| platform=web, state=closed-limit, width=narrow | dark | `DeskTaskDetail/platform-web__state-closed-limit__width-narrow.dark.png` |
| platform=web, state=closed-limit, width=narrow | light | `DeskTaskDetail/platform-web__state-closed-limit__width-narrow.light.png` |
| platform=web, state=paste-preview, width=wide | dark | `DeskTaskDetail/platform-web__state-paste-preview__width-wide.dark.png` |
| platform=web, state=paste-preview, width=wide | light | `DeskTaskDetail/platform-web__state-paste-preview__width-wide.light.png` |
| platform=web, state=paste-preview, width=narrow | dark | `DeskTaskDetail/platform-web__state-paste-preview__width-narrow.dark.png` |
| platform=web, state=paste-preview, width=narrow | light | `DeskTaskDetail/platform-web__state-paste-preview__width-narrow.light.png` |
| platform=web, state=paste-limit, width=wide | dark | `DeskTaskDetail/platform-web__state-paste-limit__width-wide.dark.png` |
| platform=web, state=paste-limit, width=wide | light | `DeskTaskDetail/platform-web__state-paste-limit__width-wide.light.png` |
| platform=web, state=paste-limit, width=narrow | dark | `DeskTaskDetail/platform-web__state-paste-limit__width-narrow.dark.png` |
| platform=web, state=paste-limit, width=narrow | light | `DeskTaskDetail/platform-web__state-paste-limit__width-narrow.light.png` |
| platform=web, state=paste-created, width=wide | dark | `DeskTaskDetail/platform-web__state-paste-created__width-wide.dark.png` |
| platform=web, state=paste-created, width=wide | light | `DeskTaskDetail/platform-web__state-paste-created__width-wide.light.png` |
| platform=web, state=paste-created, width=narrow | dark | `DeskTaskDetail/platform-web__state-paste-created__width-narrow.dark.png` |
| platform=web, state=paste-created, width=narrow | light | `DeskTaskDetail/platform-web__state-paste-created__width-narrow.light.png` |
| platform=web, state=drag-order, width=wide | dark | `DeskTaskDetail/platform-web__state-drag-order__width-wide.dark.png` |
| platform=web, state=drag-order, width=wide | light | `DeskTaskDetail/platform-web__state-drag-order__width-wide.light.png` |
| platform=web, state=drag-order, width=narrow | dark | `DeskTaskDetail/platform-web__state-drag-order__width-narrow.dark.png` |
| platform=web, state=drag-order, width=narrow | light | `DeskTaskDetail/platform-web__state-drag-order__width-narrow.light.png` |
| platform=web, state=drag-nest, width=wide | dark | `DeskTaskDetail/platform-web__state-drag-nest__width-wide.dark.png` |
| platform=web, state=drag-nest, width=wide | light | `DeskTaskDetail/platform-web__state-drag-nest__width-wide.light.png` |
| platform=web, state=drag-nest, width=narrow | dark | `DeskTaskDetail/platform-web__state-drag-nest__width-narrow.dark.png` |
| platform=web, state=drag-nest, width=narrow | light | `DeskTaskDetail/platform-web__state-drag-nest__width-narrow.light.png` |
| platform=web, state=parent-picker, width=wide | dark | `DeskTaskDetail/platform-web__state-parent-picker__width-wide.dark.png` |
| platform=web, state=parent-picker, width=wide | light | `DeskTaskDetail/platform-web__state-parent-picker__width-wide.light.png` |
| platform=web, state=parent-picker, width=narrow | dark | `DeskTaskDetail/platform-web__state-parent-picker__width-narrow.dark.png` |
| platform=web, state=parent-picker, width=narrow | light | `DeskTaskDetail/platform-web__state-parent-picker__width-narrow.light.png` |
| platform=web, state=moved-project, width=wide | dark | `DeskTaskDetail/platform-web__state-moved-project__width-wide.dark.png` |
| platform=web, state=moved-project, width=wide | light | `DeskTaskDetail/platform-web__state-moved-project__width-wide.light.png` |
| platform=web, state=moved-project, width=narrow | dark | `DeskTaskDetail/platform-web__state-moved-project__width-narrow.dark.png` |
| platform=web, state=moved-project, width=narrow | light | `DeskTaskDetail/platform-web__state-moved-project__width-narrow.light.png` |
| platform=web, state=undo-conflict, width=wide | dark | `DeskTaskDetail/platform-web__state-undo-conflict__width-wide.dark.png` |
| platform=web, state=undo-conflict, width=wide | light | `DeskTaskDetail/platform-web__state-undo-conflict__width-wide.light.png` |
| platform=web, state=undo-conflict, width=narrow | dark | `DeskTaskDetail/platform-web__state-undo-conflict__width-narrow.dark.png` |
| platform=web, state=undo-conflict, width=narrow | light | `DeskTaskDetail/platform-web__state-undo-conflict__width-narrow.light.png` |
| platform=web, state=sub-task-deleted, width=wide | dark | `DeskTaskDetail/platform-web__state-sub-task-deleted__width-wide.dark.png` |
| platform=web, state=sub-task-deleted, width=wide | light | `DeskTaskDetail/platform-web__state-sub-task-deleted__width-wide.light.png` |
| platform=web, state=sub-task-deleted, width=narrow | dark | `DeskTaskDetail/platform-web__state-sub-task-deleted__width-narrow.dark.png` |
| platform=web, state=sub-task-deleted, width=narrow | light | `DeskTaskDetail/platform-web__state-sub-task-deleted__width-narrow.light.png` |
| platform=web, state=deleted-with-parent, width=wide | dark | `DeskTaskDetail/platform-web__state-deleted-with-parent__width-wide.dark.png` |
| platform=web, state=deleted-with-parent, width=wide | light | `DeskTaskDetail/platform-web__state-deleted-with-parent__width-wide.light.png` |
| platform=web, state=deleted-with-parent, width=narrow | dark | `DeskTaskDetail/platform-web__state-deleted-with-parent__width-narrow.dark.png` |
| platform=web, state=deleted-with-parent, width=narrow | light | `DeskTaskDetail/platform-web__state-deleted-with-parent__width-narrow.light.png` |
| platform=web, state=deleted-no-restore, width=wide | dark | `DeskTaskDetail/platform-web__state-deleted-no-restore__width-wide.dark.png` |
| platform=web, state=deleted-no-restore, width=wide | light | `DeskTaskDetail/platform-web__state-deleted-no-restore__width-wide.light.png` |
| platform=web, state=deleted-no-restore, width=narrow | dark | `DeskTaskDetail/platform-web__state-deleted-no-restore__width-narrow.dark.png` |
| platform=web, state=deleted-no-restore, width=narrow | light | `DeskTaskDetail/platform-web__state-deleted-no-restore__width-narrow.light.png` |
| platform=web, state=offline-top-level, width=wide | dark | `DeskTaskDetail/platform-web__state-offline-top-level__width-wide.dark.png` |
| platform=web, state=offline-top-level, width=wide | light | `DeskTaskDetail/platform-web__state-offline-top-level__width-wide.light.png` |
| platform=web, state=offline-top-level, width=narrow | dark | `DeskTaskDetail/platform-web__state-offline-top-level__width-narrow.dark.png` |
| platform=web, state=offline-top-level, width=narrow | light | `DeskTaskDetail/platform-web__state-offline-top-level__width-narrow.light.png` |
| platform=web, state=offline-no-project, width=wide | dark | `DeskTaskDetail/platform-web__state-offline-no-project__width-wide.dark.png` |
| platform=web, state=offline-no-project, width=wide | light | `DeskTaskDetail/platform-web__state-offline-no-project__width-wide.light.png` |
| platform=web, state=offline-no-project, width=narrow | dark | `DeskTaskDetail/platform-web__state-offline-no-project__width-narrow.dark.png` |
| platform=web, state=offline-no-project, width=narrow | light | `DeskTaskDetail/platform-web__state-offline-no-project__width-narrow.light.png` |
| platform=web, state=parent, width=wide | dark | `DeskTaskDetail/platform-web__state-parent__width-wide.dark.png` |
| platform=web, state=parent, width=wide | light | `DeskTaskDetail/platform-web__state-parent__width-wide.light.png` |
| platform=web, state=parent, width=narrow | dark | `DeskTaskDetail/platform-web__state-parent__width-narrow.dark.png` |
| platform=web, state=parent, width=narrow | light | `DeskTaskDetail/platform-web__state-parent__width-narrow.light.png` |
| platform=web, state=sub-tasks, width=wide | dark | `DeskTaskDetail/platform-web__state-sub-tasks__width-wide.dark.png` |
| platform=web, state=sub-tasks, width=wide | light | `DeskTaskDetail/platform-web__state-sub-tasks__width-wide.light.png` |
| platform=web, state=sub-tasks, width=narrow | dark | `DeskTaskDetail/platform-web__state-sub-tasks__width-narrow.dark.png` |
| platform=web, state=sub-tasks, width=narrow | light | `DeskTaskDetail/platform-web__state-sub-tasks__width-narrow.light.png` |
| platform=web, state=hide-completed, width=wide | dark | `DeskTaskDetail/platform-web__state-hide-completed__width-wide.dark.png` |
| platform=web, state=hide-completed, width=wide | light | `DeskTaskDetail/platform-web__state-hide-completed__width-wide.light.png` |
| platform=web, state=hide-completed, width=narrow | dark | `DeskTaskDetail/platform-web__state-hide-completed__width-narrow.dark.png` |
| platform=web, state=hide-completed, width=narrow | light | `DeskTaskDetail/platform-web__state-hide-completed__width-narrow.light.png` |
| platform=web, state=all-canceled, width=wide | dark | `DeskTaskDetail/platform-web__state-all-canceled__width-wide.dark.png` |
| platform=web, state=all-canceled, width=wide | light | `DeskTaskDetail/platform-web__state-all-canceled__width-wide.light.png` |
| platform=web, state=all-canceled, width=narrow | dark | `DeskTaskDetail/platform-web__state-all-canceled__width-narrow.dark.png` |
| platform=web, state=all-canceled, width=narrow | light | `DeskTaskDetail/platform-web__state-all-canceled__width-narrow.light.png` |
| platform=web, state=composer, width=wide | dark | `DeskTaskDetail/platform-web__state-composer__width-wide.dark.png` |
| platform=web, state=composer, width=wide | light | `DeskTaskDetail/platform-web__state-composer__width-wide.light.png` |
| platform=web, state=composer, width=narrow | dark | `DeskTaskDetail/platform-web__state-composer__width-narrow.dark.png` |
| platform=web, state=composer, width=narrow | light | `DeskTaskDetail/platform-web__state-composer__width-narrow.light.png` |
| platform=web, state=composer-first, width=wide | dark | `DeskTaskDetail/platform-web__state-composer-first__width-wide.dark.png` |
| platform=web, state=composer-first, width=wide | light | `DeskTaskDetail/platform-web__state-composer-first__width-wide.light.png` |
| platform=web, state=composer-first, width=narrow | dark | `DeskTaskDetail/platform-web__state-composer-first__width-narrow.dark.png` |
| platform=web, state=composer-first, width=narrow | light | `DeskTaskDetail/platform-web__state-composer-first__width-narrow.light.png` |
| platform=web, state=guest-sub-tasks, width=wide | dark | `DeskTaskDetail/platform-web__state-guest-sub-tasks__width-wide.dark.png` |
| platform=web, state=guest-sub-tasks, width=wide | light | `DeskTaskDetail/platform-web__state-guest-sub-tasks__width-wide.light.png` |
| platform=web, state=guest-sub-tasks, width=narrow | dark | `DeskTaskDetail/platform-web__state-guest-sub-tasks__width-narrow.dark.png` |
| platform=web, state=guest-sub-tasks, width=narrow | light | `DeskTaskDetail/platform-web__state-guest-sub-tasks__width-narrow.light.png` |
| platform=web, state=deep, width=wide | dark | `DeskTaskDetail/platform-web__state-deep__width-wide.dark.png` |
| platform=web, state=deep, width=wide | light | `DeskTaskDetail/platform-web__state-deep__width-wide.light.png` |
| platform=web, state=deep, width=narrow | dark | `DeskTaskDetail/platform-web__state-deep__width-narrow.dark.png` |
| platform=web, state=deep, width=narrow | light | `DeskTaskDetail/platform-web__state-deep__width-narrow.light.png` |
| platform=web, state=progress-tip, width=wide | dark | `DeskTaskDetail/platform-web__state-progress-tip__width-wide.dark.png` |
| platform=web, state=progress-tip, width=wide | light | `DeskTaskDetail/platform-web__state-progress-tip__width-wide.light.png` |
| platform=web, state=progress-tip, width=narrow | dark | `DeskTaskDetail/platform-web__state-progress-tip__width-narrow.dark.png` |
| platform=web, state=progress-tip, width=narrow | light | `DeskTaskDetail/platform-web__state-progress-tip__width-narrow.light.png` |
| platform=web, state=siblings, width=wide | dark | `DeskTaskDetail/platform-web__state-siblings__width-wide.dark.png` |
| platform=web, state=siblings, width=wide | light | `DeskTaskDetail/platform-web__state-siblings__width-wide.light.png` |
| platform=web, state=siblings, width=narrow | dark | `DeskTaskDetail/platform-web__state-siblings__width-narrow.dark.png` |
| platform=web, state=siblings, width=narrow | light | `DeskTaskDetail/platform-web__state-siblings__width-narrow.light.png` |
| platform=desktop, state=labels, width=wide | dark | `DeskTaskDetail/platform-desktop__state-labels__width-wide.dark.png` |
| platform=desktop, state=labels, width=wide | light | `DeskTaskDetail/platform-desktop__state-labels__width-wide.light.png` |
| platform=desktop, state=labels, width=narrow | dark | `DeskTaskDetail/platform-desktop__state-labels__width-narrow.dark.png` |
| platform=desktop, state=labels, width=narrow | light | `DeskTaskDetail/platform-desktop__state-labels__width-narrow.light.png` |
| platform=desktop, state=guest-labels, width=wide | dark | `DeskTaskDetail/platform-desktop__state-guest-labels__width-wide.dark.png` |
| platform=desktop, state=guest-labels, width=wide | light | `DeskTaskDetail/platform-desktop__state-guest-labels__width-wide.light.png` |
| platform=desktop, state=guest-labels, width=narrow | dark | `DeskTaskDetail/platform-desktop__state-guest-labels__width-narrow.dark.png` |
| platform=desktop, state=guest-labels, width=narrow | light | `DeskTaskDetail/platform-desktop__state-guest-labels__width-narrow.light.png` |
| platform=desktop, state=label-picker, width=wide | dark | `DeskTaskDetail/platform-desktop__state-label-picker__width-wide.dark.png` |
| platform=desktop, state=label-picker, width=wide | light | `DeskTaskDetail/platform-desktop__state-label-picker__width-wide.light.png` |
| platform=desktop, state=label-picker, width=narrow | dark | `DeskTaskDetail/platform-desktop__state-label-picker__width-narrow.dark.png` |
| platform=desktop, state=label-picker, width=narrow | light | `DeskTaskDetail/platform-desktop__state-label-picker__width-narrow.light.png` |
| platform=desktop, state=labels-changed, width=wide | dark | `DeskTaskDetail/platform-desktop__state-labels-changed__width-wide.dark.png` |
| platform=desktop, state=labels-changed, width=wide | light | `DeskTaskDetail/platform-desktop__state-labels-changed__width-wide.light.png` |
| platform=desktop, state=labels-changed, width=narrow | dark | `DeskTaskDetail/platform-desktop__state-labels-changed__width-narrow.dark.png` |
| platform=desktop, state=labels-changed, width=narrow | light | `DeskTaskDetail/platform-desktop__state-labels-changed__width-narrow.light.png` |
| platform=desktop, state=labels-undo-refused, width=wide | dark | `DeskTaskDetail/platform-desktop__state-labels-undo-refused__width-wide.dark.png` |
| platform=desktop, state=labels-undo-refused, width=wide | light | `DeskTaskDetail/platform-desktop__state-labels-undo-refused__width-wide.light.png` |
| platform=desktop, state=labels-undo-refused, width=narrow | dark | `DeskTaskDetail/platform-desktop__state-labels-undo-refused__width-narrow.dark.png` |
| platform=desktop, state=labels-undo-refused, width=narrow | light | `DeskTaskDetail/platform-desktop__state-labels-undo-refused__width-narrow.light.png` |
| platform=desktop, state=label-not-added, width=wide | dark | `DeskTaskDetail/platform-desktop__state-label-not-added__width-wide.dark.png` |
| platform=desktop, state=label-not-added, width=wide | light | `DeskTaskDetail/platform-desktop__state-label-not-added__width-wide.light.png` |
| platform=desktop, state=label-not-added, width=narrow | dark | `DeskTaskDetail/platform-desktop__state-label-not-added__width-narrow.dark.png` |
| platform=desktop, state=label-not-added, width=narrow | light | `DeskTaskDetail/platform-desktop__state-label-not-added__width-narrow.light.png` |
| platform=desktop, state=status-menu, width=wide | dark | `DeskTaskDetail/platform-desktop__state-status-menu__width-wide.dark.png` |
| platform=desktop, state=status-menu, width=wide | light | `DeskTaskDetail/platform-desktop__state-status-menu__width-wide.light.png` |
| platform=desktop, state=status-menu, width=narrow | dark | `DeskTaskDetail/platform-desktop__state-status-menu__width-narrow.dark.png` |
| platform=desktop, state=status-menu, width=narrow | light | `DeskTaskDetail/platform-desktop__state-status-menu__width-narrow.light.png` |
| platform=desktop, state=agent-labels, width=wide | dark | `DeskTaskDetail/platform-desktop__state-agent-labels__width-wide.dark.png` |
| platform=desktop, state=agent-labels, width=wide | light | `DeskTaskDetail/platform-desktop__state-agent-labels__width-wide.light.png` |
| platform=desktop, state=agent-labels, width=narrow | dark | `DeskTaskDetail/platform-desktop__state-agent-labels__width-narrow.dark.png` |
| platform=desktop, state=agent-labels, width=narrow | light | `DeskTaskDetail/platform-desktop__state-agent-labels__width-narrow.light.png` |
| platform=web, state=label-not-added, width=wide | dark | `DeskTaskDetail/platform-web__state-label-not-added__width-wide.dark.png` |
| platform=web, state=label-not-added, width=wide | light | `DeskTaskDetail/platform-web__state-label-not-added__width-wide.light.png` |
| platform=web, state=label-not-added, width=narrow | dark | `DeskTaskDetail/platform-web__state-label-not-added__width-narrow.dark.png` |
| platform=web, state=label-not-added, width=narrow | light | `DeskTaskDetail/platform-web__state-label-not-added__width-narrow.light.png` |
| platform=web, state=labels, width=wide | dark | `DeskTaskDetail/platform-web__state-labels__width-wide.dark.png` |
| platform=web, state=labels, width=wide | light | `DeskTaskDetail/platform-web__state-labels__width-wide.light.png` |
| platform=web, state=labels, width=narrow | dark | `DeskTaskDetail/platform-web__state-labels__width-narrow.dark.png` |
| platform=web, state=labels, width=narrow | light | `DeskTaskDetail/platform-web__state-labels__width-narrow.light.png` |
| platform=web, state=guest-labels, width=wide | dark | `DeskTaskDetail/platform-web__state-guest-labels__width-wide.dark.png` |
| platform=web, state=guest-labels, width=wide | light | `DeskTaskDetail/platform-web__state-guest-labels__width-wide.light.png` |
| platform=web, state=guest-labels, width=narrow | dark | `DeskTaskDetail/platform-web__state-guest-labels__width-narrow.dark.png` |
| platform=web, state=guest-labels, width=narrow | light | `DeskTaskDetail/platform-web__state-guest-labels__width-narrow.light.png` |
| platform=web, state=label-picker, width=wide | dark | `DeskTaskDetail/platform-web__state-label-picker__width-wide.dark.png` |
| platform=web, state=label-picker, width=wide | light | `DeskTaskDetail/platform-web__state-label-picker__width-wide.light.png` |
| platform=web, state=label-picker, width=narrow | dark | `DeskTaskDetail/platform-web__state-label-picker__width-narrow.dark.png` |
| platform=web, state=label-picker, width=narrow | light | `DeskTaskDetail/platform-web__state-label-picker__width-narrow.light.png` |
| platform=web, state=labels-changed, width=wide | dark | `DeskTaskDetail/platform-web__state-labels-changed__width-wide.dark.png` |
| platform=web, state=labels-changed, width=wide | light | `DeskTaskDetail/platform-web__state-labels-changed__width-wide.light.png` |
| platform=web, state=labels-changed, width=narrow | dark | `DeskTaskDetail/platform-web__state-labels-changed__width-narrow.dark.png` |
| platform=web, state=labels-changed, width=narrow | light | `DeskTaskDetail/platform-web__state-labels-changed__width-narrow.light.png` |
| platform=web, state=labels-undo-refused, width=wide | dark | `DeskTaskDetail/platform-web__state-labels-undo-refused__width-wide.dark.png` |
| platform=web, state=labels-undo-refused, width=wide | light | `DeskTaskDetail/platform-web__state-labels-undo-refused__width-wide.light.png` |
| platform=web, state=labels-undo-refused, width=narrow | dark | `DeskTaskDetail/platform-web__state-labels-undo-refused__width-narrow.dark.png` |
| platform=web, state=labels-undo-refused, width=narrow | light | `DeskTaskDetail/platform-web__state-labels-undo-refused__width-narrow.light.png` |
| platform=web, state=status-menu, width=wide | dark | `DeskTaskDetail/platform-web__state-status-menu__width-wide.dark.png` |
| platform=web, state=status-menu, width=wide | light | `DeskTaskDetail/platform-web__state-status-menu__width-wide.light.png` |
| platform=web, state=status-menu, width=narrow | dark | `DeskTaskDetail/platform-web__state-status-menu__width-narrow.dark.png` |
| platform=web, state=status-menu, width=narrow | light | `DeskTaskDetail/platform-web__state-status-menu__width-narrow.light.png` |
| platform=web, state=agent-labels, width=wide | dark | `DeskTaskDetail/platform-web__state-agent-labels__width-wide.dark.png` |
| platform=web, state=agent-labels, width=wide | light | `DeskTaskDetail/platform-web__state-agent-labels__width-wide.light.png` |
| platform=web, state=agent-labels, width=narrow | dark | `DeskTaskDetail/platform-web__state-agent-labels__width-narrow.dark.png` |
| platform=web, state=agent-labels, width=narrow | light | `DeskTaskDetail/platform-web__state-agent-labels__width-narrow.light.png` |

## Shared components

- **DeskShell** (theme={{theme}}, platform={{platform}}, bots=populated, workspaces=shared, workspaces-active=true)
- **DeskWorkspaceBar** (theme={{theme}}, platform={{platform}}, tab=tasks, menu=closed, guest={{guest}})
- **BotDecisionCard** (theme={{theme}}, platform=desk, kind=delivery, state={{cardState}}, preview=ready, viewer={{cardViewer}})
- **LabelPicker** (theme={{theme}}, state=open, labels=Bug,Safari, toggled=Checkout, suggested=Checkout,Accessibility, placed=true)
- **StatusPicker** (theme={{theme}}, state=menu, placed=true)

## Token

`--accent`, `--accent-dim`, `--danger`, `--elevation-lift`, `--elevation-modal`, `--elevation-overlay`, `--elevation-rest`, `--fg`, `--fg-bot-5`, `--fg-disabled`, `--fg-muted`, `--fg-on-accent`, `--fg-on-popover`, `--fg-on-presence`, `--fg-on-primary`, `--fg-on-tile-1`, `--fg-on-tooltip`, `--fg-subtle`, `--fill-faint`, `--fill-hover`, `--fill-primary`, `--fill-regular`, `--fill-scrim`, `--fill-selected`, `--fill-strong`, `--font-sans`, `--label-blue`, `--label-gray`, `--label-green`, `--label-orange`, `--label-red`, `--label-teal`, `--label-violet`, `--label-yellow`, `--line`, `--line-control`, `--line-hair`, `--line-overlay`, `--line-overlay-divider`, `--line-presence-1`, `--radius-capsule`, `--radius-card`, `--radius-inner`, `--radius-panel`, `--radius-row`, `--status-active`, `--status-attention`, `--status-attention-dim`, `--status-done`, `--surface-card`, `--surface-float`, `--surface-ground`, `--surface-pane`, `--surface-popover`, `--surface-tooltip`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- component **DeskShell**
- component **DeskWorkspaceBar**
- main aria-label=“Task {{pageNum}} {{pageTitle}}”
  - header
    - nav aria-label=“Breadcrumb”
      - a “{{breadcrumbTitle}}”
      - each `{{crumbs}}` as `k`
        - “/”
        - if `{{k.isLink}}`
          - a title=“{{k.num}}” “{{k.title}}”
        - if `{{k.isFold}}`
          - button aria-label=“Show {{foldedCount}} more parent Tasks” aria-expanded=“true” type=“button”
            - svg
      - “/”
      - “{{pageNum}}”
      - if `{{foldOpen}}`
        - div role=“menu” aria-label=“Parent Tasks”
          - each `{{folded}}` as `f`
            - button role=“menuitem” type=“button”
              - svg
              - “{{f.num}}”
              - “{{f.title}}”
    - if `{{hasPrimary}}`
      - button type=“button” “{{primaryLabel}}”
    - if `{{showTask}}`
      - button aria-label=“More actions” aria-expanded=“{{menuOpen}}” type=“button”
        - svg
  - if `{{isDeleted}}`
    - section aria-label=“{{deletedTitle}}”
      - svg
      - h1 “{{deletedTitle}}”
      - p “{{deletedText}}”
      - if `{{canRestore}}`
        - button type=“button” “{{deletedAction}}”
  - if `{{showTask}}`
    - section aria-label=“Task”
      - h1 “{{pageTitle}}”
      - if `{{showParent}}`
        - “Sub-task of”
        - a aria-label=“{{parent.num}} {{parent.title}}”
          - svg
          - “{{parent.num}}”
          - “{{parent.title}}”
        - button aria-label=“{{parent.ring.label}}, show all” aria-expanded=“{{siblingsOpen}}” type=“button”
          - svg
          - “{{parent.ring.text}}”
        - if `{{siblingsOpen}}`
          - div role=“menu” aria-label=“Sub-tasks of {{parent.num}}”
            - “Sub-tasks of {{parent.num}}”
            - each `{{siblings}}` as `b`
              - button role=“menuitem” aria-current=“{{b.current}}” type=“button”
                - svg
                - “{{b.num}}”
                - “{{b.title}}”
                - if `{{b.isCurrent}}` “This Task”
      - if `{{narrow}}`
        - ul aria-label=“Properties”
          - each `{{chips}}` as `p`
            - li
              - if `{{p.isLabels}}`
                - if `{{editable}}`
                  - button aria-label=“Change labels” aria-expanded=“{{labelPicker}}” type=“button” title=“Change labels (L)”
                    - svg
                    - if `{{p.noLabels}}` “Labels”
                - each `{{p.labels}}` as `l`
                  - if `{{l.editable}}`
                    - button aria-label=“{{l.aria}}, change labels” type=“button” title=“{{l.name}}” “{{l.name}}”
                  - if `{{l.plain}}`
                    - span aria-label=“{{l.aria}}” title=“{{l.name}}” “{{l.name}}”
              - if `{{p.editable}}`
                - button aria-label=“{{p.aria}}” type=“button”
                  - if `{{p.isGlyph}}`
                    - svg
                  - if `{{p.isPriority}}`
                    - svg
                  - if `{{p.isPerson}}` “{{p.letter}}”
                  - if `{{p.isNobody}}`
                  - if `{{p.isBot}}`
                    - svg
                  - if `{{p.isLink}}`
                    - svg
                  - if `{{p.isProject}}`
                    - svg
                  - “{{p.chipText}}”
                  - if `{{p.hasChipNote}}` “{{p.chipNote}}”
              - if `{{p.isFact}}` “{{p.chipText}}”
              - if `{{p.readOnly}}` “{{p.readText}} {{p.chipNote}}”
      - section aria-label=“Description”
        - if `{{history}}`
          - div role=“status”
            - “Viewing revision 3 by Leen, Dec 9”
            - button type=“button” “Restore this version”
          - p “The pay button does not respond to clicks in Safari. Customers on Safari cannot pay.”
        - if `{{currentText}}`
          - p
            - “{{descBefore}}”
            - “{{descSelected}}”
            - if `{{coEditing}}`
              - span role=“img” aria-label=“Mei is editing here” “Mei”
            - “{{descAfter}}”
        - ul
          - each `{{criteria}}` as `c`
            - li
              - if `{{c.isItem}}`
                - span role=“img” aria-label=“{{c.label}}”
                  - if `{{c.done}}`
                    - svg
                - “{{c.text}}”
              - if `{{c.isChip}}`
                - a
                  - svg
                  - “{{c.text}}”
                  - “{{c.meta}}”
              - if `{{c.hasToolbar}}`
                - div role=“toolbar” aria-label=“Text”
                  - each `{{textTools}}` as `x`
                    - button aria-label=“{{x.label}}” type=“button”
                      - svg
                  - button type=“button”
                    - svg
                    - “Convert to sub-tasks”
                    - kbd “⌘⇧O”
        - if `{{convertConflict}}`
          - div role=“status”
            - “3 sub-tasks were created. Mei changed the selected text while you were offline, so the text was not replaced.”
            - button type=“button” “Show sub-tasks”
            - button type=“button” “Undo”
            - button aria-label=“Dismiss notice” type=“button”
              - svg
        - if `{{uploading}}`
          - figure aria-label=“safari-17-trace.png, uploading, 64 percent”
            - “safari-17-trace.png”
            - “Uploading 64%”
        - if `{{slashOpen}}`
          - “/”
          - “Type to filter blocks”
          - div role=“menu” aria-label=“Insert block”
            - “Blocks”
            - each `{{slashItems}}` as `i`
              - div role=“menuitem”
                - svg
                - “{{i.name}}”
                - “{{i.hint}}”
      - if `{{hasSubtasks}}`
        - section aria-label=“Sub-tasks”
          - h2
            - button aria-expanded=“true” type=“button”
              - svg
              - “Sub-tasks”
          - if `{{hasProgress}}`
            - span role=“img” aria-label=“{{progress.label}}”
              - svg
              - “{{progress.text}}”
          - if `{{progressTip}}`
            - div role=“tooltip”
              - each `{{tipRows}}` as `q`
                - svg
                - “{{q.name}}”
                - “{{q.count}}”
          - if `{{hasRows}}`
            - button aria-pressed=“{{hideCompleted}}” type=“button” “Hide completed”
          - if `{{editable}}`
            - button aria-label=“Add sub-task” type=“button”
              - svg
          - if `{{allDone}}`
            - div role=“status”
              - “All sub-tasks are done.”
              - button type=“button” “Mark as Accepted”
          - ul role=“tree” aria-label=“Sub-tasks”
            - each `{{subtasks}}` as `t`
              - li role=“treeitem” aria-expanded=“{{t.expanded}}”
                - if `{{t.dropLine}}`
                - if `{{t.hasKids}}`
                  - button aria-label=“{{t.toggleLabel}}” type=“button”
                    - svg
                - if `{{editable}}`
                  - button aria-label=“Status: {{t.status}}” type=“button”
                    - svg
                - if `{{guest}}`
                  - span role=“img” aria-label=“Status: {{t.status}}”
                    - svg
                - “{{t.num}}”
                - a “{{t.title}}”
                - if `{{t.hasRing}}`
                  - span role=“img” aria-label=“{{t.ring.label}}”
                    - svg
                    - “{{t.ring.text}}”
                - if `{{t.hasDue}}`
                  - svg
                  - “{{t.due}}”
                - if `{{editable}}`
                  - button aria-label=“Priority: {{t.priority}}” type=“button”
                    - svg
                - if `{{guest}}`
                  - span role=“img” aria-label=“Priority: {{t.priority}}”
                    - svg
                - if `{{t.isBot}}`
                  - svg role=“img” aria-label=“Delegated to Ada”
                - if `{{t.isPerson}}`
                  - if `{{editable}}`
                    - button aria-label=“Owner: {{t.owner}}” type=“button” “{{t.letter}}”
                  - if `{{guest}}`
                    - span role=“img” aria-label=“Owner: {{t.owner}}” “{{t.letter}}”
                - if `{{t.isNobody}}`
                  - if `{{editable}}`
                    - button aria-label=“Owner: Unassigned” type=“button”
                  - if `{{guest}}`
                    - span role=“img” aria-label=“Owner: Unassigned”
            - if `{{hasGhost}}`
              - li
                - svg
                - “{{ghost.num}}”
                - “{{ghost.title}}”
          - if `{{hasHiddenNote}}` “{{hiddenNote}}”
          - if `{{composer}}`
            - div role=“group” aria-label=“New sub-task”
              - if `{{composerTitle}}`
                - svg
                - div role=“textbox” aria-label=“Sub-task title”
                  - “{{composerText}}”
                  - “{{composerHint}}”
                - button aria-label=“Open in New Task” type=“button” title=“Open in New Task”
                  - svg
              - if `{{pastePreview}}`
                - h3 “Create sub-tasks from {{pasteLines}} lines”
                - “Indented lines go under the line above.”
                - ul aria-label=“Pasted lines”
                  - each `{{pasteRows}}` as `l`
                    - li
                      - span role=“checkbox” aria-label=“Create {{l.text}}” aria-checked=“{{l.checked}}”
                        - if `{{l.on}}`
                          - svg
                      - “{{l.text}}”
                      - if `{{l.off}}` “Already checked off”
              - if `{{pasteLimit}}`
                - div role=“textbox” aria-label=“Pasted lines”
                  - each `{{limitLines}}` as `l` “{{l.text}}”
                - span role=“alert” “63 lines pasted. You can create up to 50 sub-tasks at once. Remove 13 lines to continue.”
              - button aria-label=“Priority: {{composerPriority}}” type=“button”
                - svg
                - “{{composerPriority}}”
              - button aria-label=“Owner: {{composerOwner}}” type=“button”
                - if `{{composerHasOwner}}` “M”
                - if `{{composerNoOwner}}`
                - “{{composerOwner}}”
              - if `{{composerTitle}}` “⌘↵ Create and close”
              - button type=“button” “Cancel”
              - button type=“button”
                - “{{composerAction}}”
                - kbd “↵”
      - if `{{noSubtasks}}`
        - button type=“button”
          - svg
          - “Add sub-tasks”
      - section aria-label=“Activity”
        - h2 “Activity”
        - button type=“button” “Unsubscribe”
        - span role=“img” aria-label=“Subscribers: Mei, Leen, you”
          - each `{{subscribers}}` as `m` “{{m.letter}}”
        - ol
          - each `{{before}}` as `e`
            - li
              - if `{{e.isComment}}`
                - article aria-label=“Comment by {{e.actor}}”
                  - “{{e.letter}}”
                  - “{{e.actor}}”
                  - “{{e.time}}”
                  - p “{{e.body}}”
                  - each `{{e.reactions}}` as `r`
                    - button aria-label=“{{r.aria}}” aria-pressed=“{{r.mine}}” type=“button”
                      - “{{r.emoji}}”
                      - “{{r.count}}”
                  - button aria-label=“Add reaction” type=“button”
                    - svg
                  - each `{{e.replies}}` as `y`
                    - “{{y.letter}}”
                    - “{{y.actor}}”
                    - “{{y.time}}”
                    - p “{{y.body}}”
                  - div role=“textbox” aria-label=“Leave a reply”
                    - “Z”
                    - “Leave a reply…”
              - if `{{e.isLine}}`
                - if `{{e.isBot}}`
                  - svg
                - if `{{e.isPerson}}` “{{e.letter}}”
                - if `{{e.isCollapsed}}`
                  - svg
                - if `{{e.isFold}}`
                  - svg
                - if `{{e.isBlocked}}`
                  - svg
                - if `{{e.isOwnerCleared}}`
                  - svg
                - if `{{e.isDetached}}`
                  - svg
                - “{{e.actor}}”
                - if `{{e.hasVia}}`
                  - “via”
                  - “{{e.via}}”
                - “{{e.text}}”
                - each `{{e.parts}}` as `x` “{{x.text}}”
                - if `{{e.isRunning}}` “Running”
                - if `{{e.hasAction}}`
                  - a “{{e.action}}”
                - if `{{e.canExpand}}`
                  - button aria-expanded=“{{e.hasList}}” type=“button” “{{e.expandLabel}}”
                - “{{e.time}}”
              - if `{{e.hasList}}`
                - ul
                  - each `{{e.list}}` as `i`
                    - li
                      - svg
                      - “{{i.num}}”
                      - “{{i.title}}”
              - if `{{e.hasBody}}`
                - p “{{e.body}}”
              - if `{{e.hasNote}}` “{{e.note}}”
        - if `{{hasCard}}`
          - component **BotDecisionCard**
        - div role=“textbox” aria-label=“Leave a comment” “Leave a comment…”
        - button aria-label=“Attach files” type=“button”
          - svg
        - button aria-label=“Comment” type=“button”
          - svg
    - if `{{showProps}}`
      - aside aria-label=“Properties”
        - each `{{props}}` as `p`
          - if `{{p.isRow}}`
            - “{{p.label}}”
            - if `{{p.isButton}}`
              - button aria-label=“{{p.aria}}” aria-expanded=“{{p.open}}” type=“button”
                - if `{{p.isGlyph}}`
                  - svg
                - if `{{p.isPriority}}`
                  - svg
                - if `{{p.isPerson}}` “{{p.letter}}”
                - if `{{p.isNobody}}`
                - if `{{p.isBot}}`
                  - svg
                - if `{{p.isCalendar}}`
                  - svg
                - if `{{p.isPlay}}`
                  - svg
                - if `{{p.isLink}}`
                  - svg
                - if `{{p.isProject}}`
                  - svg
                - “{{p.value}}”
                - if `{{p.hasNote}}` “{{p.note}}”
            - if `{{p.isText}}`
              - if `{{p.isGlyph}}`
                - svg
              - if `{{p.isPriority}}`
                - svg
              - if `{{p.isPerson}}` “{{p.letter}}”
              - if `{{p.isNobody}}`
              - if `{{p.isBot}}`
                - svg
              - if `{{p.isCalendar}}`
                - svg
              - if `{{p.isPlay}}`
                - svg
              - if `{{p.isLink}}`
                - svg
              - if `{{p.isProject}}`
                - svg
              - “{{p.value}}”
              - if `{{p.hasNote}}` “{{p.note}}”
            - each `{{p.subs}}` as `u`
              - if `{{u.isDot}}`
              - if `{{u.isLock}}`
                - svg
              - if `{{u.isLink}}`
                - svg
              - if `{{u.isTask}}`
                - svg
              - “{{u.text}}”
              - if `{{u.hasNote}}` “{{u.note}}”
          - if `{{p.isLabels}}`
            - section aria-label=“Labels”
              - “Labels”
              - if `{{editable}}`
                - button aria-label=“Change labels” aria-expanded=“{{labelPicker}}” type=“button”
                  - svg
              - if `{{labelTip}}`
                - span role=“tooltip”
                  - “Change labels”
                  - kbd “L”
              - if `{{p.hasLabels}}`
                - each `{{p.labels}}` as `l`
                  - if `{{l.editable}}`
                    - button aria-label=“{{l.aria}}, change labels” type=“button” title=“{{l.name}}” “{{l.name}}”
                  - if `{{l.plain}}`
                    - span aria-label=“{{l.aria}}” title=“{{l.name}}” “{{l.name}}”
              - if `{{p.noLabels}}` “None”
          - if `{{p.isMeta}}` “{{p.value}}”
    - if `{{historyPanel}}`
      - aside aria-label=“Description history”
        - h2 “Description history”
        - button aria-label=“Close description history” type=“button”
          - svg
        - div role=“listbox” aria-label=“Description revisions”
          - each `{{revisions}}` as `v`
            - div role=“option” aria-selected=“{{v.selected}}”
              - “{{v.letter}}”
              - “{{v.summary}}”
              - “{{v.meta}}”
              - if `{{v.current}}` “Current”
        - “Restoring creates a new revision. History is never rewritten.”
  - if `{{hasToast}}`
    - div role=“status”
      - “{{toast.text}}”
      - if `{{toast.hasDetail}}` “{{toast.detail}}”
      - if `{{toast.hasAction}}`
        - button type=“button” “{{toast.action}}”
      - if `{{toast.hasUndo}}`
        - button type=“button”
          - “Undo”
          - kbd “⌘Z”
      - button aria-label=“Dismiss notice” type=“button”
        - svg
- if `{{parentPicker}}`
  - div role=“dialog” aria-label=“Sub-task of”
    - “PAY-41 Fix Safari pay click”
    - div role=“combobox” aria-label=“Sub-task of” aria-expanded=“true” “Make this a sub-task of...”
    - div role=“listbox” aria-label=“Tasks”
      - each `{{pickerRows}}` as `r`
        - div role=“option” aria-selected=“{{r.selected}}”
          - svg
          - “{{r.num}}”
          - if `{{r.hasParent}}`
            - “{{r.parent}}”
            - “›”
          - “{{r.title}}”
          - if `{{r.isCurrent}}` “Current parent”
- if `{{labelPicker}}`
  - component **LabelPicker**
- if `{{statusMenu}}`
  - component **StatusPicker**
- if `{{menuOpen}}`
  - div role=“menu” aria-label=“More actions”
    - each `{{menu}}` as `m`
      - if `{{m.isSep}}`
        - div role=“separator”
      - if `{{m.isItem}}`
        - button role=“menuitem” type=“button”
          - “{{m.label}}”
          - if `{{m.hasKey}}`
            - kbd “{{m.key}}”
          - if `{{m.isSub}}`
            - svg
  - if `{{markAsOpen}}`
    - div role=“menu” aria-label=“Mark as”
      - each `{{markAs}}` as `m`
        - button role=“menuitem” type=“button”
          - “{{m.label}}”
          - if `{{m.hasKey}}`
            - kbd “{{m.key}}”

## Copy

### Template

- “Task {{pageNum}} {{pageTitle}}”
- “Breadcrumb”
- “/”
- “Show {{foldedCount}} more parent Tasks”
- “Parent Tasks”
- “More actions”
- “Task”
- “Sub-task of”
- “{{parent.ring.label}}, show all”
- “Sub-tasks of {{parent.num}}”
- “This Task”
- “Properties”
- “Change labels”
- “Change labels (L)”
- “Labels”
- “{{l.aria}}, change labels”
- “Description”
- “Viewing revision 3 by Leen, Dec 9”
- “Restore this version”
- “The pay button does not respond to clicks in Safari. Customers on Safari cannot pay.”
- “Mei is editing here”
- “Mei”
- “Text”
- “Convert to sub-tasks”
- “⌘⇧O”
- “3 sub-tasks were created. Mei changed the selected text while you were offline, so the text was not replaced.”
- “Show sub-tasks”
- “Undo”
- “Dismiss notice”
- “safari-17-trace.png, uploading, 64 percent”
- “safari-17-trace.png”
- “Uploading 64%”
- “Type to filter blocks”
- “Insert block”
- “Blocks”
- “Sub-tasks”
- “Hide completed”
- “Add sub-task”
- “All sub-tasks are done.”
- “Mark as Accepted”
- “Status: {{t.status}}”
- “Due date”
- “Priority: {{t.priority}}”
- “Delegated to Ada”
- “Owner: {{t.owner}}”
- “Owner: Unassigned”
- “New sub-task”
- “Sub-task title”
- “Open in New Task”
- “Create sub-tasks from {{pasteLines}} lines”
- “Indented lines go under the line above.”
- “Pasted lines”
- “Create {{l.text}}”
- “Already checked off”
- “63 lines pasted. You can create up to 50 sub-tasks at once. Remove 13 lines to continue.”
- “Priority: {{composerPriority}}”
- “Owner: {{composerOwner}}”
- “M”
- “⌘↵ Create and close”
- “Cancel”
- “↵”
- “Add sub-tasks”
- “Activity”
- “Unsubscribe”
- “Subscribers: Mei, Leen, you”
- “Comment by {{e.actor}}”
- “Add reaction”
- “Leave a reply”
- “Z”
- “Leave a reply…”
- “via”
- “Running”
- “Leave a comment”
- “Leave a comment…”
- “Attach files”
- “Comment”
- “L”
- “None”
- “Description history”
- “Close description history”
- “Description revisions”
- “Current”
- “Restoring creates a new revision. History is never rewritten.”
- “⌘Z”
- “PAY-41 Fix Safari pay click”
- “Make this a sub-task of...”
- “Tasks”
- “›”
- “Current parent”
- “Mark as”

### Script (default data and state-switched copy)

- “M”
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
- “M5.6 5.6l4.8 4.8M10.4 5.6l-4.8 4.8”
- “M5 8.2 7.1 10.3 11 6”
- “Needs reproduction on a physical iPhone or iPad”
- “Stripe v2”
- “, archived”
- “Bug”
- “Accessibility”
- “Checkout”
- “Safari”
- “Met”
- “Not yet met”
- “Safari 17: the pay window opens within 300 ms of a click”
- “Chrome and Firefox behavior unchanged”
- “VoiceOver reads the button label and price”
- “Cover the rebind with a WebKit test”
- “You”
- “Rebind the listener after the pay window closes”
- “Mei”
- “Replace the passive click listener on the pay button”
- “Reproduce in Safari 17 with a WebKit trace”
- “Leen”
- “Add a VoiceOver label with the price”
- “Fix Safari pay click”
- “Dec 12”
- “Safari 16 Apple Pay sheet fallback”
- “Show the card form when Apple Pay is missing”
- “Keep the cart when the pay window is closed”
- “Tell support which versions are fixed”
- “Safari checkout fixes”
- “Reproduce the reports on Safari 16 and 17”
- “Check the pay window with pop-ups blocked”
- “Support Safari 15”
- “Warn when the pay window is blocked”
- “Move invoices to the new PDF renderer”
- “Try the headless browser renderer”
- “Keep both renderers behind a switch”
- “Port the invoice template”
- “Line items and taxes”
- “Refund notes”
- “Match the old page breaks”
- “Regenerate the November invoices”
- “Spot-check 20 invoices”
- “Keep the old invoice numbers”
- “Remove the old renderer”
- “Reconcile failed payouts”
- “Keep focus on the pay button after the pay window closes”
- “PAY-…”
- “PAY-”
- “completed,”
- “Collapse”
- “Expand”
- “High”
- “Medium”
- “Z”
- “Canceled, not counted”
- “PAY-45”
- “Apple Pay on web checkout”
- “Refund flow for partial captures”
- “Saved cards for returning customers”
- “Checkout breaks in several ways on Safari 16 and 17. Ship the fixes together so support can close the open reports.”
- “Card and Apple Pay both work on Safari 16 and 17”
- “Every Safari payment report from November is closed”
- “Invoices still use the renderer we stop paying for in January. Move every invoice to the new one without changing how it looks.”
- “A new invoice and its old PDF look the same side by side”
- “The listener is bound once and lost when the pay window closes. The test should fail without the rebind.”
- “Show the card form when Apple Pay is missing or declined”
- “Keep the cart, and say why the pay window closed”
- “Bold”
- “M4.5 3h4a2.5 2.5 0 0 1 0 5h-4zM4.5 8h4.75a2.5 2.5 0 0 1 0 5H4.5z”
- “Italic”
- “M6.5 3h5M4.5 13h5M9.5 3l-3 10”
- “Strikethrough”
- “M3 8h10M11 5c-.4-1.3-1.5-2-3-2-1.700 0-3 .9-3 2.300M5 11c.4 1.300 1.500 2 3 2 1.700 0 3-.9 3-2.300”
- “Code”
- “M5.5 4.500L2 8l3.500 3.500M10.500 4.500L14 8l-3.500 3.500”
- “Link”
- “M6.500 9.500 9.500 6.500M7 4.500l1-1a2.800 2.800 0 0 1 4 4l-1 1M9 11.500l-1 1a2.800 2.800 0 0 1-4-4l1-1”
- “Pick the renderer”
- “PAY-40 accepted.”
- “sub-tasks are still open.”
- “Complete all”
- “PAY-40 canceled.”
- “Cancel all”
- “Only up to 500 can be completed at once, so they stay as they are.”
- “PAY-40 and 6 sub-tasks accepted”
- “PAY-41 labels changed”
- “Could not undo”
- “Mei changed labels on PAY-41 after you did. Nothing was changed.”
- “Triage was not added to PAY-41”
- “Mei deleted it. Your other changes were saved.”
- “PAY-41 and”
- “sub-tasks deleted”
- “Mei moved PAY-45 after you did. Nothing was changed.”
- “sub-tasks created”
- “sub-tasks created from the description”
- “sub-tasks moved to Instant payouts”
- “PAY-41 is now a sub-task of PAY-44.”
- “PAY-58 is a top-level Task in Payments v2”
- “Its parent PAY-40 was deleted while you were offline.”
- “PAY-58 is a top-level Task without a Project”
- “PAY-40 and its Project were permanently deleted while you were offline.”
- “Ada”
- “Hide”
- “Show”
- “created the Task”
- “added 5 sub-tasks”
- “made this a sub-task of PAY-40”
- “moved this from PAY-40 to PAY-44”
- “made this a sub-task of PAY-56”
- “PAY-40 was deleted before this Task was synced”
- “both were permanently deleted before this Task was synced”
- “Triage”
- “Is this the slow tap we closed as by design last month? If so it is not a bug.”
- “Codex”
- “The pay button worked in Safari 17 until the Dec 2 release, so this is a regression.”
- “set status to In progress”
- “A failing WebKit test now reproduces it.”
- “delegated to Ada, finished twice on Leen's MacBook”
- “requested review from you”
- “imported GitHub Issue #88, set priority to High, added Bug and Safari”
- “Only Safari 17 is affected. Keep Chrome and Firefox unchanged.”
- “Leen and you”
- “Confirmed on 17.2 as well. 17.1 is fine.”
- “marked this as blocked by PAY-38 Upgrade Stripe.js to v4”
- “delegated to Ada”
- “accepted the delegation”
- “is waiting on PAY-38”
- “Starts by itself when PAY-38 is accepted”
- “started on Leen's MacBook”
- “created 3 sub-tasks”
- “attempt failed: e2e timed out after 10 min”
- “Retry”
- “Revision r1”
- “superseded by r2”
- “finished on Leen's MacBook”
- “requested review from Mei”
- “Mei left the Workspace”
- “Revision r2”
- “changes requested”
- “requested changes on r2”
- “VoiceOver still reads the button as 'button'. Add an accessible label with the price.”
- “Ada will pick this up”
- “Running · 12m”
- “Not started”
- “Waiting on PAY-38”
- “Failed”
- “Finished”
- “Labels”
- “Status”
- “Instant payouts”
- “Payments v2”
- “Follows”
- “Created”
- “Updated”
- “Priority”
- “Owner”
- “Project”
- “No Project”
- “Due date”
- “Due Dec 12”
- “None”
- “Infra”
- “3h ago by you”
- “Dec 4 by Mei”
- “9m ago”
- “Unassigned”
- “Follows PAY-40”
- “Bot”
- “Leen's Bot”
- “Ada · MacBook offline”
- “Ada · Leen's MacBook”
- “Leen's MacBook offline”
- “Leen's MacBook”
- “Private to Leen's MacBook”
- “Execution”
- “Reviewer”
- “Blocked by”
- “PAY-38”
- “Blocked by PAY-38”
- “PAY-38 Upgrade Stripe.js to v4”
- “Related”
- “PAY-37”
- “Related PAY-37”
- “PAY-37 Checkout button redesign”
- “Links”
- “Issue #88”
- “PR #10812”
- “2m ago”
- “1d ago”
- “18m ago”
- “Delegate…”
- “Copy link”
- “Copy ID”
- “Copy branch name”
- “Mark as”
- “Move to Project”
- “Create related”
- “Make a copy…”
- “Move to another Workspace…”
- “⌘⇧M”
- “Show description history”
- “Cancel Task”
- “Delete Task”
- “Parent of…”
- “Sub-task of…”
- “⇧P”
- “Remove parent”
- “Blocked by…”
- “M B”
- “Blocking…”
- “M X”
- “Related to…”
- “M R”
- “Duplicate of…”
- “M M”
- “- Export every invoice from 2023”
- “- Export every invoice from 2024”
- “- Check the ones with refunds”
- “- Export every invoice from 2025”
- “- Compare totals with the ledger”
- “- Compare tax lines with the ledger”
- “Say what to do when pop-ups are”
- “Sub-task title, or paste a list”
- “Create”
- “Create sub-tasks”
- “L”
- “completed or canceled sub-tasks hidden”
- “The pay button on the checkout page does not respond to clicks in”
- “Safari 17”
- “. Customers on Safari cannot complete payment.”
- “Deleted with PAY-40”
- “PAY-41 was deleted”
- “Mei deleted PAY-40 Safari checkout fixes on Dec 10, and PAY-41 Fix Safari pay click with it.”
- “Mei or the Workspace Owner”
- “can restore them together until Jan 9.”
- “Mei deleted Fix Safari pay click on Dec 10. You can restore it until Jan 9.”
- “Restore PAY-40 and”
- “Restore”
- “Payments”
- “Edited the checklist”
- “Today, 10:42”
- “Added a checklist item”
- “Yesterday”
- “Edited the first paragraph”
- “Dec 9”
- “Imported from GitHub Issue #88”
- “Dec 4”
- “Heading”
- “A section title”
- “M3 3v10M13 3v10M3 8h10”
- “To-do”
- “Track a checklist”
- “M2.5 2.5h11v11h-11zM5.5 8.2l1.8 1.8 3.2-3.8”
- “List”
- “Bulleted or numbered”
- “M6 4h7M6 8h7M6 12h7M3 4h.01M3 8h.01M3 12h.01”
- “Monospaced snippet”
- “M5.5 4.5L2 8l3.5 3.5M10.5 4.5L14 8l-3.5 3.5”
- “Quote”
- “Call out a line”
- “M3 3v10M6.5 5h6.5M6.5 8h6.5M6.5 11h4”
- “Image”
- “Upload or paste”
- “M2.5 3.5h11v9h-11zM2.5 10.5l3-3 3 3 2-2 3 3M10 6.25h.01”
