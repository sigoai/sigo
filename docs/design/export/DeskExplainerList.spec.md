<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · Explainer list (DeskExplainerList)

- Source: [DeskExplainerList.dc.html](../DeskExplainerList.dc.html)
- Source hash: `sha256:1f75d9f2b0397164`
- Page title: Desktop / Web - Explainers list
- Group: Desktop / Web
- Preview size: 1440 × 900
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "light" |
| `view` | enum | mine / older / card-menu / after-delete / recently-deleted / shared / search / empty / workspace | "mine" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| view=mine / older / card-menu / after-delete / recently-deleted / shared / search / empty / workspace | desktop | partial | 4 |
| view=mine / older / card-menu / after-delete / recently-deleted / shared / search / empty / workspace | web | partial | 4 |

State screenshots (run `pnpm design:render DeskExplainerList` into `docs/design/export/DeskExplainerList/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| view=mine | dark | `DeskExplainerList/view-mine.dark.png` |
| view=mine | light | `DeskExplainerList/view-mine.light.png` |
| view=older | dark | `DeskExplainerList/view-older.dark.png` |
| view=older | light | `DeskExplainerList/view-older.light.png` |
| view=card-menu | dark | `DeskExplainerList/view-card-menu.dark.png` |
| view=card-menu | light | `DeskExplainerList/view-card-menu.light.png` |
| view=after-delete | dark | `DeskExplainerList/view-after-delete.dark.png` |
| view=after-delete | light | `DeskExplainerList/view-after-delete.light.png` |
| view=recently-deleted | dark | `DeskExplainerList/view-recently-deleted.dark.png` |
| view=recently-deleted | light | `DeskExplainerList/view-recently-deleted.light.png` |
| view=shared | dark | `DeskExplainerList/view-shared.dark.png` |
| view=shared | light | `DeskExplainerList/view-shared.light.png` |
| view=search | dark | `DeskExplainerList/view-search.dark.png` |
| view=search | light | `DeskExplainerList/view-search.light.png` |
| view=empty | dark | `DeskExplainerList/view-empty.dark.png` |
| view=empty | light | `DeskExplainerList/view-empty.light.png` |
| view=workspace | dark | `DeskExplainerList/view-workspace.dark.png` |
| view=workspace | light | `DeskExplainerList/view-workspace.light.png` |

## Shared components

- **DeskShell** (theme={{theme}}, focus=none, explainer-entry={{entry}}, workspaces=shared, workspaces-active={{workspace}})
- **DeskWorkspaceBar** (theme={{theme}}, explainer-tab={{workspace}})
- **ExplainerPage** (theme={{theme}}, paper={{c.paper}}, sample={{c.sample}})
- **ExplainerPage** (theme={{theme}}, sample={{r.sample}})
- **ExplainerPage** (theme={{theme}}, sample=build)
- **ExplainerPage** (theme={{theme}}, sample=plan)
- **ExplainerPage** (theme={{theme}}, sample=sign-in)

## Token

`--accent`, `--accent-dim`, `--danger`, `--elevation-modal`, `--elevation-overlay`, `--fg`, `--fg-disabled`, `--fg-muted`, `--fg-on-danger`, `--fg-on-popover`, `--fg-on-primary`, `--fg-on-tile-1`, `--fg-subtle`, `--fill-faint`, `--fill-primary`, `--fill-regular`, `--fill-scrim`, `--fill-segment`, `--fill-segment-on`, `--fill-selected`, `--fill-strong`, `--fill-switch-off`, `--fill-switch-on`, `--fill-switch-thumb`, `--font-mono`, `--font-sans`, `--line`, `--line-overlay`, `--line-overlay-divider`, `--radius-capsule`, `--radius-card`, `--radius-inner`, `--radius-panel`, `--radius-row`, `--radius-tile`, `--status-active`, `--status-active-dim`, `--status-attention`, `--status-done`, `--surface-canvas`, `--surface-card`, `--surface-ground`, `--surface-pane`, `--surface-popover`, `--tile-1`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- component **DeskShell**
- if `{{workspace}}`
  - component **DeskWorkspaceBar**
- if `{{personal}}`
  - header
    - h1 “Explainers”
    - div role=“tablist” aria-label=“Explainers”
      - button role=“tab” aria-selected=“{{mineOn}}” type=“button” “Mine”
      - button role=“tab” aria-selected=“{{sharedOn}}” type=“button” “Shared with me”
    - if `{{tools}}`
      - button type=“button”
        - “All repositories”
        - svg
      - div role=“search”
        - svg
        - “{{searchText}}”
        - if `{{searching}}`
          - button aria-label=“Clear search” type=“button”
            - svg
      - button aria-label=“More, recently deleted” type=“button”
        - svg
- main aria-label=“{{label}}”
  - if `{{deletedView}}`
    - button aria-label=“Back to Explainers” type=“button”
      - svg
    - h2 “Recently deleted”
  - if `{{cards}}`
    - ul
      - each `{{cards}}` as `c`
        - li
          - a → DeskExplainerReader
            - if `{{c.sample}}`
              - component **ExplainerPage**
            - if `{{c.plain}}` “{{c.name}}”
            - if `{{c.unread}}`
              - span role=“img” aria-label=“Unread”
            - “{{c.name}}”
            - if `{{c.letter}}` “{{c.letter}}”
            - “{{c.where}}”
            - “{{c.when}}”
            - if `{{c.needs}}` “Needs you”
            - if `{{c.working}}`
              - svg
              - “In progress”
            - if `{{c.team}}`
              - svg
              - “{{c.team}}”
            - if `{{c.public}}`
              - svg
              - “{{c.public}}”
          - if `{{c.menu}}`
            - button aria-label=“Actions for {{c.name}}” aria-expanded=“true” type=“button”
              - svg
            - div role=“menu” aria-label=“{{c.name}}”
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
                - “Add to Project…”
              - div role=“separator”
              - button role=“menuitem” type=“button”
                - svg
                - “Delete…”
  - if `{{older}}`
    - button aria-expanded=“{{olderOpen}}” type=“button”
      - svg
      - “Older”
      - “14”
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
            - “{{r.when}}”
            - if `{{r.restore}}`
              - button type=“button” “Restore”
  - if `{{deletedView}}`
    - p “Deleted pages can be restored for 30 days. Public links stay off after restoring.”
  - if `{{empty}}`
    - component **ExplainerPage**
    - component **ExplainerPage**
    - component **ExplainerPage**
    - h2 “Ask an agent to explain something”
    - p “The page it makes is kept here, so you can read it again, ask about it, and send it to someone.”
    - button type=“button”
      - “Explain how sign-in works in this repo”
      - svg
- if `{{undo}}`
  - div role=“status”
    - “Deleted “Why the build takes 9 minutes””
    - button type=“button” “Undo”

## Copy

### Template

- “Explainers”
- “Mine”
- “Shared with me”
- “All repositories”
- “Clear search”
- “More, recently deleted”
- “Back to Explainers”
- “Recently deleted”
- “Unread”
- “Needs you”
- “In progress”
- “Actions for {{c.name}}”
- “Share…”
- “Copy link”
- “Open its conversation”
- “Add to Project…”
- “Delete…”
- “Older”
- “14”
- “Restore”
- “Deleted pages can be restored for 30 days. Public links stay off after restoring.”
- “Ask an agent to explain something”
- “The page it makes is kept here, so you can read it again, ask about it, and send it to someone.”
- “Explain how sign-in works in this repo”
- “Deleted “Why the build takes 9 minutes””
- “Undo”

### Script (default data and state-switched copy)

- “How a terminal reaches your phone”
- “Why the build takes 9 minutes”
- “Moving the Host daemon to Rust”
- “Yesterday”
- “Payments”
- “What happens when you sign in”
- “Dec 12”
- “Which agent answers your question”
- “Dec 11”
- “Where each setting is stored”
- “Dec 9”
- “Why a card is never charged twice”
- “Dec 8”
- “Mei”
- “M”
- “How a refund reaches the card”
- “Ken”
- “K”
- “Checkout before and after”
- “Dec 10”
- “You”
- “L”
- “Oct 28”
- “Oct 21”
- “Oct 3”
- “How tasks are assigned to Bots”
- “Sep 19”
- “el-row on”
- “Only one device”
- “the terminal at a time, and that device decides how many columns it has.”
- “A trusted device can”
- “your terminals. A signed-in one cannot yet.”
- “Who”
- “a feature flag”
- “Oct 2”
- “Three places can turn a flag on. The last one wins.”
- “Deleted today”
- “Draft: agent routing”
- “Nov 26”
- “Payments Explainers”
- “Explainers”
- “Search titles and text”
