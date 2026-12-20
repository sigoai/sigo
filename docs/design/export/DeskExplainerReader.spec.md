<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · Explainer reader (DeskExplainerReader)

- Source: [DeskExplainerReader.dc.html](../DeskExplainerReader.dc.html)
- Source hash: `sha256:a3bc15ad2f7e3da0`
- Page title: Desktop / Web - Explainer reader and terminal
- Group: Desktop / Web
- Preview size: 1440 × 900
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "light" |
| `view` | enum | private / shared / member / light-page / ready / peek / pane / new-version / differences / history / history-limited / earlier-version / sources / sources-unchanged / sources-unavailable / no-sources / checked / source-note / find / menu / delete-confirm / deleted / loading / offline / offline-uncached / error | "private" |
| `mark` | data | — | — |
| `scroll` | data | — | — |
| `rail` | data | — | — |
| `share` | data | — | — |
| `count` | data | — | — |
| `audience` | data | — | — |
| `inbox` | data | — | — |
| `card` | data | — | — |
| `copy` | data | — | — |
| `gone` | data | — | — |
| `publishLine` | data | — | — |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| view=private / shared / member / light-page / new-version / differences / history / history-limited / earlier-version / sources / sources-unchanged / sources-unavailable / no-sources / checked / source-note / find / menu / delete-confirm / deleted / loading / offline / offline-uncached / error | desktop | partial | 2 |
| view=ready / peek / pane | desktop | partial | 0 |
| view=private / shared / member / light-page / new-version / differences / history / history-limited / earlier-version / checked / source-note / find / menu / delete-confirm / deleted / loading / offline / offline-uncached / error | web | partial | 2 |
| view=sources / sources-unchanged / sources-unavailable / no-sources | web | partial | 0 |
| view=ready / peek / pane | web | partial | 0 |

