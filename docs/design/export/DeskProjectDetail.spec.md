<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · Project (DeskProjectDetail)

- Source: [DeskProjectDetail.dc.html](../DeskProjectDetail.dc.html)
- Source hash: `sha256:b91e5fc62524d282`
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
| `state` | enum | overview / tasks / documents / all-done / all-done-member / deleted / guest | "overview" |
| `width` | enum | wide / narrow | "wide" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| state=overview, width=wide / narrow, platform=desktop | desktop | partial | 0 |
| state=guest, width=wide / narrow, platform=desktop | desktop | partial | 0 |
| state=tasks, width=wide / narrow, platform=desktop | desktop | partial | 0 |
| state=documents, width=wide / narrow, platform=desktop | desktop | partial | 0 |
| state=all-done / all-done-member, width=wide / narrow, platform=desktop | desktop | partial | 0 |
| state=deleted, width=wide / narrow, platform=desktop | desktop | partial | 0 |
| state=overview, width=wide / narrow, platform=web | web | partial | 0 |
| state=guest, width=wide / narrow, platform=web | web | partial | 0 |
| state=tasks, width=wide / narrow, platform=web | web | partial | 0 |
| state=documents, width=wide / narrow, platform=web | web | partial | 0 |
| state=all-done / all-done-member, width=wide / narrow, platform=web | web | partial | 0 |
| state=deleted, width=wide / narrow, platform=web | web | partial | 0 |

