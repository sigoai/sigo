<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · Space settings · Members (DeskBoardMembers)

- Source: [DeskBoardMembers.dc.html](../DeskBoardMembers.dc.html)
- Source hash: `sha256:a46e3373de5fa8b7`
- Page title: Desktop · Space settings · Members
- Group: Desktop / Web
- Preview size: 1440 × 900
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "light" |
| `platform` | enum | desktop / web | "desktop" |
| `state` | enum | owner / member / invite / remove / bots | "owner" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Deviations |
| --- | --- | --- | --- |
| state=owner / member / invite / remove / bots, platform=desktop | desktop | not-started | 0 |
| state=owner / member / invite / remove / bots, platform=web | web | not-started | 0 |

State screenshots (run `pnpm design:render DeskBoardMembers` into `docs/design/export/DeskBoardMembers/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| platform=desktop, state=owner | dark | `DeskBoardMembers/platform-desktop__state-owner.dark.png` |
| platform=desktop, state=owner | light | `DeskBoardMembers/platform-desktop__state-owner.light.png` |
| platform=desktop, state=member | dark | `DeskBoardMembers/platform-desktop__state-member.dark.png` |
| platform=desktop, state=member | light | `DeskBoardMembers/platform-desktop__state-member.light.png` |
| platform=desktop, state=invite | dark | `DeskBoardMembers/platform-desktop__state-invite.dark.png` |
| platform=desktop, state=invite | light | `DeskBoardMembers/platform-desktop__state-invite.light.png` |
| platform=desktop, state=remove | dark | `DeskBoardMembers/platform-desktop__state-remove.dark.png` |
| platform=desktop, state=remove | light | `DeskBoardMembers/platform-desktop__state-remove.light.png` |
| platform=desktop, state=bots | dark | `DeskBoardMembers/platform-desktop__state-bots.dark.png` |
| platform=desktop, state=bots | light | `DeskBoardMembers/platform-desktop__state-bots.light.png` |
| platform=web, state=owner | dark | `DeskBoardMembers/platform-web__state-owner.dark.png` |
| platform=web, state=owner | light | `DeskBoardMembers/platform-web__state-owner.light.png` |
| platform=web, state=member | dark | `DeskBoardMembers/platform-web__state-member.dark.png` |
| platform=web, state=member | light | `DeskBoardMembers/platform-web__state-member.light.png` |
| platform=web, state=invite | dark | `DeskBoardMembers/platform-web__state-invite.dark.png` |
| platform=web, state=invite | light | `DeskBoardMembers/platform-web__state-invite.light.png` |
| platform=web, state=remove | dark | `DeskBoardMembers/platform-web__state-remove.dark.png` |
| platform=web, state=remove | light | `DeskBoardMembers/platform-web__state-remove.light.png` |
| platform=web, state=bots | dark | `DeskBoardMembers/platform-web__state-bots.dark.png` |
| platform=web, state=bots | light | `DeskBoardMembers/platform-web__state-bots.light.png` |

## Shared components

- **DeskShell** (theme={{theme}}, platform={{platform}}, bots=populated, boards=shared, boards-active=true)

## Token

`--accent`, `--danger`, `--elevation-modal`, `--elevation-overlay`, `--elevation-rest`, `--fg`, `--fg-bot-`, `--fg-disabled`, `--fg-muted`, `--fg-on-accent`, `--fg-on-danger`, `--fg-on-popover`, `--fg-on-tile-1`, `--fg-subtle`, `--fill-regular`, `--fill-scrim`, `--fill-selected`, `--fill-strong`, `--fill-switch-off`, `--fill-switch-on`, `--fill-switch-thumb`, `--font-sans`, `--line-focus`, `--line-hair`, `--line-overlay`, `--line-well`, `--line-well-focus`, `--radius-capsule`, `--radius-card`, `--radius-inner`, `--radius-panel`, `--radius-row`, `--radius-tile`, `--status-attention`, `--surface-card`, `--surface-card-dim`, `--surface-ground`, `--surface-popover`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- component **DeskShell**
- section role=“dialog” aria-label=“Space settings: Payments” aria-modal=“true”
  - aside
    - h2 “Payments”
    - “Space settings”
    - nav aria-label=“Space settings”
      - each `{{nav}}` as `n`
        - a aria-current=“{{n.current}}” “{{n.name}}”
  - header
    - h3 “Members”
    - button aria-label=“Close Space settings” type=“button”
      - svg
  - main
    - p “Members see every Task and published evidence on this Space. Owners manage members, invitations, and Space settings.”
    - if `{{isMember}}`
      - p
        - svg
        - “Only Space Owners can invite people, change roles, or remove members. You manage your own Bots below.”
    - section aria-label=“Members”
      - h2 “3 members”
      - if `{{canEdit}}`
        - button type=“button”
          - svg
          - “Invite people”
      - ul
        - each `{{members}}` as `m`
          - li aria-label=“{{m.aria}}”
            - “{{m.letter}}”
            - “{{m.name}}”
            - “{{m.sub}}”
            - if `{{canEdit}}`
              - button aria-label=“Role for {{m.name}}: {{m.role}}” type=“button”
                - “{{m.role}}”
                - svg
            - if `{{isMember}}` “{{m.role}}”
            - “{{m.joined}}”
            - if `{{canEdit}}`
              - button aria-label=“Actions for {{m.name}}” type=“button”
                - svg
      - p “A Space always keeps at least one Owner: the last Owner can’t be removed or made a Member. To leave, use General.”
    - section aria-label=“Pending invitations”
      - h2 “Pending invitations”
      - ul
        - each `{{invites}}` as `v`
          - li aria-label=“{{v.aria}}”
            - svg
            - “{{v.name}}”
            - “Invited by {{v.by}} · joins as Member”
            - “{{v.expires}}”
            - if `{{canEdit}}`
              - button type=“button” “Revoke”
    - section aria-label=“Your Bots on this Space”
      - h2 “Your Bots on this Space”
      - button aria-expanded=“{{addOpenText}}” type=“button”
        - svg
        - “Add Bot”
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
  - if `{{addOpen}}`
    - div role=“menu” aria-label=“Add Bot to Payments”
      - each `{{addable}}` as `a`
        - button role=“menuitem” type=“button”
          - svg
          - “{{a.name}}”
          - “{{a.where}}”
  - if `{{inviting}}`
    - div role=“dialog” aria-modal=“true”
      - h2 “Invite people to Payments”
      - “Sigo accounts”
      - span role=“combobox” aria-label=“Username or email of a Sigo account” aria-expanded=“false”
        - “P”
        - “priya”
        - svg role=“img” aria-label=“Remove priya”
        - “rui@”
      - “Enter a username or email. They join as Members; each invitation works once and expires in 7 days.”
      - div role=“note”
        - svg
        - “Members see every Task and published evidence on the Space, including existing ones. Your Bot conversations, terminals, and computers stay private.”
      - button type=“button” “Cancel”
      - button type=“button” “Send invitations”
  - if `{{removing}}`
    - div role=“alertdialog” aria-modal=“true”
      - h2 “Remove Leen from Payments?”
      - p “Leen loses access right away. Their name stays on past comments and decisions as Former member.”
      - p
        - “Their Bot Ada leaves the Space too. Its in-progress work on”
        - “PAY-41”
        - “stops and stays in the timeline, and its 2 Tasks lose their delegate.”
      - button type=“button” “Cancel”
      - button type=“button” “Remove member”

## Copy

### Template

- “Space settings: Payments”
- “Payments”
- “Space settings”
- “Members”
- “Close Space settings”
- “Members see every Task and published evidence on this Space. Owners manage members, invitations, and Space settings.”
- “Only Space Owners can invite people, change roles, or remove members. You manage your own Bots below.”
- “3 members”
- “Invite people”
- “Role for {{m.name}}: {{m.role}}”
- “Actions for {{m.name}}”
- “A Space always keeps at least one Owner: the last Owner can’t be removed or made a Member. To leave, use General.”
- “Pending invitations”
- “Invited by {{v.by}} · joins as Member”
- “Revoke”
- “Your Bots on this Space”
- “Add Bot”
- “Accept delegations automatically”
- “Remove”
- “Members see your Bots in the delegation picker with their computer and online state. Removing a Bot stops its in-progress work here and clears its delegations.”
- “Add Bot to Payments”
- “Invite people to Payments”
- “Sigo accounts”
- “Username or email of a Sigo account”
- “P”
- “priya”
- “Remove priya”
- “rui@”
- “Enter a username or email. They join as Members; each invitation works once and expires in 7 days.”
- “Members see every Task and published evidence on the Space, including existing ones. Your Bot conversations, terminals, and computers stay private.”
- “Cancel”
- “Send invitations”
- “Remove Leen from Payments?”
- “Leen loses access right away. Their name stays on past comments and decisions as Former member.”
- “Their Bot Ada leaves the Space too. Its in-progress work on”
- “PAY-41”
- “stops and stays in the timeline, and its 2 Tasks lose their delegate.”
- “Remove member”

### Script (default data and state-switched copy)

- “M”
- “General”
- “Members”
- “Statuses”
- “Labels”
- “zio-314 (you)”
- “Leen (you)”
- “Z”
- “@zio-314 · 2 Bots here”
- “Owner”
- “Oct 2”
- “Mei”
- “@mei · no Bots here”
- “Leen”
- “L”
- “@leen · 1 Bot here: Ada”
- “Member”
- “Oct 3”
- “, joined”
- “Expires in 6 days”
- “Expires in 1 day”
- “, invitation,”
- “Iris”
- “vps-tokyo · Online”
- “PR acceptance”
- “MacBook Pro · Offline”
- “Ada”
- “MacBook Pro · Online”
- “Sentry on-call”
- “Cloud computer · Online”
- “On: when another member delegates to your Bots here, work starts without asking you. It draws on your platform allowance.”
- “Off: you get a Needs you request to accept or decline. Work your Bots do here draws on your platform allowance.”
