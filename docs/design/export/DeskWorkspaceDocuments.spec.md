<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · Workspace · Documents (DeskWorkspaceDocuments)

- Source: [DeskWorkspaceDocuments.dc.html](../DeskWorkspaceDocuments.dc.html)
- Source hash: `sha256:6a48116da1488dbd`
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
| `state` | enum | empty / editing / slash / comments / history / conflict / suggestion / info | "editing" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| state=empty / editing / slash / comments / history / conflict / suggestion / info, platform=desktop | desktop | not-started | 0 |
| state=empty / editing / slash / comments / history / conflict / suggestion / info, platform=web | web | not-started | 0 |

State screenshots (run `pnpm design:render DeskWorkspaceDocuments` into `docs/design/export/DeskWorkspaceDocuments/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| platform=desktop, state=empty | dark | `DeskWorkspaceDocuments/platform-desktop__state-empty.dark.png` |
| platform=desktop, state=empty | light | `DeskWorkspaceDocuments/platform-desktop__state-empty.light.png` |
| platform=desktop, state=editing | dark | `DeskWorkspaceDocuments/platform-desktop__state-editing.dark.png` |
| platform=desktop, state=editing | light | `DeskWorkspaceDocuments/platform-desktop__state-editing.light.png` |
| platform=desktop, state=slash | dark | `DeskWorkspaceDocuments/platform-desktop__state-slash.dark.png` |
| platform=desktop, state=slash | light | `DeskWorkspaceDocuments/platform-desktop__state-slash.light.png` |
| platform=desktop, state=comments | dark | `DeskWorkspaceDocuments/platform-desktop__state-comments.dark.png` |
| platform=desktop, state=comments | light | `DeskWorkspaceDocuments/platform-desktop__state-comments.light.png` |
| platform=desktop, state=history | dark | `DeskWorkspaceDocuments/platform-desktop__state-history.dark.png` |
| platform=desktop, state=history | light | `DeskWorkspaceDocuments/platform-desktop__state-history.light.png` |
| platform=desktop, state=conflict | dark | `DeskWorkspaceDocuments/platform-desktop__state-conflict.dark.png` |
| platform=desktop, state=conflict | light | `DeskWorkspaceDocuments/platform-desktop__state-conflict.light.png` |
| platform=desktop, state=suggestion | dark | `DeskWorkspaceDocuments/platform-desktop__state-suggestion.dark.png` |
| platform=desktop, state=suggestion | light | `DeskWorkspaceDocuments/platform-desktop__state-suggestion.light.png` |
| platform=desktop, state=info | dark | `DeskWorkspaceDocuments/platform-desktop__state-info.dark.png` |
| platform=desktop, state=info | light | `DeskWorkspaceDocuments/platform-desktop__state-info.light.png` |
| platform=web, state=empty | dark | `DeskWorkspaceDocuments/platform-web__state-empty.dark.png` |
| platform=web, state=empty | light | `DeskWorkspaceDocuments/platform-web__state-empty.light.png` |
| platform=web, state=editing | dark | `DeskWorkspaceDocuments/platform-web__state-editing.dark.png` |
| platform=web, state=editing | light | `DeskWorkspaceDocuments/platform-web__state-editing.light.png` |
| platform=web, state=slash | dark | `DeskWorkspaceDocuments/platform-web__state-slash.dark.png` |
| platform=web, state=slash | light | `DeskWorkspaceDocuments/platform-web__state-slash.light.png` |
| platform=web, state=comments | dark | `DeskWorkspaceDocuments/platform-web__state-comments.dark.png` |
| platform=web, state=comments | light | `DeskWorkspaceDocuments/platform-web__state-comments.light.png` |
| platform=web, state=history | dark | `DeskWorkspaceDocuments/platform-web__state-history.dark.png` |
| platform=web, state=history | light | `DeskWorkspaceDocuments/platform-web__state-history.light.png` |
| platform=web, state=conflict | dark | `DeskWorkspaceDocuments/platform-web__state-conflict.dark.png` |
| platform=web, state=conflict | light | `DeskWorkspaceDocuments/platform-web__state-conflict.light.png` |
| platform=web, state=suggestion | dark | `DeskWorkspaceDocuments/platform-web__state-suggestion.dark.png` |
| platform=web, state=suggestion | light | `DeskWorkspaceDocuments/platform-web__state-suggestion.light.png` |
| platform=web, state=info | dark | `DeskWorkspaceDocuments/platform-web__state-info.dark.png` |
| platform=web, state=info | light | `DeskWorkspaceDocuments/platform-web__state-info.light.png` |

## Shared components

- **DeskShell** (theme={{theme}}, platform={{platform}}, bots=populated, workspaces={{shellWorkspaces}}, workspaces-active=true)
- **DeskWorkspaceBar** (theme={{theme}}, platform={{platform}}, tab=documents, menu=closed, workspace={{barWorkspace}})

## Token

`--accent`, `--elevation-modal`, `--elevation-overlay`, `--elevation-rest`, `--fg`, `--fg-bot-`, `--fg-bot-1`, `--fg-diff-added`, `--fg-diff-removed`, `--fg-muted`, `--fg-on-accent`, `--fg-on-popover`, `--fg-subtle`, `--fill-diff-added`, `--fill-diff-removed`, `--fill-faint`, `--fill-hover`, `--fill-regular`, `--fill-scrim`, `--fill-selected`, `--fill-strong`, `--font-mono`, `--font-sans`, `--line-control`, `--line-hair`, `--line-input`, `--line-overlay`, `--radius-capsule`, `--radius-card`, `--radius-inner`, `--radius-panel`, `--status-attention`, `--status-attention-dim`, `--surface-card`, `--surface-ground`, `--surface-popover`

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
          - if `{{n.showAdd}}`
            - button aria-label=“{{n.addLabel}}” type=“button”
              - svg
    - button type=“button”
      - svg
      - “New Document”
  - section aria-label=“{{editorLabel}}”
    - if `{{isEmpty}}`
      - svg
      - h2 “No Documents in {{workspaceName}} yet”
      - p “Documents are notes you keep here. Only you can read them, and so can the Bots you add to {{workspaceName}}.”
      - button type=“button”
        - svg
        - “New Document”
    - if `{{hasDocument}}`
      - header
        - nav aria-label=“Breadcrumb”
          - “Payments”
          - svg
          - “Checkout runbook”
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
        - if `{{showSuggestion}}`
          - div role=“region” aria-label=“Suggestion from Iris”
            - svg role=“img” aria-label=“Bot: Iris”
            - “Iris suggested 3 changes”
            - “Iris, zio-314's Bot · based on #11 · 4m ago”
            - button type=“button” “Dismiss”
            - button type=“button” “Apply”
        - if `{{showViewing}}`
          - div role=“status”
            - svg
            - “Viewing #10”
            - “by Mei, 2h ago. This copy is read-only.”
            - button type=“button” “Back to current”
            - button type=“button” “Restore this revision”
        - h1 “Checkout runbook”
        - each `{{rows}}` as `r`
          - if `{{r.handle}}`
            - svg
            - svg
          - if `{{r.isTodo}}`
            - if `{{r.checked}}`
              - svg
          - if `{{r.isBullet}}`
          - each `{{r.segs}}` as `s` “{{s.text}}”
          - if `{{r.caret}}`
          - if `{{r.slash}}`
            - div role=“menu” aria-label=“Insert block”
              - “Blocks”
              - each `{{slashItems}}` as `i`
                - div role=“menuitem”
                  - svg
                  - “{{i.name}}”
                  - “{{i.hint}}”
          - if `{{showMargin}}`
            - if `{{r.hasThread}}`
              - section aria-label=“Comment thread”
                - “{{r.firstLetter}}”
                - “{{r.firstName}}”
                - “{{r.firstTime}}”
                - button aria-label=“Resolve thread” type=“button”
                  - svg
                - if `{{r.stale}}` “Edited since #10”
                - “{{r.firstText}}”
                - each `{{r.replies}}` as `p`
                  - “{{p.letter}}”
                  - “{{p.name}}”
                  - “{{p.time}}”
                  - “{{p.text}}”
                - “Reply…”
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
    - “Mei · #11, 5m ago”
    - “Revisions”
    - “11”
    - div role=“separator”
    - “Read by Bots”
    - each `{{receipts}}` as `c`
      - svg role=“img” aria-label=“{{c.label}}”
      - “{{c.name}}”
      - “{{c.read}}”
    - p “Bots read Documents as context. They never edit them; they suggest changes.”
- if `{{showConflict}}`
  - div role=“dialog” aria-label=“Conflicting edit”
    - h2 “Conflicting edit”
    - p “Mei changed the paragraph under Rollback while you were editing it. Pick the version to keep. Nothing is overwritten until you choose; different blocks have already merged.”
    - each `{{versions}}` as `v`
      - section aria-label=“{{v.label}}”
        - “{{v.letter}}”
        - “{{v.who}}”
        - “{{v.when}}”
        - p
          - each `{{v.segs}}` as `s` “{{s.text}}”
        - button type=“button” “{{v.action}}”

## Copy

### Template

- “{{workspaceName}} Documents”
- “Documents”
- “Document tree”
- “New Document”
- “No Documents in {{workspaceName}} yet”
- “Documents are notes you keep here. Only you can read them, and so can the Bots you add to {{workspaceName}}.”
- “Breadcrumb”
- “Payments”
- “Checkout runbook”
- “Document info, edited by Mei 5 minutes ago”
- “Edited by”
- “M”
- “5m ago”
- “History”
- “Comments, 2 open threads”
- “2”
- “Suggestion from Iris”
- “Bot: Iris”
- “Iris suggested 3 changes”
- “Iris, zio-314's Bot · based on #11 · 4m ago”
- “Dismiss”
- “Apply”
- “Viewing #10”
- “by Mei, 2h ago. This copy is read-only.”
- “Back to current”
- “Restore this revision”
- “Insert block”
- “Blocks”
- “Comment thread”
- “Resolve thread”
- “Edited since #10”
- “Reply…”
- “Close History”
- “Document revisions”
- “Current”
- “Restoring creates a new revision. History is never rewritten.”
- “Document info”
- “Created by”
- “zio-314 · Dec 2”
- “Last edited by”
- “Mei · #11, 5m ago”
- “Revisions”
- “11”
- “Read by Bots”
- “Bots read Documents as context. They never edit them; they suggest changes.”
- “Conflicting edit”
- “Mei changed the paragraph under Rollback while you were editing it. Pick the version to keep. Nothing is overwritten until you choose; different blocks have already merged.”

### Script (default data and state-switched copy)

- “M”
- “Mei”
- “. Last reviewed with PAY-41.”
- “If the pay button stops responding, roll back to the previous release first,”
- “then investigate”
- “and open a Task in Payments before investigating”
- “If the pay button stops responding, roll back to the previous release first, then investigate.”
- “Leen”
- “L”
- “2d ago”
- “Is Mei still the owner?”
- “1d ago”
- “Yes, until PAY-52 lands.”
- “Before you deploy”
- “Staging checks pass”
- “Payment sandbox keys are rotated”
- “Tell support about the maintenance window”
- “Confirm the pay click works in Safari 18 on staging”
- “Rollback”
- “Rollback steps”
- “5m ago”
- “Should rollback come before investigating?”
- “Run the rollback script from the Payments project”
- “Confirm the pay click works in Safari 18”
- “./scripts/rollback.sh checkout --to previous”
- “A rollback is a decision, not a failure.”
- “Getting started”
- “Payments”
- “Checkout runbook”
- “Refund policy”
- “Incident log”
- “Architecture”
- “Onboarding”
- “Add a Document inside”
- “Paragraph”
- “Plain text”
- “M3 4h10M3 8h10M3 12h6”
- “Heading”
- “A section title”
- “M3 3v10M13 3v10M3 8h10”
- “List”
- “Bulleted or numbered”
- “M6 4h7M6 8h7M6 12h7M3 4h.01M3 8h.01M3 12h.01”
- “To-do”
- “Track a checklist”
- “M2.5 2.5h11v11h-11zM5.5 8.2l1.8 1.8 3.2-3.8”
- “Code”
- “Monospaced snippet”
- “M5.5 4.5L2 8l3.5 3.5M10.5 4.5L14 8l-3.5 3.5”
- “Quote”
- “Call out a line”
- “M3 3v10M6.5 5h6.5M6.5 8h6.5M6.5 11h4”
- “Added a quote”
- “Edited 2 blocks”
- “2h ago”
- “Applied a Suggestion from Iris”
- “Z”
- “Yesterday”
- “Edited 1 block”
- “Added 3 blocks”
- “Dec 4”
- “Dec 3”
- “Edited the title”
- “Dec 2”
- “Iris”
- “read #11”
- “Ada”
- “read #9, 2 revisions ago”
- “Your version”
- “zio-314 (you)”
- “just now”
- “Keep mine”
- “then investigate and tell support”
- “Their version”
- “2m ago”
- “Keep theirs”
- “If the pay button stops responding,”
- “page the on-call engineer and”
- “roll back to the previous release first, then investigate.”
- “Personal”
- “No Document open”
- “Document editor”
