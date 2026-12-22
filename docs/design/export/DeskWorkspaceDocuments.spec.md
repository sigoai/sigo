<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · Workspace · Documents (DeskWorkspaceDocuments)

- Source: [DeskWorkspaceDocuments.dc.html](../DeskWorkspaceDocuments.dc.html)
- Source hash: `sha256:3a188565e2eaf40e`
- Page title: Desktop · Workspace · Documents
- Group: Desktop / Web
- Preview size: 1440 × 900
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "light" |
| `platform` | enum | desktop / web | "desktop" |
| `state` | enum | empty / editing / slash / mention / tree-menu / offline / sync-error / save-error / trash / backlinks / comments / history / suggestion / info | "editing" |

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
| state=comments / history / suggestion / info, platform=desktop | desktop | not-started | 0 |
| state=comments / history / suggestion / info, platform=web | web | not-started | 0 |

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
| platform=desktop, state=comments | dark | `DeskWorkspaceDocuments/platform-desktop__state-comments.dark.png` |
| platform=desktop, state=comments | light | `DeskWorkspaceDocuments/platform-desktop__state-comments.light.png` |
| platform=desktop, state=history | dark | `DeskWorkspaceDocuments/platform-desktop__state-history.dark.png` |
| platform=desktop, state=history | light | `DeskWorkspaceDocuments/platform-desktop__state-history.light.png` |
| platform=desktop, state=suggestion | dark | `DeskWorkspaceDocuments/platform-desktop__state-suggestion.dark.png` |
| platform=desktop, state=suggestion | light | `DeskWorkspaceDocuments/platform-desktop__state-suggestion.light.png` |
| platform=desktop, state=info | dark | `DeskWorkspaceDocuments/platform-desktop__state-info.dark.png` |
| platform=desktop, state=info | light | `DeskWorkspaceDocuments/platform-desktop__state-info.light.png` |
| platform=web, state=comments | dark | `DeskWorkspaceDocuments/platform-web__state-comments.dark.png` |
| platform=web, state=comments | light | `DeskWorkspaceDocuments/platform-web__state-comments.light.png` |
| platform=web, state=history | dark | `DeskWorkspaceDocuments/platform-web__state-history.dark.png` |
| platform=web, state=history | light | `DeskWorkspaceDocuments/platform-web__state-history.light.png` |
| platform=web, state=suggestion | dark | `DeskWorkspaceDocuments/platform-web__state-suggestion.dark.png` |
| platform=web, state=suggestion | light | `DeskWorkspaceDocuments/platform-web__state-suggestion.light.png` |
| platform=web, state=info | dark | `DeskWorkspaceDocuments/platform-web__state-info.dark.png` |
| platform=web, state=info | light | `DeskWorkspaceDocuments/platform-web__state-info.light.png` |

## Shared components

- **DeskShell** (theme={{theme}}, platform={{platform}}, bots=populated, workspaces={{shellWorkspaces}}, workspaces-active=true)
- **DeskWorkspaceBar** (theme={{theme}}, platform={{platform}}, tab=documents, menu=closed, workspace={{barWorkspace}}, offline={{barOffline}}, pending={{barPending}})

## Token

