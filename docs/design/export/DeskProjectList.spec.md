<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · Projects (DeskProjectList)

- Source: [DeskProjectList.dc.html](../DeskProjectList.dc.html)
- Source hash: `sha256:db06944cac8edcb5`
- Page title: Desktop · Projects
- Group: Desktop / Web
- Preview size: 1440 × 900
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "light" |
| `platform` | enum | desktop / web | "desktop" |
| `state` | enum | list / closed / empty / guest / moving / rowMenu / chinese | "list" |
| `width` | enum | wide / small | "wide" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| state=list / closed / empty / guest, platform=desktop, width=wide | desktop | partial | 0 |
| state=list / closed / empty / guest, platform=web | web | partial | 0 |
| state=list, platform=desktop, width=small | desktop | not-started | 0 |
| state=list, platform=web, width=small | web | not-started | 0 |
| state=moving / rowMenu / chinese, platform=desktop, width=wide | desktop | not-started | 0 |

State screenshots (run `pnpm design:render DeskProjectList` into `docs/design/export/DeskProjectList/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| platform=desktop, state=list, width=wide | dark | `DeskProjectList/platform-desktop__state-list__width-wide.dark.png` |
| platform=desktop, state=list, width=wide | light | `DeskProjectList/platform-desktop__state-list__width-wide.light.png` |
| platform=desktop, state=closed, width=wide | dark | `DeskProjectList/platform-desktop__state-closed__width-wide.dark.png` |
| platform=desktop, state=closed, width=wide | light | `DeskProjectList/platform-desktop__state-closed__width-wide.light.png` |
| platform=desktop, state=empty, width=wide | dark | `DeskProjectList/platform-desktop__state-empty__width-wide.dark.png` |
| platform=desktop, state=empty, width=wide | light | `DeskProjectList/platform-desktop__state-empty__width-wide.light.png` |
| platform=desktop, state=guest, width=wide | dark | `DeskProjectList/platform-desktop__state-guest__width-wide.dark.png` |
| platform=desktop, state=guest, width=wide | light | `DeskProjectList/platform-desktop__state-guest__width-wide.light.png` |
| platform=web, state=list | dark | `DeskProjectList/platform-web__state-list.dark.png` |
| platform=web, state=list | light | `DeskProjectList/platform-web__state-list.light.png` |
| platform=web, state=closed | dark | `DeskProjectList/platform-web__state-closed.dark.png` |
| platform=web, state=closed | light | `DeskProjectList/platform-web__state-closed.light.png` |
| platform=web, state=empty | dark | `DeskProjectList/platform-web__state-empty.dark.png` |
| platform=web, state=empty | light | `DeskProjectList/platform-web__state-empty.light.png` |
| platform=web, state=guest | dark | `DeskProjectList/platform-web__state-guest.dark.png` |
| platform=web, state=guest | light | `DeskProjectList/platform-web__state-guest.light.png` |
| platform=desktop, state=list, width=small | dark | `DeskProjectList/platform-desktop__state-list__width-small.dark.png` |
| platform=desktop, state=list, width=small | light | `DeskProjectList/platform-desktop__state-list__width-small.light.png` |
| platform=web, state=list, width=small | dark | `DeskProjectList/platform-web__state-list__width-small.dark.png` |
| platform=web, state=list, width=small | light | `DeskProjectList/platform-web__state-list__width-small.light.png` |
| platform=desktop, state=moving, width=wide | dark | `DeskProjectList/platform-desktop__state-moving__width-wide.dark.png` |
| platform=desktop, state=moving, width=wide | light | `DeskProjectList/platform-desktop__state-moving__width-wide.light.png` |
| platform=desktop, state=rowMenu, width=wide | dark | `DeskProjectList/platform-desktop__state-rowMenu__width-wide.dark.png` |
| platform=desktop, state=rowMenu, width=wide | light | `DeskProjectList/platform-desktop__state-rowMenu__width-wide.light.png` |
| platform=desktop, state=chinese, width=wide | dark | `DeskProjectList/platform-desktop__state-chinese__width-wide.dark.png` |
| platform=desktop, state=chinese, width=wide | light | `DeskProjectList/platform-desktop__state-chinese__width-wide.light.png` |

## Shared components

- **DeskShell** (width={{shellWidth}}, theme={{theme}}, platform={{platform}}, bots=populated, workspaces=shared, workspaces-active=true, projects={{pinned}}, inbox={{inbox}})
- **DeskWorkspaceBar** (width={{shellWidth}}, theme={{theme}}, platform={{platform}}, tab=projects, menu=closed, workspace={{workspace}}, primary={{primary}}, guest={{guest}})
- **StateMark** (theme={{theme}}, state={{r.state}})
- **MarkIcon** (theme={{theme}}, platform=desk, who={{r.lead.who}}, letter={{r.lead.letter}}, size=20)
- **EmptyArt** (theme={{theme}}, shape=folder)

## Token

`--elevation-modal`, `--elevation-overlay`, `--fg`, `--fg-muted`, `--fg-on-popover`, `--fg-on-primary`, `--fg-on-tile-`, `--fg-subtle`, `--fill-hover`, `--fill-primary`, `--fill-strong`, `--font-sans`, `--line`, `--line-hair`, `--line-overlay`, `--line-overlay-divider`, `--radius-capsule`, `--radius-card`, `--radius-inner`, `--radius-row`, `--radius-tile`, `--surface-ground`, `--surface-pane`, `--surface-popover`, `--tile-`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- component **DeskShell**
- component **DeskWorkspaceBar**
- main aria-label=“Projects”
  - if `{{groups}}`
    - section aria-label=“Projects”
      - each `{{groups}}` as `g`
        - section aria-label=“{{g.name}}”
          - h2
            - svg
            - “{{g.name}}”
            - “{{g.count}}”
          - ul
            - each `{{g.rows}}` as `r`
              - li
                - a aria-label=“{{r.name}}”
                - svg
                - “{{r.name}}”
                - “{{r.about}}”
                - if `{{r.state}}`
                  - component **StateMark**
                  - “{{r.says}}”
                - “{{r.done}}”
                - “{{r.due}}”
                - component **MarkIcon**
                - if `{{r.pin}}`
                  - button aria-label=“{{r.pin.label}}” aria-pressed=“{{r.pin.on}}” type=“button” title=“{{r.pin.label}}”
                    - svg
                - if `{{r.menu}}`
                  - div role=“menu” aria-label=“{{r.name}}”
                    - each `{{r.menu}}` as `m`
                      - if `{{m.line}}`
                        - div role=“separator”
                      - button role=“menuitem” type=“button”
                        - svg
                        - “{{m.name}}”
      - button aria-expanded=“{{closedOpen}}” type=“button”
        - “{{closedLabel}}”
        - svg
  - if `{{empty}}`
    - section aria-label=“No Projects yet”
      - component **EmptyArt**
      - h2 “What are you working toward?”
      - p “A Project gathers the Tasks for one goal, with a brief Bots read first.”
      - button type=“button” “New Project”

## Copy

### Template

- “Projects”
- “Lead: {{r.lead.name}}”
- “No Projects yet”
- “What are you working toward?”
- “A Project gathers the Tasks for one goal, with a brief Bots read first.”
- “New Project”

### Script (default data and state-switched copy)

- “M”
- “0Z”
- “M8 8L8”
- “A”
- “Z”
- “Backlog”
- “Todo”
- “Next up”
- “In progress”
- “In review”
- “Changes requested”
- “Staging”
- “Done”
- “Canceled”
- “Duplicate”
- “M5.2 8.3l1.9 1.9 3.7-4.1”
- “M5.9 5.9l4.2 4.2M10.1 5.9l-4.2 4.2”
- “You”
- “Sentry on-call”
- “PR acceptance”
- “M2.500 4.500h11v7h-11zM2.500 7h11”
- “M9 1.750L4 9h4l-1 5.250L12 7H8z”
- “M8 2l5 2v4c0 3-2 5-5 6-3-1-5-3-5-6V4z”
- “M4 1.750h5l3 3v9.500H4zM9 1.750v3h3”
- “M4 14V2.500M4 3h8l-2 2.750L12 8.500H4”
- “M3 4h10M3 8h10M3 12h10”
- “M5.800 5.500h1.500v5H5.800zM8.700 5.500h1.500v5H8.700z”
- “M12 17v5M9 10.760a2 2 0 0 1-1.110 1.790l-1.780.900A2 2 0 0 0 5 15.240V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.760a2 2 0 0 0-1.110-1.790l-1.780-.900A2 2 0 0 1 15 10.760V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z”
- “Payments v2”
- “Instant payouts”
- “Needs you”
- “Working”
- “Unpin from sidebar”
- “Pin to sidebar”
- “Open”
- “M7 17L17 7M8 7h9v9”
- “Copy link”
- “M10 13a5 5 0 0 0 7.500.500l3-3a5 5 0 0 0-7-7l-1.700 1.700M14 11a5 5 0 0 0-7.500-.500l-3 3a5 5 0 0 0 7 7l1.700-1.700”
- “Delete”
- “M3 6h18M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2”
- “Overdue”
- “Merchants get their money the same day”
- “Mei”
- “Dec 18”
- “All card payments run on the new ledger”
- “Jan 16”
- “Planned”
- “Fraud rules”
- “Risk analysts change a rule without a release”
- “Leen”
- “Feb 27”
- “No Tasks”
- “Invoice archive”
- “Paused”
- “Merchant onboarding”
- “Waits for the contract with the identity check”
- “Ken”
- “Mar 13”
- “Completed”
- “Webhook queue”
- “No webhook is lost when a server restarts”
- “Dec 11”
- “把所有银行卡收款迁移到新账本，并在一月底之前关闭旧的结算页面”
- “同一笔付款不会记两次，欧洲的银行卡付款也不用跳转两次”
- “商户即时到账”
- “商户当天就能收到货款，不用再等两天”
- “风控规则”
- “分析师改一条规则，不需要重新发布”
- “M4 6.5h16v11H4zM4 10.5h16”
- “Hide finished”
- “Show 1 finished”
