<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · Explainer reader (DeskExplainerReader)

- Source: [DeskExplainerReader.dc.html](../DeskExplainerReader.dc.html)
- Source hash: `sha256:a599b147bbd078e3`
- Page title: Desktop · Explainer reader
- Group: Desktop / Web
- Preview size: 1440 × 900
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "light" |
| `view` | enum | private / shared / member / light-page / ready / peek / pane / new-version / differences / history / history-limited / earlier-version / sources / sources-unchanged / sources-unavailable / no-sources / find / menu / delete-confirm / deleted / loading / loading-long / offline / offline-uncached / error | "private" |
| `width` | enum | wide / narrow | "wide" |
| `mark` | data | — | — |
| `scroll` | data | — | — |
| `rail` | data | — | — |
| `share` | data | — | — |
| `count` | data | — | — |
| `audience` | data | — | — |
| `asking` | data | — | — |
| `away` | data | — | — |
| `card` | data | — | — |
| `copy` | data | — | — |
| `gone` | data | — | — |
| `publishLine` | data | — | — |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| view=private / shared / member / light-page / new-version / differences / history / history-limited / earlier-version / sources / sources-unchanged / sources-unavailable / no-sources / find / menu / delete-confirm / deleted / loading / offline / offline-uncached / error | desktop | partial | 2 |
| view=ready | desktop | partial | 0 |
| view=peek / pane | desktop | partial | 0 |
| view=loading-long, width=wide | desktop | not-started | 0 |
| view=private, width=narrow | desktop | not-started | 0 |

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
| view=loading-long, width=wide | dark | `DeskExplainerReader/view-loading-long__width-wide.dark.png` |
| view=loading-long, width=wide | light | `DeskExplainerReader/view-loading-long__width-wide.light.png` |
| view=private, width=narrow | dark | `DeskExplainerReader/view-private__width-narrow.dark.png` |
| view=private, width=narrow | light | `DeskExplainerReader/view-private__width-narrow.light.png` |

## Shared components

- **DeskShell** (width={{width}}, theme={{theme}}, focus={{focus}}, current={{current}}, inbox={{inbox}}, offline-machine={{away}}, explainer-entry={{entry}}, workspaces=shared, workspaces-active={{fromWorkspace}}, workspace-page=explainers, panes={{panes}}, grid={{grid}})
- **ExplainerPage** (theme={{theme}}, sample=terminal)
- **ExplainerPage** (theme={{theme}}, sample={{sample}}, paper={{paper}}, mark={{mark}}, revised={{revised}}, diff={{differences}})

## Token

`--danger`, `--elevation-composer`, `--elevation-composer-focus`, `--elevation-modal`, `--elevation-overlay`, `--elevation-rest`, `--fg`, `--fg-diff-added`, `--fg-diff-removed`, `--fg-disabled`, `--fg-muted`, `--fg-on-danger`, `--fg-on-popover`, `--fg-on-primary`, `--fg-subtle`, `--fill-primary`, `--fill-regular`, `--fill-scrim`, `--fill-selected`, `--fill-strong`, `--fill-switch-off`, `--fill-switch-on`, `--fill-switch-thumb`, `--font-mono`, `--font-sans`, `--line`, `--line-hair`, `--line-overlay`, `--line-overlay-divider`, `--radius-capsule`, `--radius-card`, `--radius-inner`, `--radius-panel`, `--radius-row`, `--status-attention`, `--surface-canvas`, `--surface-float`, `--surface-ground`, `--surface-pane`, `--surface-popover`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- component **DeskShell**
- if `{{standalone}}`
- if `{{readyCard}}`
  - aside role=“status” aria-label=“Explainer ready”
    - h2 ““How a terminal reaches your phone” is ready”
    - p “Read it, ask about any part of it, and share it if you like.”
    - button type=“button”
      - “Open”
      - kbd “⌘⇧X”
    - button type=“button” “Later”
    - component **ExplainerPage**
