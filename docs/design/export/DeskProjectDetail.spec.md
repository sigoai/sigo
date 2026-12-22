<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · Project (DeskProjectDetail)

- Source: [DeskProjectDetail.dc.html](../DeskProjectDetail.dc.html)
- Source hash: `sha256:4671ef1214200334`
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
| `state` | enum | overview / tasks / documents / all-done / all-done-member / deleted / guest / drag-manual | "overview" |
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
| state=drag-manual, width=wide, platform=desktop | desktop | partial | 0 |
| state=drag-manual, width=wide, platform=web | web | partial | 0 |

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
| platform=desktop, state=drag-manual, width=wide | dark | `DeskProjectDetail/platform-desktop__state-drag-manual__width-wide.dark.png` |
| platform=desktop, state=drag-manual, width=wide | light | `DeskProjectDetail/platform-desktop__state-drag-manual__width-wide.light.png` |
| platform=web, state=drag-manual, width=wide | dark | `DeskProjectDetail/platform-web__state-drag-manual__width-wide.dark.png` |
| platform=web, state=drag-manual, width=wide | light | `DeskProjectDetail/platform-web__state-drag-manual__width-wide.light.png` |

## Shared components

- **DeskShell** (theme={{theme}}, platform={{platform}}, bots=populated, workspaces=shared, workspaces-active=true)
- **DeskWorkspaceBar** (theme={{theme}}, platform={{platform}}, tab=projects, menu=closed, workspace=payments, primary=false, guest={{guest}})

## Token

`--accent`, `--accent-dim`, `--elevation-lift`, `--elevation-modal`, `--elevation-rest`, `--fg`, `--fg-bot-5`, `--fg-muted`, `--fg-on-primary`, `--fg-on-tile-1`, `--fg-subtle`, `--fill-faint`, `--fill-primary`, `--fill-regular`, `--fill-segment-on`, `--fill-strong`, `--font-mono`, `--font-sans`, `--label-green`, `--line`, `--line-control`, `--line-hair`, `--radius-capsule`, `--radius-card`, `--radius-inner`, `--radius-row`, `--radius-tile`, `--status-active`, `--status-done`, `--status-done-dim`, `--surface-card`, `--surface-float`, `--surface-ground`, `--surface-pane`, `--tile-1`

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
              - a “PAY-46”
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
        - button role=“radio” aria-checked=“{{listChecked}}” type=“button” “List”
        - button role=“radio” aria-checked=“{{kanbanChecked}}” type=“button” “Kanban”
      - button type=“button”
        - svg
        - “Filter”
      - if `{{isKanban}}`
        - section aria-label=“Kanban”
          - each `{{kanban}}` as `c`
            - section aria-label=“{{c.label}}”
              - h2
                - svg
                - “{{c.label}}”
                - “{{c.count}}”
              - if `{{c.hasSlot}}` “{{c.slot}}”
              - ul
                - each `{{c.cards}}` as `r`
                  - li
                    - if `{{r.isGap}}`
                    - a aria-label=“{{r.aria}}”
                    - span role=“img” aria-label=“{{r.p.label}}”
                      - svg
                    - “{{r.id}}”
                    - if `{{r.hasBot}}`
                      - svg role=“img” aria-label=“Bot: {{r.bot}}”
                    - span role=“img” aria-label=“{{r.ownerLabel}}” “{{r.owner}}”
                    - if `{{r.hasParent}}` “{{r.parentTitle}}”
                    - “{{r.title}}”
                    - if `{{r.hasLabels}}`
                      - each `{{r.labels}}` as `l` “{{l.name}}”
                      - if `{{r.hasMore}}` “{{r.more}}”
                    - if `{{r.hasMeta}}`
                      - if `{{r.hasSubs}}`
                        - svg
                        - “{{r.subs}}”
                      - if `{{r.hasDue}}`
                        - svg
                        - “{{r.due}}”
      - if `{{isList}}`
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
- “PAY-46”
- “lands.”
- “Out of scope”
- “Refunds and disputes stay on the old ledger for now.”
- “Bots working this Project's Tasks read this brief.”
- “Activity”
- “Layout”
- “List”
- “Kanban”
- “Filter”
- “Bot: {{r.bot}}”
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
- “Backlog”
- “Planned”
- “Next up”
- “In review”
- “Changes requested”
- “Staging”
- “High”
- “Medium”
- “No priority”
- “Needs reproduction on a physical iPhone or iPad”
- “L”
- “PAY-”
- “Unassigned”
- “Fix Safari pay click”
- “Mei”
- “Ada”
- “Safari checkout fixes”
- “Bug”
- “Safari”
- “Dec 12”
- “Checkout”
- “Refund flow for partial captures”
- “Leen”
- “Feature”
- “Payouts”
- “Refund”
- “Show 3-D Secure errors next to the card field”
- “Apple Pay on web checkout”
- “You”
- “Dec 8”
- “Safari 16 Apple Pay sheet fallback”
- “Saved cards for returning customers”
- “Status → In review”
- “Accepted”
- “PAY-41”
- “PAY-37”
- “Checkout button redesign”
- “PAY-34”
- “Check the pay window with pop-ups blocked”
- “PAY-50”
- “Reproduce in Safari 17 with a WebKit trace”
- “PAY-33”
- “Reproduce the reports on Safari 16 and 17”
- “PAY-59”
- “Refund a whole order”
- “PAY-35”
- “Read the saved card aloud in the card menu”
- “PAY-29”
- “Pay button text wraps in German”
- “, delegated to”
- “PAY-41 was accepted by zio-314”
- “4m ago”
- “Ada sent a delivery for PAY-41”
- “8m ago”
- “Mei set the lead to zio-314”
- “10h ago”
- “Mei added github.com/acme/ledger”
- “Yesterday”
- “PAY-37 was accepted by zio-314”
- “Dec 17”
- “Lead cleared: Rui was removed from the Workspace”
- “Dec 5”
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
