<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · Workspace · Share popover (DeskWorkspaceShare)

- Source: [DeskWorkspaceShare.dc.html](../DeskWorkspaceShare.dc.html)
- Source hash: `sha256:3cfc63ceeeac0a4a`
- Page title: Desktop · Workspace · Share popover
- Group: Desktop / Web
- Preview size: 1440 × 900
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "light" |
| `platform` | enum | desktop / web | "desktop" |
| `state` | enum | owner / typing / chips / requests / linkOn / member / sent | "owner" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| platform=desktop, state=owner / typing / chips / requests / linkOn / member / sent | desktop | implemented | 0 |
| platform=web, state=owner / typing / chips / requests / linkOn / member / sent | web | implemented | 0 |

State screenshots (run `pnpm design:render DeskWorkspaceShare` into `docs/design/export/DeskWorkspaceShare/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| platform=desktop, state=owner | dark | `DeskWorkspaceShare/platform-desktop__state-owner.dark.png` |
| platform=desktop, state=owner | light | `DeskWorkspaceShare/platform-desktop__state-owner.light.png` |
| platform=desktop, state=typing | dark | `DeskWorkspaceShare/platform-desktop__state-typing.dark.png` |
| platform=desktop, state=typing | light | `DeskWorkspaceShare/platform-desktop__state-typing.light.png` |
| platform=desktop, state=chips | dark | `DeskWorkspaceShare/platform-desktop__state-chips.dark.png` |
| platform=desktop, state=chips | light | `DeskWorkspaceShare/platform-desktop__state-chips.light.png` |
| platform=desktop, state=requests | dark | `DeskWorkspaceShare/platform-desktop__state-requests.dark.png` |
| platform=desktop, state=requests | light | `DeskWorkspaceShare/platform-desktop__state-requests.light.png` |
| platform=desktop, state=linkOn | dark | `DeskWorkspaceShare/platform-desktop__state-linkOn.dark.png` |
| platform=desktop, state=linkOn | light | `DeskWorkspaceShare/platform-desktop__state-linkOn.light.png` |
| platform=desktop, state=member | dark | `DeskWorkspaceShare/platform-desktop__state-member.dark.png` |
| platform=desktop, state=member | light | `DeskWorkspaceShare/platform-desktop__state-member.light.png` |
| platform=desktop, state=sent | dark | `DeskWorkspaceShare/platform-desktop__state-sent.dark.png` |
| platform=desktop, state=sent | light | `DeskWorkspaceShare/platform-desktop__state-sent.light.png` |
| platform=web, state=owner | dark | `DeskWorkspaceShare/platform-web__state-owner.dark.png` |
| platform=web, state=owner | light | `DeskWorkspaceShare/platform-web__state-owner.light.png` |
| platform=web, state=typing | dark | `DeskWorkspaceShare/platform-web__state-typing.dark.png` |
| platform=web, state=typing | light | `DeskWorkspaceShare/platform-web__state-typing.light.png` |
| platform=web, state=chips | dark | `DeskWorkspaceShare/platform-web__state-chips.dark.png` |
| platform=web, state=chips | light | `DeskWorkspaceShare/platform-web__state-chips.light.png` |
| platform=web, state=requests | dark | `DeskWorkspaceShare/platform-web__state-requests.dark.png` |
| platform=web, state=requests | light | `DeskWorkspaceShare/platform-web__state-requests.light.png` |
| platform=web, state=linkOn | dark | `DeskWorkspaceShare/platform-web__state-linkOn.dark.png` |
| platform=web, state=linkOn | light | `DeskWorkspaceShare/platform-web__state-linkOn.light.png` |
| platform=web, state=member | dark | `DeskWorkspaceShare/platform-web__state-member.dark.png` |
| platform=web, state=member | light | `DeskWorkspaceShare/platform-web__state-member.light.png` |
| platform=web, state=sent | dark | `DeskWorkspaceShare/platform-web__state-sent.dark.png` |
| platform=web, state=sent | light | `DeskWorkspaceShare/platform-web__state-sent.light.png` |

## Shared components

- **DeskShell** (theme={{theme}}, platform={{platform}}, bots=populated, workspaces=shared, workspaces-active=true)

## Token

`--accent`, `--danger`, `--elevation-overlay`, `--elevation-rest`, `--fg`, `--fg-disabled`, `--fg-muted`, `--fg-on-popover`, `--fg-on-primary`, `--fg-on-tile-1`, `--fg-on-tooltip`, `--fg-subtle`, `--fill-chip`, `--fill-faint`, `--fill-primary`, `--fill-regular`, `--fill-selected`, `--fill-strong`, `--fill-switch-off`, `--fill-switch-on`, `--fill-switch-thumb`, `--font-mono`, `--font-sans`, `--line`, `--line-control`, `--line-focus`, `--line-hair`, `--line-input`, `--line-overlay`, `--line-overlay-divider`, `--radius-capsule`, `--radius-card`, `--radius-inner`, `--radius-row`, `--radius-tile`, `--status-active`, `--status-attention`, `--status-done`, `--status-idle`, `--surface-card`, `--surface-ground`, `--surface-pane`, `--surface-popover`, `--surface-tooltip`, `--tile-1`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- component **DeskShell**
- header
  - button aria-label=“Workspace: Payments, switch Workspace” aria-expanded=“false” type=“button”
    - “P”
    - “Payments”
    - svg
  - div role=“tablist” aria-label=“Payments tabs”
    - each `{{tabs}}` as `t`
      - button role=“tab” aria-selected=“{{t.selected}}” type=“button” “{{t.name}}”
  - button aria-label=“People with access: 5” aria-expanded=“{{popoverOpen}}” type=“button”
    - each `{{stack}}` as `s` “{{s.letter}}”
  - button aria-expanded=“{{popoverOpen}}” type=“button”
    - svg
    - “Invite”
  - button type=“button”
    - svg
    - “New Task”
- main aria-label=“Payments Tasks”
  - “In progress”
  - ul aria-label=“Tasks”
    - each `{{tasks}}` as `k`
      - li
        - “{{k.key}}”
        - “{{k.title}}”
        - “{{k.av}}”
- if `{{showPopover}}`
  - section role=“dialog”
    - h2 “Invite to Payments”
    - if `{{showInviteRow}}`
      - div role=“group” aria-label=“Emails to invite”
        - each `{{chips}}` as `c`
          - span aria-label=“{{c.label}}”
            - if `{{c.attention}}`
            - “{{c.text}}”
            - button aria-label=“{{c.removeLabel}}” type=“button”
              - svg
        - “{{inputText}}”
        - if `{{showCaret}}`
      - button aria-label=“Role: Member” type=“button”
        - “Member”
        - svg
      - button type=“button” “Invite”
      - if `{{showSuggest}}`
        - div role=“listbox” aria-label=“Suggestions”
          - each `{{suggestions}}` as `g`
            - div role=“option” aria-selected=“{{g.selected}}”
              - “{{g.letter}}”
              - “{{g.name}}”
              - “{{g.email}}”
      - if `{{showNotes}}`
        - p
          - “priya@example.com needs to upgrade to join as a Member”
          - button type=“button” “Invite as Guest instead”
      - p “People you invite can see every Task, Document, Design, and published evidence here, including what already exists.”
    - div role=“separator”
    - if `{{showRequests}}`
      - div role=“group”
        - h3 “Requests · 2”
        - each `{{requests}}` as `q`
          - div aria-label=“{{q.label}}”
            - “{{q.letter}}”
            - “{{q.name}}”
            - “· {{q.time}}”
            - “{{q.meta}}”
            - button aria-label=“{{q.roleLabel}}” type=“button”
              - “Member”
              - svg
            - button type=“button” “Decline”
            - button type=“button” “Approve”
      - div role=“separator”
    - div role=“group”
      - h3 “People with access”
      - each `{{people}}` as `p`
        - div aria-label=“{{p.label}}”
          - “{{p.letter}}”
          - “{{p.name}}”
          - if `{{p.isYou}}` “You”
          - if `{{p.hasSub}}` “{{p.sub}}”
          - if `{{p.select}}`
            - button aria-label=“{{p.roleLabel}}” type=“button”
              - “{{p.role}}”
              - svg
          - if `{{p.text}}` “{{p.role}}”
          - if `{{p.menu}}`
            - button aria-label=“{{p.menuLabel}}” type=“button”
              - svg
      - if `{{showAll}}`
        - button type=“button” “{{showAllLabel}}”
    - if `{{showLink}}`
      - div role=“separator”
      - svg
      - “Invite link”
      - if `{{linkOff}}` “Off”
      - span role=“switch” aria-label=“Invite link” aria-checked=“{{linkChecked}}”
      - if `{{linkOn}}`
        - “Anyone with the link joins as”
        - button aria-label=“Invite link role: Member” type=“button”
          - “Member”
          - svg
        - button type=“button”
          - svg
          - “Copy link”
        - button aria-label=“Invite link options” aria-expanded=“true” type=“button”
          - svg
      - if `{{linkOn}}`
        - div role=“menu” aria-label=“Invite link options”
          - “Expires”
          - each `{{expires}}` as `e`
            - button role=“menuitemradio” aria-checked=“{{e.checked}}” type=“button”
              - if `{{e.isChecked}}`
                - svg
              - “{{e.name}}”
          - div role=“separator”
          - button role=“menuitem” type=“button” “Reset link…”
    - div role=“separator”
    - button type=“button”
      - svg
      - “{{footerLink}}”
- if `{{showToast}}`
  - div role=“status”
    - svg
    - “Invited 3 people”

## Copy

### Template

- “Workspace: Payments, switch Workspace”
- “P”
- “Payments”
- “Payments tabs”
- “People with access: 5”
- “Invite”
- “New Task”
- “Payments Tasks”
- “In progress”
- “Tasks”
- “Invite to Payments”
- “Emails to invite”
- “Role: Member”
- “Member”
- “Suggestions”
- “priya@example.com needs to upgrade to join as a Member”
- “Invite as Guest instead”
- “People you invite can see every Task, Document, Design, and published evidence here, including what already exists.”
- “Requests · 2”
- “· {{q.time}}”
- “Decline”
- “Approve”
- “People with access”
- “You”
- “Invite link”
- “Off”
- “Anyone with the link joins as”
- “Invite link role: Member”
- “Copy link”
- “Invite link options”
- “Expires”
- “Reset link…”
- “Invited 3 people”

### Script (default data and state-switched copy)

- “L”
- “M”
- “K”
- “A”
- “, not a valid email”
- “, needs to upgrade to join as a Member”
- “Remove”
- “jonas@example.com”
- “joy.chen@exmaple”
- “priya@example.com”
- “Ken · Already in Payments”
- “Joy Chen”
- “joy.chen@example.com”
- “J”
- “Jordan Lee”
- “jordan@example.com”
- “José Ortiz”
- “jose.ortiz@example.com”
- “(you)”
- “, invited”
- “Role for”
- “Invitation options for”
- “Invited · expires in 6 days”
- “Leen”
- “Owner”
- “Mei”
- “Member”
- “Ana”
- “Ken”
- “Sam”
- “Guest”
- “leen@example.com”
- “Invited · expires in 7 days”
- “Invited · needs to upgrade to join”
- “ana@example.com”
- “ken.sato@example.com”
- “mei@example.com”
- “sam.rivera@example.com”
- “tom@example.com”
- “Raj Patel”
- “raj@example.com”
- “5m ago”
- “R”
- “Nora Kim”
- “nora.kim@example.com”
- “2h ago”
- “N”
- “asked to join”
- “: Member”
- “Never”
- “Tasks”
- “Documents”
- “Designs”
- “PAY-48”
- “Retry failed card captures”
- “PAY-47”
- “Refund webhook drops partial refunds”
- “PAY-45”
- “Move checkout runbook to Documents”
- “PAY-44”
- “Apple Pay domain verification”
- “PAY-41”
- “Ledger export for October”
- “PAY-39”
- “Rate limit on /charges”
- “PAY-36”
- “Currency rounding in invoices”
- “PAY-33”
- “Decline codes copy review”
- “Add emails…”
- “Show all 9”
- “View members”
- “Manage members”
