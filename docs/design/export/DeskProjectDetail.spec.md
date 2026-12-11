<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · Project (DeskProjectDetail)

- Source: [DeskProjectDetail.dc.html](../DeskProjectDetail.dc.html)
- Source hash: `sha256:0a1fbe28af2b831f`
- Page title: Desktop · Workspace · Project
- Group: Desktop / Web
- Preview size: 1440 × 900
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "light" |
| `platform` | enum | desktop / web | "desktop" |
| `tab` | enum | overview / tasks / documents | "overview" |
| `done` | boolean | true / false | false |
| `width` | enum | wide / narrow | "wide" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| tab=overview / tasks / documents, done=true / false, width=wide / narrow, platform=desktop | desktop | not-started | 0 |
| tab=overview / tasks / documents, done=true / false, width=wide / narrow, platform=web | web | not-started | 0 |

State screenshots (run `pnpm design:render DeskProjectDetail` into `docs/design/export/DeskProjectDetail/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| platform=desktop, tab=overview, done=true, width=wide | dark | `DeskProjectDetail/platform-desktop__tab-overview__done-true__width-wide.dark.png` |
| platform=desktop, tab=overview, done=true, width=wide | light | `DeskProjectDetail/platform-desktop__tab-overview__done-true__width-wide.light.png` |
| platform=desktop, tab=overview, done=true, width=narrow | dark | `DeskProjectDetail/platform-desktop__tab-overview__done-true__width-narrow.dark.png` |
| platform=desktop, tab=overview, done=true, width=narrow | light | `DeskProjectDetail/platform-desktop__tab-overview__done-true__width-narrow.light.png` |
| platform=desktop, tab=overview, done=false, width=wide | dark | `DeskProjectDetail/platform-desktop__tab-overview__done-false__width-wide.dark.png` |
| platform=desktop, tab=overview, done=false, width=wide | light | `DeskProjectDetail/platform-desktop__tab-overview__done-false__width-wide.light.png` |
| platform=desktop, tab=overview, done=false, width=narrow | dark | `DeskProjectDetail/platform-desktop__tab-overview__done-false__width-narrow.dark.png` |
| platform=desktop, tab=overview, done=false, width=narrow | light | `DeskProjectDetail/platform-desktop__tab-overview__done-false__width-narrow.light.png` |
| platform=desktop, tab=tasks, done=true, width=wide | dark | `DeskProjectDetail/platform-desktop__tab-tasks__done-true__width-wide.dark.png` |
| platform=desktop, tab=tasks, done=true, width=wide | light | `DeskProjectDetail/platform-desktop__tab-tasks__done-true__width-wide.light.png` |
| platform=desktop, tab=tasks, done=true, width=narrow | dark | `DeskProjectDetail/platform-desktop__tab-tasks__done-true__width-narrow.dark.png` |
| platform=desktop, tab=tasks, done=true, width=narrow | light | `DeskProjectDetail/platform-desktop__tab-tasks__done-true__width-narrow.light.png` |
| platform=desktop, tab=tasks, done=false, width=wide | dark | `DeskProjectDetail/platform-desktop__tab-tasks__done-false__width-wide.dark.png` |
| platform=desktop, tab=tasks, done=false, width=wide | light | `DeskProjectDetail/platform-desktop__tab-tasks__done-false__width-wide.light.png` |
| platform=desktop, tab=tasks, done=false, width=narrow | dark | `DeskProjectDetail/platform-desktop__tab-tasks__done-false__width-narrow.dark.png` |
| platform=desktop, tab=tasks, done=false, width=narrow | light | `DeskProjectDetail/platform-desktop__tab-tasks__done-false__width-narrow.light.png` |
| platform=desktop, tab=documents, done=true, width=wide | dark | `DeskProjectDetail/platform-desktop__tab-documents__done-true__width-wide.dark.png` |
| platform=desktop, tab=documents, done=true, width=wide | light | `DeskProjectDetail/platform-desktop__tab-documents__done-true__width-wide.light.png` |
| platform=desktop, tab=documents, done=true, width=narrow | dark | `DeskProjectDetail/platform-desktop__tab-documents__done-true__width-narrow.dark.png` |
| platform=desktop, tab=documents, done=true, width=narrow | light | `DeskProjectDetail/platform-desktop__tab-documents__done-true__width-narrow.light.png` |
| platform=desktop, tab=documents, done=false, width=wide | dark | `DeskProjectDetail/platform-desktop__tab-documents__done-false__width-wide.dark.png` |
| platform=desktop, tab=documents, done=false, width=wide | light | `DeskProjectDetail/platform-desktop__tab-documents__done-false__width-wide.light.png` |
| platform=desktop, tab=documents, done=false, width=narrow | dark | `DeskProjectDetail/platform-desktop__tab-documents__done-false__width-narrow.dark.png` |
| platform=desktop, tab=documents, done=false, width=narrow | light | `DeskProjectDetail/platform-desktop__tab-documents__done-false__width-narrow.light.png` |
| platform=web, tab=overview, done=true, width=wide | dark | `DeskProjectDetail/platform-web__tab-overview__done-true__width-wide.dark.png` |
| platform=web, tab=overview, done=true, width=wide | light | `DeskProjectDetail/platform-web__tab-overview__done-true__width-wide.light.png` |
| platform=web, tab=overview, done=true, width=narrow | dark | `DeskProjectDetail/platform-web__tab-overview__done-true__width-narrow.dark.png` |
| platform=web, tab=overview, done=true, width=narrow | light | `DeskProjectDetail/platform-web__tab-overview__done-true__width-narrow.light.png` |
| platform=web, tab=overview, done=false, width=wide | dark | `DeskProjectDetail/platform-web__tab-overview__done-false__width-wide.dark.png` |
| platform=web, tab=overview, done=false, width=wide | light | `DeskProjectDetail/platform-web__tab-overview__done-false__width-wide.light.png` |
| platform=web, tab=overview, done=false, width=narrow | dark | `DeskProjectDetail/platform-web__tab-overview__done-false__width-narrow.dark.png` |
| platform=web, tab=overview, done=false, width=narrow | light | `DeskProjectDetail/platform-web__tab-overview__done-false__width-narrow.light.png` |
| platform=web, tab=tasks, done=true, width=wide | dark | `DeskProjectDetail/platform-web__tab-tasks__done-true__width-wide.dark.png` |
| platform=web, tab=tasks, done=true, width=wide | light | `DeskProjectDetail/platform-web__tab-tasks__done-true__width-wide.light.png` |
| platform=web, tab=tasks, done=true, width=narrow | dark | `DeskProjectDetail/platform-web__tab-tasks__done-true__width-narrow.dark.png` |
| platform=web, tab=tasks, done=true, width=narrow | light | `DeskProjectDetail/platform-web__tab-tasks__done-true__width-narrow.light.png` |
| platform=web, tab=tasks, done=false, width=wide | dark | `DeskProjectDetail/platform-web__tab-tasks__done-false__width-wide.dark.png` |
| platform=web, tab=tasks, done=false, width=wide | light | `DeskProjectDetail/platform-web__tab-tasks__done-false__width-wide.light.png` |
| platform=web, tab=tasks, done=false, width=narrow | dark | `DeskProjectDetail/platform-web__tab-tasks__done-false__width-narrow.dark.png` |
| platform=web, tab=tasks, done=false, width=narrow | light | `DeskProjectDetail/platform-web__tab-tasks__done-false__width-narrow.light.png` |
| platform=web, tab=documents, done=true, width=wide | dark | `DeskProjectDetail/platform-web__tab-documents__done-true__width-wide.dark.png` |
| platform=web, tab=documents, done=true, width=wide | light | `DeskProjectDetail/platform-web__tab-documents__done-true__width-wide.light.png` |
| platform=web, tab=documents, done=true, width=narrow | dark | `DeskProjectDetail/platform-web__tab-documents__done-true__width-narrow.dark.png` |
| platform=web, tab=documents, done=true, width=narrow | light | `DeskProjectDetail/platform-web__tab-documents__done-true__width-narrow.light.png` |
| platform=web, tab=documents, done=false, width=wide | dark | `DeskProjectDetail/platform-web__tab-documents__done-false__width-wide.dark.png` |
| platform=web, tab=documents, done=false, width=wide | light | `DeskProjectDetail/platform-web__tab-documents__done-false__width-wide.light.png` |
| platform=web, tab=documents, done=false, width=narrow | dark | `DeskProjectDetail/platform-web__tab-documents__done-false__width-narrow.dark.png` |
| platform=web, tab=documents, done=false, width=narrow | light | `DeskProjectDetail/platform-web__tab-documents__done-false__width-narrow.light.png` |

## Shared components

- **DeskShell** (theme={{theme}}, platform={{platform}}, bots=populated, workspaces=shared, workspaces-active=true)
- **DeskWorkspaceBar** (theme={{theme}}, platform={{platform}}, tab=projects, menu=closed, workspace=payments, primary=false)

## Token

`--accent`, `--elevation-modal`, `--elevation-rest`, `--fg`, `--fg-muted`, `--fg-on-accent`, `--fg-on-tile-1`, `--fg-subtle`, `--fill-faint`, `--fill-regular`, `--fill-segment-on`, `--fill-strong`, `--font-mono`, `--font-sans`, `--line-hair`, `--radius-capsule`, `--radius-inner`, `--radius-panel`, `--radius-row`, `--radius-tile`, `--status-active`, `--status-done`, `--status-done-dim`, `--surface-card`, `--surface-ground`, `--tile-1`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- component **DeskShell**
- component **DeskWorkspaceBar**
- main aria-label=“Project Payments v2”
  - header
    - a “Projects”
    - svg
    - “Payments v2”
    - button aria-label=“Project actions” type=“button”
      - svg
    - button type=“button”
      - svg
      - “{{primaryLabel}}”
    - button aria-label=“Change icon” type=“button”
      - svg
    - h1 “Payments v2”
    - p “Move card checkout to the new ledger and 3DS2”
    - div role=“group” aria-label=“Project properties”
      - each `{{props}}` as `p`
        - button aria-label=“{{p.aria}}” type=“button”
          - if `{{p.isStatus}}`
            - svg
          - if `{{p.isLead}}` “Z”
          - if `{{p.isDate}}`
            - svg
          - if `{{p.isProgress}}`
            - svg
          - if `{{p.isRepo}}`
            - svg
          - “{{p.value}}”
          - if `{{p.hasMore}}` “{{p.more}}”
    - if `{{done}}`
      - div role=“status”
        - svg
        - “All tasks are done.”
        - button type=“button” “Complete project”
    - div role=“tablist” aria-label=“Payments v2 tabs”
      - each `{{tabs}}` as `t`
        - button role=“tab” aria-selected=“{{t.selected}}” type=“button”
          - “{{t.name}}”
          - “{{t.count}}”
  - if `{{isOverview}}`
    - article aria-label=“Project brief”
      - “Brief”
      - h2 “Goal”
      - p “Every card payment settles through the new ledger, and EU cards pass 3DS2 without a second redirect. The old checkout is switched off by Dec 19.”
      - h2 “Context”
      - ul
        - li
          - “Ledger writes go through”
          - code “LedgerClient.post”
          - “; never write balances directly.”
        - li “3DS2 challenges must open in the checkout sheet, not a new tab.”
        - li
          - “Keep Apple Pay on the old path until”
          - a “PAY-52”
          - “lands.”
      - h2 “Out of scope”
      - p “Refunds and disputes stay on the old ledger for now.”
      - svg
      - “Bots working this Project's Tasks read this brief.”
    - aside aria-label=“Activity”
      - “Activity”
      - each `{{activity}}` as `a`
        - “{{a.text}}”
        - “{{a.when}}”
  - if `{{isTasks}}`
    - div role=“radiogroup” aria-label=“Layout”
      - button role=“radio” aria-checked=“true” type=“button” “List”
      - button role=“radio” aria-checked=“false” type=“button” “Kanban”
    - button type=“button”
      - svg
      - “Filter”
    - div role=“list” aria-label=“Tasks in Payments v2”
      - each `{{taskGroups}}` as `g`
        - svg
        - “{{g.name}}”
        - “{{g.count}}”
        - each `{{g.rows}}` as `r`
          - a role=“listitem” aria-label=“{{r.aria}}”
            - svg
            - “{{r.id}}”
            - “{{r.title}}”
            - if `{{r.hasBot}}` “{{r.bot}}”
            - “{{r.owner}}”
            - “{{r.when}}”
  - if `{{isDocuments}}`
    - “Documents and Designs in this Project. Bots open them only when a Task links them.”
    - button type=“button” “Add existing…”
    - button type=“button”
      - svg
      - “New Document”
    - div role=“list” aria-label=“Documents in Payments v2”
      - each `{{docs}}` as `d`
        - a role=“listitem” aria-label=“{{d.aria}}”
          - if `{{d.isDoc}}`
            - svg
          - if `{{d.isDesign}}`
            - svg
          - “{{d.title}}”
          - “{{d.meta}}”

## Copy

### Template

- “Project Payments v2”
- “Projects”
- “Payments v2”
- “Project actions”
- “Change icon”
- “Move card checkout to the new ledger and 3DS2”
- “Project properties”
- “Z”
- “All tasks are done.”
- “Complete project”
- “Payments v2 tabs”
- “Project brief”
- “Brief”
- “Goal”
- “Every card payment settles through the new ledger, and EU cards pass 3DS2 without a second redirect. The old checkout is switched off by Dec 19.”
- “Context”
- “Ledger writes go through”
- “LedgerClient.post”
- “; never write balances directly.”
- “3DS2 challenges must open in the checkout sheet, not a new tab.”
- “Keep Apple Pay on the old path until”
- “PAY-52”
- “lands.”
- “Out of scope”
- “Refunds and disputes stay on the old ledger for now.”
- “Bots working this Project's Tasks read this brief.”
- “Activity”
- “Layout”
- “List”
- “Kanban”
- “Filter”
- “Tasks in Payments v2”
- “Documents and Designs in this Project. Bots open them only when a Task links them.”
- “Add existing…”
- “New Document”
- “Documents in Payments v2”

### Script (default data and state-switched copy)

- “M”
- “0Z”
- “M8 8L8”
- “A”
- “Z”
- “In progress”
- “Status: In progress”
- “Lead: zio-314”
- “Dec 19”
- “Target date: Dec 19”
- “Tasks done”
- “Repositories: github.com/acme/pay (default), github.com/acme/ledger”
- “M5.2 8.3l1.9 1.9 3.7-4.1”
- “Accepted”
- “PAY-41”
- “Route card payments through LedgerClient”
- “L”
- “PAY-44”
- “Open 3DS2 challenges in the checkout sheet”
- “PAY-47”
- “Switch off the old checkout”
- “In review”
- “Ada”
- “Iris”
- “PAY-46”
- “Retry ledger posts on timeout”
- “Planned”
- “PAY-48”
- “Dashboard for 3DS2 drop-off”
- “PAY-49”
- “Document the ledger posting rules”
- “, delegated to”
- “PAY-47 was accepted by zio-314”
- “2h ago”
- “Ada sent a delivery for PAY-41”
- “8m ago”
- “PAY-38 was accepted by zio-314”
- “1h ago”
- “Mei added github.com/acme/ledger”
- “Yesterday”
- “Started by PAY-36 moving to In progress”
- “Dec 2”
- “zio-314 created the Project”
- “Nov 28”
- “3DS2 challenge flow”
- “Mei · 2h ago”
- “Checkout sheet · 3DS2”
- “Iris · Yesterday”
- “Ledger posting rules”
- “Leen · Dec 4”
- “Rollout plan”
- “zio-314 · Nov 30”
- “Document”
- “Design”
- “, edited by”
- “Overview”
- “Tasks”
- “Documents”
- “New Task”
