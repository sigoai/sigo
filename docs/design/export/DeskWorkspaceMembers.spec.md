<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · Workspace settings · Members (DeskWorkspaceMembers)

- Source: [DeskWorkspaceMembers.dc.html](../DeskWorkspaceMembers.dc.html)
- Source hash: `sha256:4c9c1f79cdae7b61`
- Page title: Desktop · Workspace settings · Members
- Group: Desktop / Web
- Preview size: 1440 × 900
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "light" |
| `platform` | enum | desktop / web | "desktop" |
| `state` | enum | owner / member / pending / remove / roleChange / bots / history | "owner" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| state=owner / member / pending / remove / roleChange / history, platform=desktop | desktop | partial | 0 |
| state=bots, platform=desktop | desktop | not-started | 0 |
| state=owner / member / pending / remove / roleChange / history, platform=web | web | partial | 0 |
| state=bots, platform=web | web | not-started | 0 |

State screenshots (run `pnpm design:render DeskWorkspaceMembers` into `docs/design/export/DeskWorkspaceMembers/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| platform=desktop, state=owner | dark | `DeskWorkspaceMembers/platform-desktop__state-owner.dark.png` |
| platform=desktop, state=owner | light | `DeskWorkspaceMembers/platform-desktop__state-owner.light.png` |
| platform=desktop, state=member | dark | `DeskWorkspaceMembers/platform-desktop__state-member.dark.png` |
| platform=desktop, state=member | light | `DeskWorkspaceMembers/platform-desktop__state-member.light.png` |
| platform=desktop, state=pending | dark | `DeskWorkspaceMembers/platform-desktop__state-pending.dark.png` |
| platform=desktop, state=pending | light | `DeskWorkspaceMembers/platform-desktop__state-pending.light.png` |
| platform=desktop, state=remove | dark | `DeskWorkspaceMembers/platform-desktop__state-remove.dark.png` |
| platform=desktop, state=remove | light | `DeskWorkspaceMembers/platform-desktop__state-remove.light.png` |
| platform=desktop, state=roleChange | dark | `DeskWorkspaceMembers/platform-desktop__state-roleChange.dark.png` |
| platform=desktop, state=roleChange | light | `DeskWorkspaceMembers/platform-desktop__state-roleChange.light.png` |
| platform=desktop, state=history | dark | `DeskWorkspaceMembers/platform-desktop__state-history.dark.png` |
| platform=desktop, state=history | light | `DeskWorkspaceMembers/platform-desktop__state-history.light.png` |
| platform=desktop, state=bots | dark | `DeskWorkspaceMembers/platform-desktop__state-bots.dark.png` |
| platform=desktop, state=bots | light | `DeskWorkspaceMembers/platform-desktop__state-bots.light.png` |
| platform=web, state=owner | dark | `DeskWorkspaceMembers/platform-web__state-owner.dark.png` |
| platform=web, state=owner | light | `DeskWorkspaceMembers/platform-web__state-owner.light.png` |
| platform=web, state=member | dark | `DeskWorkspaceMembers/platform-web__state-member.dark.png` |
| platform=web, state=member | light | `DeskWorkspaceMembers/platform-web__state-member.light.png` |
| platform=web, state=pending | dark | `DeskWorkspaceMembers/platform-web__state-pending.dark.png` |
| platform=web, state=pending | light | `DeskWorkspaceMembers/platform-web__state-pending.light.png` |
| platform=web, state=remove | dark | `DeskWorkspaceMembers/platform-web__state-remove.dark.png` |
| platform=web, state=remove | light | `DeskWorkspaceMembers/platform-web__state-remove.light.png` |
| platform=web, state=roleChange | dark | `DeskWorkspaceMembers/platform-web__state-roleChange.dark.png` |
| platform=web, state=roleChange | light | `DeskWorkspaceMembers/platform-web__state-roleChange.light.png` |
| platform=web, state=history | dark | `DeskWorkspaceMembers/platform-web__state-history.dark.png` |
| platform=web, state=history | light | `DeskWorkspaceMembers/platform-web__state-history.light.png` |
| platform=web, state=bots | dark | `DeskWorkspaceMembers/platform-web__state-bots.dark.png` |
| platform=web, state=bots | light | `DeskWorkspaceMembers/platform-web__state-bots.light.png` |

## Shared components

- **DeskShell** (theme={{theme}}, platform={{platform}}, bots=populated, workspaces=shared, workspaces-active=true)

## Token

`--danger`, `--elevation-modal`, `--elevation-overlay`, `--elevation-rest`, `--fg`, `--fg-bot-`, `--fg-muted`, `--fg-on-danger`, `--fg-on-popover`, `--fg-on-primary`, `--fg-on-tile-1`, `--fg-subtle`, `--fill-chip`, `--fill-primary`, `--fill-regular`, `--fill-scrim`, `--fill-segment`, `--fill-segment-on`, `--fill-selected`, `--fill-strong`, `--fill-switch-off`, `--fill-switch-on`, `--fill-switch-thumb`, `--font-sans`, `--line-control`, `--line-hair`, `--line-overlay`, `--line-overlay-divider`, `--line-well`, `--radius-capsule`, `--radius-card`, `--radius-inner`, `--radius-panel`, `--radius-row`, `--radius-tile`, `--status-attention`, `--surface-card`, `--surface-card-dim`, `--surface-ground`, `--surface-popover`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- component **DeskShell**
- section role=“dialog” aria-label=“Workspace settings: Payments” aria-modal=“true”
  - aside
    - h2 “Payments”
    - “Workspace settings”
    - nav aria-label=“Workspace settings”
      - each `{{nav}}` as `n`
        - a aria-current=“{{n.current}}” “{{n.name}}”
  - header
    - h3 “Members”
    - button aria-label=“Close Workspace settings” type=“button”
      - svg
  - main
    - p “Members create and edit. Guests view, comment, and review, but can’t edit.”
    - section aria-label=“People”
      - span role=“searchbox” aria-label=“{{filterLabel}}”
        - svg
        - “{{filterLabel}}”
      - div role=“tablist” aria-label=“Show”
        - each `{{segments}}` as `g`
          - button role=“tab” aria-selected=“{{g.selected}}” type=“button”
            - “{{g.name}}”
            - “{{g.count}}”
      - button type=“button”
        - svg
        - “Invite people”
      - if `{{showPeople}}`
        - ul
          - each `{{members}}` as `m`
            - li aria-label=“{{m.aria}}”
              - “{{m.letter}}”
              - “{{m.name}}”
              - if `{{m.isYou}}` “You”
              - “{{m.sub}}”
              - if `{{m.hasSelect}}`
                - button aria-label=“Role for {{m.name}}: {{m.role}}” aria-expanded=“{{m.selectOpen}}” type=“button”
                  - “{{m.role}}”
                  - svg
              - if `{{m.roleText}}` “{{m.role}}”
              - “{{m.joined}}”
              - if `{{isOwner}}`
                - if `{{m.hasMenu}}`
                  - button aria-label=“Actions for {{m.name}}” aria-expanded=“{{m.menuOpen}}” type=“button”
                    - svg
                - if `{{m.noMenu}}`
              - if `{{m.menuShown}}`
                - div role=“menu” aria-label=“Actions for {{m.name}}”
                  - button role=“menuitem” type=“button” “Make Owner…”
                  - div role=“separator”
                  - button role=“menuitem” type=“button” “Remove from Workspace…”
              - if `{{m.confirmShown}}`
                - div role=“alertdialog” aria-label=“Make {{m.name}} a Guest?”
                  - “Make {{m.name}} a Guest?”
                  - “{{m.name}} will no longer edit, and their 2 Bots leave this Workspace.”
                  - button type=“button” “Cancel”
                  - button type=“button” “Make Guest”
      - if `{{showPending}}`
        - h2 “Invitations”
        - ul
          - each `{{invites}}` as `v`
            - li aria-label=“{{v.aria}}”
              - svg
              - “{{v.email}}”
              - “Invited by {{v.by}} · {{v.role}}”
              - “{{v.expires}}”
              - button type=“button” “Resend”
              - button type=“button” “Revoke”
        - h2 “Access requests”
        - ul
          - li aria-label=“Priya Shah, Access request, 2 hours ago”
            - “P”
            - “Priya Shah”
            - “priya@example.com · asked 2 hours ago”
            - button aria-label=“Role for Priya Shah: Member” type=“button”
              - “Member”
              - svg
            - button type=“button” “Decline”
            - button type=“button” “Approve”
      - if `{{isMember}}`
        - p
          - svg
          - “Only Leen, the Owner, can change roles or remove people.”
    - if `{{isOwner}}`
      - section aria-label=“Invitations”
        - h2 “Invitations”
        - “Members can invite”
        - “Members can invite people and approve requests”
        - button role=“switch” aria-label=“Members can invite” aria-checked=“true” type=“button”
        - svg
        - “Invite link”
        - “Anyone with the link joins as a”
        - button aria-label=“Invite link role: Member” type=“button”
          - “Member”
          - svg
        - “· Never expires”
        - button type=“button” “Copy link”
        - button aria-label=“Invite link options” type=“button”
          - svg
        - button role=“switch” aria-label=“Invite link” aria-checked=“true” type=“button”
    - section aria-label=“Your Bots on this Workspace”
      - h2 “Your Bots on this Workspace”
      - button aria-expanded=“{{addOpenText}}” type=“button”
        - svg
        - “Add Bot”
      - if `{{addOpen}}`
        - div role=“menu” aria-label=“Add Bot to Payments”
          - each `{{addable}}` as `a`
            - button role=“menuitem” type=“button”
              - svg
              - “{{a.name}}”
              - “{{a.where}}”
      - “Accept delegations automatically”
      - “{{autoHint}}”
      - button role=“switch” aria-label=“Accept delegations automatically” aria-checked=“{{autoText}}” type=“button”
      - each `{{bots}}` as `b`
        - div aria-label=“{{b.aria}}”
          - svg
          - “{{b.name}}”
          - “{{b.where}}”
          - “{{b.tasks}}”
          - button type=“button” “Remove”
      - p “Members see your Bots in the delegation picker with their computer and online state. Removing a Bot stops its in-progress work here and clears its delegations.”
    - if `{{isOwner}}`
      - section aria-label=“Membership history”
        - button aria-expanded=“{{historyText}}” type=“button”
          - svg
          - “Membership history”
          - “Last 20 events”
        - if `{{historyOpen}}`
          - ol
            - each `{{history}}` as `h`
              - li
                - “{{h.letter}}”
                - “{{h.text}}”
                - “{{h.date}}”
  - if `{{removing}}`
    - div role=“alertdialog” aria-modal=“true”
      - h2 “Remove Ken from Payments?”
      - ul
        - each `{{consequences}}` as `c`
          - li “{{c}}”
      - “Ken’s 4 open Tasks”
      - button aria-label=“Ken’s 4 open Tasks: Leave without owner” type=“button”
        - “Leave without owner”
        - svg
      - button type=“button” “Cancel”
      - button type=“button” “Remove”

## Copy

### Template

- “Workspace settings: Payments”
- “Payments”
- “Workspace settings”
- “Members”
- “Close Workspace settings”
- “Members create and edit. Guests view, comment, and review, but can’t edit.”
- “People”
- “Show”
- “Invite people”
- “You”
- “Role for {{m.name}}: {{m.role}}”
- “Actions for {{m.name}}”
- “Make Owner…”
- “Remove from Workspace…”
- “Make {{m.name}} a Guest?”
- “{{m.name}} will no longer edit, and their 2 Bots leave this Workspace.”
- “Cancel”
- “Make Guest”
- “Invitations”
- “Invited by {{v.by}} · {{v.role}}”
- “Resend”
- “Revoke”
- “Access requests”
- “Priya Shah, Access request, 2 hours ago”
- “P”
- “Priya Shah”
- “priya@example.com · asked 2 hours ago”
- “Role for Priya Shah: Member”
- “Member”
- “Decline”
- “Approve”
- “Only Leen, the Owner, can change roles or remove people.”
- “Members can invite”
- “Members can invite people and approve requests”
- “Invite link”
- “Anyone with the link joins as a”
- “Invite link role: Member”
- “· Never expires”
- “Copy link”
- “Invite link options”
- “Your Bots on this Workspace”
- “Add Bot”
- “Add Bot to Payments”
- “Accept delegations automatically”
- “Remove”
- “Members see your Bots in the delegation picker with their computer and online state. Removing a Bot stops its in-progress work here and clears its delegations.”
- “Membership history”
- “Last 20 events”
- “Remove Ken from Payments?”
- “Ken’s 4 open Tasks”
- “Ken’s 4 open Tasks: Leave without owner”
- “Leave without owner”

### Script (default data and state-switched copy)

- “M”
- “General”
- “Members”
- “Statuses”
- “Labels”
- “All”
- “Guests”
- “Pending”
- “Leen”
- “L”
- “leen@example.com”
- “Owner”
- “Joined Oct 2 · created the Workspace”
- “Mei”
- “mei@example.com”
- “Member”
- “Joined Oct 3 · via invitation”
- “Ana”
- “A”
- “ana@example.com”
- “No Bots here”
- “Joined Dec 3 · via invite link”
- “Ken”
- “K”
- “ken@example.com”
- “Joined Nov 12 · via request”
- “Sam”
- “S”
- “sam@studio.dev”
- “Guest”
- “Joined Dec 5 · via invitation”
- “dana@example.com”
- “Expires in 6 days”
- “tomas@example.com”
- “Expires in 18 hours”
- “, invitation,”
- “Iris”
- “vps-tokyo · Online”
- “PR acceptance”
- “MacBook Pro · Offline”
- “Ada”
- “MacBook Pro · Online”
- “Sentry on-call”
- “Cloud computer · Online”
- “Ken invited tomas@example.com as a Guest”
- “Dec 9”
- “Sam joined as a Guest via invitation”
- “Dec 5”
- “R”
- “Rui was removed by Leen”
- “Ana joined via invite link”
- “Dec 3”
- “Leen turned on the invite link”
- “Dec 1”
- “Ken joined via request, approved by Mei”
- “Nov 12”
- “Mei joined via invitation from Leen”
- “Oct 3”
- “Leen created the Workspace”
- “Oct 2”
- “Ken loses access right away.”
- “Past comments stay, marked Former member.”
- “Filter by name or email”
- “Filter by name”
- “On: when another member delegates to your Bots here, work starts without asking you. It runs on your own model setup.”
- “Off: you get a Needs you request to accept or decline. Work your Bots do here runs on your own model setup.”
