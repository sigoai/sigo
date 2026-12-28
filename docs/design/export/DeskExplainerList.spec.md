<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · Explainer list (DeskExplainerList)

- Source: [DeskExplainerList.dc.html](../DeskExplainerList.dc.html)
- Source hash: `sha256:8d1bf112ba45a039`
- Page title: Desktop · Explainers
- Group: Desktop / Web
- Preview size: 1440 × 900
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "light" |
| `platform` | enum | desktop / web | "desktop" |
| `view` | enum | mine / needs-you / older / card-menu / after-delete / recently-deleted / shared / search / no-match / empty / workspace | "mine" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| platform=desktop, view=mine / older / card-menu / after-delete / recently-deleted / search / empty / workspace | desktop | partial | 4 |
| platform=web, view=mine / older / card-menu / after-delete / recently-deleted / shared / search / empty / workspace | web | partial | 4 |
| platform=desktop, view=needs-you / no-match | desktop | not-started | 0 |
| platform=web, view=needs-you / no-match | web | not-started | 0 |

State screenshots (run `pnpm design:render DeskExplainerList` into `docs/design/export/DeskExplainerList/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| platform=desktop, view=mine | dark | `DeskExplainerList/platform-desktop__view-mine.dark.png` |
| platform=desktop, view=mine | light | `DeskExplainerList/platform-desktop__view-mine.light.png` |
| platform=desktop, view=older | dark | `DeskExplainerList/platform-desktop__view-older.dark.png` |
| platform=desktop, view=older | light | `DeskExplainerList/platform-desktop__view-older.light.png` |
| platform=desktop, view=card-menu | dark | `DeskExplainerList/platform-desktop__view-card-menu.dark.png` |
| platform=desktop, view=card-menu | light | `DeskExplainerList/platform-desktop__view-card-menu.light.png` |
| platform=desktop, view=after-delete | dark | `DeskExplainerList/platform-desktop__view-after-delete.dark.png` |
| platform=desktop, view=after-delete | light | `DeskExplainerList/platform-desktop__view-after-delete.light.png` |
| platform=desktop, view=recently-deleted | dark | `DeskExplainerList/platform-desktop__view-recently-deleted.dark.png` |
| platform=desktop, view=recently-deleted | light | `DeskExplainerList/platform-desktop__view-recently-deleted.light.png` |
| platform=desktop, view=search | dark | `DeskExplainerList/platform-desktop__view-search.dark.png` |
| platform=desktop, view=search | light | `DeskExplainerList/platform-desktop__view-search.light.png` |
| platform=desktop, view=empty | dark | `DeskExplainerList/platform-desktop__view-empty.dark.png` |
| platform=desktop, view=empty | light | `DeskExplainerList/platform-desktop__view-empty.light.png` |
| platform=desktop, view=workspace | dark | `DeskExplainerList/platform-desktop__view-workspace.dark.png` |
| platform=desktop, view=workspace | light | `DeskExplainerList/platform-desktop__view-workspace.light.png` |
| platform=web, view=mine | dark | `DeskExplainerList/platform-web__view-mine.dark.png` |
| platform=web, view=mine | light | `DeskExplainerList/platform-web__view-mine.light.png` |
| platform=web, view=older | dark | `DeskExplainerList/platform-web__view-older.dark.png` |
| platform=web, view=older | light | `DeskExplainerList/platform-web__view-older.light.png` |
| platform=web, view=card-menu | dark | `DeskExplainerList/platform-web__view-card-menu.dark.png` |
| platform=web, view=card-menu | light | `DeskExplainerList/platform-web__view-card-menu.light.png` |
| platform=web, view=after-delete | dark | `DeskExplainerList/platform-web__view-after-delete.dark.png` |
| platform=web, view=after-delete | light | `DeskExplainerList/platform-web__view-after-delete.light.png` |
| platform=web, view=recently-deleted | dark | `DeskExplainerList/platform-web__view-recently-deleted.dark.png` |
| platform=web, view=recently-deleted | light | `DeskExplainerList/platform-web__view-recently-deleted.light.png` |
| platform=web, view=shared | dark | `DeskExplainerList/platform-web__view-shared.dark.png` |
| platform=web, view=shared | light | `DeskExplainerList/platform-web__view-shared.light.png` |
| platform=web, view=search | dark | `DeskExplainerList/platform-web__view-search.dark.png` |
| platform=web, view=search | light | `DeskExplainerList/platform-web__view-search.light.png` |
| platform=web, view=empty | dark | `DeskExplainerList/platform-web__view-empty.dark.png` |
| platform=web, view=empty | light | `DeskExplainerList/platform-web__view-empty.light.png` |
| platform=web, view=workspace | dark | `DeskExplainerList/platform-web__view-workspace.dark.png` |
| platform=web, view=workspace | light | `DeskExplainerList/platform-web__view-workspace.light.png` |
| platform=desktop, view=needs-you | dark | `DeskExplainerList/platform-desktop__view-needs-you.dark.png` |
| platform=desktop, view=needs-you | light | `DeskExplainerList/platform-desktop__view-needs-you.light.png` |
| platform=desktop, view=no-match | dark | `DeskExplainerList/platform-desktop__view-no-match.dark.png` |
| platform=desktop, view=no-match | light | `DeskExplainerList/platform-desktop__view-no-match.light.png` |
| platform=web, view=needs-you | dark | `DeskExplainerList/platform-web__view-needs-you.dark.png` |
| platform=web, view=needs-you | light | `DeskExplainerList/platform-web__view-needs-you.light.png` |
| platform=web, view=no-match | dark | `DeskExplainerList/platform-web__view-no-match.dark.png` |
| platform=web, view=no-match | light | `DeskExplainerList/platform-web__view-no-match.light.png` |

## Shared components

- **DeskShell** (theme={{theme}}, platform={{platform}}, focus=none, inbox={{inbox}}, explainer-entry={{entry}}, workspaces=shared, workspaces-active={{workspace}}, workspace-page=explainers)
- **ExplainerPage** (theme={{theme}}, paper={{c.paper}}, sample={{c.sample}})
- **MarkIcon** (theme={{theme}}, platform=desk, who=person, letter={{c.letter}}, size=16)
- **StateMark** (theme={{theme}}, state=working)
- **ExplainerPage** (theme={{theme}}, sample={{r.sample}})
- **ExplainerPage** (theme={{theme}}, sample=build)
- **ExplainerPage** (theme={{theme}}, sample=plan)
- **ExplainerPage** (theme={{theme}}, sample=sign-in)
- **DeskWorkspaceBar** (theme={{theme}}, platform={{platform}}, explainer-tab={{workspace}})

## Token

`--accent`, `--danger`, `--elevation-composer`, `--elevation-composer-focus`, `--elevation-modal`, `--elevation-overlay`, `--elevation-rest`, `--fg`, `--fg-disabled`, `--fg-muted`, `--fg-on-danger`, `--fg-on-popover`, `--fg-on-primary`, `--fg-subtle`, `--fill-faint`, `--fill-primary`, `--fill-regular`, `--fill-scrim`, `--fill-selected`, `--fill-strong`, `--fill-switch-off`, `--fill-switch-on`, `--fill-switch-thumb`, `--font-sans`, `--line`, `--line-focus`, `--line-overlay`, `--line-overlay-divider`, `--radius-capsule`, `--radius-card`, `--radius-inner`, `--radius-panel`, `--radius-row`, `--status-attention`, `--surface-canvas`, `--surface-float`, `--surface-ground`, `--surface-pane`, `--surface-popover`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- component **DeskShell**
- main aria-label=“{{label}}”
  - header
    - if `{{personal}}`
      - if `{{listing}}`
        - h1 “{{title}}”
        - if `{{onWeb}}`
          - div role=“tablist” aria-label=“Explainers”
            - button role=“tab” aria-selected=“{{mineOn}}” type=“button” “Mine”
            - button role=“tab” aria-selected=“{{sharedOn}}” type=“button” “Shared with me”
      - if `{{deletedView}}`
        - button aria-label=“Back to Explainers” type=“button” title=“Back to Explainers”
          - svg
        - h1 “Recently deleted”
        - “Kept for 30 days”
      - if `{{searching}}`
        - div role=“search”
          - svg
          - span role=“searchbox” aria-label=“Find an Explainer” “{{query}}”
          - button aria-label=“Clear” type=“button” title=“Clear”
            - svg
      - if `{{tools}}`
        - button aria-label=“Find” type=“button” title=“Find”
          - svg
        - button aria-label=“More: one repository only, recently deleted” type=“button” title=“More: one repository only, recently deleted”
          - svg
  - if `{{cards}}`
    - ul
      - each `{{cards}}` as `c`
        - li
          - a → DeskExplainerReader
            - if `{{c.sample}}`
              - component **ExplainerPage**
            - if `{{c.plain}}` “{{c.name}}”
            - “{{c.name}}”
            - if `{{c.letter}}`
              - component **MarkIcon**
            - “{{c.where}}”
            - if `{{c.needs}}` “Needs you”
            - if `{{c.working}}`
              - component **StateMark**
              - “Working”
            - if `{{c.seen}}` “{{c.seen}}”
          - if `{{c.menu}}`
            - button aria-label=“More for this page” aria-expanded=“true” type=“button”
              - svg
            - div role=“menu” aria-label=“More”
              - button role=“menuitem” type=“button”
                - svg
                - “Share…”
              - button role=“menuitem” type=“button”
                - svg
                - “Copy link”
              - button role=“menuitem” type=“button”
                - svg
                - “Open its conversation”
              - button role=“menuitem” type=“button”
                - svg
                - “Add to a Project…”
              - div role=“separator”
              - button role=“menuitem” type=“button”
                - svg
                - “Delete”
  - if `{{older}}`
    - button aria-expanded=“{{olderOpen}}” type=“button”
      - “Older”
      - “{{olderCount}}”
      - svg
  - if `{{rows}}`
    - ul
      - each `{{rows}}` as `r`
        - li
          - a → DeskExplainerReader
            - component **ExplainerPage**
            - each `{{r.title}}` as `p`
              - if `{{p.hit}}`
                - mark “{{p.text}}”
              - if `{{p.rest}}` “{{p.text}}”
            - if `{{r.snippet}}`
              - each `{{r.snippet}}` as `p`
                - if `{{p.hit}}`
                  - mark “{{p.text}}”
                - if `{{p.rest}}` “{{p.text}}”
            - “{{r.where}}”
            - if `{{r.restore}}`
              - button type=“button” “Bring back”
  - if `{{empty}}`
    - component **ExplainerPage**
    - component **ExplainerPage**
    - component **ExplainerPage**
    - h2 “Have something explained”
    - p “An agent reads the code and makes a page you can ask about and share.”
    - button type=“button” “Ask an agent”
  - if `{{none}}`
    - h2 “No page mentions “{{query}}””
    - p “An agent can read the code and make one.”
    - button type=“button” “Ask an agent”
- if `{{workspace}}`
  - component **DeskWorkspaceBar**
- if `{{undo}}`
  - div role=“status”
    - ““Why the build takes 9 minutes” is deleted”
    - button type=“button”
      - “Undo”
      - kbd “⌘Z”
    - button aria-label=“Close message” type=“button”
      - svg

## Copy

### Template

- “Explainers”
- “Mine”
- “Shared with me”
- “Back to Explainers”
- “Recently deleted”
- “Kept for 30 days”
- “Find an Explainer”
- “Clear”
- “Find”
- “More: one repository only, recently deleted”
- “Needs you”
- “Working”
- “More for this page”
- “More”
- “Share…”
- “Copy link”
- “Open its conversation”
- “Add to a Project…”
- “Delete”
- “Older”
- “Bring back”
- “Have something explained”
- “An agent reads the code and makes a page you can ask about and share.”
- “Ask an agent”
- “No page mentions “{{query}}””
- “An agent can read the code and make one.”
- ““Why the build takes 9 minutes” is deleted”
- “Undo”
- “⌘Z”
- “Close message”

### Script (default data and state-switched copy)

- “How a terminal reaches your phone”
- “sigo, 29m”
- “Why the build takes 9 minutes”
- “edgex-web, 1h”
- “Moving the Host daemon to Rust”
- “sigo, 1d”
- “Payments”
- “What happens when you sign in”
- “sigo, Dec 12”
- “Public”
- “Which agent answers your question”
- “sigo, Dec 11”
- “Where each setting is stored”
- “acme-app, Dec 9”
- “Why a card is never charged twice”
- “service-api, Dec 8”
- “Mei, 2h”
- “M”
- “How a refund reaches the card”
- “Ken, 1d”
- “K”
- “Checkout before and after”
- “Ana, Dec 10”
- “A”
- “Design Crit”
- “You, 1d”
- “Z”
- “How retries are counted”
- “service-api, Oct 28”
- “Where people leave the checkout”
- “edgex-web, Oct 21”
- “What a partial refund does”
- “service-api, Oct 3”
- “How Tasks are given to Bots”
- “sigo, Sep 19”
- “el-row on”
- “Only one device”
- “s the terminal at a time, and that device decides how many columns it has.”
- “A trusted device can”
- “your terminals. A signed-in one cannot yet.”
- “Who”
- “s a feature flag”
- “acme-app, Oct 2”
- “Three places can turn a flag on. The last one wins.”
- “Draft: who gets a question”
- “Explainers”
- “My Explainers”
- “Payments Explainers”
- “Audit terminal shortcuts”
- “Kerberos”
