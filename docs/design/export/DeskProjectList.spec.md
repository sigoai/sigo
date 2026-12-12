<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · Projects (DeskProjectList)

- Source: [DeskProjectList.dc.html](../DeskProjectList.dc.html)
- Source hash: `sha256:a0e62dea2756dd6a`
- Page title: Desktop · Workspace · Projects
- Group: Desktop / Web
- Preview size: 1440 × 900
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "light" |
| `platform` | enum | desktop / web | "desktop" |
| `state` | enum | list / closed / empty / guest | "list" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| state=list / closed / empty / guest, platform=desktop | desktop | not-started | 0 |
| state=list / closed / empty / guest, platform=web | web | not-started | 0 |

State screenshots (run `pnpm design:render DeskProjectList` into `docs/design/export/DeskProjectList/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| platform=desktop, state=list | dark | `DeskProjectList/platform-desktop__state-list.dark.png` |
| platform=desktop, state=list | light | `DeskProjectList/platform-desktop__state-list.light.png` |
| platform=desktop, state=closed | dark | `DeskProjectList/platform-desktop__state-closed.dark.png` |
| platform=desktop, state=closed | light | `DeskProjectList/platform-desktop__state-closed.light.png` |
| platform=desktop, state=empty | dark | `DeskProjectList/platform-desktop__state-empty.dark.png` |
| platform=desktop, state=empty | light | `DeskProjectList/platform-desktop__state-empty.light.png` |
| platform=desktop, state=guest | dark | `DeskProjectList/platform-desktop__state-guest.dark.png` |
| platform=desktop, state=guest | light | `DeskProjectList/platform-desktop__state-guest.light.png` |
| platform=web, state=list | dark | `DeskProjectList/platform-web__state-list.dark.png` |
| platform=web, state=list | light | `DeskProjectList/platform-web__state-list.light.png` |
| platform=web, state=closed | dark | `DeskProjectList/platform-web__state-closed.dark.png` |
| platform=web, state=closed | light | `DeskProjectList/platform-web__state-closed.light.png` |
| platform=web, state=empty | dark | `DeskProjectList/platform-web__state-empty.dark.png` |
| platform=web, state=empty | light | `DeskProjectList/platform-web__state-empty.light.png` |
| platform=web, state=guest | dark | `DeskProjectList/platform-web__state-guest.dark.png` |
| platform=web, state=guest | light | `DeskProjectList/platform-web__state-guest.light.png` |

## Shared components

- **DeskShell** (theme={{theme}}, platform={{platform}}, bots=populated, workspaces=shared, workspaces-active=true)
- **DeskWorkspaceBar** (theme={{theme}}, platform={{platform}}, tab=projects, menu=closed, workspace=payments, guest={{guest}})

## Token

`--accent`, `--danger`, `--elevation-rest`, `--fg`, `--fg-muted`, `--fg-on-accent`, `--fg-on-tile-`, `--fg-subtle`, `--fill-faint`, `--fill-strong`, `--font-sans`, `--line-hair`, `--radius-capsule`, `--radius-panel`, `--radius-row`, `--radius-tile`, `--status-active`, `--status-attention`, `--status-done`, `--surface-card`, `--surface-ground`, `--tile-`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- component **DeskShell**
- component **DeskWorkspaceBar**
- main aria-label=“Payments Projects”
  - if `{{isEmpty}}`
    - svg
    - h2 “No Projects in Payments yet”
    - p “Projects group Tasks toward one goal. Give a Project a brief and its repositories, and Bots start with both.”
    - if `{{canCreate}}`
      - button type=“button”
        - svg
        - “New Project”
  - if `{{hasRows}}`
    - header
      - h1 “Projects”
      - “{{openCount}} open”
      - “Lead”
      - “Target”
      - “Progress”
      - “Tasks”
    - div role=“list” aria-label=“Projects”
      - each `{{groups}}` as `g`
        - section aria-label=“{{g.aria}}”
          - if `{{g.foldable}}`
            - button aria-expanded=“{{g.expanded}}” type=“button”
              - svg
              - svg
              - “{{g.name}}”
              - “{{g.count}}”
          - if `{{g.openGroup}}`
            - h2
              - svg
              - “{{g.name}}”
              - “{{g.count}}”
          - each `{{g.rows}}` as `r`
            - a role=“listitem” aria-label=“{{r.aria}}”
              - svg
              - “{{r.name}}”
              - “{{r.summary}}”
              - “{{r.lead}}”
              - “{{r.date}}”
              - svg
              - “{{r.pct}}”
              - “{{r.tasks}}”

## Copy

### Template

- “Payments Projects”
- “No Projects in Payments yet”
- “Projects group Tasks toward one goal. Give a Project a brief and its repositories, and Bots start with both.”
- “New Project”
- “Projects”
- “{{openCount}} open”
- “Lead”
- “Target”
- “Progress”
- “Tasks”

### Script (default data and state-switched copy)

- “M”
- “0Z”
- “M8 8L8”
- “A”
- “Z”
- “M6.6 5.8v4.4M9.4 5.8v4.4”
- “M2.5 4.5h11v7h-11zM2.5 7h11”
- “M9 1.75L4 9h4l-1 5.25L12 7H8z”
- “M8 1.75l5 2v4c0 3-2.2 5.2-5 6.5-2.8-1.3-5-3.5-5-6.5v-4z”
- “M8 1.75a6.25 6.25 0 1 0 0 12.5 6.25 6.25 0 0 0 0-12.5zM1.75 8h12.5M8 1.75c1.8 1.9 2.6 4 2.6 6.25S9.8 12.35 8 14.25C6.2 12.35 5.4 10.25 5.4 8S6.2 3.65 8 1.75z”
- “M4 1.75h8v12.5l-2-1.25-2 1.25-2-1.25-2 1.25zM6 5.5h4M6 8h4”
- “M3.5 14.25V2.25M3.5 2.75h8l-1.75 3 1.75 3h-8”
- “Instant payouts”
- “Same-day payouts for verified merchants”
- “Dec 5”
- “Payments v2”
- “Move card checkout to the new ledger and 3DS2”
- “Dec 19”
- “Fraud rules engine”
- “Let risk analysts write rules without a deploy”
- “L”
- “Jan 16”
- “Multi-currency wallets”
- “Hold balances in EUR, GBP and JPY”
- “Feb 27”
- “Invoice PDFs”
- “Receipt attachments”
- “Attach itemized receipts to payouts”
- “Merchant onboarding revamp”
- “Waiting on the new KYC vendor contract”
- “Mar 13”
- “Apple Pay”
- “Completed Nov 28”
- “Nov 28”
- “Legacy ledger export”
- “Canceled Nov 3”
- “In progress”
- “Planned”
- “Backlog”
- “Paused”
- “Closed”
- “Projects”
- “, collapsed”
- “No date”
- “, target”
- “, overdue”