`--accent`, `--danger`, `--elevation-overlay`, `--fg`, `--fg-bot-`, `--fg-bot-1`, `--fg-diff-added`, `--fg-diff-removed`, `--fg-muted`, `--fg-on-accent`, `--fg-on-popover`, `--fg-on-presence`, `--fg-on-primary`, `--fg-subtle`, `--fill-diff-added`, `--fill-diff-removed`, `--fill-faint`, `--fill-hover`, `--fill-primary`, `--fill-regular`, `--fill-selected`, `--fill-strong`, `--font-mono`, `--font-sans`, `--line`, `--line-control`, `--line-hair`, `--line-input`, `--line-overlay`, `--line-overlay-divider`, `--line-presence-1`, `--line-presence-2`, `--radius-capsule`, `--radius-card`, `--radius-inner`, `--status-active`, `--status-attention-dim`, `--surface-card`, `--surface-ground`, `--surface-pane`, `--surface-popover`, `--syntax-comment`, `--syntax-function`, `--syntax-keyword`, `--syntax-plain`, `--syntax-string`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- component **DeskShell**
- component **DeskWorkspaceBar**
- main aria-label=“{{workspaceName}} Documents”
  - nav aria-label=“Documents”
    - “Documents”
    - div role=“tree” aria-label=“Document tree”
      - each `{{tree}}` as `n`
        - div role=“treeitem” aria-selected=“{{n.selected}}” aria-expanded=“{{n.expanded}}”
          - if `{{n.hasArrow}}`
            - svg
          - svg
          - “{{n.title}}”
          - if `{{n.showMore}}`
            - button aria-label=“{{n.moreLabel}}” aria-expanded=“{{n.menuExpanded}}” type=“button”
              - svg
          - if `{{n.showAdd}}`
            - button aria-label=“{{n.addLabel}}” type=“button”
              - svg
    - if `{{showOfflineNote}}`
      - p “{{offlineNote}}”
    - button type=“button”
      - svg
      - “New Document”
    - button aria-pressed=“{{trashPressed}}” type=“button”
      - svg
      - “Trash”
  - if `{{showTreeMenu}}`
    - div role=“menu” aria-label=“Refund policy actions”
      - each `{{treeMenu}}` as `m`
        - if `{{m.isSeparator}}`
          - div role=“separator”
        - if `{{m.isItem}}`
          - div role=“{{m.role}}” aria-checked=“{{m.checked}}”
            - svg
            - “{{m.name}}”
  - section aria-label=“{{editorLabel}}”
    - if `{{isEmpty}}`
      - svg
      - h2 “No Documents in {{workspaceName}} yet”
      - p “Keep plans, runbooks, and decisions here. Everyone in {{workspaceName}} edits them together, and the Bots added to {{workspaceName}} read them.”
      - button type=“button”
        - svg
        - “New Document”
    - if `{{isTrash}}`
      - h2 “Trash”
      - p “Deleted Documents stay here for 30 days with the Documents nested under them. The person who deleted one or the Workspace Owner can restore it.”
      - div role=“list” aria-label=“Deleted Documents”
        - each `{{trashRows}}` as `t`
          - div role=“listitem”
            - svg
            - “{{t.title}}”
            - “{{t.meta}}”
            - if `{{t.canRestore}}`
              - button type=“button” “Restore”
            - if `{{t.cannotRestore}}` “{{t.who}}”
    - if `{{hasDocument}}`
      - header
        - nav aria-label=“Breadcrumb”
          - “Payments”
          - svg
          - “Checkout runbook”
        - if `{{showPresence}}`
          - div role=“group” aria-label=“Mei and Leen are in this Document”
            - each `{{presence}}` as `p` “{{p.letter}}”
        - button aria-label=“Document info, edited by Mei 5 minutes ago” aria-expanded=“{{infoExpanded}}” type=“button”
          - “Edited by”
          - “M”
          - “5m ago”
        - button aria-pressed=“{{historyPressed}}” type=“button”
          - svg
          - “History”
        - button aria-label=“Comments, 2 open threads” aria-pressed=“{{commentsPressed}}” type=“button”
          - svg
          - “2”
      - article aria-label=“Checkout runbook”
        - if `{{showSyncError}}`
          - div role=“{{syncRole}}”
            - svg
            - “{{syncTitle}}”
            - “{{syncBody}}”
            - button type=“button” “Retry”
        - if `{{showSuggestion}}`
          - div role=“region” aria-label=“Suggestion from Iris”
            - svg role=“img” aria-label=“Bot: Iris”
            - “Iris suggested 3 changes”
            - “Iris, zio-314's Bot · based on #11 · 4m ago · 1 stale”
            - button type=“button” “Dismiss all”
            - button type=“button” “Apply all”
        - if `{{showViewing}}`
          - div role=“status”
            - svg
            - “Viewing #10”
            - “by Mei and Leen, 2h ago. This copy is read-only.”
            - button type=“button” “Back to current”
            - button type=“button” “Restore this revision”
        - if `{{showTitle}}`
          - svg
          - h1 “Checkout runbook”
        - each `{{rows}}` as `r`
          - if `{{r.handle}}`
            - svg
            - svg
          - if `{{r.isTodo}}`
            - if `{{r.checked}}`
              - svg
          - if `{{r.isBullet}}`
          - if `{{r.isNum}}` “{{r.num}}”
          - if `{{r.isToggle}}`
            - svg
          - if `{{r.isCallout}}`
            - svg
          - if `{{r.hasText}}`
            - each `{{r.segs}}` as `s`
              - if `{{s.hasIcon}}`
                - svg
              - “{{s.text}}”
              - if `{{s.hasMeta}}` “{{s.meta}}”
              - if `{{s.caret}}`
                - span role=“img” aria-label=“{{s.caretLabel}}” “{{s.caretName}}”
          - if `{{r.caret}}`
          - if `{{r.isTable}}`
            - div role=“table” aria-label=“{{r.tableLabel}}”
              - each `{{r.tableRows}}` as `tr`
                - div role=“row”
                  - each `{{tr.cells}}` as `c`
                    - span role=“{{c.role}}” “{{c.text}}”
          - if `{{r.isDivider}}`
            - span role=“separator”
          - if `{{r.isImage}}`
            - span role=“img” aria-label=“Checkout flow diagram”
            - “checkout-flow.png”
          - if `{{r.hasChange}}`
            - span role=“group” aria-label=“{{r.changeLabel}}”
              - if `{{r.changeStale}}` “Stale · Mei edited this”
              - button aria-label=“Dismiss this change” type=“button”
                - svg
              - if `{{r.changeApplicable}}`
                - button aria-label=“Apply this change” type=“button”
                  - svg
          - if `{{r.slash}}`
            - div role=“menu” aria-label=“Insert block”
              - each `{{slashItems}}` as `i`
                - if `{{i.isHeader}}` “{{i.name}}”
                - if `{{i.isItem}}`
                  - div role=“menuitem”
                    - svg
                    - “{{i.name}}”
                    - “{{i.hint}}”
          - if `{{r.mention}}`
            - div role=“listbox” aria-label=“Mention”
              - each `{{mentionItems}}` as `i`
                - if `{{i.isHeader}}` “{{i.name}}”
                - if `{{i.isItem}}`
                  - div role=“option” aria-selected=“{{i.selected}}”
                    - if `{{i.isPerson}}` “{{i.letter}}”
                    - if `{{i.isThing}}`
                      - svg
                    - “{{i.name}}”
                    - “{{i.meta}}”
          - if `{{showMargin}}`
            - if `{{r.hasThread}}`
              - section aria-label=“Comment thread”
                - if `{{r.removed}}`
                  - “Original text removed”
                  - “{{r.quoted}}”
                - “{{r.firstLetter}}”
                - “{{r.firstName}}”
                - “{{r.firstTime}}”
                - button aria-label=“Resolve thread” type=“button”
                  - svg
                - “{{r.firstText}}”
                - each `{{r.replies}}` as `p`
                  - “{{p.letter}}”
                  - “{{p.name}}”
                  - “{{p.time}}”
                  - “{{p.text}}”
                - “Reply…”
        - if `{{showBacklinks}}`
          - section aria-label=“Backlinks”
            - h2
              - “Backlinks”
              - “3”
            - each `{{backlinks}}` as `b`
              - svg
              - “{{b.title}}”
              - “{{b.context}}”
              - “{{b.kind}}”
      - if `{{showHistory}}`
        - aside aria-label=“History”
          - h2 “History”
          - button aria-label=“Close History” type=“button”
            - svg
          - div role=“listbox” aria-label=“Document revisions”
            - each `{{revisions}}` as `v`
              - div role=“option” aria-selected=“{{v.selected}}”
                - “{{v.letter}}”
                - “{{v.num}}”
                - “{{v.summary}}”
                - “{{v.meta}}”
                - if `{{v.current}}` “Current”
          - “Restoring creates a new revision. History is never rewritten.”
