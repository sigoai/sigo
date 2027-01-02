<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · Task detail (DeskTaskDetail)

- Source: [DeskTaskDetail.dc.html](../DeskTaskDetail.dc.html)
- Source hash: `sha256:f25c072e4f6f5906`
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
| `state` | enum | reviewer / review / review-writing / review-changes / review-working / review-superseded / review-newer / review-offline / review-teammate / review-unassigned / review-accepted / review-above / review-above-ready / review-includes / review-accepted-last / review-risks / review-scrolled / review-list-changed / review-picture / title-edit / planned / assign-bot / blocked / running / question / answered / not-sent / failed / offline / request-changes / changes / accepted / closed / teammate / guest / loading / long / offline-changes / menu / status-menu / label-picker / parent-picker / mark-as / relation-picker / relation-remove / duplicate / history / history-open / history-name / history-name-now / history-restored / slash / convert / co-editing / uploading / deleted / deleted-no-restore / sub-tasks / composer / paste-preview / paste-created / drag-nest / all-done / sub-task-deleted / undo-conflict / comments / comment-writing / comments-unread / comment-arrived / unassigned / former-member / working / assignee-picker / confirm-unassign / confirm-assign / agent-menu / confirm-end | "reviewer" |
| `width` | enum | wide / narrow / small | "wide" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| state=planned / blocked / running / failed / reviewer / teammate / changes / accepted / offline / menu, platform=desktop, width=wide | desktop | partial | 1 |
| state=planned / blocked / running / failed / reviewer / teammate / changes / accepted / offline / menu, platform=web, width=wide | web | partial | 1 |
| state=deleted / guest, platform=desktop, width=wide | desktop | partial | 1 |
| state=co-editing / slash / uploading, platform=desktop, width=wide | desktop | partial | 1 |
| state=history, platform=desktop, width=wide | desktop | implemented | 1 |
| state=deleted / guest, platform=web, width=wide | web | partial | 1 |
| state=co-editing / slash / uploading, platform=web, width=wide | web | partial | 1 |
| state=history, platform=web, width=wide | web | implemented | 1 |
| state=reviewer / running / planned, platform=desktop, width=narrow | desktop | partial | 1 |
| state=all-done / closed, width=wide / narrow, platform=desktop | desktop | partial | 0 |
| state=paste-preview / paste-created, width=wide / narrow, platform=desktop | desktop | partial | 2 |
| state=drag-nest, width=wide / narrow, platform=desktop | desktop | partial | 1 |
| state=parent-picker, width=wide / narrow, platform=desktop | desktop | partial | 0 |
| state=mark-as / relation-picker / relation-remove / duplicate, width=wide / narrow, platform=desktop | desktop | partial | 1 |
| state=undo-conflict, width=wide / narrow, platform=desktop | desktop | partial | 0 |
| state=sub-task-deleted, width=wide / narrow, platform=desktop | desktop | partial | 0 |
| state=deleted-no-restore, width=wide / narrow, platform=desktop | desktop | partial | 0 |
| state=sub-tasks / composer, width=wide / narrow, platform=desktop | desktop | partial | 0 |
| state=all-done / closed, width=wide / narrow, platform=web | web | partial | 0 |
| state=paste-preview / paste-created, width=wide / narrow, platform=web | web | partial | 2 |
| state=drag-nest, width=wide / narrow, platform=web | web | partial | 1 |
| state=parent-picker, width=wide / narrow, platform=web | web | partial | 0 |
| state=mark-as / relation-picker / relation-remove / duplicate, width=wide / narrow, platform=web | web | partial | 1 |
| state=undo-conflict, width=wide / narrow, platform=web | web | partial | 0 |
| state=sub-task-deleted, width=wide / narrow, platform=web | web | partial | 0 |
| state=deleted-no-restore, width=wide / narrow, platform=web | web | partial | 0 |
| state=sub-tasks / composer, width=wide / narrow, platform=web | web | partial | 0 |
| state=label-picker, width=wide / narrow, platform=desktop | desktop | not-started | 0 |
| state=status-menu, width=wide / narrow, platform=desktop | desktop | partial | 1 |
| state=label-picker, width=wide / narrow, platform=web | web | not-started | 0 |
| state=status-menu, width=wide / narrow, platform=web | web | partial | 1 |
| state=label-picker, platform=web, width=wide | web | partial | 0 |
| state=label-picker, platform=desktop, width=wide | desktop | partial | 0 |
| state=assign-bot / question / answered / not-sent / request-changes / loading / long / offline-changes, platform=desktop, width=wide | desktop | not-started | 0 |
| state=assign-bot / question / answered / not-sent / request-changes / loading / long / offline-changes, platform=web, width=wide | web | not-started | 0 |
| state=convert, platform=desktop, width=wide | desktop | not-started | 0 |
| state=convert, platform=web, width=wide | web | not-started | 0 |
| state=planned / reviewer, platform=desktop, width=small | desktop | not-started | 0 |
| state=planned / reviewer, platform=web, width=small | web | not-started | 0 |
| state=comments / comment-writing, platform=desktop, width=wide | desktop | partial | 1 |
| state=deleted-comment, platform=desktop, width=wide | desktop | partial | 0 |
| state=comment-arrived, platform=desktop, width=wide | desktop | partial | 2 |
| state=comments-unread, platform=desktop, width=wide | desktop | partial | 1 |
| state=comments / comment-writing, platform=web, width=wide | web | partial | 1 |
| state=deleted-comment, platform=web, width=wide | web | partial | 0 |
| state=comment-arrived, platform=web, width=wide | web | partial | 2 |
| state=comments-unread, platform=web, width=wide | web | partial | 1 |
| state=unassigned / former-member / assignee-picker, platform=desktop, width=wide / narrow | desktop | partial | 1 |
| state=working / confirm-unassign / confirm-assign / agent-menu / confirm-end, platform=desktop, width=wide / narrow | desktop | partial | 1 |
| state=unassigned / former-member / assignee-picker, platform=web, width=wide / narrow | web | partial | 1 |
| state=working / confirm-unassign / confirm-assign / agent-menu / confirm-end, platform=web, width=wide / narrow | web | partial | 1 |
| state=history-open / history-name / history-name-now / history-restored, platform=desktop, width=wide | desktop | implemented | 0 |
| state=history, platform=desktop, width=narrow | desktop | implemented | 0 |
| state=history / history-open, platform=desktop, width=small | desktop | implemented | 0 |
| state=history-open / history-name / history-name-now / history-restored, platform=web, width=wide | web | implemented | 0 |
| state=history, platform=web, width=narrow | web | implemented | 0 |
| state=history / history-open, platform=web, width=small | web | implemented | 0 |
| state=review / review-writing / review-changes / review-working / review-superseded / review-newer / review-offline / review-teammate / review-unassigned / review-accepted / review-above / review-above-ready / review-includes, platform=desktop, width=wide | desktop | partial | 0 |
| state=review, platform=desktop, width=narrow | desktop | partial | 0 |
| state=review / review-writing / review-changes / review-working / review-superseded / review-newer / review-offline / review-teammate / review-unassigned / review-accepted / review-above / review-above-ready / review-includes, platform=web, width=wide | web | partial | 0 |
| state=review, platform=web, width=narrow | web | partial | 0 |
| state=review-accepted-last / review-risks / review-scrolled / review-list-changed / review-picture / title-edit, platform=desktop, width=wide | desktop | not-started | 0 |
| state=review-accepted-last / review-risks / review-scrolled / review-list-changed / review-picture / title-edit, platform=web, width=wide | web | not-started | 0 |
| state=title-edit, platform=desktop, width=wide | desktop | partial | 0 |
| state=title-edit, platform=web, width=wide | web | partial | 0 |