State screenshots (run `pnpm design:render DeskExplainerReader` into `docs/design/export/DeskExplainerReader/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| view=private | dark | `DeskExplainerReader/view-private.dark.png` |
| view=private | light | `DeskExplainerReader/view-private.light.png` |
| view=shared | dark | `DeskExplainerReader/view-shared.dark.png` |
| view=shared | light | `DeskExplainerReader/view-shared.light.png` |
| view=member | dark | `DeskExplainerReader/view-member.dark.png` |
| view=member | light | `DeskExplainerReader/view-member.light.png` |
| view=light-page | dark | `DeskExplainerReader/view-light-page.dark.png` |
| view=light-page | light | `DeskExplainerReader/view-light-page.light.png` |
| view=new-version | dark | `DeskExplainerReader/view-new-version.dark.png` |
| view=new-version | light | `DeskExplainerReader/view-new-version.light.png` |
| view=differences | dark | `DeskExplainerReader/view-differences.dark.png` |
| view=differences | light | `DeskExplainerReader/view-differences.light.png` |
| view=history | dark | `DeskExplainerReader/view-history.dark.png` |
| view=history | light | `DeskExplainerReader/view-history.light.png` |
| view=history-limited | dark | `DeskExplainerReader/view-history-limited.dark.png` |
| view=history-limited | light | `DeskExplainerReader/view-history-limited.light.png` |
| view=earlier-version | dark | `DeskExplainerReader/view-earlier-version.dark.png` |
| view=earlier-version | light | `DeskExplainerReader/view-earlier-version.light.png` |
| view=sources | dark | `DeskExplainerReader/view-sources.dark.png` |
| view=sources | light | `DeskExplainerReader/view-sources.light.png` |
| view=sources-unchanged | dark | `DeskExplainerReader/view-sources-unchanged.dark.png` |
| view=sources-unchanged | light | `DeskExplainerReader/view-sources-unchanged.light.png` |
| view=sources-unavailable | dark | `DeskExplainerReader/view-sources-unavailable.dark.png` |
| view=sources-unavailable | light | `DeskExplainerReader/view-sources-unavailable.light.png` |
| view=no-sources | dark | `DeskExplainerReader/view-no-sources.dark.png` |
| view=no-sources | light | `DeskExplainerReader/view-no-sources.light.png` |
| view=checked | dark | `DeskExplainerReader/view-checked.dark.png` |
| view=checked | light | `DeskExplainerReader/view-checked.light.png` |
| view=source-note | dark | `DeskExplainerReader/view-source-note.dark.png` |
| view=source-note | light | `DeskExplainerReader/view-source-note.light.png` |
| view=find | dark | `DeskExplainerReader/view-find.dark.png` |
| view=find | light | `DeskExplainerReader/view-find.light.png` |
| view=menu | dark | `DeskExplainerReader/view-menu.dark.png` |
| view=menu | light | `DeskExplainerReader/view-menu.light.png` |
| view=delete-confirm | dark | `DeskExplainerReader/view-delete-confirm.dark.png` |
| view=delete-confirm | light | `DeskExplainerReader/view-delete-confirm.light.png` |
| view=deleted | dark | `DeskExplainerReader/view-deleted.dark.png` |
| view=deleted | light | `DeskExplainerReader/view-deleted.light.png` |
| view=loading | dark | `DeskExplainerReader/view-loading.dark.png` |
| view=loading | light | `DeskExplainerReader/view-loading.light.png` |
| view=offline | dark | `DeskExplainerReader/view-offline.dark.png` |
| view=offline | light | `DeskExplainerReader/view-offline.light.png` |
| view=offline-uncached | dark | `DeskExplainerReader/view-offline-uncached.dark.png` |
| view=offline-uncached | light | `DeskExplainerReader/view-offline-uncached.light.png` |
| view=error | dark | `DeskExplainerReader/view-error.dark.png` |
| view=error | light | `DeskExplainerReader/view-error.light.png` |
| view=ready | dark | `DeskExplainerReader/view-ready.dark.png` |
| view=ready | light | `DeskExplainerReader/view-ready.light.png` |
| view=peek | dark | `DeskExplainerReader/view-peek.dark.png` |
| view=peek | light | `DeskExplainerReader/view-peek.light.png` |
| view=pane | dark | `DeskExplainerReader/view-pane.dark.png` |
| view=pane | light | `DeskExplainerReader/view-pane.light.png` |

## Shared components

- **DeskShell** (theme={{theme}}, focus={{focus}}, explainer-entry={{entry}}, workspaces={{workspaces}}, workspaces-active={{fromWorkspace}}, inbox={{inbox}}, panes={{panes}}, grid={{grid}})
- **DeskWorkspaceBar** (theme={{theme}}, explainer-tab={{fromWorkspace}})
- **ExplainerPage** (theme={{theme}})
- **ExplainerPage** (theme={{theme}}, sample={{sample}}, paper={{paper}}, mark={{mark}}, revised={{revised}}, diff={{differences}})

## Token

`--accent`, `--accent-dim`, `--danger`, `--elevation-modal`, `--elevation-overlay`, `--elevation-rest`, `--fg`, `--fg-disabled`, `--fg-muted`, `--fg-on-accent`, `--fg-on-danger`, `--fg-on-popover`, `--fg-on-tile-1`, `--fg-subtle`, `--fill-regular`, `--fill-scrim`, `--fill-segment`, `--fill-segment-on`, `--fill-selected`, `--fill-strong`, `--fill-switch-off`, `--fill-switch-on`, `--fill-switch-thumb`, `--font-mono`, `--font-sans`, `--line`, `--line-hair`, `--line-overlay`, `--line-overlay-divider`, `--radius-capsule`, `--radius-card`, `--radius-inner`, `--radius-panel`, `--radius-tile`, `--status-active`, `--status-attention`, `--status-done`, `--surface-canvas`, `--surface-card`, `--surface-ground`, `--surface-popover`, `--tile-1`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- component **DeskShell**
- if `{{standalone}}`
- if `{{fromWorkspace}}`
  - component **DeskWorkspaceBar**
- if `{{readyCard}}`
  - aside role=“status” aria-label=“Explainer ready”
    - component **ExplainerPage**
    - “How a terminal reaches your phone”
    - “Explainer ready”
    - button type=“button”
      - “Open”
      - kbd “⌘⇧X”
    - button aria-label=“Dismiss” type=“button”
      - svg
- if `{{hasReader}}`
  - if `{{band}}`
    - header
      - button aria-label=“Back to Explainers” type=“button”
        - svg
      - a → DeskExplainerList “Explainers”
      - “/”
      - h1 “{{title}}”
      - if `{{showVersion}}`
        - button aria-label=“{{version}}, version history” aria-expanded=“{{historyExpanded}}” type=“button”
          - “{{version}}”
          - svg
      - if `{{offline}}`
        - span role=“status”
          - svg
          - “Offline”
      - if `{{sourceText}}`
        - button aria-expanded=“{{sourcesExpanded}}” type=“button”
          - svg
          - “{{sourceText}}”
      - if `{{showActions}}`
        - button aria-label=“Discussion, {{discussionCount}} open” aria-pressed=“{{chatPressed}}” type=“button”
          - svg
          - “{{discussionCount}}”
        - button aria-label=“Visible to {{audience}}. Share” aria-expanded=“{{shareExpanded}}” type=“button”
          - if `{{isPrivate}}`
            - svg
          - if `{{inWorkspace}}`
            - svg
          - if `{{isPublic}}`
            - svg
          - “{{audience}}”
          - “Share”
        - button aria-label=“More actions” aria-expanded=“{{moreExpanded}}” type=“button”
          - svg
  - main role=“{{cardRole}}” aria-label=“{{title}}”
    - if `{{inset}}`
      - header
        - if `{{fromWorkspace}}`
          - button aria-label=“Back to Payments Explainers” type=“button”
            - svg
        - if `{{terminal}}`
          - svg
        - h1 “{{title}}”
        - if `{{insetVersion}}`
          - button aria-label=“{{version}}, version history” type=“button”
            - “{{version}}”
            - svg
        - if `{{memberByline}}` “{{byline}}”
        - if `{{memberNote}}`
          - svg
          - “3 source files changed”
        - if `{{hasPage}}`
          - button aria-label=“Discussion, {{discussionCount}} open” type=“button”
            - svg
            - “{{discussionCount}}”
        - if `{{peek}}`
          - button aria-label=“Visible to Only you. Share” type=“button”
            - svg
            - “Only you”
            - “Share”
          - button type=“button”
            - “Open as pane”
            - kbd “↵”
        - if `{{pane}}`
          - button aria-label=“Visible to Only you. Share” type=“button”
            - svg
        - if `{{hasPage}}`
          - button aria-label=“More actions” type=“button”
            - svg
        - if `{{terminal}}`
          - button aria-label=“{{closeLabel}}” type=“button”
            - svg
    - if `{{earlier}}`
      - div role=“status”
        - svg
        - “Viewing v3”
        - “from Dec 12. This is the version the public link shows.”
        - button type=“button”
          - svg
          - “Compare with v5”
        - button type=“button” “Restore as v6”
        - button type=“button” “Back to v5”
    - if `{{differences}}`
      - svg
      - “v4 to v5”
      - “1 passage added, 1 removed”
      - button aria-label=“Previous change” type=“button”
        - svg
      - “1 of 2”
      - button aria-label=“Next change” type=“button”
        - svg
      - button type=“button” “Done”
    - if `{{hasContent}}`
      - div role=“document” aria-label=“Page content”
        - component **ExplainerPage**
        - if `{{newVersion}}`
          - div role=“status”
            - “v6 is ready”
            - button type=“button” “What changed”
            - button type=“button” “Show”
        - if `{{find}}`
          - div role=“search”
            - svg
            - “controls the terminal”
            - “1 of 2”
            - button aria-label=“Previous match” type=“button”
              - svg
            - button aria-label=“Next match” type=“button”
              - svg
            - button aria-label=“Close find” type=“button”
              - svg
    - if `{{loading}}`
      - div role=“status” aria-label=“Opening Explainer”
    - if `{{message}}`
      - svg
      - h2 “{{message.title}}”
      - p “{{message.text}}”
      - button type=“button” “{{message.action}}”
    - if `{{rail}}`
- if `{{sources}}`
  - section role=“dialog” aria-label=“Source files”
    - “{{sources.title}}”
    - p “{{sources.text}}”
    - if `{{sources.files}}`
      - ul
        - each `{{sources.files}}` as `f`
          - li
            - “{{f.path}}”
            - if `{{f.note}}` “{{f.note}}”
            - if `{{f.add}}`
              - “{{f.add}}”
              - “{{f.del}}”
    - if `{{sources.canCheck}}`
      - if `{{sources.files}}`
        - button type=“button” “View differences”
      - button type=“button” “Check against current code”
      - p “Claude reads the code and publishes a new version if the page no longer holds.”
- if `{{history}}`
  - section role=“dialog” aria-label=“Version history”
    - “Versions”
    - each `{{versions}}` as `v`
      - button aria-current=“{{v.current}}” type=“button”
        - “{{v.name}}”
        - “{{v.why}}”
        - “{{v.when}}”
        - if `{{v.tag}}` “{{v.tag}}”
    - if `{{historyLimited}}`
      - “2 older versions are kept. Free shows the last 7 days.”
      - button type=“button” “Compare plans”
- if `{{more}}`
  - div role=“menu” aria-label=“Explainer actions”
    - button role=“menuitem” type=“button”
      - svg
      - “Open its conversation”
    - button role=“menuitem” type=“button”
      - svg
      - “Copy link”
    - button role=“menuitem” type=“button”
      - svg
      - “Find in page”
      - “⌘F”
    - button role=“menuitem” type=“button”
      - svg
      - “Compare versions”
    - button role=“menuitem” type=“button”
      - svg
      - “Source note”
    - button role=“menuitem” type=“button”
      - svg
      - “Add to Project…”
    - div role=“separator”
    - button role=“menuitem” type=“button”
      - svg
      - “Delete…”
- if `{{note}}`
  - section role=“dialog” aria-label=“Source note”
    - “Source note”
    - svg
    - “Only you”
    - “Relied on”
    - “The attach path in”
    - code “core”
    - “, the Relay frame format, and the taking-control decision.”
    - “Ruled out”
    - “The old polling client. It is still in the tree but nothing starts it.”
    - “Unsure about”
    - “40 ms was measured on one Mac and one iPhone.”
- if `{{deleting}}`
  - section role=“alertdialog” aria-modal=“true”
    - h2 “Delete this Explainer?”
    - p “Its public link and its place in Payments turn off now. You can restore the page for 30 days.”
    - button type=“button” “Cancel”
    - button type=“button” “Delete”

## Copy

### Template

- “Explainer ready”
- “How a terminal reaches your phone”
- “Open”
- “⌘⇧X”
- “Dismiss”
- “Back to Explainers”
- “Explainers”
- “/”
- “{{version}}, version history”
- “Offline”
- “Discussion, {{discussionCount}} open”
- “Visible to {{audience}}. Share”
- “Share”
- “More actions”
- “Back to Payments Explainers”
- “3 source files changed”
- “Visible to Only you. Share”
- “Only you”
- “Open as pane”
- “↵”
- “Viewing v3”
- “from Dec 12. This is the version the public link shows.”
- “Compare with v5”
- “Restore as v6”
- “Back to v5”
- “v4 to v5”
- “1 passage added, 1 removed”
- “Previous change”
- “1 of 2”
- “Next change”
- “Done”
- “Page content”
- “v6 is ready”
- “What changed”
- “Show”
- “controls the terminal”
- “Previous match”
- “Next match”
- “Close find”
- “Opening Explainer”
- “Source files”
- “View differences”
- “Check against current code”
- “Claude reads the code and publishes a new version if the page no longer holds.”
- “Version history”
- “Versions”
- “2 older versions are kept. Free shows the last 7 days.”
- “Compare plans”
- “Explainer actions”
- “Open its conversation”
- “Copy link”
- “Find in page”
- “⌘F”
- “Compare versions”
- “Source note”
- “Add to Project…”
- “Delete…”
- “Relied on”
- “The attach path in”
- “core”
- “, the Relay frame format, and the taking-control decision.”
- “Ruled out”
- “The old polling client. It is still in the tree but nothing starts it.”
- “Unsure about”
- “40 ms was measured on one Mac and one iPhone.”
- “Delete this Explainer?”
- “Its public link and its place in Payments turn off now. You can restore the page for 30 days.”
- “Cancel”
- “Delete”

### Script (default data and state-switched copy)

- “This Explainer was deleted”
- “You can restore it until Jan 14. Its public link stays off.”
- “Restore”
- “Not saved on this device”
- “Pages you opened recently can be read offline. This one opens when you are back online.”
- “Try again”
- “This page did not open”
- “Sigo could not load v5. Your page is safe.”
- “Payments, public v3”
- “Only you”
- “Explain phone access”
- “claude · sigo · main”
- “How does my terminal end up on my phone? Make it something I can send to Mei.”
- “Read core/src/attach.rs”
- “Read contexts/access/src/control.ts”
- “Read 10 more files”
- “sigo explainer publish terminal-on-phone.html”
- “Published v5”
- “How a terminal reaches your phone”
- “The short version: the agent never leaves your Mac. The phone is a second”
- “screen on the same terminal, and whoever types last sets its size.”
- “The page walks through one keystroke, then what happens when a link drops.”
- “git:(main) cargo test -p core attach”
- “running 38 tests”
- “test attach::observer_keeps_size ...”
- “test attach::first_key_takes_control ...”
- “. 38 passed; 0 failed”
- “git:(main)”
- “Since commit 5a99312 on Dec 15. Compared with main today at 9:35 AM.”
- “Deleted”
- “No source changes”
- “No changes in the 12 listed files”
- “Sources not compared”
- “Source files not compared”
- “None of your online computers has the sigo repository. Last compared on Dec 14, with no changes.”
- “No source files”
- “No source files listed”
- “The agent did not say which files this page relies on, so Sigo cannot tell when they change.”
- “Explainer”
- “How a refund reaches the card”
- “minmax(0, 1fr) minmax(0, 1fr)”
- “minmax(0, 1.4fr) minmax(0, 1fr)”
- “minmax(0, 1fr)”
- “Close Peek”
- “Close pane”
- “xs-btn sm ghost er-version”
- “Checked today”
- “xs-btn ghost”
- “Payments”
- “No longer shared”
- “Leen stopped sharing this page with Payments. Ask them if you still need it.”
- “Back to Explainers”
- “by Ana, former member”
- “by Leen”
- “You asked what changes on your Mac”
- “Today, 9:12 AM”
- “Current”
- “Added what happens when the Mac sleeps”
- “Dec 14, 4:40 PM”
- “You asked for a diagram of one keystroke”
- “Dec 12, 11:05 AM”
- “Public”
- “Shorter introduction”
- “Dec 11, 6:21 PM”
- “First version”
- “Dec 10, 2:30 PM”