- if `{{showInfo}}`
  - div role=“dialog” aria-label=“Document info”
    - “Created by”
    - “zio-314 · Dec 2”
    - “Last edited by”
    - “Mei · 5m ago”
    - “Revisions”
    - “11”
    - div role=“separator”
    - “Read by Bots”
    - each `{{receipts}}` as `c`
      - svg role=“img” aria-label=“{{c.label}}”
      - “{{c.name}}”
      - “{{c.read}}”
    - p “Bots read Documents as context. They never edit them; they suggest changes.”
- if `{{showToast}}`
  - div role=“status”
    - “Release checklist is back at the top level. Its former parent, Q4 launch, was deleted.”
    - button aria-label=“Dismiss notice” type=“button”
      - svg

## Copy

### Template

- “{{workspaceName}} Documents”
- “Documents”
- “Document tree”
- “New Document”
- “Trash”
- “Refund policy actions”
- “No Documents in {{workspaceName}} yet”
- “Keep plans, runbooks, and decisions here. Everyone in {{workspaceName}} edits them together, and the Bots added to {{workspaceName}} read them.”
- “Deleted Documents stay here for 30 days with the Documents nested under them. The person who deleted one or the Workspace Owner can restore it.”
- “Deleted Documents”
- “Restore”
- “Breadcrumb”
- “Payments”
- “Checkout runbook”
- “Mei and Leen are in this Document”
- “Document info, edited by Mei 5 minutes ago”
- “Edited by”
- “M”
- “5m ago”
- “History”
- “Comments, 2 open threads”
- “2”
- “Retry”
- “Suggestion from Iris”
- “Bot: Iris”
- “Iris suggested 3 changes”
- “Iris, zio-314's Bot · based on #11 · 4m ago · 1 stale”
- “Dismiss all”
- “Apply all”
- “Viewing #10”
- “by Mei and Leen, 2h ago. This copy is read-only.”
- “Back to current”
- “Restore this revision”
- “Checkout flow diagram”
- “checkout-flow.png”
- “Stale · Mei edited this”
- “Dismiss this change”
- “Apply this change”
- “Insert block”
- “Mention”
- “Comment thread”
- “Original text removed”
- “Resolve thread”
- “Reply…”
- “Backlinks”
- “3”
- “Close History”
- “Document revisions”
- “Current”
- “Restoring creates a new revision. History is never rewritten.”
- “Document info”
- “Created by”
- “zio-314 · Dec 2”
- “Last edited by”
- “Mei · 5m ago”
- “Revisions”
- “11”
- “Read by Bots”
- “Bots read Documents as context. They never edit them; they suggest changes.”
- “Release checklist is back at the top level. Its former parent, Q4 launch, was deleted.”
- “Dismiss notice”