State screenshots (run `pnpm design:render DeskTaskDetail` into `docs/design/export/DeskTaskDetail/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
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
| platform=desktop, state=guest, width=wide | dark | `DeskTaskDetail/platform-desktop__state-guest__width-wide.dark.png` |
| platform=desktop, state=guest, width=wide | light | `DeskTaskDetail/platform-desktop__state-guest__width-wide.light.png` |
| platform=desktop, state=co-editing, width=wide | dark | `DeskTaskDetail/platform-desktop__state-co-editing__width-wide.dark.png` |
| platform=desktop, state=co-editing, width=wide | light | `DeskTaskDetail/platform-desktop__state-co-editing__width-wide.light.png` |
| platform=desktop, state=slash, width=wide | dark | `DeskTaskDetail/platform-desktop__state-slash__width-wide.dark.png` |
| platform=desktop, state=slash, width=wide | light | `DeskTaskDetail/platform-desktop__state-slash__width-wide.light.png` |
| platform=desktop, state=uploading, width=wide | dark | `DeskTaskDetail/platform-desktop__state-uploading__width-wide.dark.png` |
| platform=desktop, state=uploading, width=wide | light | `DeskTaskDetail/platform-desktop__state-uploading__width-wide.light.png` |
| platform=desktop, state=history, width=wide | dark | `DeskTaskDetail/platform-desktop__state-history__width-wide.dark.png` |
| platform=desktop, state=history, width=wide | light | `DeskTaskDetail/platform-desktop__state-history__width-wide.light.png` |
| platform=web, state=deleted, width=wide | dark | `DeskTaskDetail/platform-web__state-deleted__width-wide.dark.png` |
| platform=web, state=deleted, width=wide | light | `DeskTaskDetail/platform-web__state-deleted__width-wide.light.png` |
| platform=web, state=guest, width=wide | dark | `DeskTaskDetail/platform-web__state-guest__width-wide.dark.png` |
| platform=web, state=guest, width=wide | light | `DeskTaskDetail/platform-web__state-guest__width-wide.light.png` |
| platform=web, state=co-editing, width=wide | dark | `DeskTaskDetail/platform-web__state-co-editing__width-wide.dark.png` |
| platform=web, state=co-editing, width=wide | light | `DeskTaskDetail/platform-web__state-co-editing__width-wide.light.png` |
| platform=web, state=slash, width=wide | dark | `DeskTaskDetail/platform-web__state-slash__width-wide.dark.png` |
| platform=web, state=slash, width=wide | light | `DeskTaskDetail/platform-web__state-slash__width-wide.light.png` |
| platform=web, state=uploading, width=wide | dark | `DeskTaskDetail/platform-web__state-uploading__width-wide.dark.png` |
| platform=web, state=uploading, width=wide | light | `DeskTaskDetail/platform-web__state-uploading__width-wide.light.png` |
| platform=web, state=history, width=wide | dark | `DeskTaskDetail/platform-web__state-history__width-wide.dark.png` |
| platform=web, state=history, width=wide | light | `DeskTaskDetail/platform-web__state-history__width-wide.light.png` |
| platform=desktop, state=reviewer, width=narrow | dark | `DeskTaskDetail/platform-desktop__state-reviewer__width-narrow.dark.png` |
| platform=desktop, state=reviewer, width=narrow | light | `DeskTaskDetail/platform-desktop__state-reviewer__width-narrow.light.png` |
| platform=desktop, state=running, width=narrow | dark | `DeskTaskDetail/platform-desktop__state-running__width-narrow.dark.png` |
| platform=desktop, state=running, width=narrow | light | `DeskTaskDetail/platform-desktop__state-running__width-narrow.light.png` |
| platform=desktop, state=planned, width=narrow | dark | `DeskTaskDetail/platform-desktop__state-planned__width-narrow.dark.png` |
| platform=desktop, state=planned, width=narrow | light | `DeskTaskDetail/platform-desktop__state-planned__width-narrow.light.png` |
| platform=desktop, state=all-done, width=wide | dark | `DeskTaskDetail/platform-desktop__state-all-done__width-wide.dark.png` |
| platform=desktop, state=all-done, width=wide | light | `DeskTaskDetail/platform-desktop__state-all-done__width-wide.light.png` |
| platform=desktop, state=all-done, width=narrow | dark | `DeskTaskDetail/platform-desktop__state-all-done__width-narrow.dark.png` |
| platform=desktop, state=all-done, width=narrow | light | `DeskTaskDetail/platform-desktop__state-all-done__width-narrow.light.png` |
| platform=desktop, state=closed, width=wide | dark | `DeskTaskDetail/platform-desktop__state-closed__width-wide.dark.png` |
| platform=desktop, state=closed, width=wide | light | `DeskTaskDetail/platform-desktop__state-closed__width-wide.light.png` |
| platform=desktop, state=closed, width=narrow | dark | `DeskTaskDetail/platform-desktop__state-closed__width-narrow.dark.png` |
| platform=desktop, state=closed, width=narrow | light | `DeskTaskDetail/platform-desktop__state-closed__width-narrow.light.png` |
| platform=desktop, state=paste-preview, width=wide | dark | `DeskTaskDetail/platform-desktop__state-paste-preview__width-wide.dark.png` |
| platform=desktop, state=paste-preview, width=wide | light | `DeskTaskDetail/platform-desktop__state-paste-preview__width-wide.light.png` |
| platform=desktop, state=paste-preview, width=narrow | dark | `DeskTaskDetail/platform-desktop__state-paste-preview__width-narrow.dark.png` |
| platform=desktop, state=paste-preview, width=narrow | light | `DeskTaskDetail/platform-desktop__state-paste-preview__width-narrow.light.png` |
| platform=desktop, state=paste-created, width=wide | dark | `DeskTaskDetail/platform-desktop__state-paste-created__width-wide.dark.png` |
| platform=desktop, state=paste-created, width=wide | light | `DeskTaskDetail/platform-desktop__state-paste-created__width-wide.light.png` |
| platform=desktop, state=paste-created, width=narrow | dark | `DeskTaskDetail/platform-desktop__state-paste-created__width-narrow.dark.png` |
| platform=desktop, state=paste-created, width=narrow | light | `DeskTaskDetail/platform-desktop__state-paste-created__width-narrow.light.png` |
| platform=desktop, state=drag-nest, width=wide | dark | `DeskTaskDetail/platform-desktop__state-drag-nest__width-wide.dark.png` |
| platform=desktop, state=drag-nest, width=wide | light | `DeskTaskDetail/platform-desktop__state-drag-nest__width-wide.light.png` |
| platform=desktop, state=drag-nest, width=narrow | dark | `DeskTaskDetail/platform-desktop__state-drag-nest__width-narrow.dark.png` |
| platform=desktop, state=drag-nest, width=narrow | light | `DeskTaskDetail/platform-desktop__state-drag-nest__width-narrow.light.png` |
| platform=desktop, state=parent-picker, width=wide | dark | `DeskTaskDetail/platform-desktop__state-parent-picker__width-wide.dark.png` |
| platform=desktop, state=parent-picker, width=wide | light | `DeskTaskDetail/platform-desktop__state-parent-picker__width-wide.light.png` |
| platform=desktop, state=parent-picker, width=narrow | dark | `DeskTaskDetail/platform-desktop__state-parent-picker__width-narrow.dark.png` |
| platform=desktop, state=parent-picker, width=narrow | light | `DeskTaskDetail/platform-desktop__state-parent-picker__width-narrow.light.png` |
| platform=desktop, state=mark-as, width=wide | dark | `DeskTaskDetail/platform-desktop__state-mark-as__width-wide.dark.png` |
| platform=desktop, state=mark-as, width=wide | light | `DeskTaskDetail/platform-desktop__state-mark-as__width-wide.light.png` |
| platform=desktop, state=mark-as, width=narrow | dark | `DeskTaskDetail/platform-desktop__state-mark-as__width-narrow.dark.png` |
| platform=desktop, state=mark-as, width=narrow | light | `DeskTaskDetail/platform-desktop__state-mark-as__width-narrow.light.png` |
| platform=desktop, state=relation-picker, width=wide | dark | `DeskTaskDetail/platform-desktop__state-relation-picker__width-wide.dark.png` |
| platform=desktop, state=relation-picker, width=wide | light | `DeskTaskDetail/platform-desktop__state-relation-picker__width-wide.light.png` |
| platform=desktop, state=relation-picker, width=narrow | dark | `DeskTaskDetail/platform-desktop__state-relation-picker__width-narrow.dark.png` |
| platform=desktop, state=relation-picker, width=narrow | light | `DeskTaskDetail/platform-desktop__state-relation-picker__width-narrow.light.png` |
| platform=desktop, state=relation-remove, width=wide | dark | `DeskTaskDetail/platform-desktop__state-relation-remove__width-wide.dark.png` |
| platform=desktop, state=relation-remove, width=wide | light | `DeskTaskDetail/platform-desktop__state-relation-remove__width-wide.light.png` |
| platform=desktop, state=relation-remove, width=narrow | dark | `DeskTaskDetail/platform-desktop__state-relation-remove__width-narrow.dark.png` |
| platform=desktop, state=relation-remove, width=narrow | light | `DeskTaskDetail/platform-desktop__state-relation-remove__width-narrow.light.png` |
| platform=desktop, state=duplicate, width=wide | dark | `DeskTaskDetail/platform-desktop__state-duplicate__width-wide.dark.png` |
| platform=desktop, state=duplicate, width=wide | light | `DeskTaskDetail/platform-desktop__state-duplicate__width-wide.light.png` |
| platform=desktop, state=duplicate, width=narrow | dark | `DeskTaskDetail/platform-desktop__state-duplicate__width-narrow.dark.png` |
| platform=desktop, state=duplicate, width=narrow | light | `DeskTaskDetail/platform-desktop__state-duplicate__width-narrow.light.png` |
| platform=desktop, state=undo-conflict, width=wide | dark | `DeskTaskDetail/platform-desktop__state-undo-conflict__width-wide.dark.png` |
| platform=desktop, state=undo-conflict, width=wide | light | `DeskTaskDetail/platform-desktop__state-undo-conflict__width-wide.light.png` |
| platform=desktop, state=undo-conflict, width=narrow | dark | `DeskTaskDetail/platform-desktop__state-undo-conflict__width-narrow.dark.png` |
| platform=desktop, state=undo-conflict, width=narrow | light | `DeskTaskDetail/platform-desktop__state-undo-conflict__width-narrow.light.png` |
| platform=desktop, state=sub-task-deleted, width=wide | dark | `DeskTaskDetail/platform-desktop__state-sub-task-deleted__width-wide.dark.png` |
| platform=desktop, state=sub-task-deleted, width=wide | light | `DeskTaskDetail/platform-desktop__state-sub-task-deleted__width-wide.light.png` |
| platform=desktop, state=sub-task-deleted, width=narrow | dark | `DeskTaskDetail/platform-desktop__state-sub-task-deleted__width-narrow.dark.png` |
| platform=desktop, state=sub-task-deleted, width=narrow | light | `DeskTaskDetail/platform-desktop__state-sub-task-deleted__width-narrow.light.png` |
| platform=desktop, state=deleted-no-restore, width=wide | dark | `DeskTaskDetail/platform-desktop__state-deleted-no-restore__width-wide.dark.png` |
| platform=desktop, state=deleted-no-restore, width=wide | light | `DeskTaskDetail/platform-desktop__state-deleted-no-restore__width-wide.light.png` |
| platform=desktop, state=deleted-no-restore, width=narrow | dark | `DeskTaskDetail/platform-desktop__state-deleted-no-restore__width-narrow.dark.png` |
| platform=desktop, state=deleted-no-restore, width=narrow | light | `DeskTaskDetail/platform-desktop__state-deleted-no-restore__width-narrow.light.png` |
| platform=desktop, state=sub-tasks, width=wide | dark | `DeskTaskDetail/platform-desktop__state-sub-tasks__width-wide.dark.png` |
| platform=desktop, state=sub-tasks, width=wide | light | `DeskTaskDetail/platform-desktop__state-sub-tasks__width-wide.light.png` |
| platform=desktop, state=sub-tasks, width=narrow | dark | `DeskTaskDetail/platform-desktop__state-sub-tasks__width-narrow.dark.png` |
| platform=desktop, state=sub-tasks, width=narrow | light | `DeskTaskDetail/platform-desktop__state-sub-tasks__width-narrow.light.png` |
| platform=desktop, state=composer, width=wide | dark | `DeskTaskDetail/platform-desktop__state-composer__width-wide.dark.png` |
| platform=desktop, state=composer, width=wide | light | `DeskTaskDetail/platform-desktop__state-composer__width-wide.light.png` |
| platform=desktop, state=composer, width=narrow | dark | `DeskTaskDetail/platform-desktop__state-composer__width-narrow.dark.png` |
| platform=desktop, state=composer, width=narrow | light | `DeskTaskDetail/platform-desktop__state-composer__width-narrow.light.png` |
| platform=web, state=all-done, width=wide | dark | `DeskTaskDetail/platform-web__state-all-done__width-wide.dark.png` |
| platform=web, state=all-done, width=wide | light | `DeskTaskDetail/platform-web__state-all-done__width-wide.light.png` |
| platform=web, state=all-done, width=narrow | dark | `DeskTaskDetail/platform-web__state-all-done__width-narrow.dark.png` |
| platform=web, state=all-done, width=narrow | light | `DeskTaskDetail/platform-web__state-all-done__width-narrow.light.png` |
| platform=web, state=closed, width=wide | dark | `DeskTaskDetail/platform-web__state-closed__width-wide.dark.png` |
| platform=web, state=closed, width=wide | light | `DeskTaskDetail/platform-web__state-closed__width-wide.light.png` |
| platform=web, state=closed, width=narrow | dark | `DeskTaskDetail/platform-web__state-closed__width-narrow.dark.png` |
| platform=web, state=closed, width=narrow | light | `DeskTaskDetail/platform-web__state-closed__width-narrow.light.png` |
| platform=web, state=paste-preview, width=wide | dark | `DeskTaskDetail/platform-web__state-paste-preview__width-wide.dark.png` |
| platform=web, state=paste-preview, width=wide | light | `DeskTaskDetail/platform-web__state-paste-preview__width-wide.light.png` |
| platform=web, state=paste-preview, width=narrow | dark | `DeskTaskDetail/platform-web__state-paste-preview__width-narrow.dark.png` |
| platform=web, state=paste-preview, width=narrow | light | `DeskTaskDetail/platform-web__state-paste-preview__width-narrow.light.png` |
| platform=web, state=paste-created, width=wide | dark | `DeskTaskDetail/platform-web__state-paste-created__width-wide.dark.png` |
| platform=web, state=paste-created, width=wide | light | `DeskTaskDetail/platform-web__state-paste-created__width-wide.light.png` |
| platform=web, state=paste-created, width=narrow | dark | `DeskTaskDetail/platform-web__state-paste-created__width-narrow.dark.png` |
| platform=web, state=paste-created, width=narrow | light | `DeskTaskDetail/platform-web__state-paste-created__width-narrow.light.png` |
| platform=web, state=drag-nest, width=wide | dark | `DeskTaskDetail/platform-web__state-drag-nest__width-wide.dark.png` |
| platform=web, state=drag-nest, width=wide | light | `DeskTaskDetail/platform-web__state-drag-nest__width-wide.light.png` |
| platform=web, state=drag-nest, width=narrow | dark | `DeskTaskDetail/platform-web__state-drag-nest__width-narrow.dark.png` |
| platform=web, state=drag-nest, width=narrow | light | `DeskTaskDetail/platform-web__state-drag-nest__width-narrow.light.png` |
| platform=web, state=parent-picker, width=wide | dark | `DeskTaskDetail/platform-web__state-parent-picker__width-wide.dark.png` |
| platform=web, state=parent-picker, width=wide | light | `DeskTaskDetail/platform-web__state-parent-picker__width-wide.light.png` |
| platform=web, state=parent-picker, width=narrow | dark | `DeskTaskDetail/platform-web__state-parent-picker__width-narrow.dark.png` |
| platform=web, state=parent-picker, width=narrow | light | `DeskTaskDetail/platform-web__state-parent-picker__width-narrow.light.png` |
| platform=web, state=mark-as, width=wide | dark | `DeskTaskDetail/platform-web__state-mark-as__width-wide.dark.png` |
| platform=web, state=mark-as, width=wide | light | `DeskTaskDetail/platform-web__state-mark-as__width-wide.light.png` |
| platform=web, state=mark-as, width=narrow | dark | `DeskTaskDetail/platform-web__state-mark-as__width-narrow.dark.png` |
| platform=web, state=mark-as, width=narrow | light | `DeskTaskDetail/platform-web__state-mark-as__width-narrow.light.png` |
| platform=web, state=relation-picker, width=wide | dark | `DeskTaskDetail/platform-web__state-relation-picker__width-wide.dark.png` |
| platform=web, state=relation-picker, width=wide | light | `DeskTaskDetail/platform-web__state-relation-picker__width-wide.light.png` |
| platform=web, state=relation-picker, width=narrow | dark | `DeskTaskDetail/platform-web__state-relation-picker__width-narrow.dark.png` |
| platform=web, state=relation-picker, width=narrow | light | `DeskTaskDetail/platform-web__state-relation-picker__width-narrow.light.png` |
| platform=web, state=relation-remove, width=wide | dark | `DeskTaskDetail/platform-web__state-relation-remove__width-wide.dark.png` |
| platform=web, state=relation-remove, width=wide | light | `DeskTaskDetail/platform-web__state-relation-remove__width-wide.light.png` |
| platform=web, state=relation-remove, width=narrow | dark | `DeskTaskDetail/platform-web__state-relation-remove__width-narrow.dark.png` |
| platform=web, state=relation-remove, width=narrow | light | `DeskTaskDetail/platform-web__state-relation-remove__width-narrow.light.png` |
| platform=web, state=duplicate, width=wide | dark | `DeskTaskDetail/platform-web__state-duplicate__width-wide.dark.png` |
| platform=web, state=duplicate, width=wide | light | `DeskTaskDetail/platform-web__state-duplicate__width-wide.light.png` |
| platform=web, state=duplicate, width=narrow | dark | `DeskTaskDetail/platform-web__state-duplicate__width-narrow.dark.png` |
| platform=web, state=duplicate, width=narrow | light | `DeskTaskDetail/platform-web__state-duplicate__width-narrow.light.png` |
| platform=web, state=undo-conflict, width=wide | dark | `DeskTaskDetail/platform-web__state-undo-conflict__width-wide.dark.png` |
| platform=web, state=undo-conflict, width=wide | light | `DeskTaskDetail/platform-web__state-undo-conflict__width-wide.light.png` |
| platform=web, state=undo-conflict, width=narrow | dark | `DeskTaskDetail/platform-web__state-undo-conflict__width-narrow.dark.png` |
| platform=web, state=undo-conflict, width=narrow | light | `DeskTaskDetail/platform-web__state-undo-conflict__width-narrow.light.png` |
| platform=web, state=sub-task-deleted, width=wide | dark | `DeskTaskDetail/platform-web__state-sub-task-deleted__width-wide.dark.png` |
| platform=web, state=sub-task-deleted, width=wide | light | `DeskTaskDetail/platform-web__state-sub-task-deleted__width-wide.light.png` |
| platform=web, state=sub-task-deleted, width=narrow | dark | `DeskTaskDetail/platform-web__state-sub-task-deleted__width-narrow.dark.png` |
| platform=web, state=sub-task-deleted, width=narrow | light | `DeskTaskDetail/platform-web__state-sub-task-deleted__width-narrow.light.png` |
| platform=web, state=deleted-no-restore, width=wide | dark | `DeskTaskDetail/platform-web__state-deleted-no-restore__width-wide.dark.png` |
| platform=web, state=deleted-no-restore, width=wide | light | `DeskTaskDetail/platform-web__state-deleted-no-restore__width-wide.light.png` |
| platform=web, state=deleted-no-restore, width=narrow | dark | `DeskTaskDetail/platform-web__state-deleted-no-restore__width-narrow.dark.png` |
| platform=web, state=deleted-no-restore, width=narrow | light | `DeskTaskDetail/platform-web__state-deleted-no-restore__width-narrow.light.png` |
| platform=web, state=sub-tasks, width=wide | dark | `DeskTaskDetail/platform-web__state-sub-tasks__width-wide.dark.png` |
| platform=web, state=sub-tasks, width=wide | light | `DeskTaskDetail/platform-web__state-sub-tasks__width-wide.light.png` |
| platform=web, state=sub-tasks, width=narrow | dark | `DeskTaskDetail/platform-web__state-sub-tasks__width-narrow.dark.png` |
| platform=web, state=sub-tasks, width=narrow | light | `DeskTaskDetail/platform-web__state-sub-tasks__width-narrow.light.png` |
| platform=web, state=composer, width=wide | dark | `DeskTaskDetail/platform-web__state-composer__width-wide.dark.png` |
| platform=web, state=composer, width=wide | light | `DeskTaskDetail/platform-web__state-composer__width-wide.light.png` |
| platform=web, state=composer, width=narrow | dark | `DeskTaskDetail/platform-web__state-composer__width-narrow.dark.png` |
| platform=web, state=composer, width=narrow | light | `DeskTaskDetail/platform-web__state-composer__width-narrow.light.png` |
| platform=desktop, state=label-picker, width=wide | dark | `DeskTaskDetail/platform-desktop__state-label-picker__width-wide.dark.png` |
| platform=desktop, state=label-picker, width=wide | light | `DeskTaskDetail/platform-desktop__state-label-picker__width-wide.light.png` |
| platform=desktop, state=label-picker, width=narrow | dark | `DeskTaskDetail/platform-desktop__state-label-picker__width-narrow.dark.png` |
| platform=desktop, state=label-picker, width=narrow | light | `DeskTaskDetail/platform-desktop__state-label-picker__width-narrow.light.png` |
| platform=desktop, state=status-menu, width=wide | dark | `DeskTaskDetail/platform-desktop__state-status-menu__width-wide.dark.png` |
| platform=desktop, state=status-menu, width=wide | light | `DeskTaskDetail/platform-desktop__state-status-menu__width-wide.light.png` |
| platform=desktop, state=status-menu, width=narrow | dark | `DeskTaskDetail/platform-desktop__state-status-menu__width-narrow.dark.png` |
| platform=desktop, state=status-menu, width=narrow | light | `DeskTaskDetail/platform-desktop__state-status-menu__width-narrow.light.png` |
| platform=web, state=label-picker, width=wide | dark | `DeskTaskDetail/platform-web__state-label-picker__width-wide.dark.png` |
| platform=web, state=label-picker, width=wide | light | `DeskTaskDetail/platform-web__state-label-picker__width-wide.light.png` |
| platform=web, state=label-picker, width=narrow | dark | `DeskTaskDetail/platform-web__state-label-picker__width-narrow.dark.png` |
| platform=web, state=label-picker, width=narrow | light | `DeskTaskDetail/platform-web__state-label-picker__width-narrow.light.png` |
| platform=web, state=status-menu, width=wide | dark | `DeskTaskDetail/platform-web__state-status-menu__width-wide.dark.png` |
| platform=web, state=status-menu, width=wide | light | `DeskTaskDetail/platform-web__state-status-menu__width-wide.light.png` |
| platform=web, state=status-menu, width=narrow | dark | `DeskTaskDetail/platform-web__state-status-menu__width-narrow.dark.png` |
| platform=web, state=status-menu, width=narrow | light | `DeskTaskDetail/platform-web__state-status-menu__width-narrow.light.png` |
| platform=desktop, state=assign-bot, width=wide | dark | `DeskTaskDetail/platform-desktop__state-assign-bot__width-wide.dark.png` |
| platform=desktop, state=assign-bot, width=wide | light | `DeskTaskDetail/platform-desktop__state-assign-bot__width-wide.light.png` |
| platform=desktop, state=question, width=wide | dark | `DeskTaskDetail/platform-desktop__state-question__width-wide.dark.png` |
| platform=desktop, state=question, width=wide | light | `DeskTaskDetail/platform-desktop__state-question__width-wide.light.png` |
| platform=desktop, state=answered, width=wide | dark | `DeskTaskDetail/platform-desktop__state-answered__width-wide.dark.png` |
| platform=desktop, state=answered, width=wide | light | `DeskTaskDetail/platform-desktop__state-answered__width-wide.light.png` |
| platform=desktop, state=not-sent, width=wide | dark | `DeskTaskDetail/platform-desktop__state-not-sent__width-wide.dark.png` |
| platform=desktop, state=not-sent, width=wide | light | `DeskTaskDetail/platform-desktop__state-not-sent__width-wide.light.png` |
| platform=desktop, state=request-changes, width=wide | dark | `DeskTaskDetail/platform-desktop__state-request-changes__width-wide.dark.png` |
| platform=desktop, state=request-changes, width=wide | light | `DeskTaskDetail/platform-desktop__state-request-changes__width-wide.light.png` |
| platform=desktop, state=loading, width=wide | dark | `DeskTaskDetail/platform-desktop__state-loading__width-wide.dark.png` |
| platform=desktop, state=loading, width=wide | light | `DeskTaskDetail/platform-desktop__state-loading__width-wide.light.png` |
| platform=desktop, state=long, width=wide | dark | `DeskTaskDetail/platform-desktop__state-long__width-wide.dark.png` |
| platform=desktop, state=long, width=wide | light | `DeskTaskDetail/platform-desktop__state-long__width-wide.light.png` |
| platform=desktop, state=offline-changes, width=wide | dark | `DeskTaskDetail/platform-desktop__state-offline-changes__width-wide.dark.png` |
| platform=desktop, state=offline-changes, width=wide | light | `DeskTaskDetail/platform-desktop__state-offline-changes__width-wide.light.png` |
| platform=web, state=assign-bot, width=wide | dark | `DeskTaskDetail/platform-web__state-assign-bot__width-wide.dark.png` |
| platform=web, state=assign-bot, width=wide | light | `DeskTaskDetail/platform-web__state-assign-bot__width-wide.light.png` |
| platform=web, state=question, width=wide | dark | `DeskTaskDetail/platform-web__state-question__width-wide.dark.png` |
| platform=web, state=question, width=wide | light | `DeskTaskDetail/platform-web__state-question__width-wide.light.png` |
| platform=web, state=answered, width=wide | dark | `DeskTaskDetail/platform-web__state-answered__width-wide.dark.png` |
| platform=web, state=answered, width=wide | light | `DeskTaskDetail/platform-web__state-answered__width-wide.light.png` |
| platform=web, state=not-sent, width=wide | dark | `DeskTaskDetail/platform-web__state-not-sent__width-wide.dark.png` |
| platform=web, state=not-sent, width=wide | light | `DeskTaskDetail/platform-web__state-not-sent__width-wide.light.png` |
| platform=web, state=request-changes, width=wide | dark | `DeskTaskDetail/platform-web__state-request-changes__width-wide.dark.png` |
| platform=web, state=request-changes, width=wide | light | `DeskTaskDetail/platform-web__state-request-changes__width-wide.light.png` |
| platform=web, state=loading, width=wide | dark | `DeskTaskDetail/platform-web__state-loading__width-wide.dark.png` |
| platform=web, state=loading, width=wide | light | `DeskTaskDetail/platform-web__state-loading__width-wide.light.png` |
| platform=web, state=long, width=wide | dark | `DeskTaskDetail/platform-web__state-long__width-wide.dark.png` |
| platform=web, state=long, width=wide | light | `DeskTaskDetail/platform-web__state-long__width-wide.light.png` |
| platform=web, state=offline-changes, width=wide | dark | `DeskTaskDetail/platform-web__state-offline-changes__width-wide.dark.png` |
| platform=web, state=offline-changes, width=wide | light | `DeskTaskDetail/platform-web__state-offline-changes__width-wide.light.png` |
| platform=desktop, state=convert, width=wide | dark | `DeskTaskDetail/platform-desktop__state-convert__width-wide.dark.png` |
| platform=desktop, state=convert, width=wide | light | `DeskTaskDetail/platform-desktop__state-convert__width-wide.light.png` |
| platform=web, state=convert, width=wide | dark | `DeskTaskDetail/platform-web__state-convert__width-wide.dark.png` |
| platform=web, state=convert, width=wide | light | `DeskTaskDetail/platform-web__state-convert__width-wide.light.png` |
| platform=desktop, state=planned, width=small | dark | `DeskTaskDetail/platform-desktop__state-planned__width-small.dark.png` |
| platform=desktop, state=planned, width=small | light | `DeskTaskDetail/platform-desktop__state-planned__width-small.light.png` |
| platform=desktop, state=reviewer, width=small | dark | `DeskTaskDetail/platform-desktop__state-reviewer__width-small.dark.png` |
| platform=desktop, state=reviewer, width=small | light | `DeskTaskDetail/platform-desktop__state-reviewer__width-small.light.png` |
| platform=web, state=planned, width=small | dark | `DeskTaskDetail/platform-web__state-planned__width-small.dark.png` |
| platform=web, state=planned, width=small | light | `DeskTaskDetail/platform-web__state-planned__width-small.light.png` |
| platform=web, state=reviewer, width=small | dark | `DeskTaskDetail/platform-web__state-reviewer__width-small.dark.png` |
| platform=web, state=reviewer, width=small | light | `DeskTaskDetail/platform-web__state-reviewer__width-small.light.png` |
| platform=desktop, state=comments, width=wide | dark | `DeskTaskDetail/platform-desktop__state-comments__width-wide.dark.png` |
| platform=desktop, state=comments, width=wide | light | `DeskTaskDetail/platform-desktop__state-comments__width-wide.light.png` |
| platform=desktop, state=comment-writing, width=wide | dark | `DeskTaskDetail/platform-desktop__state-comment-writing__width-wide.dark.png` |
| platform=desktop, state=comment-writing, width=wide | light | `DeskTaskDetail/platform-desktop__state-comment-writing__width-wide.light.png` |
| platform=desktop, state=deleted-comment, width=wide | dark | `DeskTaskDetail/platform-desktop__state-deleted-comment__width-wide.dark.png` |
| platform=desktop, state=deleted-comment, width=wide | light | `DeskTaskDetail/platform-desktop__state-deleted-comment__width-wide.light.png` |
| platform=desktop, state=comment-arrived, width=wide | dark | `DeskTaskDetail/platform-desktop__state-comment-arrived__width-wide.dark.png` |
| platform=desktop, state=comment-arrived, width=wide | light | `DeskTaskDetail/platform-desktop__state-comment-arrived__width-wide.light.png` |
| platform=desktop, state=comments-unread, width=wide | dark | `DeskTaskDetail/platform-desktop__state-comments-unread__width-wide.dark.png` |
| platform=desktop, state=comments-unread, width=wide | light | `DeskTaskDetail/platform-desktop__state-comments-unread__width-wide.light.png` |
| platform=web, state=comments, width=wide | dark | `DeskTaskDetail/platform-web__state-comments__width-wide.dark.png` |
| platform=web, state=comments, width=wide | light | `DeskTaskDetail/platform-web__state-comments__width-wide.light.png` |
| platform=web, state=comment-writing, width=wide | dark | `DeskTaskDetail/platform-web__state-comment-writing__width-wide.dark.png` |
| platform=web, state=comment-writing, width=wide | light | `DeskTaskDetail/platform-web__state-comment-writing__width-wide.light.png` |
| platform=web, state=deleted-comment, width=wide | dark | `DeskTaskDetail/platform-web__state-deleted-comment__width-wide.dark.png` |
| platform=web, state=deleted-comment, width=wide | light | `DeskTaskDetail/platform-web__state-deleted-comment__width-wide.light.png` |
| platform=web, state=comment-arrived, width=wide | dark | `DeskTaskDetail/platform-web__state-comment-arrived__width-wide.dark.png` |
| platform=web, state=comment-arrived, width=wide | light | `DeskTaskDetail/platform-web__state-comment-arrived__width-wide.light.png` |
| platform=web, state=comments-unread, width=wide | dark | `DeskTaskDetail/platform-web__state-comments-unread__width-wide.dark.png` |
| platform=web, state=comments-unread, width=wide | light | `DeskTaskDetail/platform-web__state-comments-unread__width-wide.light.png` |
| platform=desktop, state=unassigned, width=wide | dark | `DeskTaskDetail/platform-desktop__state-unassigned__width-wide.dark.png` |
| platform=desktop, state=unassigned, width=wide | light | `DeskTaskDetail/platform-desktop__state-unassigned__width-wide.light.png` |
| platform=desktop, state=unassigned, width=narrow | dark | `DeskTaskDetail/platform-desktop__state-unassigned__width-narrow.dark.png` |
| platform=desktop, state=unassigned, width=narrow | light | `DeskTaskDetail/platform-desktop__state-unassigned__width-narrow.light.png` |
| platform=desktop, state=former-member, width=wide | dark | `DeskTaskDetail/platform-desktop__state-former-member__width-wide.dark.png` |
| platform=desktop, state=former-member, width=wide | light | `DeskTaskDetail/platform-desktop__state-former-member__width-wide.light.png` |
| platform=desktop, state=former-member, width=narrow | dark | `DeskTaskDetail/platform-desktop__state-former-member__width-narrow.dark.png` |
| platform=desktop, state=former-member, width=narrow | light | `DeskTaskDetail/platform-desktop__state-former-member__width-narrow.light.png` |
| platform=desktop, state=assignee-picker, width=wide | dark | `DeskTaskDetail/platform-desktop__state-assignee-picker__width-wide.dark.png` |
| platform=desktop, state=assignee-picker, width=wide | light | `DeskTaskDetail/platform-desktop__state-assignee-picker__width-wide.light.png` |
| platform=desktop, state=assignee-picker, width=narrow | dark | `DeskTaskDetail/platform-desktop__state-assignee-picker__width-narrow.dark.png` |
| platform=desktop, state=assignee-picker, width=narrow | light | `DeskTaskDetail/platform-desktop__state-assignee-picker__width-narrow.light.png` |
| platform=desktop, state=working, width=wide | dark | `DeskTaskDetail/platform-desktop__state-working__width-wide.dark.png` |
| platform=desktop, state=working, width=wide | light | `DeskTaskDetail/platform-desktop__state-working__width-wide.light.png` |
| platform=desktop, state=working, width=narrow | dark | `DeskTaskDetail/platform-desktop__state-working__width-narrow.dark.png` |
| platform=desktop, state=working, width=narrow | light | `DeskTaskDetail/platform-desktop__state-working__width-narrow.light.png` |
| platform=desktop, state=confirm-unassign, width=wide | dark | `DeskTaskDetail/platform-desktop__state-confirm-unassign__width-wide.dark.png` |
| platform=desktop, state=confirm-unassign, width=wide | light | `DeskTaskDetail/platform-desktop__state-confirm-unassign__width-wide.light.png` |
| platform=desktop, state=confirm-unassign, width=narrow | dark | `DeskTaskDetail/platform-desktop__state-confirm-unassign__width-narrow.dark.png` |
| platform=desktop, state=confirm-unassign, width=narrow | light | `DeskTaskDetail/platform-desktop__state-confirm-unassign__width-narrow.light.png` |
| platform=desktop, state=confirm-assign, width=wide | dark | `DeskTaskDetail/platform-desktop__state-confirm-assign__width-wide.dark.png` |
| platform=desktop, state=confirm-assign, width=wide | light | `DeskTaskDetail/platform-desktop__state-confirm-assign__width-wide.light.png` |
| platform=desktop, state=confirm-assign, width=narrow | dark | `DeskTaskDetail/platform-desktop__state-confirm-assign__width-narrow.dark.png` |
| platform=desktop, state=confirm-assign, width=narrow | light | `DeskTaskDetail/platform-desktop__state-confirm-assign__width-narrow.light.png` |
| platform=desktop, state=agent-menu, width=wide | dark | `DeskTaskDetail/platform-desktop__state-agent-menu__width-wide.dark.png` |
| platform=desktop, state=agent-menu, width=wide | light | `DeskTaskDetail/platform-desktop__state-agent-menu__width-wide.light.png` |
| platform=desktop, state=agent-menu, width=narrow | dark | `DeskTaskDetail/platform-desktop__state-agent-menu__width-narrow.dark.png` |
| platform=desktop, state=agent-menu, width=narrow | light | `DeskTaskDetail/platform-desktop__state-agent-menu__width-narrow.light.png` |
| platform=desktop, state=confirm-end, width=wide | dark | `DeskTaskDetail/platform-desktop__state-confirm-end__width-wide.dark.png` |
| platform=desktop, state=confirm-end, width=wide | light | `DeskTaskDetail/platform-desktop__state-confirm-end__width-wide.light.png` |
| platform=desktop, state=confirm-end, width=narrow | dark | `DeskTaskDetail/platform-desktop__state-confirm-end__width-narrow.dark.png` |
| platform=desktop, state=confirm-end, width=narrow | light | `DeskTaskDetail/platform-desktop__state-confirm-end__width-narrow.light.png` |
| platform=web, state=unassigned, width=wide | dark | `DeskTaskDetail/platform-web__state-unassigned__width-wide.dark.png` |
| platform=web, state=unassigned, width=wide | light | `DeskTaskDetail/platform-web__state-unassigned__width-wide.light.png` |
| platform=web, state=unassigned, width=narrow | dark | `DeskTaskDetail/platform-web__state-unassigned__width-narrow.dark.png` |
| platform=web, state=unassigned, width=narrow | light | `DeskTaskDetail/platform-web__state-unassigned__width-narrow.light.png` |
| platform=web, state=former-member, width=wide | dark | `DeskTaskDetail/platform-web__state-former-member__width-wide.dark.png` |
| platform=web, state=former-member, width=wide | light | `DeskTaskDetail/platform-web__state-former-member__width-wide.light.png` |
| platform=web, state=former-member, width=narrow | dark | `DeskTaskDetail/platform-web__state-former-member__width-narrow.dark.png` |
| platform=web, state=former-member, width=narrow | light | `DeskTaskDetail/platform-web__state-former-member__width-narrow.light.png` |
| platform=web, state=assignee-picker, width=wide | dark | `DeskTaskDetail/platform-web__state-assignee-picker__width-wide.dark.png` |
| platform=web, state=assignee-picker, width=wide | light | `DeskTaskDetail/platform-web__state-assignee-picker__width-wide.light.png` |
| platform=web, state=assignee-picker, width=narrow | dark | `DeskTaskDetail/platform-web__state-assignee-picker__width-narrow.dark.png` |
| platform=web, state=assignee-picker, width=narrow | light | `DeskTaskDetail/platform-web__state-assignee-picker__width-narrow.light.png` |
| platform=web, state=working, width=wide | dark | `DeskTaskDetail/platform-web__state-working__width-wide.dark.png` |
| platform=web, state=working, width=wide | light | `DeskTaskDetail/platform-web__state-working__width-wide.light.png` |
| platform=web, state=working, width=narrow | dark | `DeskTaskDetail/platform-web__state-working__width-narrow.dark.png` |
| platform=web, state=working, width=narrow | light | `DeskTaskDetail/platform-web__state-working__width-narrow.light.png` |
| platform=web, state=confirm-unassign, width=wide | dark | `DeskTaskDetail/platform-web__state-confirm-unassign__width-wide.dark.png` |
| platform=web, state=confirm-unassign, width=wide | light | `DeskTaskDetail/platform-web__state-confirm-unassign__width-wide.light.png` |
| platform=web, state=confirm-unassign, width=narrow | dark | `DeskTaskDetail/platform-web__state-confirm-unassign__width-narrow.dark.png` |
| platform=web, state=confirm-unassign, width=narrow | light | `DeskTaskDetail/platform-web__state-confirm-unassign__width-narrow.light.png` |
| platform=web, state=confirm-assign, width=wide | dark | `DeskTaskDetail/platform-web__state-confirm-assign__width-wide.dark.png` |
| platform=web, state=confirm-assign, width=wide | light | `DeskTaskDetail/platform-web__state-confirm-assign__width-wide.light.png` |
| platform=web, state=confirm-assign, width=narrow | dark | `DeskTaskDetail/platform-web__state-confirm-assign__width-narrow.dark.png` |
| platform=web, state=confirm-assign, width=narrow | light | `DeskTaskDetail/platform-web__state-confirm-assign__width-narrow.light.png` |
| platform=web, state=agent-menu, width=wide | dark | `DeskTaskDetail/platform-web__state-agent-menu__width-wide.dark.png` |
| platform=web, state=agent-menu, width=wide | light | `DeskTaskDetail/platform-web__state-agent-menu__width-wide.light.png` |
| platform=web, state=agent-menu, width=narrow | dark | `DeskTaskDetail/platform-web__state-agent-menu__width-narrow.dark.png` |
| platform=web, state=agent-menu, width=narrow | light | `DeskTaskDetail/platform-web__state-agent-menu__width-narrow.light.png` |
| platform=web, state=confirm-end, width=wide | dark | `DeskTaskDetail/platform-web__state-confirm-end__width-wide.dark.png` |
| platform=web, state=confirm-end, width=wide | light | `DeskTaskDetail/platform-web__state-confirm-end__width-wide.light.png` |
| platform=web, state=confirm-end, width=narrow | dark | `DeskTaskDetail/platform-web__state-confirm-end__width-narrow.dark.png` |
| platform=web, state=confirm-end, width=narrow | light | `DeskTaskDetail/platform-web__state-confirm-end__width-narrow.light.png` |
| platform=desktop, state=history-open, width=wide | dark | `DeskTaskDetail/platform-desktop__state-history-open__width-wide.dark.png` |
| platform=desktop, state=history-open, width=wide | light | `DeskTaskDetail/platform-desktop__state-history-open__width-wide.light.png` |
| platform=desktop, state=history-name, width=wide | dark | `DeskTaskDetail/platform-desktop__state-history-name__width-wide.dark.png` |
| platform=desktop, state=history-name, width=wide | light | `DeskTaskDetail/platform-desktop__state-history-name__width-wide.light.png` |
| platform=desktop, state=history-name-now, width=wide | dark | `DeskTaskDetail/platform-desktop__state-history-name-now__width-wide.dark.png` |
| platform=desktop, state=history-name-now, width=wide | light | `DeskTaskDetail/platform-desktop__state-history-name-now__width-wide.light.png` |
| platform=desktop, state=history-restored, width=wide | dark | `DeskTaskDetail/platform-desktop__state-history-restored__width-wide.dark.png` |
| platform=desktop, state=history-restored, width=wide | light | `DeskTaskDetail/platform-desktop__state-history-restored__width-wide.light.png` |
| platform=desktop, state=history, width=narrow | dark | `DeskTaskDetail/platform-desktop__state-history__width-narrow.dark.png` |
| platform=desktop, state=history, width=narrow | light | `DeskTaskDetail/platform-desktop__state-history__width-narrow.light.png` |
| platform=desktop, state=history, width=small | dark | `DeskTaskDetail/platform-desktop__state-history__width-small.dark.png` |
| platform=desktop, state=history, width=small | light | `DeskTaskDetail/platform-desktop__state-history__width-small.light.png` |
| platform=desktop, state=history-open, width=small | dark | `DeskTaskDetail/platform-desktop__state-history-open__width-small.dark.png` |
| platform=desktop, state=history-open, width=small | light | `DeskTaskDetail/platform-desktop__state-history-open__width-small.light.png` |
| platform=web, state=history-open, width=wide | dark | `DeskTaskDetail/platform-web__state-history-open__width-wide.dark.png` |
| platform=web, state=history-open, width=wide | light | `DeskTaskDetail/platform-web__state-history-open__width-wide.light.png` |
| platform=web, state=history-name, width=wide | dark | `DeskTaskDetail/platform-web__state-history-name__width-wide.dark.png` |
| platform=web, state=history-name, width=wide | light | `DeskTaskDetail/platform-web__state-history-name__width-wide.light.png` |
| platform=web, state=history-name-now, width=wide | dark | `DeskTaskDetail/platform-web__state-history-name-now__width-wide.dark.png` |
| platform=web, state=history-name-now, width=wide | light | `DeskTaskDetail/platform-web__state-history-name-now__width-wide.light.png` |
| platform=web, state=history-restored, width=wide | dark | `DeskTaskDetail/platform-web__state-history-restored__width-wide.dark.png` |
| platform=web, state=history-restored, width=wide | light | `DeskTaskDetail/platform-web__state-history-restored__width-wide.light.png` |
| platform=web, state=history, width=narrow | dark | `DeskTaskDetail/platform-web__state-history__width-narrow.dark.png` |
| platform=web, state=history, width=narrow | light | `DeskTaskDetail/platform-web__state-history__width-narrow.light.png` |
| platform=web, state=history, width=small | dark | `DeskTaskDetail/platform-web__state-history__width-small.dark.png` |
| platform=web, state=history, width=small | light | `DeskTaskDetail/platform-web__state-history__width-small.light.png` |
| platform=web, state=history-open, width=small | dark | `DeskTaskDetail/platform-web__state-history-open__width-small.dark.png` |
| platform=web, state=history-open, width=small | light | `DeskTaskDetail/platform-web__state-history-open__width-small.light.png` |
| platform=desktop, state=review, width=wide | dark | `DeskTaskDetail/platform-desktop__state-review__width-wide.dark.png` |
| platform=desktop, state=review, width=wide | light | `DeskTaskDetail/platform-desktop__state-review__width-wide.light.png` |
| platform=desktop, state=review-writing, width=wide | dark | `DeskTaskDetail/platform-desktop__state-review-writing__width-wide.dark.png` |
| platform=desktop, state=review-writing, width=wide | light | `DeskTaskDetail/platform-desktop__state-review-writing__width-wide.light.png` |
| platform=desktop, state=review-changes, width=wide | dark | `DeskTaskDetail/platform-desktop__state-review-changes__width-wide.dark.png` |
| platform=desktop, state=review-changes, width=wide | light | `DeskTaskDetail/platform-desktop__state-review-changes__width-wide.light.png` |
| platform=desktop, state=review-working, width=wide | dark | `DeskTaskDetail/platform-desktop__state-review-working__width-wide.dark.png` |
| platform=desktop, state=review-working, width=wide | light | `DeskTaskDetail/platform-desktop__state-review-working__width-wide.light.png` |
| platform=desktop, state=review-superseded, width=wide | dark | `DeskTaskDetail/platform-desktop__state-review-superseded__width-wide.dark.png` |
| platform=desktop, state=review-superseded, width=wide | light | `DeskTaskDetail/platform-desktop__state-review-superseded__width-wide.light.png` |
| platform=desktop, state=review-newer, width=wide | dark | `DeskTaskDetail/platform-desktop__state-review-newer__width-wide.dark.png` |
| platform=desktop, state=review-newer, width=wide | light | `DeskTaskDetail/platform-desktop__state-review-newer__width-wide.light.png` |
| platform=desktop, state=review-offline, width=wide | dark | `DeskTaskDetail/platform-desktop__state-review-offline__width-wide.dark.png` |
| platform=desktop, state=review-offline, width=wide | light | `DeskTaskDetail/platform-desktop__state-review-offline__width-wide.light.png` |
| platform=desktop, state=review-teammate, width=wide | dark | `DeskTaskDetail/platform-desktop__state-review-teammate__width-wide.dark.png` |
| platform=desktop, state=review-teammate, width=wide | light | `DeskTaskDetail/platform-desktop__state-review-teammate__width-wide.light.png` |
| platform=desktop, state=review-unassigned, width=wide | dark | `DeskTaskDetail/platform-desktop__state-review-unassigned__width-wide.dark.png` |
| platform=desktop, state=review-unassigned, width=wide | light | `DeskTaskDetail/platform-desktop__state-review-unassigned__width-wide.light.png` |
| platform=desktop, state=review-accepted, width=wide | dark | `DeskTaskDetail/platform-desktop__state-review-accepted__width-wide.dark.png` |
| platform=desktop, state=review-accepted, width=wide | light | `DeskTaskDetail/platform-desktop__state-review-accepted__width-wide.light.png` |
| platform=desktop, state=review-above, width=wide | dark | `DeskTaskDetail/platform-desktop__state-review-above__width-wide.dark.png` |
| platform=desktop, state=review-above, width=wide | light | `DeskTaskDetail/platform-desktop__state-review-above__width-wide.light.png` |
| platform=desktop, state=review-above-ready, width=wide | dark | `DeskTaskDetail/platform-desktop__state-review-above-ready__width-wide.dark.png` |
| platform=desktop, state=review-above-ready, width=wide | light | `DeskTaskDetail/platform-desktop__state-review-above-ready__width-wide.light.png` |
| platform=desktop, state=review-includes, width=wide | dark | `DeskTaskDetail/platform-desktop__state-review-includes__width-wide.dark.png` |
| platform=desktop, state=review-includes, width=wide | light | `DeskTaskDetail/platform-desktop__state-review-includes__width-wide.light.png` |
| platform=desktop, state=review, width=narrow | dark | `DeskTaskDetail/platform-desktop__state-review__width-narrow.dark.png` |
| platform=desktop, state=review, width=narrow | light | `DeskTaskDetail/platform-desktop__state-review__width-narrow.light.png` |
| platform=web, state=review, width=wide | dark | `DeskTaskDetail/platform-web__state-review__width-wide.dark.png` |
| platform=web, state=review, width=wide | light | `DeskTaskDetail/platform-web__state-review__width-wide.light.png` |
| platform=web, state=review-writing, width=wide | dark | `DeskTaskDetail/platform-web__state-review-writing__width-wide.dark.png` |
| platform=web, state=review-writing, width=wide | light | `DeskTaskDetail/platform-web__state-review-writing__width-wide.light.png` |
| platform=web, state=review-changes, width=wide | dark | `DeskTaskDetail/platform-web__state-review-changes__width-wide.dark.png` |
| platform=web, state=review-changes, width=wide | light | `DeskTaskDetail/platform-web__state-review-changes__width-wide.light.png` |
| platform=web, state=review-working, width=wide | dark | `DeskTaskDetail/platform-web__state-review-working__width-wide.dark.png` |
| platform=web, state=review-working, width=wide | light | `DeskTaskDetail/platform-web__state-review-working__width-wide.light.png` |
| platform=web, state=review-superseded, width=wide | dark | `DeskTaskDetail/platform-web__state-review-superseded__width-wide.dark.png` |
| platform=web, state=review-superseded, width=wide | light | `DeskTaskDetail/platform-web__state-review-superseded__width-wide.light.png` |
| platform=web, state=review-newer, width=wide | dark | `DeskTaskDetail/platform-web__state-review-newer__width-wide.dark.png` |
| platform=web, state=review-newer, width=wide | light | `DeskTaskDetail/platform-web__state-review-newer__width-wide.light.png` |
| platform=web, state=review-offline, width=wide | dark | `DeskTaskDetail/platform-web__state-review-offline__width-wide.dark.png` |
| platform=web, state=review-offline, width=wide | light | `DeskTaskDetail/platform-web__state-review-offline__width-wide.light.png` |
| platform=web, state=review-teammate, width=wide | dark | `DeskTaskDetail/platform-web__state-review-teammate__width-wide.dark.png` |
| platform=web, state=review-teammate, width=wide | light | `DeskTaskDetail/platform-web__state-review-teammate__width-wide.light.png` |
| platform=web, state=review-unassigned, width=wide | dark | `DeskTaskDetail/platform-web__state-review-unassigned__width-wide.dark.png` |
| platform=web, state=review-unassigned, width=wide | light | `DeskTaskDetail/platform-web__state-review-unassigned__width-wide.light.png` |
| platform=web, state=review-accepted, width=wide | dark | `DeskTaskDetail/platform-web__state-review-accepted__width-wide.dark.png` |
| platform=web, state=review-accepted, width=wide | light | `DeskTaskDetail/platform-web__state-review-accepted__width-wide.light.png` |
| platform=web, state=review-above, width=wide | dark | `DeskTaskDetail/platform-web__state-review-above__width-wide.dark.png` |
| platform=web, state=review-above, width=wide | light | `DeskTaskDetail/platform-web__state-review-above__width-wide.light.png` |
| platform=web, state=review-above-ready, width=wide | dark | `DeskTaskDetail/platform-web__state-review-above-ready__width-wide.dark.png` |
| platform=web, state=review-above-ready, width=wide | light | `DeskTaskDetail/platform-web__state-review-above-ready__width-wide.light.png` |
| platform=web, state=review-includes, width=wide | dark | `DeskTaskDetail/platform-web__state-review-includes__width-wide.dark.png` |
| platform=web, state=review-includes, width=wide | light | `DeskTaskDetail/platform-web__state-review-includes__width-wide.light.png` |
| platform=web, state=review, width=narrow | dark | `DeskTaskDetail/platform-web__state-review__width-narrow.dark.png` |
| platform=web, state=review, width=narrow | light | `DeskTaskDetail/platform-web__state-review__width-narrow.light.png` |
| platform=desktop, state=review-accepted-last, width=wide | dark | `DeskTaskDetail/platform-desktop__state-review-accepted-last__width-wide.dark.png` |
| platform=desktop, state=review-accepted-last, width=wide | light | `DeskTaskDetail/platform-desktop__state-review-accepted-last__width-wide.light.png` |
| platform=desktop, state=review-risks, width=wide | dark | `DeskTaskDetail/platform-desktop__state-review-risks__width-wide.dark.png` |
| platform=desktop, state=review-risks, width=wide | light | `DeskTaskDetail/platform-desktop__state-review-risks__width-wide.light.png` |
| platform=desktop, state=review-scrolled, width=wide | dark | `DeskTaskDetail/platform-desktop__state-review-scrolled__width-wide.dark.png` |
| platform=desktop, state=review-scrolled, width=wide | light | `DeskTaskDetail/platform-desktop__state-review-scrolled__width-wide.light.png` |
| platform=desktop, state=review-list-changed, width=wide | dark | `DeskTaskDetail/platform-desktop__state-review-list-changed__width-wide.dark.png` |
| platform=desktop, state=review-list-changed, width=wide | light | `DeskTaskDetail/platform-desktop__state-review-list-changed__width-wide.light.png` |
| platform=desktop, state=review-picture, width=wide | dark | `DeskTaskDetail/platform-desktop__state-review-picture__width-wide.dark.png` |
| platform=desktop, state=review-picture, width=wide | light | `DeskTaskDetail/platform-desktop__state-review-picture__width-wide.light.png` |
| platform=web, state=review-accepted-last, width=wide | dark | `DeskTaskDetail/platform-web__state-review-accepted-last__width-wide.dark.png` |
| platform=web, state=review-accepted-last, width=wide | light | `DeskTaskDetail/platform-web__state-review-accepted-last__width-wide.light.png` |
| platform=web, state=review-risks, width=wide | dark | `DeskTaskDetail/platform-web__state-review-risks__width-wide.dark.png` |
| platform=web, state=review-risks, width=wide | light | `DeskTaskDetail/platform-web__state-review-risks__width-wide.light.png` |
| platform=web, state=review-scrolled, width=wide | dark | `DeskTaskDetail/platform-web__state-review-scrolled__width-wide.dark.png` |
| platform=web, state=review-scrolled, width=wide | light | `DeskTaskDetail/platform-web__state-review-scrolled__width-wide.light.png` |
| platform=web, state=review-list-changed, width=wide | dark | `DeskTaskDetail/platform-web__state-review-list-changed__width-wide.dark.png` |
| platform=web, state=review-list-changed, width=wide | light | `DeskTaskDetail/platform-web__state-review-list-changed__width-wide.light.png` |
| platform=web, state=review-picture, width=wide | dark | `DeskTaskDetail/platform-web__state-review-picture__width-wide.dark.png` |
| platform=web, state=review-picture, width=wide | light | `DeskTaskDetail/platform-web__state-review-picture__width-wide.light.png` |
| platform=desktop, state=title-edit, width=wide | dark | `DeskTaskDetail/platform-desktop__state-title-edit__width-wide.dark.png` |
| platform=desktop, state=title-edit, width=wide | light | `DeskTaskDetail/platform-desktop__state-title-edit__width-wide.light.png` |
| platform=web, state=title-edit, width=wide | dark | `DeskTaskDetail/platform-web__state-title-edit__width-wide.dark.png` |
| platform=web, state=title-edit, width=wide | light | `DeskTaskDetail/platform-web__state-title-edit__width-wide.light.png` |

## Shared components

- **DeskShell** (width={{shellWidth}}, theme={{theme}}, platform={{platform}}, bots=populated, workspaces=shared, workspaces-active=true, inbox={{inbox}})
- **MarkIcon** (theme={{theme}}, platform=desk, who={{f.who.who}}, letter={{f.who.letter}}, size=18)
- **AssigneePicker** (theme={{theme}}, state=other, placed=true)
- **TaskChecklist** (theme={{theme}}, state={{verdicts.state}}, who={{verdicts.who}}, revision={{verdicts.rev}}, guest={{verdicts.guest}}, settled={{verdicts.settled}}, placed=true)
- **MarkIcon** (theme={{theme}}, platform=desk, who={{r.assignee.who}}, letter={{r.assignee.letter}}, size=18)
- **TaskResult** (theme={{theme}}, state={{came}}, who={{cameFrom}}, revision={{cameAs}}, placed=true)
- **TaskActivity** (theme={{theme}}, state={{talk.state}}, before={{talk.before}}, between={{talk.between}}, after={{talk.after}}, placed=true)
- **MarkIcon** (theme={{theme}}, platform=desk, who={{f.who.who}}, letter={{f.who.letter}}, size=18)
- **StatusPicker** (theme={{theme}}, state=menu, placed=true)
- **AssigneePicker** (theme={{theme}}, state=other, placed=true)
- **LabelPicker** (theme={{theme}}, state=open, labels=Bug,Safari, toggled=Checkout, suggested=Checkout,Accessibility, placed=true)
- **EarlierVersions** (theme={{theme}}, platform={{platform}}, state={{versions}}, of=task, placed=true, over={{versionsOver}})
- **MarkIcon** (theme={{theme}}, platform=desk, who={{next.who.who}}, letter={{next.who.letter}}, size=18)
- **MarkIcon** (theme={{theme}}, platform=desk, who={{next.who.who}}, letter={{next.who.letter}}, size=18)
- **MarkIcon** (theme={{theme}}, platform=desk, who={{next.target.who}}, letter={{next.target.letter}}, size=18)
- **MarkIcon** (theme={{theme}}, platform=desk, who={{m.mark.who}}, letter={{m.mark.letter}}, size=16)
- **Scrollbar** (theme={{theme}}, height=460)
- **AssigneePicker** (theme={{theme}}, state={{ask}}, placed=true)

## Token

`--accent`, `--danger`, `--elevation-composer`, `--elevation-composer-focus`, `--elevation-lift`, `--elevation-modal`, `--elevation-overlay`, `--fg`, `--fg-diff-`, `--fg-disabled`, `--fg-muted`, `--fg-on-popover`, `--fg-on-primary`, `--fg-subtle`, `--fill-diff-`, `--fill-faint`, `--fill-hover`, `--fill-primary`, `--fill-regular`, `--fill-scrim`, `--fill-selected`, `--fill-strong`, `--font-mono`, `--font-sans`, `--label-blue`, `--label-gray`, `--label-green`, `--label-orange`, `--label-red`, `--label-teal`, `--label-violet`, `--label-yellow`, `--line`, `--line-control`, `--line-focus`, `--line-hair`, `--line-overlay`, `--line-overlay-divider`, `--radius-capsule`, `--radius-card`, `--radius-inner`, `--radius-panel`, `--radius-row`, `--status-attention`, `--surface-float`, `--surface-ground`, `--surface-pane`, `--surface-pane-dim`, `--surface-popover`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- component **DeskShell**
- main aria-label=“{{key}} {{title}}”
  - header
    - button aria-label=“All Tasks of Payments” type=“button”
      - svg
      - “Payments”
    - if `{{parent}}`
      - “/”
      - button aria-label=“{{parent.key}} {{parent.title}}” type=“button” title=“{{parent.title}}” “{{parent.key}}”
    - “/”
    - “{{key}}”
    - if `{{scrolled}}` “{{title}}”
    - if `{{offlineChanges}}`
      - span role=“status” “Offline. 2 changes will be sent later”
    - if `{{versionsButton}}`
      - button aria-pressed=“{{versionsOver}}” type=“button” “Earlier versions”
    - if `{{hasPage}}`
      - if `{{position}}` “{{position}}”
      - button aria-label=“Previous Task” type=“button” title=“Previous Task”
        - svg
      - button aria-label=“Next Task” type=“button” title=“Next Task”
        - svg
      - button aria-label=“Copy link” type=“button” title=“Copy link”
        - svg
      - button aria-label=“More” aria-expanded=“{{menuOpen}}” type=“button”
        - svg
      - if `{{menu}}`
        - div role=“menu” aria-label=“{{key}}”
          - each `{{menu}}` as `m`
            - if `{{m.line}}`
              - div role=“separator”
            - button role=“menuitem” type=“button”
              - “{{m.name}}”
              - kbd “{{m.key}}”
              - if `{{m.more}}`
                - svg
      - if `{{markAs}}`
        - div role=“menu” aria-label=“Mark as”
          - each `{{markAs}}` as `m`
            - if `{{m.line}}`
              - div role=“separator”
            - button role=“menuitem” type=“button”
              - “{{m.name}}”
              - kbd “{{m.key}}”
  - if `{{hasPage}}`
    - h1
      - “{{title}}”
      - if `{{titleEdit}}`
    - if `{{parent}}`
      - button type=“button”
        - “Sub-task of”
        - “{{parent.title}}”
        - “{{parent.count}}”
    - if `{{picker.rows}}`
      - div role=“dialog” aria-label=“{{picker.name}}”
        - “{{picker.hint}}”
        - div role=“listbox” aria-label=“Tasks”
          - each `{{picker.rows}}` as `m`
            - button role=“option” aria-selected=“{{m.on}}” type=“button”
              - svg
              - “{{m.key}}”
              - “{{m.name}}”
              - if `{{m.why}}` “{{m.why}}”
              - if `{{m.on}}`
                - svg
        - if `{{picker.none}}`
          - button type=“button” “{{picker.none}}”
    - if `{{line}}`
      - each `{{line}}` as `f`
        - if `{{f.wait}}`
          - svg
        - if `{{f.s}}`
          - svg
        - if `{{f.p}}`
          - span role=“img” aria-label=“{{f.p.label}}” title=“{{f.p.label}}”
            - svg
        - if `{{f.who}}`
          - component **MarkIcon**
        - if `{{f.nobody}}`
          - svg
        - “{{f.value}}”
        - if `{{f.note}}` “{{f.note}}”
      - button type=“button” “More”
    - if `{{agentInLine}}`
      - div role=“menu” aria-label=“Claude Code on Leen’s MacBook”
        - button role=“menuitem” type=“button” “End work…”
    - if `{{assigneeInLine}}`
      - component **AssigneePicker**
    - if `{{was}}`
      - each `{{was}}` as `b`
        - div role=“{{b.role}}”
          - each `{{b.lines}}` as `l`
            - if `{{l.box}}`
              - span role=“checkbox” aria-checked=“false”
            - each `{{l.segs}}` as `g`
              - span role=“{{g.role}}” “{{g.text}}”
          - if `{{b.word}}` “{{b.word}}”
    - if `{{isNow}}`
      - p
        - “{{aboutBefore}}”
        - if `{{caret}}` “Mei”
        - “{{aboutAfter}}”
      - h2 “Done when”
      - if `{{convert}}`
        - button aria-label=“More for this list” aria-expanded=“true” type=“button”
          - svg
        - span role=“menu” aria-label=“This list”
          - button role=“menuitem” type=“button” “Make 3 sub-tasks”
          - button role=“menuitem” type=“button” “Tick all”
          - button role=“menuitem” type=“button” “Copy”
      - if `{{verdicts}}`
        - component **TaskChecklist**
      - if `{{boxes}}`
        - ul
          - each `{{done}}` as `d`
            - li
              - span role=“checkbox” aria-label=“{{d.text}}” aria-checked=“{{d.on}}”
                - if `{{d.on}}`
                  - svg
              - “{{d.text}}”
    - if `{{slash}}`
      - “/”
      - div role=“menu” aria-label=“Insert”
        - each `{{slash}}` as `m`
          - button role=“menuitem” type=“button”
            - svg
            - “{{m.name}}”
    - if `{{uploading}}`
      - figcaption role=“status”
        - “safari-17-trace.png”
        - “Uploading 64%”
    - if `{{subs}}`
      - section aria-label=“Sub-tasks”
        - h2
          - “Sub-tasks”
          - “{{subs.done}}”
          - button aria-label=“Add sub-task” type=“button” title=“Add sub-task”
            - svg
        - ul
          - each `{{subs.rows}}` as `r`
            - li
              - svg
              - “{{r.key}}”
              - “{{r.name}}”
              - “{{r.note}}”
              - if `{{r.assignee}}`
                - component **MarkIcon**
              - if `{{r.nobody}}`
                - svg role=“img” aria-label=“Unassigned”
              - if `{{r.asks}}`
                - span role=“img” aria-label=“Needs you” title=“Needs you”
        - if `{{composer}}`
          - each `{{composer.lines}}` as `c`
            - svg
            - “{{c.text}}”
          - each `{{composer.buttons}}` as `b`
            - button type=“button” “{{b.name}}”
          - “{{composer.hint}}”
    - if `{{came}}`
      - component **TaskResult**
    - if `{{addSubs}}`
      - button type=“button”
        - svg
        - “Add sub-tasks”
    - component **TaskActivity**
    - if `{{facts}}`
      - aside aria-label=“Facts”
        - each `{{facts}}` as `f`
          - “{{f.name}}”
          - button aria-label=“{{f.name}}: {{f.value}}” type=“button”
            - if `{{f.s}}`
              - svg
            - if `{{f.p}}`
              - span role=“img” aria-label=“{{f.p.label}}” title=“{{f.p.label}}”
                - svg
            - if `{{f.who}}`
              - component **MarkIcon**
            - if `{{f.nobody}}`
              - svg
            - if `{{f.value}}`
              - “{{f.value}}”
              - if `{{f.note}}` “{{f.note}}”
              - if `{{f.as}}` “{{f.as}}”
            - if `{{f.labels}}`
              - each `{{f.labels}}` as `l` “{{l.name}}”
        - if `{{related}}`
          - each `{{related}}` as `g`
            - section aria-label=“{{g.name}}”
              - h2
                - “{{g.name}}”
                - “{{g.count}}”
              - ul
                - each `{{g.rows}}` as `r`
                  - li
                    - button type=“button” title=“{{r.key}} {{r.name}}”
                      - svg role=“img” aria-label=“{{r.s.name}}”
                      - “{{r.key}}”
                      - “{{r.name}}”
                    - if `{{r.x}}`
                      - button aria-label=“Remove {{r.key}}” type=“button” title=“Remove”
                        - svg
              - if `{{g.more}}`
                - button aria-expanded=“false” type=“button” “{{g.more}}”
        - if `{{updated}}`
          - p title=“{{created}}” “{{updated}}”
        - if `{{statusMenu}}`
          - component **StatusPicker**
        - if `{{assigneeMenu}}`
          - component **AssigneePicker**
        - if `{{agentMenu}}`
          - div role=“menu” aria-label=“Claude Code on Leen’s MacBook”
            - button role=“menuitem” type=“button” “End work…”
        - if `{{labelMenu}}`
          - component **LabelPicker**
    - if `{{versionsOver}}`
    - if `{{versions}}`
      - component **EarlierVersions**
    - if `{{next}}`
    - if `{{arrived}}`
      - button type=“button”
        - svg
        - “{{arrived}}”
    - if `{{next}}`
      - section aria-label=“Next step”
        - if `{{next.row}}`
          - if `{{next.who}}`
            - component **MarkIcon**
          - h2 “{{next.title}}”
          - if `{{next.text}}`
            - p “{{next.text}}”
          - if `{{next.field}}`
            - p role=“textbox” aria-label=“{{next.title}}” “{{next.field}}”
          - if `{{next.problem}}`
            - p role=“alert” “{{next.problem}}”
          - if `{{next.quiet}}`
            - button type=“button” “{{next.quiet}}”
          - each `{{next.buttons}}` as `b`
            - button type=“button”
              - “{{b.name}}”
              - if `{{b.key}}` “{{b.key}}”
        - if `{{next.tall}}`
          - if `{{next.who}}`
            - header
              - component **MarkIcon**
              - “{{next.who.name}}”
              - “{{next.place}}”
              - “{{next.time}}”
          - if `{{next.title}}`
            - h2 “{{next.title}}”
          - if `{{next.text}}`
            - p “{{next.text}}”
          - if `{{next.field}}` “{{next.field}}”
          - if `{{next.problem}}`
            - p role=“alert” “{{next.problem}}”
          - if `{{next.hasFoot}}`
            - footer
              - if `{{next.target}}`
                - button aria-label=“Assign to {{next.target.name}}” aria-expanded=“{{targetsOpen}}” type=“button”
                  - component **MarkIcon**
                  - “{{next.target.name}}”
                  - svg
                - “{{next.where}}”
                - if `{{targets}}`
                  - div role=“menu” aria-label=“Assign to”
                    - each `{{targets}}` as `m`
                      - button role=“menuitemradio” aria-checked=“{{m.on}}” type=“button”
                        - component **MarkIcon**
                        - “{{m.name}}”
                        - “{{m.where}}”
                        - if `{{m.on}}`
                          - svg
              - if `{{next.end}}`
              - each `{{next.buttons}}` as `b`
                - button type=“button”
                  - “{{b.name}}”
                  - if `{{b.key}}` “{{b.key}}”
              - if `{{next.quiet}}`
                - button type=“button” “{{next.quiet}}”
    - if `{{beside}}`
    - if `{{scrolled}}`
      - component **Scrollbar**
  - if `{{loading}}`
    - section aria-label=“Loading the Task”
      - each `{{loading}}` as `k`
      - if `{{beside}}`
  - if `{{blank}}`
    - section aria-label=“{{blank.title}}”
      - h1 “{{blank.title}}”
      - p “{{blank.text}}”
      - if `{{blank.kept}}`
        - “Your comment was not posted”
        - button type=“button” “Copy text”
        - p “{{blank.kept}}”
      - button type=“button” “{{blank.button}}”
  - if `{{toast}}`
    - div role=“status”
      - “{{toast.text}}”
      - if `{{toast.detail}}` “{{toast.detail}}”
      - if `{{toast.undo}}`
        - button type=“button”
          - “Undo”
          - if `{{toast.key}}`
            - kbd “⌘Z”
      - button aria-label=“Close message” type=“button”
        - svg
- if `{{viewer}}`
  - div role=“dialog” aria-label=“{{viewer.name}}, {{viewer.at}}” aria-modal=“true”
    - “{{viewer.name}}”
    - “{{viewer.at}}”
    - button aria-label=“Previous file” type=“button” title=“Previous file”
      - svg
    - button aria-label=“Next file” type=“button” title=“Next file”
      - svg
    - button aria-label=“Close” type=“button” title=“Close”
      - svg
- if `{{ask}}`
  - component **AssigneePicker**

## Copy

### Template

- “All Tasks of Payments”
- “Payments”
- “/”
- “Offline. 2 changes will be sent later”
- “Earlier versions”
- “Previous Task”
- “Next Task”
- “Copy link”
- “More”
- “Mark as”
- “Sub-task of”
- “Tasks”
- “Claude Code on Leen’s MacBook”
- “End work…”
- “Mei”
- “Done when”
- “More for this list”
- “This list”
- “Make 3 sub-tasks”
- “Tick all”
- “Copy”
- “Insert”
- “safari-17-trace.png”
- “Uploading 64%”
- “Sub-tasks”
- “Add sub-task”
- “Unassigned”
- “Needs you”
- “Add sub-tasks”
- “Facts”
- “{{f.name}}: {{f.value}}”
- “Remove {{r.key}}”
- “Remove”
- “Next step”
- “Assign to {{next.target.name}}”
- “Assign to”
- “Loading the Task”
- “Your comment was not posted”
- “Copy text”
- “Undo”
- “⌘Z”
- “Close message”
- “{{viewer.name}}, {{viewer.at}}”
- “Previous file”
- “Next file”
- “Close”

### Script (default data and state-switched copy)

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
- “Meta+Enter”
- “PAY-40”
- “Safari checkout fixes”
- “Checkout breaks in several ways on Safari 16 and 17. The fixes ship together, so support can close the open reports.”
- “Card and Apple Pay both work on Safari 16 and 17”
- “Every Safari payment report from November is closed”
- “PAY-39”
- “Refund flow for partial captures”
- “A merchant who captured only part of a payment cannot refund it. Support does it by hand today.”
- “A partial capture is refunded in one step”
- “A refund is never larger than what was captured”
- “PAY-48”
- “Saved cards for returning customers”
- “Returning customers type their card again every time. Offer them the cards they saved.”
- “A saved card pays in two steps”
- “A saved card can be removed”
- “PAY-26”
- “Refund fails when two cards paid”
- “A refund stops with an error when the customer paid with two cards. Each part has to go back to its own card.”
- “Each card gets back what it paid”
- “PAY-44”
- “Reconcile failed payouts”
- “A failed payout stays open in our books after the bank returns the money. Close it by itself, and tell the merchant.”
- “A returned payout is closed within an hour”
- “The merchant gets one email, not three”
- “PAY-41”
- “Fix the pay button on the checkout page, which does nothing in Safari 17 when the address form is still open and the card of a company is chosen”
- “Fix Safari pay click”
- “The pay button on the checkout page does not respond to clicks in Safari 17. Customers on Safari cannot pay.”
- “The pay window opens within 300 ms in Safari 17”
- “Chrome and Firefox behave as before”
- “VoiceOver reads the button label and the price”
- “The button keeps its width while the pay window loads”
- “The pay button on the checkout page does not respond to clicks in Safari. Customers on Safari cannot pay.”
- “It started with the release of December 4 and was first seen by support, who can reproduce it on three devices. Refreshing the page helps once.”
- “in Safari 17”
- “Added”
- “Removed”
- “The pay button”
- “on the checkout page”
- “does not respond to clicks in”
- “some browsers”
- “Safari”
- “. Customers on Safari cannot pay.”
- “Refreshing the page helps once.”
- “Done when”
- “Iris”
- “Add a note, or just assign it”
- “on the Cloud computer”
- “Assign”
- “Waiting on PAY-39”
- “Refund flow for partial captures is in progress. Assign it to a Bot now and it starts when that is done.”
- “This is a duplicate of PAY-39”
- “Refund flow for partial captures goes on there.”
- “Open PAY-39”
- “Iris is working on the Cloud computer”
- “Reading src/pay/pay-button.tsx”
- “Open chat”
- “Stop”
- “Cloud computer”
- “Fix only Safari this time, or both?”
- “Chrome fails now and then on the same page.”
- “Only Safari”
- “Both”
- “Other reply…”
- “The browser tests did not finish”
- “They ran for 10 minutes without an answer. Nothing was changed.”
- “Try again”
- “Assign to another…”
- “The cloud computer did not reply”
- “Iris goes on by itself when it is back. What it did so far is kept.”
- “r1 waits for your review”
- “Request changes…”
- “Accept”
- “Iris is making your changes”
- “Started 2 minutes ago”
- “Accepted. Merge the pull request to finish”
- “All 5 checks of #10812 pass, and it fits on main.”
- “Merge”
- “Open on GitHub”
- “Done, and merged”
- “Next in Safari checkout fixes: Safari 16 Apple Pay sheet fallback.”
- “Open PAY-45”
- “All Tasks”
- “Leen looks at the result”
- “Asked 18 minutes ago. You can look too, and comment.”
- “Remind Leen”
- “Review it myself”
- “This is how it was on Dec 21”
- “Leen edited it. Restoring keeps the versions after it.”
- “Back to now”
- “Restore this version”
- “Nobody has this Task”
- “Take it yourself, or give it to someone.”
- “Assign to…”
- “Assign to me”
- “Noor has left Payments”
- “This Task needs someone who is still here.”
- “Fix Safari pay click waits for your review”
- “After it, one sub-task is left.”
- “Review PAY-41”
- “Keep the word Pay on the button. VoiceOver should read the price after it.”
- “Cancel”
- “Send”
- “r2 waits for your review”
- “What should change in r2?”
- “You asked for changes”
- “The next agent that starts PAY-41 gets them with the Task.”
- “Copy command”
- “What should change in r3?”
- “Not sent. r3 came in after r2. Look at it first.”
- “r3 came in after r2.”
- “Look at the new result before you decide.”
- “Show r3”
- “You accepted r2”
- “It is sent when you are online. Next in review: PAY-36 Retry webhook deliveries with backoff”
- “Review next”
- “J”
- “r2 waits for Leen’s review”
- “Whoever has the Task decides. You can look and comment, or take it.”
- “Nobody is asked to review r2”
- “Whoever has the Task decides about it.”
- “r2 is reviewed with PAY-40”
- “PAY-40 is still being worked on. Its review includes this result.”
- “Open PAY-40”
- “PAY-40 has its result now. Accepting it accepts this one too.”
- “Next in review: PAY-36 Retry webhook deliveries with backoff”
- “Undo”
- “Nothing else waits for your review”
- “Answered on iPhone: Only Safari”
- “Not sent. The cloud computer did not reply. Choose again to send it.”
- “What should change in r1?”
- “All 4 sub-tasks are done”
- “Tick what is left above, then accept the Task.”
- “It is the last one.”
- “After it, four sub-tasks are left.”
- “Mac mini”
- “MacBook Pro”
- “Mei”
- “Leen”
- “Noor”
- “Claude Code on MacBook Pro”
- “Claude Code on Leen’s MacBook”
- “Claude Code on the Cloud computer”
- “Unassigned”
- “Feature”
- “Checkout”
- “Payouts”
- “Refund”
- “Bug”
- “Triage”
- “PAY-”
- “Blocked by”
- “Download the payout report by month”
- “Blocking”
- “Audit payout CSV export”
- “Related to”
- “Retry webhook deliveries with backoff”
- “Send payout receipts in the merchant’s language”
- “Move invoices to the new PDF renderer”
- “Apple Pay on web checkout”
- “Reproduce the reports on Safari 16 and 17”
- “Duplicate of”
- “Status”
- “Assignee”
- “Former member”
- “Agent”
- “Started”
- “Reviewer”
- “Priority”
- “Set priority”
- “Due date”
- “Dec 29”
- “Add date”
- “Project”
- “Add to project”
- “Instant payouts”
- “Payments v2”
- “as PAY-40”
- “Labels”
- “Add label”
- “Links”
- “Issue #88”
- “Pull request #10812”
- “Duplicate of PAY-39”
- “Due”
- “Due Dec 29”
- “Show an error when the pay window is blocked”
- “Test on an iPhone with iOS 17”
- “Ask support to check the November reports”
- “Check the pay window with pop-ups blocked”
- “Safari 16 Apple Pay sheet fallback”
- “Support Safari 15”
- “PAY-45”
- “Goes inside”
- “What has to be done?”
- “↵ adds it, Esc closes. A pasted list becomes several.”
- “Add 3 sub-tasks”
- “Keep as one”
- “created the Task and 5 sub-tasks”
- “Dec 19”
- “created the Task”
- “Dec 20”
- “marked it as blocked by PAY-39”
- “marked it as related to PAY-36”
- “Dec 9”
- “marked it as a duplicate of PAY-39”
- “Dec 10”
- “moved from Todo to Duplicate”
- “Dec 18”
- “assigned it to Leen”
- “Claude Code”
- “started on Leen’s MacBook”
- “moved it to In progress”
- “Dec 12”
- “assigned it to Noor”
- “deleted the Task”
- “Dec 14”
- “restored the Task”
- “assigned it to yourself”
- “started on MacBook Pro”
- “delivered r1 on MacBook Pro”
- “asked for changes to r1”
- “on MacBook Pro”
- “delivered r3 on MacBook Pro”
- “accepted r2”
- “assigned it to themselves”
- “finished on Leen’s MacBook”
- “assigned it to Iris”
- “started on the Cloud computer”
- “answered Iris: Only Safari”
- “finished on the Cloud computer”
- “tried it for Iris”
- “asked for changes”
- “accepted the result”
- “merged #10812”
- “created the Task from Issue #88”
- “Sub-task of”
- “Make it a sub-task of…”
- “No parent”
- “Blocked by…”
- “Waits for this”
- “Parent of…”
- “Sub-task of…”
- “⇧P”
- “M B”
- “Blocking…”
- “M X”
- “Related to…”
- “M R”
- “Duplicate of…”
- “M M”
- “Move to”
- “P”
- “L”
- “D”
- “Mark as”
- “Copy link”
- “⌘L”
- “Make a copy”
- “Earlier versions”
- “Delete”
- “PAY-45 deleted”
- “Not undone”
- “Mei moved PAY-45 after you did.”
- “Restored the version from Dec 21”
- “PAY-41 was deleted”
- “Mei deleted Fix Safari pay click on Dec 22. It can be restored until Jan 21.”
- “Restore”
- “Mei deleted Fix Safari pay click on Dec 22. Mei or Leen can restore it until Jan 21.”
- “Mei deleted Fix Safari pay click just now. Mei or Leen can restore it until Jan 22.”
- “I will test it on an iPad this afternoon.”
- “Add an index to the orders table”
- “Updated just now”
- “Updated 18m ago”
- “Created Dec 19 by Mei”
- “Heading”
- “M4 3v10M12 3v10M4 8h8”
- “To-do list”
- “M3.500 3.500h9v9h-9zM6 8l1.500 1.500L10.500 6.500”
- “List”
- “M6 4h7M6 8h7M6 12h7M3 4h.01M3 8h.01M3 12h.01”
- “Code”
- “M6 4L2.500 8 6 12M10 4l3.500 4L10 12”
- “Quote”
- “M4 3v10M7 5h6M7 8h6M7 11h4”
- “Image”
- “M2.500 3.500h11v9h-11zM2.500 11l3-3 2.500 2.500 2-2 3 3”
- “Meta+Z”
