<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · Workspace · Designs (DeskWorkspaceDesigns)

- Source: [DeskWorkspaceDesigns.dc.html](../DeskWorkspaceDesigns.dc.html)
- Source hash: `sha256:530264637636bff7`
- Page title: Desktop · Workspace · Designs
- Group: Desktop / Web
- Preview size: 1440 × 900
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "light" |
| `platform` | enum | desktop / web | "desktop" |
| `state` | enum | empty / list / canvas / comments / history / suggestion / info / menu | "list" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| state=empty / list / canvas / comments / history / suggestion / info / menu, platform=desktop | desktop | not-started | 0 |
| state=empty / list / canvas / comments / history / suggestion / info / menu, platform=web | web | not-started | 0 |

State screenshots (run `pnpm design:render DeskWorkspaceDesigns` into `docs/design/export/DeskWorkspaceDesigns/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| platform=desktop, state=empty | dark | `DeskWorkspaceDesigns/platform-desktop__state-empty.dark.png` |
| platform=desktop, state=empty | light | `DeskWorkspaceDesigns/platform-desktop__state-empty.light.png` |
| platform=desktop, state=list | dark | `DeskWorkspaceDesigns/platform-desktop__state-list.dark.png` |
| platform=desktop, state=list | light | `DeskWorkspaceDesigns/platform-desktop__state-list.light.png` |
| platform=desktop, state=canvas | dark | `DeskWorkspaceDesigns/platform-desktop__state-canvas.dark.png` |
| platform=desktop, state=canvas | light | `DeskWorkspaceDesigns/platform-desktop__state-canvas.light.png` |
| platform=desktop, state=comments | dark | `DeskWorkspaceDesigns/platform-desktop__state-comments.dark.png` |
| platform=desktop, state=comments | light | `DeskWorkspaceDesigns/platform-desktop__state-comments.light.png` |
| platform=desktop, state=history | dark | `DeskWorkspaceDesigns/platform-desktop__state-history.dark.png` |
| platform=desktop, state=history | light | `DeskWorkspaceDesigns/platform-desktop__state-history.light.png` |
| platform=desktop, state=suggestion | dark | `DeskWorkspaceDesigns/platform-desktop__state-suggestion.dark.png` |
| platform=desktop, state=suggestion | light | `DeskWorkspaceDesigns/platform-desktop__state-suggestion.light.png` |
| platform=desktop, state=info | dark | `DeskWorkspaceDesigns/platform-desktop__state-info.dark.png` |
| platform=desktop, state=info | light | `DeskWorkspaceDesigns/platform-desktop__state-info.light.png` |
| platform=desktop, state=menu | dark | `DeskWorkspaceDesigns/platform-desktop__state-menu.dark.png` |
| platform=desktop, state=menu | light | `DeskWorkspaceDesigns/platform-desktop__state-menu.light.png` |
| platform=web, state=empty | dark | `DeskWorkspaceDesigns/platform-web__state-empty.dark.png` |
| platform=web, state=empty | light | `DeskWorkspaceDesigns/platform-web__state-empty.light.png` |
| platform=web, state=list | dark | `DeskWorkspaceDesigns/platform-web__state-list.dark.png` |
| platform=web, state=list | light | `DeskWorkspaceDesigns/platform-web__state-list.light.png` |
| platform=web, state=canvas | dark | `DeskWorkspaceDesigns/platform-web__state-canvas.dark.png` |
| platform=web, state=canvas | light | `DeskWorkspaceDesigns/platform-web__state-canvas.light.png` |
| platform=web, state=comments | dark | `DeskWorkspaceDesigns/platform-web__state-comments.dark.png` |
| platform=web, state=comments | light | `DeskWorkspaceDesigns/platform-web__state-comments.light.png` |
| platform=web, state=history | dark | `DeskWorkspaceDesigns/platform-web__state-history.dark.png` |
| platform=web, state=history | light | `DeskWorkspaceDesigns/platform-web__state-history.light.png` |
| platform=web, state=suggestion | dark | `DeskWorkspaceDesigns/platform-web__state-suggestion.dark.png` |
| platform=web, state=suggestion | light | `DeskWorkspaceDesigns/platform-web__state-suggestion.light.png` |
| platform=web, state=info | dark | `DeskWorkspaceDesigns/platform-web__state-info.dark.png` |
| platform=web, state=info | light | `DeskWorkspaceDesigns/platform-web__state-info.light.png` |
| platform=web, state=menu | dark | `DeskWorkspaceDesigns/platform-web__state-menu.dark.png` |
| platform=web, state=menu | light | `DeskWorkspaceDesigns/platform-web__state-menu.light.png` |

## Shared components

- **DeskShell** (theme={{theme}}, platform={{platform}}, bots=populated, workspaces={{shellWorkspaces}}, workspaces-active=true)
- **DeskWorkspaceBar** (theme={{theme}}, platform={{platform}}, tab=designs, menu=closed, workspace={{barWorkspace}})

## Token

`--accent`, `--danger`, `--elevation-overlay`, `--fg`, `--fg-bot-`, `--fg-bot-1`, `--fg-diff-added`, `--fg-muted`, `--fg-on-accent`, `--fg-on-popover`, `--fg-on-primary`, `--fg-subtle`, `--fill-diff-added`, `--fill-faint`, `--fill-primary`, `--fill-regular`, `--fill-selected`, `--fill-strong`, `--font-mono`, `--font-sans`, `--line`, `--line-control`, `--line-hair`, `--line-input`, `--line-overlay`, `--line-overlay-divider`, `--radius-capsule`, `--radius-card`, `--radius-inner`, `--status-attention`, `--surface-card`, `--surface-ground`, `--surface-pane`, `--surface-popover`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- component **DeskShell**
- component **DeskWorkspaceBar**
- main aria-label=“{{workspaceName}} Designs”
  - if `{{isEmpty}}`
    - svg
    - h2 “No Designs in {{workspaceName}} yet”
    - p “Designs are screens you sketch here, drawn as Frames on a canvas. Only you can see them, and so can the Bots you add to {{workspaceName}}. Ask a Bot to generate the first one.”
    - button type=“button”
      - svg
      - “New Design”
  - if `{{isList}}`
    - header
      - h1 “Designs”
      - “5”
      - button type=“button”
        - “Last edited”
        - svg
    - ul aria-label=“Designs”
      - each `{{cards}}` as `c`
        - li
          - each `{{c.thumbs}}` as `t`
          - if `{{c.suggestion}}` “Suggestion”
          - “{{c.title}}”
          - “{{c.meta}}”
  - if `{{isDesign}}`
    - header
      - nav aria-label=“Breadcrumb”
        - “Designs”
        - svg
        - “Checkout redesign”
      - button aria-label=“Design info, edited by Mei 5 minutes ago” aria-expanded=“{{infoExpanded}}” type=“button”
        - “Edited by”
        - “M”
        - “5m ago”
      - button aria-pressed=“{{historyPressed}}” type=“button”
        - svg
        - “History”
      - button aria-label=“Comments, 2 open threads” aria-pressed=“{{commentsPressed}}” type=“button”
        - svg
        - “2”
    - section aria-label=“Canvas”
      - each `{{frames}}` as `f`
        - “{{f.name}}”
        - “{{f.size}}”
        - if `{{f.badge}}` “{{f.badge}}”
        - if `{{f.hasMenuBtn}}`
          - button aria-label=“Frame menu for {{f.name}}” aria-expanded=“{{f.menuOpen}}” type=“button”
            - svg
        - if `{{f.menuOpen}}`
          - div role=“menu” aria-label=“Frame menu”
            - each `{{menuItems}}` as `m`
              - if `{{m.sepBefore}}`
                - div role=“separator”
              - button role=“menuitem” type=“button” “{{m.name}}”
        - div role=“img” aria-label=“{{f.alt}}”
          - each `{{f.parts}}` as `p`
        - if `{{f.pin}}`
          - span aria-label=“{{f.pinLabel}}” “{{f.pin}}”
      - if `{{showSuggestion}}`
        - div role=“region” aria-label=“Suggestion from Iris”
          - svg role=“img” aria-label=“Bot: Iris”
          - “Iris suggested 2 changes”
          - “Iris, zio-314's Bot · based on #14 · 4m ago”
          - button type=“button” “Dismiss”
          - button type=“button” “Apply”
      - if `{{showViewing}}`
        - div role=“status”
          - svg
          - “Viewing #12”
          - “by Mei, 2h ago. Read-only.”
          - button type=“button” “Back to current”
          - button type=“button” “Restore this revision”
      - div role=“toolbar” aria-label=“Canvas tools”
        - button aria-label=“Zoom out” type=“button”
          - svg
        - “{{zoomLabel}}”
        - button aria-label=“Zoom in” type=“button”
          - svg
        - button type=“button” “Fit”
        - button type=“button” “Add Frame”
        - button type=“button” “Ask a Bot”
    - if `{{showComments}}`
      - aside aria-label=“Comments”
        - h2 “Comments”
        - button aria-label=“Close Comments” type=“button”
          - svg
        - each `{{threads}}` as `t`
          - section aria-label=“{{t.frame}} thread”
            - “{{t.num}}”
            - “{{t.frame}}”
            - if `{{t.stale}}` “Edited since #12”
            - each `{{t.msgs}}` as `m`
              - “{{m.letter}}”
              - “{{m.name}}”
              - “{{m.time}}”
              - “{{m.text}}”
            - “Reply”
    - if `{{showHistory}}`
      - aside aria-label=“History”
        - h2 “History”
        - button aria-label=“Close History” type=“button”
          - svg
        - div role=“listbox” aria-label=“Design revisions”
          - each `{{revisions}}` as `v`
            - div role=“option” aria-selected=“{{v.selected}}”
              - “{{v.letter}}”
              - “{{v.num}}”
              - “{{v.summary}}”
              - “{{v.meta}}”
              - if `{{v.current}}` “Current”
        - “Restoring creates a new revision. History is never rewritten.”
- if `{{showInfo}}`
  - div role=“dialog” aria-label=“Design info”
    - “Created by”
    - “zio-314 · Dec 3”
    - “Last edited by”
    - “Mei · #14, 5m ago”
    - “Revisions”
    - “14”
    - div role=“separator”
    - “Read by Bots”
    - each `{{receipts}}` as `c`
      - svg role=“img” aria-label=“{{c.label}}”
      - “{{c.name}}”
      - “{{c.read}}”
    - p “Bots read Designs as context. They never edit them; they suggest changes.”

## Copy

### Template

- “{{workspaceName}} Designs”
- “No Designs in {{workspaceName}} yet”
- “Designs are screens you sketch here, drawn as Frames on a canvas. Only you can see them, and so can the Bots you add to {{workspaceName}}. Ask a Bot to generate the first one.”
- “New Design”
- “Designs”
- “5”
- “Last edited”
- “Suggestion”
- “Breadcrumb”
- “Checkout redesign”
- “Design info, edited by Mei 5 minutes ago”
- “Edited by”
- “M”
- “5m ago”
- “History”
- “Comments, 2 open threads”
- “2”
- “Canvas”
- “Frame menu for {{f.name}}”
- “Frame menu”
- “Suggestion from Iris”
- “Bot: Iris”
- “Iris suggested 2 changes”
- “Iris, zio-314's Bot · based on #14 · 4m ago”
- “Dismiss”
- “Apply”
- “Viewing #12”
- “by Mei, 2h ago. Read-only.”
- “Back to current”
- “Restore this revision”
- “Canvas tools”
- “Zoom out”
- “Zoom in”
- “Fit”
- “Add Frame”
- “Ask a Bot”
- “Comments”
- “Close Comments”
- “{{t.frame}} thread”
- “Edited since #12”
- “Reply”
- “Close History”
- “Design revisions”
- “Current”
- “Restoring creates a new revision. History is never rewritten.”
- “Design info”
- “Created by”
- “zio-314 · Dec 3”
- “Last edited by”
- “Mei · #14, 5m ago”
- “Revisions”
- “14”
- “Read by Bots”
- “Bots read Designs as context. They never edit them; they suggest changes.”

### Script (default data and state-switched copy)

- “M”
- “Cart”
- “Payment”
- “Confirmation”
- “Changed”
- “Cart (mobile)”
- “Receipt”
- “New”
- “Frame”
- “Open threads on”
- “Checkout redesign”
- “Onboarding flow”
- “Refund dialog”
- “Status page”
- “Empty states”
- “L”
- “Leen”
- “2d ago”
- “Can the total move above the pay button?”
- “Mei”
- “1d ago”
- “Yes, done in #13.”
- “5m ago”
- “Do we still need the saved-card row?”
- “Edited Payment”
- “Moved the total in Cart”
- “1h ago”
- “Added Cart (mobile)”
- “2h ago”
- “Applied a Suggestion from Iris”
- “Z”
- “Yesterday”
- “Renamed 2 Frames”
- “Added Confirmation”
- “Dec 4”
- “Added Payment”
- “Dec 3”
- “px,”
- “px) scale(”
- “Rename”
- “Duplicate”
- “Comment”
- “Delete”
- “Iris”
- “read #14”
- “Ada”
- “read #11, 3 revisions ago”
- “Personal”
- “Payments”
