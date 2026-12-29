<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · Workspace · Documents (DeskWorkspaceDocuments)

- Source: [DeskWorkspaceDocuments.dc.html](../DeskWorkspaceDocuments.dc.html)
- Source hash: `sha256:4ec32a9bd728faaa`
- Page title: Desktop · Workspace Documents
- Group: Desktop / Web
- Preview size: 1440 × 900
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "light" |
| `platform` | enum | desktop / web | "desktop" |
| `state` | enum | editing / loading / slash / mention / tree-menu / offline / sync-error / save-error / trash / tree-unread / backlinks / comments / comments-selected / comments-menu / comments-select / comments-new / comments-offline / comments-resolved / comments-end / comments-guest / comments-empty / history / history-open / history-name / history-name-now / history-loading / history-failed / history-offline / history-update / history-guest / history-unsynced / history-restored / suggestion / info / empty | "editing" |
| `width` | enum | wide / narrow | "wide" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| state=empty / editing, platform=desktop | desktop | partial | 1 |
| state=empty / editing, platform=web | web | partial | 1 |
| state=slash, platform=desktop | desktop | partial | 1 |
| state=slash, platform=web | web | partial | 1 |
| state=tree-menu, platform=desktop | desktop | partial | 1 |
| state=tree-menu, platform=web | web | partial | 1 |
| state=trash, platform=desktop | desktop | implemented | 0 |
| state=trash, platform=web | web | implemented | 0 |
| state=offline / sync-error / save-error, platform=desktop | desktop | partial | 1 |
| state=offline / sync-error / save-error, platform=web | web | partial | 1 |
| state=mention, platform=desktop | desktop | partial | 1 |
| state=mention, platform=web | web | partial | 1 |
| state=backlinks, platform=desktop | desktop | partial | 1 |
| state=backlinks, platform=web | web | partial | 1 |
| state=suggestion, platform=desktop | desktop | not-started | 0 |
| state=comments / comments-select / comments-new, platform=desktop, width=wide | desktop | partial | 0 |
| state=comments-selected / comments-menu / comments-offline / comments-resolved / comments-guest / comments-empty, platform=desktop, width=wide | desktop | partial | 0 |
| state=comments-end, platform=desktop, width=wide | desktop | partial | 0 |
| state=tree-unread, platform=desktop, width=wide | desktop | not-started | 0 |
| state=comments / comments-selected / comments-new, platform=desktop, width=narrow | desktop | not-started | 0 |
| state=history, platform=desktop | desktop | implemented | 1 |
| state=info, platform=desktop | desktop | partial | 1 |
| state=suggestion, platform=web | web | not-started | 0 |
| state=comments / comments-select / comments-new, platform=web, width=wide | web | implemented | 0 |
| state=comments-selected / comments-menu / comments-offline / comments-resolved / comments-guest / comments-empty, platform=web, width=wide | web | implemented | 0 |
| state=comments-end, platform=web, width=wide | web | partial | 0 |
| state=tree-unread, platform=web, width=wide | web | not-started | 0 |
| state=comments / comments-selected / comments-new, platform=web, width=narrow | web | not-started | 0 |
| state=history, platform=web | web | implemented | 1 |
| state=info, platform=web | web | partial | 1 |
| state=loading, platform=desktop, width=wide | desktop | not-started | 0 |
| state=loading, platform=web | web | not-started | 0 |
| state=editing, width=narrow, platform=desktop | desktop | not-started | 0 |
| state=history-open / history-name / history-name-now / history-loading / history-failed / history-offline / history-update / history-guest / history-unsynced / history-restored, platform=desktop, width=wide | desktop | implemented | 0 |
| state=history / history-open, platform=desktop, width=narrow | desktop | implemented | 0 |
| state=history-open / history-name / history-name-now / history-loading / history-failed / history-offline / history-update / history-guest / history-unsynced / history-restored, platform=web, width=wide | web | implemented | 0 |
| state=history / history-open, platform=web, width=narrow | web | implemented | 0 |

