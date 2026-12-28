<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · Workspace · Designs (DeskWorkspaceDesigns)

- Source: [DeskWorkspaceDesigns.dc.html](../DeskWorkspaceDesigns.dc.html)
- Source hash: `sha256:b3d84db9c4ff8650`
- Page title: Desktop · Workspace Designs
- Group: Desktop / Web
- Preview size: 1440 × 900
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "light" |
| `platform` | enum | desktop / web | "desktop" |
| `state` | enum | list / empty / canvas / menu / comments / history / suggestion / info | "list" |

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

- **DeskShell** (theme={{theme}}, platform={{platform}}, bots=populated, workspaces=shared, workspaces-active=true, workspace-page=designs, workspace-open={{workspace}})
- **DeskWorkspaceBar** (theme={{theme}}, platform={{platform}}, tab=designs, menu=closed, workspace={{workspace}}, primary={{filled}})
- **EmptyArt** (theme={{theme}}, shape=design)
- **MarkIcon** (theme={{theme}}, platform=desk, who={{f.who}}, letter={{f.letter}}, size=16)
- **MarkIcon** (theme={{theme}}, platform=desk, who={{next.who.who}}, letter={{next.who.letter}}, size=18)
- **MarkIcon** (theme={{theme}}, platform=desk, who={{m.who.who}}, letter={{m.who.letter}}, size=18)

## Token

`--elevation-composer`, `--elevation-overlay`, `--fg`, `--fg-disabled`, `--fg-muted`, `--fg-on-popover`, `--fg-on-primary`, `--fg-subtle`, `--fill-`, `--fill-faint`, `--fill-hover`, `--fill-primary`, `--fill-regular`, `--fill-selected`, `--fill-strong`, `--font-sans`, `--line`, `--line-control`, `--line-focus`, `--line-hair`, `--line-overlay`, `--line-overlay-divider`, `--line-well`, `--radius-capsule`, `--radius-card`, `--radius-inner`, `--radius-panel`, `--radius-row`, `--surface-float`, `--surface-ground`, `--surface-pane`, `--surface-pane-dim`, `--surface-popover`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- component **DeskShell**
- if `{{list}}`
  - component **DeskWorkspaceBar**
- main aria-label=“Designs”
  - if `{{cards}}`
    - button aria-label=“Sorted by last change” type=“button”
      - “Last change”
      - svg
    - ul aria-label=“Designs”
      - each `{{cards}}` as `c`
        - li
          - a aria-label=“{{c.name}}”
          - each `{{c.thumbs}}` as `t`
          - “{{c.name}}”
          - “{{c.by}}”
          - “{{c.fact}}”
  - if `{{empty}}`
    - section aria-label=“No Designs yet”
      - component **EmptyArt**
      - h2 “See it before you build it”
      - p “Sketch screens side by side, or ask a Bot for a first version.”
      - button type=“button” “New Design”
  - if `{{open}}`
    - header
      - button aria-label=“All Designs of Payments” type=“button”
        - svg
        - “Designs”
      - “/”
      - h1 “Checkout redesign”
      - button aria-expanded=“{{infoOpen}}” type=“button” “Mei changed it, 5m”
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
      - button aria-label=“2 comments” aria-pressed=“{{commentsOn}}” type=“button”
        - svg
        - “2”
    - section aria-label=“Canvas”
      - each `{{frames}}` as `f`
        - “{{f.name}}”
        - “{{f.note}}”
        - if `{{f.on}}`
          - button aria-label=“More for {{f.name}}” type=“button”
            - svg
        - if `{{f.menu}}`
          - div role=“menu” aria-label=“{{f.name}}”
            - each `{{f.menu}}` as `m`
              - if `{{m.line}}`
                - div role=“separator”
              - button role=“menuitem” type=“button” “{{m.name}}”
        - div role=“img” aria-label=“{{f.name}}”
          - each `{{f.parts}}` as `p`
        - if `{{f.pin}}`
          - span aria-label=“Comment {{f.pin}}” “{{f.pin}}”
      - if `{{tools}}`
        - div role=“toolbar” aria-label=“Canvas”
          - button aria-label=“Zoom out” type=“button”
            - svg
          - button aria-label=“Zoom {{zoom}}, show everything” type=“button” “{{zoom}}”
          - button aria-label=“Zoom in” type=“button”
            - svg
          - button type=“button” “Add Frame”
          - button type=“button” “Comment”
          - button type=“button” “Ask a Bot…”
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
    - if `{{versions}}`
      - aside aria-label=“Earlier versions”
        - h2
          - “Earlier versions”
          - button aria-label=“Close” type=“button”
            - svg
        - each `{{versions}}` as `v`
          - button aria-pressed=“{{v.on}}” type=“button”
            - “{{v.name}}”
            - “{{v.by}}”
    - if `{{threads}}`
      - aside aria-label=“Comments”
        - h2
          - “Comments”
          - button aria-label=“Close” type=“button”
            - svg
        - each `{{threads}}` as `t`
          - section aria-label=“{{t.frame}}”
            - h3
              - “{{t.pin}}”
              - “{{t.frame}}”
              - “{{t.note}}”
            - each `{{t.messages}}` as `m`
              - component **MarkIcon**
              - “{{m.who.name}}”
              - “{{m.time}}”
              - “{{m.text}}”
            - “Reply”
            - button type=“button” “Resolve”

## Copy

### Template

- “Designs”
- “Sorted by last change”
- “Last change”
- “No Designs yet”
- “See it before you build it”
- “Sketch screens side by side, or ask a Bot for a first version.”
- “New Design”
- “All Designs of Payments”
- “/”
- “Checkout redesign”
- “Mei changed it, 5m”
- “About this {{kind}}”
- “Bots read it before they work. They only suggest changes.”
- “Earlier versions”
- “2 comments”
- “2”
- “Canvas”
- “More for {{f.name}}”
- “Comment {{f.pin}}”
- “Zoom out”
- “Zoom {{zoom}}, show everything”
- “Zoom in”
- “Add Frame”
- “Comment”
- “Ask a Bot…”
- “Next step”
- “Close”
- “Comments”
- “Reply”
- “Resolve”

### Script (default data and state-switched copy)

- “You”
- “Z”
- “Sentry on-call”
- “PR acceptance”
- “Rename”
- “Duplicate”
- “Comment”
- “Ask a Bot…”
- “Delete”
- “Cart”
- “Payment”
- “Confirmation”
- “Changed”
- “Cart on a phone”
- “Receipt”
- “New”
- “Frames”
- “Iris”
- “offers a version”
- “A receipt after the payment”
- “One new Frame, and a link to it on Confirmation.”
- “Use this version”
- “Dismiss”
- “This is how it was 2 hours ago”
- “Mei added Cart on a phone after it. Restoring keeps the versions after it.”
- “Restore this version”
- “Back to now”
- “Design”
- “Checkout redesign”
- “Mei, 5m”
- “Iris offers a new version”
- “First week”
- “zio-314, 2h”
- “Refund dialog”
- “Leen, 1d”
- “Status page”
- “Mei, Dec 4”
- “Empty pages”
- “zio-314, Dec 3”
- “Created”
- “Last change”
- “read this version”
- “read it on Dec 21”
- “Leen”
- “Can the total move above the pay button?”
- “Mei”
- “Yes, done.”
- “changed since”
- “Do we still need the row for the saved card?”
- “Now”
- “Moved the total in Cart”
- “Mei, 2h”
- “Used a version from Iris”
- “zio-314, 1d”
- “Renamed two Frames”
- “Added Confirmation”
- “zio-314, Dec 4”
- “Added Payment”