State screenshots (run `pnpm design:render DeskProjectDetail` into `docs/design/export/DeskProjectDetail/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| platform=desktop, state=overview, width=wide | dark | `DeskProjectDetail/platform-desktop__state-overview__width-wide.dark.png` |
| platform=desktop, state=overview, width=wide | light | `DeskProjectDetail/platform-desktop__state-overview__width-wide.light.png` |
| platform=desktop, state=overview, width=narrow | dark | `DeskProjectDetail/platform-desktop__state-overview__width-narrow.dark.png` |
| platform=desktop, state=overview, width=narrow | light | `DeskProjectDetail/platform-desktop__state-overview__width-narrow.light.png` |
| platform=desktop, state=guest, width=wide | dark | `DeskProjectDetail/platform-desktop__state-guest__width-wide.dark.png` |
| platform=desktop, state=guest, width=wide | light | `DeskProjectDetail/platform-desktop__state-guest__width-wide.light.png` |
| platform=desktop, state=guest, width=narrow | dark | `DeskProjectDetail/platform-desktop__state-guest__width-narrow.dark.png` |
| platform=desktop, state=guest, width=narrow | light | `DeskProjectDetail/platform-desktop__state-guest__width-narrow.light.png` |
| platform=desktop, state=tasks, width=wide | dark | `DeskProjectDetail/platform-desktop__state-tasks__width-wide.dark.png` |
| platform=desktop, state=tasks, width=wide | light | `DeskProjectDetail/platform-desktop__state-tasks__width-wide.light.png` |
| platform=desktop, state=tasks, width=narrow | dark | `DeskProjectDetail/platform-desktop__state-tasks__width-narrow.dark.png` |
| platform=desktop, state=tasks, width=narrow | light | `DeskProjectDetail/platform-desktop__state-tasks__width-narrow.light.png` |
| platform=desktop, state=documents, width=wide | dark | `DeskProjectDetail/platform-desktop__state-documents__width-wide.dark.png` |
| platform=desktop, state=documents, width=wide | light | `DeskProjectDetail/platform-desktop__state-documents__width-wide.light.png` |
| platform=desktop, state=documents, width=narrow | dark | `DeskProjectDetail/platform-desktop__state-documents__width-narrow.dark.png` |
| platform=desktop, state=documents, width=narrow | light | `DeskProjectDetail/platform-desktop__state-documents__width-narrow.light.png` |
| platform=desktop, state=all-done, width=wide | dark | `DeskProjectDetail/platform-desktop__state-all-done__width-wide.dark.png` |
| platform=desktop, state=all-done, width=wide | light | `DeskProjectDetail/platform-desktop__state-all-done__width-wide.light.png` |
| platform=desktop, state=all-done, width=narrow | dark | `DeskProjectDetail/platform-desktop__state-all-done__width-narrow.dark.png` |
| platform=desktop, state=all-done, width=narrow | light | `DeskProjectDetail/platform-desktop__state-all-done__width-narrow.light.png` |
| platform=desktop, state=all-done-member, width=wide | dark | `DeskProjectDetail/platform-desktop__state-all-done-member__width-wide.dark.png` |
| platform=desktop, state=all-done-member, width=wide | light | `DeskProjectDetail/platform-desktop__state-all-done-member__width-wide.light.png` |
| platform=desktop, state=all-done-member, width=narrow | dark | `DeskProjectDetail/platform-desktop__state-all-done-member__width-narrow.dark.png` |
| platform=desktop, state=all-done-member, width=narrow | light | `DeskProjectDetail/platform-desktop__state-all-done-member__width-narrow.light.png` |
| platform=desktop, state=deleted, width=wide | dark | `DeskProjectDetail/platform-desktop__state-deleted__width-wide.dark.png` |
| platform=desktop, state=deleted, width=wide | light | `DeskProjectDetail/platform-desktop__state-deleted__width-wide.light.png` |
| platform=desktop, state=deleted, width=narrow | dark | `DeskProjectDetail/platform-desktop__state-deleted__width-narrow.dark.png` |
| platform=desktop, state=deleted, width=narrow | light | `DeskProjectDetail/platform-desktop__state-deleted__width-narrow.light.png` |
| platform=web, state=overview, width=wide | dark | `DeskProjectDetail/platform-web__state-overview__width-wide.dark.png` |
| platform=web, state=overview, width=wide | light | `DeskProjectDetail/platform-web__state-overview__width-wide.light.png` |
| platform=web, state=overview, width=narrow | dark | `DeskProjectDetail/platform-web__state-overview__width-narrow.dark.png` |
| platform=web, state=overview, width=narrow | light | `DeskProjectDetail/platform-web__state-overview__width-narrow.light.png` |
| platform=web, state=guest, width=wide | dark | `DeskProjectDetail/platform-web__state-guest__width-wide.dark.png` |
| platform=web, state=guest, width=wide | light | `DeskProjectDetail/platform-web__state-guest__width-wide.light.png` |
| platform=web, state=guest, width=narrow | dark | `DeskProjectDetail/platform-web__state-guest__width-narrow.dark.png` |
| platform=web, state=guest, width=narrow | light | `DeskProjectDetail/platform-web__state-guest__width-narrow.light.png` |
| platform=web, state=tasks, width=wide | dark | `DeskProjectDetail/platform-web__state-tasks__width-wide.dark.png` |
| platform=web, state=tasks, width=wide | light | `DeskProjectDetail/platform-web__state-tasks__width-wide.light.png` |
| platform=web, state=tasks, width=narrow | dark | `DeskProjectDetail/platform-web__state-tasks__width-narrow.dark.png` |
| platform=web, state=tasks, width=narrow | light | `DeskProjectDetail/platform-web__state-tasks__width-narrow.light.png` |
| platform=web, state=documents, width=wide | dark | `DeskProjectDetail/platform-web__state-documents__width-wide.dark.png` |
| platform=web, state=documents, width=wide | light | `DeskProjectDetail/platform-web__state-documents__width-wide.light.png` |
| platform=web, state=documents, width=narrow | dark | `DeskProjectDetail/platform-web__state-documents__width-narrow.dark.png` |
| platform=web, state=documents, width=narrow | light | `DeskProjectDetail/platform-web__state-documents__width-narrow.light.png` |
| platform=web, state=all-done, width=wide | dark | `DeskProjectDetail/platform-web__state-all-done__width-wide.dark.png` |
| platform=web, state=all-done, width=wide | light | `DeskProjectDetail/platform-web__state-all-done__width-wide.light.png` |
| platform=web, state=all-done, width=narrow | dark | `DeskProjectDetail/platform-web__state-all-done__width-narrow.dark.png` |
| platform=web, state=all-done, width=narrow | light | `DeskProjectDetail/platform-web__state-all-done__width-narrow.light.png` |
| platform=web, state=all-done-member, width=wide | dark | `DeskProjectDetail/platform-web__state-all-done-member__width-wide.dark.png` |
| platform=web, state=all-done-member, width=wide | light | `DeskProjectDetail/platform-web__state-all-done-member__width-wide.light.png` |
| platform=web, state=all-done-member, width=narrow | dark | `DeskProjectDetail/platform-web__state-all-done-member__width-narrow.dark.png` |
| platform=web, state=all-done-member, width=narrow | light | `DeskProjectDetail/platform-web__state-all-done-member__width-narrow.light.png` |
| platform=web, state=deleted, width=wide | dark | `DeskProjectDetail/platform-web__state-deleted__width-wide.dark.png` |
| platform=web, state=deleted, width=wide | light | `DeskProjectDetail/platform-web__state-deleted__width-wide.light.png` |
| platform=web, state=deleted, width=narrow | dark | `DeskProjectDetail/platform-web__state-deleted__width-narrow.dark.png` |
| platform=web, state=deleted, width=narrow | light | `DeskProjectDetail/platform-web__state-deleted__width-narrow.light.png` |

## Shared components

- **DeskShell** (theme={{theme}}, platform={{platform}}, bots=populated, workspaces=shared, workspaces-active=true)
- **DeskWorkspaceBar** (theme={{theme}}, platform={{platform}}, tab=projects, menu=closed, workspace=payments, primary=false, guest={{guest}})

## Token

`--accent`, `--elevation-modal`, `--elevation-rest`, `--fg`, `--fg-muted`, `--fg-on-accent`, `--fg-on-tile-1`, `--fg-subtle`, `--fill-faint`, `--fill-regular`, `--fill-segment-on`, `--fill-strong`, `--font-mono`, `--font-sans`, `--line-hair`, `--radius-capsule`, `--radius-inner`, `--radius-panel`, `--radius-row`, `--radius-tile`, `--status-active`, `--status-done`, `--status-done-dim`, `--surface-card`, `--surface-ground`, `--tile-1`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- component **DeskShell**
- component **DeskWorkspaceBar**
- main aria-label=“Project Payments v2”
  - if `{{deleted}}`
    - section aria-label=“Deleted Project”
      - h1 “Payments v2 was deleted”
      - p “Deleted by Mei on Dec 12. It can be restored for 30 days.”
      - button type=“button” “Restore”
      - a “Back to Projects”
  - if `{{active}}`
    - header
      - nav aria-label=“Breadcrumb”
        - a “Projects”
        - svg
        - “Payments v2”
        - if `{{canEdit}}`
          - button aria-label=“Project actions” type=“button”
            - svg
        - if `{{canCreateTask}}`
          - button type=“button”
            - svg
            - “New Task”
      - if `{{canEdit}}`
        - button aria-label=“Change icon” type=“button”
          - svg
      - if `{{guest}}`
        - svg
      - if `{{canEdit}}`
        - h1
          - input aria-label=“Project name” type=“text”
        - input aria-label=“Project summary” type=“text”
      - if `{{guest}}`
        - h1 “Payments v2”
        - p “Move card checkout to the new ledger and 3DS2”
      - div role=“group” aria-label=“Project properties”
        - each `{{props}}` as `p`
          - if `{{p.editable}}`
            - button aria-label=“{{p.aria}}” type=“button”
              - if `{{p.isStatus}}`
                - svg
              - if `{{p.isLead}}` “Z”
              - if `{{p.isDate}}`
                - svg
              - if `{{p.isRepo}}`
                - svg
              - “{{p.value}}”
              - if `{{p.hasMore}}` “{{p.more}}”
          - if `{{p.readable}}`
            - span role=“group” aria-label=“{{p.aria}}”
              - if `{{p.isProgress}}`
                - svg
              - “{{p.value}}”
              - if `{{p.hasMore}}` “{{p.more}}”
      - if `{{done}}`
        - div role=“status”
          - svg
          - “All tasks are done.”
          - if `{{canComplete}}`
            - button type=“button” “Complete project”
      - div role=“tablist” aria-label=“Payments v2 tabs”
        - each `{{tabs}}` as `t`
          - button role=“tab” aria-selected=“{{t.selected}}” type=“button”
            - “{{t.name}}”
            - “{{t.count}}”
    - if `{{isOverview}}`
      - article aria-label=“Project brief”
        - “Brief”
        - div aria-label=“{{briefLabel}}”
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
      - “Documents in this Project”
      - button type=“button” “Add existing…”
      - button type=“button”
        - svg
        - “New Document”
      - div role=“list” aria-label=“Documents in Payments v2”
        - each `{{docs}}` as `d`
          - a role=“listitem” aria-label=“{{d.aria}}”
            - svg
            - “{{d.title}}”
            - “{{d.meta}}”

## Copy

### Template

- “Project Payments v2”
- “Deleted Project”
- “Payments v2 was deleted”
- “Deleted by Mei on Dec 12. It can be restored for 30 days.”
- “Restore”
- “Back to Projects”
- “Breadcrumb”
- “Projects”
- “Payments v2”
- “Project actions”
- “New Task”
- “Change icon”
- “Project name”
- “Project summary”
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
- “Documents in this Project”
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
- “4m ago”
- “Ada sent a delivery for PAY-41”
- “8m ago”
- “PAY-38 was accepted by zio-314”
- “1h ago”
- “Mei set the lead to zio-314”
- “10h ago”
- “Lead cleared: Leen left the Workspace”
- “11h ago”
- “Mei added github.com/acme/ledger”
- “Yesterday”
- “Sigo moved to In progress”
- “Dec 2”
- “zio-314 created the Project”
- “Nov 28”
- “3DS2 challenge flow”
- “Mei · 2h ago”
- “Ledger posting rules”
- “Leen · Dec 4”
- “Rollout plan”
- “zio-314 · Nov 30”
- “Document”
- “, edited by”
- “Overview”
- “Tasks”
- “Documents”
- “Project brief”
- “Project brief editor”