- if `{{hasReader}}`
  - main role=“{{cardRole}}” aria-label=“{{title}}”
    - header
      - if `{{back}}`
        - button aria-label=“{{backLabel}}” type=“button” title=“{{backLabel}}”
          - svg
      - if `{{terminal}}`
        - svg
      - h1 “{{title}}”
      - “{{place}}”
      - if `{{offline}}`
        - span role=“status” “Offline”
      - if `{{differences}}`
        - button aria-label=“Change before” type=“button” title=“Change before”
          - svg
        - “1 of 2”
        - button aria-label=“Next change” type=“button” title=“Next change”
          - svg
        - button type=“button” “Done”
      - if `{{earlier}}`
        - button type=“button” “Compare with v5”
        - button type=“button” “Restore”
        - button type=“button” “Back to v5”
      - if `{{actions}}`
        - if `{{sourceText}}`
          - button type=“button” “{{sourceText}}”
        - button aria-label=“Discussion, {{count}} open” aria-pressed=“{{chatPressed}}” type=“button” title=“Discussion”
          - svg
          - “{{count}}”
        - if `{{canShare}}`
          - button type=“button” “Share”
        - button aria-label=“More” aria-expanded=“{{moreOpen}}” type=“button”
          - svg
      - if `{{peek}}`
        - button aria-label=“Open as a pane” type=“button” title=“Open as a pane”
          - svg
      - if `{{terminal}}`
        - button aria-label=“{{closeLabel}}” type=“button” title=“{{closeLabel}}”
          - svg
    - if `{{hasContent}}`
      - div role=“document” aria-label=“Page content”
        - component **ExplainerPage**
    - if `{{newVersion}}`
      - div role=“status”
        - “A new version is ready”
        - button type=“button” “Show”
    - if `{{find}}`
      - div role=“search”
        - svg
        - “controls the terminal”
        - “1 of 2”
        - button aria-label=“Match before” type=“button” title=“Match before”
          - svg
        - button aria-label=“Next match” type=“button” title=“Next match”
          - svg
        - button aria-label=“Close” type=“button” title=“Close”
          - svg
    - if `{{loading}}`
      - div role=“status” aria-label=“Opening the page”
    - if `{{message}}`
      - h2 “{{message.title}}”
      - p “{{message.text}}”
      - button type=“button” “{{message.action}}”
- if `{{sources}}`
  - section role=“dialog”
    - h2 “{{sources.title}}”
    - p “{{sources.text}}”
    - if `{{sources.files}}`
      - ul
        - each `{{sources.files}}` as `f`
          - li
            - “{{f.path}}”
            - “{{f.add}}”
            - “{{f.del}}”
            - “{{f.note}}”
    - if `{{sources.note}}`
      - “What the agent was not sure about”
      - “40 ms was measured on one Mac and one iPhone.”
    - if `{{sources.canCheck}}`
      - if `{{sources.files}}`
        - button type=“button” “View changes”
      - button type=“button” title=“Claude reads the code and makes a new version if something no longer holds” “Check the page”
- if `{{history}}`
  - section role=“dialog”
    - h2 “Versions”
    - each `{{versions}}` as `v`
      - button aria-current=“{{v.current}}” type=“button”
        - “{{v.name}}”
        - “{{v.why}}”
        - “{{v.when}}”
    - if `{{historyLimited}}`
      - “2 older ones are kept. Free shows 7 days.”
      - button type=“button” “See Pro”
- if `{{more}}`
  - div role=“menu” aria-label=“More”
    - button role=“menuitem” type=“button”
      - svg
      - “Find in the page”
      - “⌘F”
    - button role=“menuitem” type=“button”
      - svg
      - “Versions”
    - button role=“menuitem” type=“button”
      - svg
      - “What it is based on”
    - button role=“menuitem” type=“button”
      - svg
      - “Open its conversation”
    - div role=“separator”
    - button role=“menuitem” type=“button”
      - svg
      - “Copy link”
    - button role=“menuitem” type=“button”
      - svg
      - “Add to a Project…”
    - div role=“separator”
    - button role=“menuitem” type=“button”
      - svg
      - “Delete…”