### Script (default data and state-switched copy)

- “M”
- “M4 1.75h5l3 3v9.5H4zM9 1.75v3h3M6 8h4M6 10.5h4”
- “M3 2.5h7.5a2 2 0 0 1 2 2v9H5a2 2 0 0 1-2-2zM3 11.5a2 2 0 0 1 2-2h7.5”
- “M1.75 4h12.5v8.5H1.75zM1.75 6.75h12.5M4 10h2.5”
- “M2.5 3.5h4l1.5 1.5h5.5v7.5h-11z”
- “M8 1.75a6.25 6.25 0 1 1 0 12.5a6.25 6.25 0 1 1 0-12.5z”
- “M8 4.5a3.5 3.5 0 0 1 0 7z”
- “is editing here”
- “In progress”
- “Steps to ship and, when needed,”
- “roll back the Safari checkout flow”
- “Mei”
- “. Tracks”
- “PAY-41 Safari pay button”
- “Safari checkout”
- “Payment”
- “sandbox keys”
- “Leen”
- “are rotated”
- “Payment sandbox keys are rotated”
- “If the pay button stops responding, roll back to the previous release first,”
- “then investigate”
- “and open a Task before investigating”
- “If the pay button stops responding, roll back to the previous release first.”
- “then investigate.”
- “If the pay button stops responding, roll back to the previous release first, then investigate.”
- “# Roll back checkout to the previous release”
- “"https://status.example.com/checkout"”
- “L”
- “2d ago”
- “Does this cover the Apple Pay path too?”
- “1d ago”
- “Yes, same rollback script.”
- “Roll back only with a second person on the call.”
- “Ask”
- “Before you deploy”
- “Staging checks pass”
- “Tell support about the maintenance window”
- “Confirm the pay click works in Safari 18 on staging”
- “Rollback”
- “Rollback steps”
- “5m ago”
- “"then investigate"”
- “Should rollback come before investigating?”
- “2m ago”
- “Yes, moved it into the steps below.”
- “Run the rollback script from the Payments Project”
- “Confirm the pay click works in Safari 18”
- “Why we roll back before investigating”
- “Contacts”
- “A rollback is a decision, not a failure.”
- “Area”
- “Owner”
- “Channel”
- “Checkout”
- “Sandbox keys”
- “Stale change from Iris”
- “Change from Iris”
- “Release checklist”
- “Getting started”
- “Payments”
- “Checkout runbook”
- “Safari drill notes”
- “Refund policy”
- “Incident log”
- “Architecture”
- “Onboarding”
- “Add a Document inside”
- “More actions for”
- “Rename”
- “M10.5 2.5l3 3-8 8h-3v-3z”
- “Add Document inside”
- “M8 3v10M3 8h10”
- “Move to…”
- “M2.5 8h9M8.5 4.5L12 8l-3.5 3.5M14 3v10”
- “Copy link”
- “M6.5 9.5l3-3M7 4.5l1-1a2.5 2.5 0 0 1 3.5 3.5l-1 1M9 11.5l-1 1a2.5 2.5 0 0 1-3.5-3.5l1-1”
- “Available offline”
- “M8 2.5v8M4.5 7L8 10.5 11.5 7M3 13.5h10”
- “Delete”
- “M2.75 4.25h10.5M6.25 4.25V2.75h3.5v1.5M4 4.25l.75 9h6.5l.75-9”
- “Text”
- “Paragraph”
- “M3 4h10M3 8h10M3 12h6”
- “Heading 1”
- “M2.5 3.5v9M8.5 3.5v9M2.5 8h6M11.5 6l1.5-1v7.5”
- “Heading 2”
- “M2.5 3.5v9M8.5 3.5v9M2.5 8h6M11 6.5a1.5 1.5 0 0 1 3 .3c0 1.2-3 2.7-3 5.2h3”
- “Heading 3”
- “M2.5 3.5v9M8.5 3.5v9M2.5 8h6M11 5.5h3l-1.5 2a1.6 1.6 0 1 1-1.5 2.6”
- “Lists”
- “Bulleted list”
- “M6 4h7M6 8h7M6 12h7M3 4h.01M3 8h.01M3 12h.01”
- “Numbered list”
- “M6.5 4h7M6.5 8h7M6.5 12h7M2.5 3l1-.5V6”
- “To-do list”
- “M2.5 2.5h11v11h-11zM5.5 8.2l1.8 1.8 3.2-3.8”
- “Toggle”
- “M6 4l5 4-5 4z”
- “Blocks”
- “Quote”
- “M3 3v10M6.5 5h6.5M6.5 8h6.5M6.5 11h4”
- “Callout”
- “M8 1.75a6.25 6.25 0 1 1 0 12.5a6.25 6.25 0 1 1 0-12.5zM8 7.25v4M8 4.75h.01”
- “Code”
- “M5.5 4.5L2 8l3.5 3.5M10.5 4.5L14 8l-3.5 3.5”
- “Divider”
- “M2 8h12”
- “Image”
- “M2.5 3.5h11v9h-11zM2.5 10.5l3-3 3 3 2-2 3 3M10 6.25h.01”
- “Table”
- “M2.5 3h11v10h-11zM2.5 6.5h11M6.5 3v10”
- “People”
- “Member”
- “Tasks”
- “Documents”
- “Projects”
- “Task”
- “Steps are in Checkout runbook. Roll back first if pay stops.”
- “Project”
- “Brief: follow Checkout runbook for every release.”
- “Document”
- “Dec 9: rolled back with Checkout runbook in 6 minutes.”
- “Added a quote”
- “Edited 2 blocks”
- “Mei and Leen”
- “2h ago”
- “Applied a Suggestion from Iris”
- “Z”
- “Iris (zio-314's Bot), applied by Mei”
- “Yesterday”
- “Before Safari 18 launch”
- “Added 3 blocks”
- “Dec 4”
- “Edited 1 block”
- “Dec 3”
- “Edited the title”
- “Dec 2”
- “Iris”
- “read #11”
- “Ada”
- “read #9, 2 revisions ago”
- “Q4 launch”
- “With 3 nested Documents · deleted by you, 2h ago · 30 days left”
- “Vendor contacts”
- “Deleted by Leen, 6 days ago · 24 days left”
- “Leen or the Owner can restore”
- “Old refund flow”
- “With 1 nested Document · deleted by you, 27 days ago · 3 days left”
- “in this browser”
- “on this computer”
- “Personal”
- “No Document open”
- “Trash”
- “Document editor”
- “Offline. Showing the Documents kept in this browser.”
- “Offline. Showing the Documents kept on this computer.”
- “Changes cannot be saved”
- “Editing is paused. Storage in this browser is full.”
- “Editing is paused. This computer is out of disk space.”
- “Keep editing. Changes are saved”
- “and sync when you retry.”