State screenshots (run `pnpm design:render DeskWorkspaceDocuments` into `docs/design/export/DeskWorkspaceDocuments/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| platform=desktop, state=empty | dark | `DeskWorkspaceDocuments/platform-desktop__state-empty.dark.png` |
| platform=desktop, state=empty | light | `DeskWorkspaceDocuments/platform-desktop__state-empty.light.png` |
| platform=desktop, state=editing | dark | `DeskWorkspaceDocuments/platform-desktop__state-editing.dark.png` |
| platform=desktop, state=editing | light | `DeskWorkspaceDocuments/platform-desktop__state-editing.light.png` |
| platform=web, state=empty | dark | `DeskWorkspaceDocuments/platform-web__state-empty.dark.png` |
| platform=web, state=empty | light | `DeskWorkspaceDocuments/platform-web__state-empty.light.png` |
| platform=web, state=editing | dark | `DeskWorkspaceDocuments/platform-web__state-editing.dark.png` |
| platform=web, state=editing | light | `DeskWorkspaceDocuments/platform-web__state-editing.light.png` |
| platform=desktop, state=slash | dark | `DeskWorkspaceDocuments/platform-desktop__state-slash.dark.png` |
| platform=desktop, state=slash | light | `DeskWorkspaceDocuments/platform-desktop__state-slash.light.png` |
| platform=web, state=slash | dark | `DeskWorkspaceDocuments/platform-web__state-slash.dark.png` |
| platform=web, state=slash | light | `DeskWorkspaceDocuments/platform-web__state-slash.light.png` |
| platform=desktop, state=tree-menu | dark | `DeskWorkspaceDocuments/platform-desktop__state-tree-menu.dark.png` |
| platform=desktop, state=tree-menu | light | `DeskWorkspaceDocuments/platform-desktop__state-tree-menu.light.png` |
| platform=web, state=tree-menu | dark | `DeskWorkspaceDocuments/platform-web__state-tree-menu.dark.png` |
| platform=web, state=tree-menu | light | `DeskWorkspaceDocuments/platform-web__state-tree-menu.light.png` |
| platform=desktop, state=trash | dark | `DeskWorkspaceDocuments/platform-desktop__state-trash.dark.png` |
| platform=desktop, state=trash | light | `DeskWorkspaceDocuments/platform-desktop__state-trash.light.png` |
| platform=web, state=trash | dark | `DeskWorkspaceDocuments/platform-web__state-trash.dark.png` |
| platform=web, state=trash | light | `DeskWorkspaceDocuments/platform-web__state-trash.light.png` |
| platform=desktop, state=offline | dark | `DeskWorkspaceDocuments/platform-desktop__state-offline.dark.png` |
| platform=desktop, state=offline | light | `DeskWorkspaceDocuments/platform-desktop__state-offline.light.png` |
| platform=desktop, state=sync-error | dark | `DeskWorkspaceDocuments/platform-desktop__state-sync-error.dark.png` |
| platform=desktop, state=sync-error | light | `DeskWorkspaceDocuments/platform-desktop__state-sync-error.light.png` |
| platform=desktop, state=save-error | dark | `DeskWorkspaceDocuments/platform-desktop__state-save-error.dark.png` |
| platform=desktop, state=save-error | light | `DeskWorkspaceDocuments/platform-desktop__state-save-error.light.png` |
| platform=web, state=offline | dark | `DeskWorkspaceDocuments/platform-web__state-offline.dark.png` |
| platform=web, state=offline | light | `DeskWorkspaceDocuments/platform-web__state-offline.light.png` |
| platform=web, state=sync-error | dark | `DeskWorkspaceDocuments/platform-web__state-sync-error.dark.png` |
| platform=web, state=sync-error | light | `DeskWorkspaceDocuments/platform-web__state-sync-error.light.png` |
| platform=web, state=save-error | dark | `DeskWorkspaceDocuments/platform-web__state-save-error.dark.png` |
| platform=web, state=save-error | light | `DeskWorkspaceDocuments/platform-web__state-save-error.light.png` |
| platform=desktop, state=mention | dark | `DeskWorkspaceDocuments/platform-desktop__state-mention.dark.png` |
| platform=desktop, state=mention | light | `DeskWorkspaceDocuments/platform-desktop__state-mention.light.png` |
| platform=web, state=mention | dark | `DeskWorkspaceDocuments/platform-web__state-mention.dark.png` |
| platform=web, state=mention | light | `DeskWorkspaceDocuments/platform-web__state-mention.light.png` |
| platform=desktop, state=backlinks | dark | `DeskWorkspaceDocuments/platform-desktop__state-backlinks.dark.png` |
| platform=desktop, state=backlinks | light | `DeskWorkspaceDocuments/platform-desktop__state-backlinks.light.png` |
| platform=web, state=backlinks | dark | `DeskWorkspaceDocuments/platform-web__state-backlinks.dark.png` |
| platform=web, state=backlinks | light | `DeskWorkspaceDocuments/platform-web__state-backlinks.light.png` |
| platform=desktop, state=suggestion | dark | `DeskWorkspaceDocuments/platform-desktop__state-suggestion.dark.png` |
| platform=desktop, state=suggestion | light | `DeskWorkspaceDocuments/platform-desktop__state-suggestion.light.png` |
| platform=desktop, state=comments, width=wide | dark | `DeskWorkspaceDocuments/platform-desktop__state-comments__width-wide.dark.png` |
| platform=desktop, state=comments, width=wide | light | `DeskWorkspaceDocuments/platform-desktop__state-comments__width-wide.light.png` |
| platform=desktop, state=comments-select, width=wide | dark | `DeskWorkspaceDocuments/platform-desktop__state-comments-select__width-wide.dark.png` |
| platform=desktop, state=comments-select, width=wide | light | `DeskWorkspaceDocuments/platform-desktop__state-comments-select__width-wide.light.png` |
| platform=desktop, state=comments-new, width=wide | dark | `DeskWorkspaceDocuments/platform-desktop__state-comments-new__width-wide.dark.png` |
| platform=desktop, state=comments-new, width=wide | light | `DeskWorkspaceDocuments/platform-desktop__state-comments-new__width-wide.light.png` |
| platform=desktop, state=comments-selected, width=wide | dark | `DeskWorkspaceDocuments/platform-desktop__state-comments-selected__width-wide.dark.png` |
| platform=desktop, state=comments-selected, width=wide | light | `DeskWorkspaceDocuments/platform-desktop__state-comments-selected__width-wide.light.png` |
| platform=desktop, state=comments-menu, width=wide | dark | `DeskWorkspaceDocuments/platform-desktop__state-comments-menu__width-wide.dark.png` |
| platform=desktop, state=comments-menu, width=wide | light | `DeskWorkspaceDocuments/platform-desktop__state-comments-menu__width-wide.light.png` |
| platform=desktop, state=comments-offline, width=wide | dark | `DeskWorkspaceDocuments/platform-desktop__state-comments-offline__width-wide.dark.png` |
| platform=desktop, state=comments-offline, width=wide | light | `DeskWorkspaceDocuments/platform-desktop__state-comments-offline__width-wide.light.png` |
| platform=desktop, state=comments-resolved, width=wide | dark | `DeskWorkspaceDocuments/platform-desktop__state-comments-resolved__width-wide.dark.png` |
| platform=desktop, state=comments-resolved, width=wide | light | `DeskWorkspaceDocuments/platform-desktop__state-comments-resolved__width-wide.light.png` |
| platform=desktop, state=comments-guest, width=wide | dark | `DeskWorkspaceDocuments/platform-desktop__state-comments-guest__width-wide.dark.png` |
| platform=desktop, state=comments-guest, width=wide | light | `DeskWorkspaceDocuments/platform-desktop__state-comments-guest__width-wide.light.png` |
| platform=desktop, state=comments-empty, width=wide | dark | `DeskWorkspaceDocuments/platform-desktop__state-comments-empty__width-wide.dark.png` |
| platform=desktop, state=comments-empty, width=wide | light | `DeskWorkspaceDocuments/platform-desktop__state-comments-empty__width-wide.light.png` |
| platform=desktop, state=comments-end, width=wide | dark | `DeskWorkspaceDocuments/platform-desktop__state-comments-end__width-wide.dark.png` |
| platform=desktop, state=comments-end, width=wide | light | `DeskWorkspaceDocuments/platform-desktop__state-comments-end__width-wide.light.png` |
| platform=desktop, state=tree-unread, width=wide | dark | `DeskWorkspaceDocuments/platform-desktop__state-tree-unread__width-wide.dark.png` |
| platform=desktop, state=tree-unread, width=wide | light | `DeskWorkspaceDocuments/platform-desktop__state-tree-unread__width-wide.light.png` |
| platform=desktop, state=comments, width=narrow | dark | `DeskWorkspaceDocuments/platform-desktop__state-comments__width-narrow.dark.png` |
| platform=desktop, state=comments, width=narrow | light | `DeskWorkspaceDocuments/platform-desktop__state-comments__width-narrow.light.png` |
| platform=desktop, state=comments-selected, width=narrow | dark | `DeskWorkspaceDocuments/platform-desktop__state-comments-selected__width-narrow.dark.png` |
| platform=desktop, state=comments-selected, width=narrow | light | `DeskWorkspaceDocuments/platform-desktop__state-comments-selected__width-narrow.light.png` |
| platform=desktop, state=comments-new, width=narrow | dark | `DeskWorkspaceDocuments/platform-desktop__state-comments-new__width-narrow.dark.png` |
| platform=desktop, state=comments-new, width=narrow | light | `DeskWorkspaceDocuments/platform-desktop__state-comments-new__width-narrow.light.png` |
| platform=desktop, state=history | dark | `DeskWorkspaceDocuments/platform-desktop__state-history.dark.png` |
| platform=desktop, state=history | light | `DeskWorkspaceDocuments/platform-desktop__state-history.light.png` |
| platform=desktop, state=info | dark | `DeskWorkspaceDocuments/platform-desktop__state-info.dark.png` |
| platform=desktop, state=info | light | `DeskWorkspaceDocuments/platform-desktop__state-info.light.png` |
| platform=web, state=suggestion | dark | `DeskWorkspaceDocuments/platform-web__state-suggestion.dark.png` |
| platform=web, state=suggestion | light | `DeskWorkspaceDocuments/platform-web__state-suggestion.light.png` |
| platform=web, state=comments, width=wide | dark | `DeskWorkspaceDocuments/platform-web__state-comments__width-wide.dark.png` |
| platform=web, state=comments, width=wide | light | `DeskWorkspaceDocuments/platform-web__state-comments__width-wide.light.png` |
| platform=web, state=comments-select, width=wide | dark | `DeskWorkspaceDocuments/platform-web__state-comments-select__width-wide.dark.png` |
| platform=web, state=comments-select, width=wide | light | `DeskWorkspaceDocuments/platform-web__state-comments-select__width-wide.light.png` |
| platform=web, state=comments-new, width=wide | dark | `DeskWorkspaceDocuments/platform-web__state-comments-new__width-wide.dark.png` |
| platform=web, state=comments-new, width=wide | light | `DeskWorkspaceDocuments/platform-web__state-comments-new__width-wide.light.png` |
| platform=web, state=comments-selected, width=wide | dark | `DeskWorkspaceDocuments/platform-web__state-comments-selected__width-wide.dark.png` |
| platform=web, state=comments-selected, width=wide | light | `DeskWorkspaceDocuments/platform-web__state-comments-selected__width-wide.light.png` |
| platform=web, state=comments-menu, width=wide | dark | `DeskWorkspaceDocuments/platform-web__state-comments-menu__width-wide.dark.png` |
| platform=web, state=comments-menu, width=wide | light | `DeskWorkspaceDocuments/platform-web__state-comments-menu__width-wide.light.png` |
| platform=web, state=comments-offline, width=wide | dark | `DeskWorkspaceDocuments/platform-web__state-comments-offline__width-wide.dark.png` |
| platform=web, state=comments-offline, width=wide | light | `DeskWorkspaceDocuments/platform-web__state-comments-offline__width-wide.light.png` |
| platform=web, state=comments-resolved, width=wide | dark | `DeskWorkspaceDocuments/platform-web__state-comments-resolved__width-wide.dark.png` |
| platform=web, state=comments-resolved, width=wide | light | `DeskWorkspaceDocuments/platform-web__state-comments-resolved__width-wide.light.png` |
| platform=web, state=comments-guest, width=wide | dark | `DeskWorkspaceDocuments/platform-web__state-comments-guest__width-wide.dark.png` |
| platform=web, state=comments-guest, width=wide | light | `DeskWorkspaceDocuments/platform-web__state-comments-guest__width-wide.light.png` |
| platform=web, state=comments-empty, width=wide | dark | `DeskWorkspaceDocuments/platform-web__state-comments-empty__width-wide.dark.png` |
| platform=web, state=comments-empty, width=wide | light | `DeskWorkspaceDocuments/platform-web__state-comments-empty__width-wide.light.png` |
| platform=web, state=comments-end, width=wide | dark | `DeskWorkspaceDocuments/platform-web__state-comments-end__width-wide.dark.png` |
| platform=web, state=comments-end, width=wide | light | `DeskWorkspaceDocuments/platform-web__state-comments-end__width-wide.light.png` |
| platform=web, state=tree-unread, width=wide | dark | `DeskWorkspaceDocuments/platform-web__state-tree-unread__width-wide.dark.png` |
| platform=web, state=tree-unread, width=wide | light | `DeskWorkspaceDocuments/platform-web__state-tree-unread__width-wide.light.png` |
| platform=web, state=comments, width=narrow | dark | `DeskWorkspaceDocuments/platform-web__state-comments__width-narrow.dark.png` |
| platform=web, state=comments, width=narrow | light | `DeskWorkspaceDocuments/platform-web__state-comments__width-narrow.light.png` |
| platform=web, state=comments-selected, width=narrow | dark | `DeskWorkspaceDocuments/platform-web__state-comments-selected__width-narrow.dark.png` |
| platform=web, state=comments-selected, width=narrow | light | `DeskWorkspaceDocuments/platform-web__state-comments-selected__width-narrow.light.png` |
| platform=web, state=comments-new, width=narrow | dark | `DeskWorkspaceDocuments/platform-web__state-comments-new__width-narrow.dark.png` |
| platform=web, state=comments-new, width=narrow | light | `DeskWorkspaceDocuments/platform-web__state-comments-new__width-narrow.light.png` |
| platform=web, state=history | dark | `DeskWorkspaceDocuments/platform-web__state-history.dark.png` |
| platform=web, state=history | light | `DeskWorkspaceDocuments/platform-web__state-history.light.png` |
| platform=web, state=info | dark | `DeskWorkspaceDocuments/platform-web__state-info.dark.png` |
| platform=web, state=info | light | `DeskWorkspaceDocuments/platform-web__state-info.light.png` |
| platform=desktop, state=loading, width=wide | dark | `DeskWorkspaceDocuments/platform-desktop__state-loading__width-wide.dark.png` |
| platform=desktop, state=loading, width=wide | light | `DeskWorkspaceDocuments/platform-desktop__state-loading__width-wide.light.png` |
| platform=web, state=loading | dark | `DeskWorkspaceDocuments/platform-web__state-loading.dark.png` |
| platform=web, state=loading | light | `DeskWorkspaceDocuments/platform-web__state-loading.light.png` |
| platform=desktop, state=editing, width=narrow | dark | `DeskWorkspaceDocuments/platform-desktop__state-editing__width-narrow.dark.png` |
| platform=desktop, state=editing, width=narrow | light | `DeskWorkspaceDocuments/platform-desktop__state-editing__width-narrow.light.png` |
| platform=desktop, state=history-open, width=wide | dark | `DeskWorkspaceDocuments/platform-desktop__state-history-open__width-wide.dark.png` |
| platform=desktop, state=history-open, width=wide | light | `DeskWorkspaceDocuments/platform-desktop__state-history-open__width-wide.light.png` |
| platform=desktop, state=history-name, width=wide | dark | `DeskWorkspaceDocuments/platform-desktop__state-history-name__width-wide.dark.png` |
| platform=desktop, state=history-name, width=wide | light | `DeskWorkspaceDocuments/platform-desktop__state-history-name__width-wide.light.png` |
| platform=desktop, state=history-name-now, width=wide | dark | `DeskWorkspaceDocuments/platform-desktop__state-history-name-now__width-wide.dark.png` |
| platform=desktop, state=history-name-now, width=wide | light | `DeskWorkspaceDocuments/platform-desktop__state-history-name-now__width-wide.light.png` |
| platform=desktop, state=history-loading, width=wide | dark | `DeskWorkspaceDocuments/platform-desktop__state-history-loading__width-wide.dark.png` |
| platform=desktop, state=history-loading, width=wide | light | `DeskWorkspaceDocuments/platform-desktop__state-history-loading__width-wide.light.png` |
| platform=desktop, state=history-failed, width=wide | dark | `DeskWorkspaceDocuments/platform-desktop__state-history-failed__width-wide.dark.png` |
| platform=desktop, state=history-failed, width=wide | light | `DeskWorkspaceDocuments/platform-desktop__state-history-failed__width-wide.light.png` |
| platform=desktop, state=history-offline, width=wide | dark | `DeskWorkspaceDocuments/platform-desktop__state-history-offline__width-wide.dark.png` |
| platform=desktop, state=history-offline, width=wide | light | `DeskWorkspaceDocuments/platform-desktop__state-history-offline__width-wide.light.png` |
| platform=desktop, state=history-update, width=wide | dark | `DeskWorkspaceDocuments/platform-desktop__state-history-update__width-wide.dark.png` |
| platform=desktop, state=history-update, width=wide | light | `DeskWorkspaceDocuments/platform-desktop__state-history-update__width-wide.light.png` |
| platform=desktop, state=history-guest, width=wide | dark | `DeskWorkspaceDocuments/platform-desktop__state-history-guest__width-wide.dark.png` |
| platform=desktop, state=history-guest, width=wide | light | `DeskWorkspaceDocuments/platform-desktop__state-history-guest__width-wide.light.png` |
| platform=desktop, state=history-unsynced, width=wide | dark | `DeskWorkspaceDocuments/platform-desktop__state-history-unsynced__width-wide.dark.png` |
| platform=desktop, state=history-unsynced, width=wide | light | `DeskWorkspaceDocuments/platform-desktop__state-history-unsynced__width-wide.light.png` |
| platform=desktop, state=history-restored, width=wide | dark | `DeskWorkspaceDocuments/platform-desktop__state-history-restored__width-wide.dark.png` |
| platform=desktop, state=history-restored, width=wide | light | `DeskWorkspaceDocuments/platform-desktop__state-history-restored__width-wide.light.png` |
| platform=desktop, state=history, width=narrow | dark | `DeskWorkspaceDocuments/platform-desktop__state-history__width-narrow.dark.png` |
| platform=desktop, state=history, width=narrow | light | `DeskWorkspaceDocuments/platform-desktop__state-history__width-narrow.light.png` |
| platform=desktop, state=history-open, width=narrow | dark | `DeskWorkspaceDocuments/platform-desktop__state-history-open__width-narrow.dark.png` |
| platform=desktop, state=history-open, width=narrow | light | `DeskWorkspaceDocuments/platform-desktop__state-history-open__width-narrow.light.png` |
| platform=web, state=history-open, width=wide | dark | `DeskWorkspaceDocuments/platform-web__state-history-open__width-wide.dark.png` |
| platform=web, state=history-open, width=wide | light | `DeskWorkspaceDocuments/platform-web__state-history-open__width-wide.light.png` |
| platform=web, state=history-name, width=wide | dark | `DeskWorkspaceDocuments/platform-web__state-history-name__width-wide.dark.png` |
| platform=web, state=history-name, width=wide | light | `DeskWorkspaceDocuments/platform-web__state-history-name__width-wide.light.png` |
| platform=web, state=history-name-now, width=wide | dark | `DeskWorkspaceDocuments/platform-web__state-history-name-now__width-wide.dark.png` |
| platform=web, state=history-name-now, width=wide | light | `DeskWorkspaceDocuments/platform-web__state-history-name-now__width-wide.light.png` |
| platform=web, state=history-loading, width=wide | dark | `DeskWorkspaceDocuments/platform-web__state-history-loading__width-wide.dark.png` |
| platform=web, state=history-loading, width=wide | light | `DeskWorkspaceDocuments/platform-web__state-history-loading__width-wide.light.png` |
| platform=web, state=history-failed, width=wide | dark | `DeskWorkspaceDocuments/platform-web__state-history-failed__width-wide.dark.png` |
| platform=web, state=history-failed, width=wide | light | `DeskWorkspaceDocuments/platform-web__state-history-failed__width-wide.light.png` |
| platform=web, state=history-offline, width=wide | dark | `DeskWorkspaceDocuments/platform-web__state-history-offline__width-wide.dark.png` |
| platform=web, state=history-offline, width=wide | light | `DeskWorkspaceDocuments/platform-web__state-history-offline__width-wide.light.png` |
| platform=web, state=history-update, width=wide | dark | `DeskWorkspaceDocuments/platform-web__state-history-update__width-wide.dark.png` |
| platform=web, state=history-update, width=wide | light | `DeskWorkspaceDocuments/platform-web__state-history-update__width-wide.light.png` |
| platform=web, state=history-guest, width=wide | dark | `DeskWorkspaceDocuments/platform-web__state-history-guest__width-wide.dark.png` |
| platform=web, state=history-guest, width=wide | light | `DeskWorkspaceDocuments/platform-web__state-history-guest__width-wide.light.png` |
| platform=web, state=history-unsynced, width=wide | dark | `DeskWorkspaceDocuments/platform-web__state-history-unsynced__width-wide.dark.png` |
| platform=web, state=history-unsynced, width=wide | light | `DeskWorkspaceDocuments/platform-web__state-history-unsynced__width-wide.light.png` |
| platform=web, state=history-restored, width=wide | dark | `DeskWorkspaceDocuments/platform-web__state-history-restored__width-wide.dark.png` |
| platform=web, state=history-restored, width=wide | light | `DeskWorkspaceDocuments/platform-web__state-history-restored__width-wide.light.png` |
| platform=web, state=history, width=narrow | dark | `DeskWorkspaceDocuments/platform-web__state-history__width-narrow.dark.png` |
| platform=web, state=history, width=narrow | light | `DeskWorkspaceDocuments/platform-web__state-history__width-narrow.light.png` |
| platform=web, state=history-open, width=narrow | dark | `DeskWorkspaceDocuments/platform-web__state-history-open__width-narrow.dark.png` |
| platform=web, state=history-open, width=narrow | light | `DeskWorkspaceDocuments/platform-web__state-history-open__width-narrow.light.png` |

## Shared components

- **DeskShell** (width={{width}}, theme={{theme}}, platform={{platform}}, bots=populated, workspaces=shared, workspaces-active=true)
- **DeskWorkspaceBar** (width={{width}}, theme={{theme}}, platform={{platform}}, tab=documents, menu=closed, workspace={{workspace}}, primary=false, offline={{offline}}, pending={{pending}})
- **MarkIcon** (theme={{theme}}, platform=desk, who={{p.who.who}}, letter={{p.who.letter}}, size=18)
- **MarkIcon** (theme={{theme}}, platform=desk, who={{f.who}}, letter={{f.letter}}, size=16)
- **MarkIcon** (theme={{theme}}, platform=desk, who={{m.who.who}}, letter={{m.who.letter}}, size=16)
- **MarkIcon** (theme={{theme}}, platform=desk, who={{m.who.who}}, letter={{m.who.letter}}, size=18)
- **MarkIcon** (theme={{theme}}, platform=desk, who={{next.who.who}}, letter={{next.who.letter}}, size=18)
- **EarlierVersions** (theme={{theme}}, platform={{platform}}, state={{versions}}, of=document, placed=true, over={{versionsOver}})
- **EmptyArt** (theme={{theme}}, shape=page)

## Token

`--accent`, `--elevation-composer`, `--elevation-composer-focus`, `--elevation-modal`, `--elevation-overlay`, `--elevation-rest`, `--fg`, `--fg-diff-`, `--fg-diff-added`, `--fg-diff-removed`, `--fg-disabled`, `--fg-muted`, `--fg-on-popover`, `--fg-on-presence`, `--fg-on-primary`, `--fg-subtle`, `--fill-diff-`, `--fill-diff-added`, `--fill-diff-removed`, `--fill-faint`, `--fill-hover`, `--fill-primary`, `--fill-regular`, `--fill-selected`, `--fill-strong`, `--font-mono`, `--font-sans`, `--line`, `--line-control`, `--line-focus`, `--line-hair`, `--line-overlay`, `--line-overlay-divider`, `--line-presence-1`, `--line-presence-2`, `--line-well`, `--radius-capsule`, `--radius-card`, `--radius-inner`, `--radius-panel`, `--radius-row`, `--surface-float`, `--surface-ground`, `--surface-pane`, `--surface-pane-dim`, `--surface-popover`, `--syntax-comment`, `--syntax-function`, `--syntax-keyword`, `--syntax-string`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- component **DeskShell**
- component **DeskWorkspaceBar**
- main aria-label=“Documents”
  - if `{{veil}}`
  - if `{{tree}}`
    - nav aria-label=“Documents”
      - “Documents”
      - if `{{canEdit}}`
        - button aria-label=“New Document” type=“button” title=“New Document”
          - svg
      - div role=“tree” aria-label=“Documents”
        - each `{{tree}}` as `n`
          - div role=“treeitem” aria-label=“{{n.aria}}” aria-selected=“{{n.selected}}” aria-expanded=“{{n.expanded}}”
            - if `{{n.arrow}}`
              - svg
            - svg
            - “{{n.name}}”
            - if `{{n.acts}}`
              - button aria-label=“More for {{n.name}}” type=“button”
                - svg
      - if `{{offline}}`
        - p “Two more are not on this computer and come back with the connection.”
      - button aria-pressed=“{{trashOn}}” type=“button”
        - svg
        - “Trash”
      - if `{{menu}}`
        - div role=“menu” aria-label=“Checkout runbook”
          - each `{{menu}}` as `m`
            - if `{{m.line}}`
              - div role=“separator”
            - button role=“{{m.role}}” aria-checked=“{{m.on}}” type=“button” “{{m.name}}”
  - if `{{doc}}`
    - section aria-label=“Checkout runbook”
      - header
        - if `{{treeButton}}`
          - button aria-pressed=“{{treeOn}}” type=“button”
            - svg
            - “All Documents”
        - if `{{marginTop}}`
          - div role=“group” aria-label=“Which comments”
            - each `{{filter}}` as `f`
              - button aria-pressed=“{{f.on}}” type=“button” “{{f.name}}”
          - button aria-pressed=“{{follows}}” type=“button” title=“{{followHint}}” “{{follow}}”
        - if `{{here}}`
          - span role=“group” aria-label=“Mei and Leen are here”
            - each `{{here}}` as `p`
              - component **MarkIcon**
        - if `{{versionsButton}}`
          - button aria-pressed=“{{versionsOver}}” type=“button” “Earlier versions”
        - button aria-expanded=“{{infoOpen}}” type=“button” “{{wrote}}”
        - if `{{info}}`
          - div role=“dialog” aria-label=“About this {{kind}}”
            - each `{{info}}` as `f`
              - “{{f.name}}”
              - “{{f.value}}”
            - div role=“separator”
            - each `{{readers}}` as `f`
              - component **MarkIcon**
              - “{{f.name}}”
              - “{{f.read}}”
            - p “Bots read it before they work. They only suggest changes.”
            - div role=“separator”
            - button type=“button” “Earlier versions”
        - button aria-label=“{{commentsLabel}}” aria-pressed=“{{commentsOn}}” type=“button” title=“{{commentsLabel}}”
          - svg
          - “{{openCount}}”
      - article aria-label=“Checkout runbook”
        - if `{{heading}}`
          - h1 “Checkout runbook”
        - each `{{blocks}}` as `b`
          - if `{{b.hover}}`
            - svg
            - svg
          - div role=“{{b.role}}”
            - if `{{b.box}}`
              - span role=“checkbox” aria-checked=“{{b.on}}”
                - if `{{b.on}}`
                  - svg
            - if `{{b.num}}` “{{b.num}}”
            - if `{{b.icon}}`
              - svg
            - if `{{b.segs}}`
              - each `{{b.segs}}` as `s`
                - span role=“{{s.role}}”
                  - if `{{s.s}}`
                    - svg
                  - if `{{s.icon}}`
                    - svg
                  - “{{s.text}}”
                  - if `{{s.tag}}` “{{s.tag}}”
            - if `{{b.table}}`
              - div role=“table” aria-label=“Who to ask”
                - each `{{b.table}}` as `c`
                  - span role=“cell” “{{c.text}}”
            - if `{{b.image}}` “{{b.image}}”
            - if `{{b.whole}}` “{{b.whole.word}}”
            - if `{{b.change}}`
              - “{{b.change.note}}”
              - button type=“button” “Dismiss”
              - if `{{b.change.fits}}`
                - button type=“button” “Apply”
            - if `{{b.menu}}`
              - div role=“listbox” aria-label=“{{b.menuLabel}}”
                - each `{{b.menu}}` as `m`
                  - if `{{m.line}}`
                    - div role=“separator”
                  - button role=“option” aria-selected=“{{m.on}}” type=“button”
                    - if `{{m.icon}}`
                      - svg
                    - if `{{m.s}}`
                      - svg
                    - if `{{m.who}}`
                      - component **MarkIcon**
                    - “{{m.name}}”
                    - “{{m.note}}”
          - if `{{b.offer}}`
            - button type=“button”
              - svg
              - “Comment”
              - kbd “⌘⌥M”
          - if `{{b.mark}}`
            - button aria-label=“{{b.mark.label}}” aria-expanded=“{{b.mark.on}}” type=“button” title=“{{b.mark.label}}”
              - svg
          - if `{{b.thread}}`
            - each `{{b.thread}}` as `t`
              - section role=“{{t.role}}” aria-label=“{{t.label}}” aria-current=“{{t.on}}”
                - if `{{t.ended}}`
                  - “{{t.ended}}”
                  - button type=“button” “Reopen”
                - if `{{t.gone}}`
                  - “These words are gone:”
                  - “{{t.gone}}”
                - if `{{t.part}}` “This part is gone.”
                - each `{{t.messages}}` as `m`
                  - article aria-label=“Comment by {{m.who.name}}”
                    - component **MarkIcon**
                    - header
                      - “{{m.who.name}}”
                      - “{{m.time}}”
                      - if `{{m.ends}}`
                        - svg
                        - “Conclusion”
                      - if `{{m.waits}}` “Sends when you are online”
                      - if `{{m.menu}}`
                        - button aria-label=“React” type=“button” title=“React”
                          - svg
                        - button aria-label=“More” aria-expanded=“true” type=“button” title=“More”
                          - svg
                        - div role=“menu” aria-label=“Comment”
                          - each `{{m.menu}}` as `a`
                            - if `{{a.line}}`
                              - div role=“separator”
                            - button role=“menuitem” type=“button” “{{a.name}}”
                      - if `{{m.check}}`
                        - button aria-label=“Resolve thread” type=“button” title=“Resolve thread”
                          - svg
                    - “{{m.text}}”
                - div role=“textbox” aria-label=“{{t.field.label}}”
                  - “{{t.field.text}}”
                  - if `{{t.field.foot}}`
                - if `{{t.field.foot}}`
                  - button aria-label=“Attach a file” type=“button” title=“Attach a file”
                    - svg
                  - if `{{t.field.fresh}}`
                    - button aria-label=“Discard” type=“button” title=“Discard”
                      - svg
                  - button type=“button”
                    - “{{t.field.foot}}”
                    - “⌘⏎”
        - if `{{backlinks}}`
          - section aria-label=“Mentioned in”
            - h2 “Mentioned in”
            - each `{{backlinks}}` as `l`
              - a aria-label=“{{l.name}}”
              - if `{{l.s}}`
                - svg
              - if `{{l.icon}}`
                - svg
              - “{{l.name}}”
              - “{{l.text}}”
      - if `{{next}}`
        - section role=“{{next.role}}” aria-label=“Next step”
          - if `{{next.who}}`
            - header
              - component **MarkIcon**
              - “{{next.who.name}}”
              - “{{next.did}}”
              - “{{next.time}}”
          - h2 “{{next.title}}”
          - p “{{next.text}}”
          - each `{{next.buttons}}` as `b`
            - button type=“button” “{{b.name}}”
      - if `{{margin}}`
        - aside aria-label=“Comments”
          - div role=“group” aria-label=“Which comments”
            - each `{{filter}}` as `f`
              - button aria-pressed=“{{f.on}}” type=“button” “{{f.name}}”
          - button aria-pressed=“{{follows}}” type=“button” title=“{{followHint}}” “{{follow}}”
          - if `{{none}}`
            - p “No open comments”
            - p “Select some words to comment on them.”
      - if `{{versions}}`
        - component **EarlierVersions**
  - if `{{trash}}`
    - section aria-label=“Trash”
      - h1 “Trash”
      - p “Deleted Documents stay here for 30 days, with everything inside them.”
      - ul
        - each `{{trash}}` as `r`
          - li
            - svg
            - “{{r.name}}”
            - “{{r.fact}}”
            - if `{{r.mine}}`
              - button aria-label=“Restore {{r.name}}” type=“button” “Restore”
            - if `{{r.other}}` “{{r.other}}”
  - if `{{empty}}`
    - section aria-label=“No Documents yet”
      - component **EmptyArt**
      - h2 “Write it down once”
      - p “Plans, steps and decisions that everyone can edit and Bots read first.”
      - button type=“button” “New Document”
  - if `{{loading}}`
    - section aria-label=“Loading”
      - each `{{loading}}` as `k`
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

## Copy

### Template

- “Documents”
- “New Document”
- “More for {{n.name}}”
- “Two more are not on this computer and come back with the connection.”
- “Trash”
- “Checkout runbook”
- “All Documents”
- “Which comments”
- “Mei and Leen are here”
- “Earlier versions”
- “About this {{kind}}”
- “Bots read it before they work. They only suggest changes.”
- “Who to ask”
- “Dismiss”
- “Apply”
- “Comment”
- “⌘⌥M”
- “Reopen”
- “These words are gone:”
- “This part is gone.”
- “Comment by {{m.who.name}}”
- “Conclusion”
- “Sends when you are online”
- “React”
- “More”
- “Resolve thread”
- “Attach a file”
- “Discard”
- “⌘⏎”
- “Mentioned in”
- “Next step”
- “Comments”
- “No open comments”
- “Select some words to comment on them.”
- “Deleted Documents stay here for 30 days, with everything inside them.”
- “Restore {{r.name}}”
- “Restore”
- “No Documents yet”
- “Write it down once”
- “Plans, steps and decisions that everyone can edit and Bots read first.”
- “Loading”
- “Undo”
- “⌘Z”
- “Close message”

### Script (default data and state-switched copy)

- “M”
- “0Z”
- “M8 8L8”
- “A”
- “Z”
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
- “M5.2 8.3l1.9 1.9 3.7-4.1”
- “M5.9 5.9l4.2 4.2M10.1 5.9l-4.2 4.2”
- “You”
- “Sentry on-call”
- “PR acceptance”
- “M4 1.750h5l3 3v9.500H4zM9 1.750v3h3”
- “M2.500 4.500h11v7h-11zM2.500 7h11”
- “M3 2.500h7.500a2 2 0 0 1 2 2v9H5a2 2 0 0 1-2-2zM3 11.500a2 2 0 0 1 2-2h7.500”
- “Added”
- “Removed”
- “Comments, started by”
- “Reply”
- “M8 2.250a5.750 5.750 0 1 0 0 11.500a5.750 5.750 0 0 0 0-11.500M8 7.250v3.500M8 5h.01”
- “M6 4l4 4-4 4”
- “Text”
- “M3 4h10M3 8h10M3 12h6”
- “Heading”
- “M4 3v10M12 3v10M4 8h8”
- “Smaller heading”
- “M4 4v8M10 4v8M4 8h6”
- “List”
- “M6 4h7M6 8h7M6 12h7M3 4h.01M3 8h.01M3 12h.01”
- “Numbered list”
- “M6.500 4h7M6.500 8h7M6.500 12h7M2.500 3l1-.500V6”
- “To-do list”
- “M3.500 3.500h9v9h-9zM6 8l1.500 1.500L10.500 6.500”
- “Folded text”
- “Quote”
- “M4 3v10M7 5h6M7 8h6M7 11h4”
- “Note”
- “Code”
- “M6 4L2.500 8 6 12M10 4l3.500 4L10 12”
- “Line”
- “M2 8h12”
- “Image”
- “M2.500 3.500h11v9h-11zM2.500 11l3-3 2.500 2.500 2-2 3 3”
- “Table”
- “M2.500 3h11v10h-11zM2.500 6.500h11M6.500 3v10”
- “Mei”
- “Leen”
- “Fix Safari pay click”
- “PAY-41”
- “Payments v2”
- “Project”
- “Incident log”
- “Document”
- “Refund policy”
- “# Go back to the release before this one”
- “"https://status.example.com/checkout"”
- “Edit”
- “Copy link”
- “Copy text”
- “Resolve with this reply”
- “Delete”
- “Is this still the right number to call?”
- “Call the payment provider before you go back”
- “This picture shows the old page.”
- “Why we go back before we look for the cause”
- “What”
- “Who”
- “Where”
- “Checkout”
- “Test keys”
- “Going back is a decision, not a failure.”
- “How to ship the checkout and, when needed,”
- “take a release back”
- “. Ask”
- “Does this cover Apple Pay too?”
- “Yes, the same script.”
- “Take a release back only with”
- “a second person”
- “on the call.”
- “Take a release back only with a second person on the call.”
- “Dec 18”
- “Can a Bot be the second person?”
- “No. Someone who can decide.”
- “Resolved by Leen, Dec 18”
- “Insert”
- “Ask @”
- “Mention”
- “Before you ship”
- “Checks pass on staging”
- “The”
- “test keys”
- “are new”
- “The test keys are new”
- “Ana”
- “Dec 19”
- “Mine stopped working today.”
- “Resolved by Ana, Dec 19”
- “Support knows about”
- “the maintenance window”
- “Support knows about the maintenance window”
- “New comment”
- “Add a comment”
- “Who tells them, and when?”
- “Comment”
- “The pay click works in Safari 17 on staging”
- “Go back”
- “Steps to go back”
- “Rollback”
- “If the pay button stops working, go back to the release before this one first,”
- “then look for the cause”
- “then open a Task”
- “If the pay button stops working,”
- “look for the cause”
- “go back to the release before this one”
- “then look for the cause.”
- “If the pay button stops working, go back to the release before this one first”
- “, then look for the cause.”
- “Mei changed this line”
- “Should going back come first?”
- “Yes, it reads better now.”
- “Run the script from”
- “the repository of the Project”
- “Run the script from the repository of the Project”
- “Check that”
- “the pay click works”
- “in Safari 17”
- “Check that the pay click works in Safari 17”
- “@zio-314 can you check this in Safari 17.2?”
- “It works there too.”
- “Wait 10 minutes before you try again.”
- “, new comments”
- “M4 6l4 4 4-4”
- “Release checklist”
- “Getting started”
- “Checkout runbook”
- “Safari notes”
- “Architecture”
- “First week”
- “Rename”
- “New Document inside”
- “Move to…”
- “Change icon…”
- “Keep offline”
- “Keep writing. Nothing is lost, and they are sent once the connection works.”
- “Try again”
- “Your last words are not saved”
- “This computer has no space left. Writing stops until there is room.”
- “Iris”
- “suggests changes”
- “Two can be applied. Mei has changed the third line since.”
- “Apply both”
- “Dismiss all”
- “This is how it was 2 hours ago”
- “Mei and Leen edited it. Restoring keeps the versions after it.”
- “Restore this version”
- “Back to now”
- “Mei and Leen edited it. Guests can look at versions, members can restore them.”
- “in this browser”
- “on this computer”
- “. Send them first, then restore.”
- “zio-314 wrote, now”
- “Mei wrote, 5m”
- “Created”
- “zio-314, Dec 2”
- “Last change”
- “Mei, 5m”
- “read this version”
- “read it on Dec 21”
- “Comments,”
- “Comments”
- “Open”
- “Resolved”
- “Follow”
- “Following”
- “Hear about new comments here”
- “You hear about new comments here. Press to stop”
- “PAY-41 Fix Safari pay click”
- “The steps are in Checkout runbook”
- “Follow Checkout runbook for every release”
- “Dec 9: taken back in 6 minutes”
- “Q4 launch”
- “You deleted it 2 hours ago, with 3 Documents inside. 30 days left”
- “Vendor contacts”
- “Leen deleted it on Dec 17. 24 days left”
- “Leen can restore it”
- “Old refund flow”
- “You deleted it on Nov 26. 3 days left”
- “Release checklist is back”
- “It is at the top now. Q4 launch, where it was, is deleted.”
- “Restored the version from 7:41”