- if `{{deleting}}`
  - section role=“alertdialog” aria-modal=“true”
    - h2 “Delete this Explainer?”
    - p “Payments and everyone with the public link lose it now. You can bring the page back for 30 days, but not the link.”
    - button type=“button” “Cancel”
    - button type=“button”
      - “Delete”
      - kbd “⌘⏎”

## Copy

### Template

- “Explainer ready”
- ““How a terminal reaches your phone” is ready”
- “Read it, ask about any part of it, and share it if you like.”
- “Open”
- “⌘⇧X”
- “Later”
- “Offline”
- “Change before”
- “1 of 2”
- “Next change”
- “Done”
- “Compare with v5”
- “Restore”
- “Back to v5”
- “Discussion, {{count}} open”
- “Discussion”
- “Share”
- “More”
- “Open as a pane”
- “Page content”
- “A new version is ready”
- “Show”
- “controls the terminal”
- “Match before”
- “Next match”
- “Close”
- “Opening the page”
- “What the agent was not sure about”
- “40 ms was measured on one Mac and one iPhone.”
- “View changes”
- “Claude reads the code and makes a new version if something no longer holds”
- “Check the page”
- “Versions”
- “2 older ones are kept. Free shows 7 days.”
- “See Pro”
- “Find in the page”
- “⌘F”
- “What it is based on”
- “Open its conversation”
- “Copy link”
- “Add to a Project…”
- “Delete…”
- “Delete this Explainer?”
- “Payments and everyone with the public link lose it now. You can bring the page back for 30 days, but not the link.”
- “Cancel”
- “Delete”
- “⌘⏎”

### Script (default data and state-switched copy)

- “Leen no longer shares this page”
- “Ask Leen if you still need it.”
- “Back to Payments”
- “This page is deleted”
- “You can bring it back until Jan 22. Its public link stays off.”
- “Bring it back”
- “Still opening”
- “The page has not arrived yet. You can wait, or try again.”
- “Try again”
- “This page is not on this computer”
- “Pages you have opened can be read offline. This one opens when you are back online.”
- “The page did not open”
- “Nothing is lost. Try again in a moment.”
- “Payments, public”
- “Only you”
- “Audit terminal shortcuts”
- “claude · sigo · main”
- “How does my terminal end up on my phone? Make it something I can send to Mei.”
- “Read core/src/attach.rs”
- “Read contexts/access/src/control.ts”
- “Read 10 more files”
- “sigo explainer publish terminal-on-phone.html”
- “Published”
- “How a terminal reaches your phone”
- “The short version: the agent never leaves your Mac. The phone is a second screen on the same terminal, and whoever types last sets its size.”
- “The page walks through one keystroke, then what happens when a link drops.”
- “git:(main) cargo test -p core attach”
- “running 38 tests”
- “test attach::observer_keeps_size ...”
- “test attach::first_key_takes_control ...”
- “. 38 passed; 0 failed”
- “git:(main)”
- “The code has changed since”
- “Deleted”
- “Nothing has changed since”
- “It is based on 12 files in sigo, as they were on Dec 15.”
- “Sigo cannot compare the code now”
- “No computer that is online has sigo. On Dec 14 nothing had changed.”
- “The agent did not say what it read”
- “So Sigo cannot tell when the code changes. You can have the page checked.”
- “xs narrow”
- “Explainer”
- “How a refund reaches the card”
- “v3, from Dec 20”
- “What changed from v4 to v5”
- “Payments, from a former member”
- “Leen, in Payments”
- “Back to Explainers”
- “minmax(0, 1fr) minmax(0, 1fr)”
- “minmax(0, 1.4fr) minmax(0, 1fr)”
- “minmax(0, 1fr)”
- “xs-card er”
- “Close”
- “Close pane”
- “Code changed since”
- “You asked what changes on your Mac”
- “Added what happens when the Mac sleeps”
- “You asked for a diagram of one keystroke”
- “Public, 3d”
- “Shorter introduction”
- “First version”
- “Dec 15”
