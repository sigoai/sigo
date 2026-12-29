<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · Workspace settings · Members (DeskWorkspaceMembers)

- Source: [DeskWorkspaceMembers.dc.html](../DeskWorkspaceMembers.dc.html)
- Source hash: `sha256:243b6fa32d76d6a8`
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
| `state` | enum | owner / member / pending / menu / roleMenu / roleChange / remove / bots / history / many / offline | "owner" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| state=owner / member / pending / remove / roleChange / history, platform=desktop | desktop | partial | 0 |
| state=bots, platform=desktop | desktop | not-started | 0 |
| state=owner / member / pending / remove / roleChange / history, platform=web | web | partial | 0 |
| state=bots, platform=web | web | not-started | 0 |
| platform=desktop, state=menu / roleMenu / many | desktop | not-started | 0 |
| platform=web, state=menu / roleMenu / many | web | not-started | 0 |
| platform=desktop, state=offline | desktop | not-started | 0 |
| platform=web, state=offline | web | not-started | 0 |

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
| platform=desktop, state=menu | dark | `DeskWorkspaceMembers/platform-desktop__state-menu.dark.png` |
| platform=desktop, state=menu | light | `DeskWorkspaceMembers/platform-desktop__state-menu.light.png` |
| platform=desktop, state=roleMenu | dark | `DeskWorkspaceMembers/platform-desktop__state-roleMenu.dark.png` |
| platform=desktop, state=roleMenu | light | `DeskWorkspaceMembers/platform-desktop__state-roleMenu.light.png` |
| platform=desktop, state=many | dark | `DeskWorkspaceMembers/platform-desktop__state-many.dark.png` |
| platform=desktop, state=many | light | `DeskWorkspaceMembers/platform-desktop__state-many.light.png` |
| platform=web, state=menu | dark | `DeskWorkspaceMembers/platform-web__state-menu.dark.png` |
| platform=web, state=menu | light | `DeskWorkspaceMembers/platform-web__state-menu.light.png` |
| platform=web, state=roleMenu | dark | `DeskWorkspaceMembers/platform-web__state-roleMenu.dark.png` |
| platform=web, state=roleMenu | light | `DeskWorkspaceMembers/platform-web__state-roleMenu.light.png` |
| platform=web, state=many | dark | `DeskWorkspaceMembers/platform-web__state-many.dark.png` |
| platform=web, state=many | light | `DeskWorkspaceMembers/platform-web__state-many.light.png` |
| platform=desktop, state=offline | dark | `DeskWorkspaceMembers/platform-desktop__state-offline.dark.png` |
| platform=desktop, state=offline | light | `DeskWorkspaceMembers/platform-desktop__state-offline.light.png` |
| platform=web, state=offline | dark | `DeskWorkspaceMembers/platform-web__state-offline.dark.png` |
| platform=web, state=offline | light | `DeskWorkspaceMembers/platform-web__state-offline.light.png` |

## Shared components

- **DeskTaskList** (theme={{theme}}, platform={{platform}}, state=all)
- **MarkIcon** (theme={{theme}}, platform=desk, who=person, letter=P, size=22)
- **MarkIcon** (theme={{theme}}, platform=desk, who=person, letter={{p.letter}}, size=22)
- **MarkIcon** (theme={{theme}}, platform=desk, who=person, letter=D, size=22)
- **MarkIcon** (theme={{theme}}, platform=desk, who=sentry, letter=, size=14)
- **MarkIcon** (theme={{theme}}, platform=desk, who=iris, letter=, size=22)
- **MarkIcon** (theme={{theme}}, platform=desk, who=acceptance, letter=, size=22)

## Token

`--accent`, `--danger`, `--elevation-composer-focus`, `--elevation-modal`, `--elevation-overlay`, `--elevation-rest`, `--fg`, `--fg-disabled`, `--fg-muted`, `--fg-on-danger`, `--fg-on-popover`, `--fg-on-primary`, `--fg-on-tile-1`, `--fg-subtle`, `--fill-faint`, `--fill-hover`, `--fill-primary`, `--fill-regular`, `--fill-scrim`, `--fill-selected`, `--fill-strong`, `--fill-switch-off`, `--fill-switch-on`, `--fill-switch-thumb`, `--font-mono`, `--font-sans`, `--line`, `--line-control`, `--line-focus`, `--line-overlay`, `--line-overlay-divider`, `--line-well`, `--radius-capsule`, `--radius-card`, `--radius-panel`, `--radius-row`, `--radius-tile`, `--surface-canvas`, `--surface-float`, `--surface-pane`, `--surface-popover`, `--tile-1`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- component **DeskTaskList**
- section role=“dialog” aria-label=“Payments settings” aria-modal=“{{modal}}”
  - aside
    - if `{{isDesktop}}`
      - div role=“group” aria-label=“Window controls”
        - button aria-label=“Close Workspace settings” type=“button”
        - button aria-label=“Minimize” type=“button”
        - button aria-label=“Zoom” type=“button”
    - if `{{isWeb}}` “Workspace”
    - “P”
    - “Payments”
    - nav aria-label=“Workspace settings”
      - a → DeskWorkspaceGeneral
        - svg
        - “General”
      - a aria-current=“page” → DeskWorkspaceMembers
        - svg
        - “Members”
      - a → DeskWorkspaceStatuses
        - svg
        - “Statuses”
      - a → DeskWorkspaceLabels
        - svg
        - “Labels”
  - header
    - if `{{onHistory}}`
      - button aria-label=“Back to Members” type=“button”
        - svg
    - h1 “{{title}}”
    - if `{{canInvite}}`
      - button type=“button”
        - svg
        - “Invite”
    - if `{{isWeb}}`
      - button aria-label=“Close Workspace settings” type=“button”
        - svg
  - main
    - if `{{onHistory}}`
      - section aria-label=“History”
        - each `{{history}}` as `h`
          - “{{h.text}}”
          - “{{h.date}}”
    - if `{{onMembers}}`
      - if `{{offline}}`
        - p role=“status” “You are offline. You can change these when you are back.”
      - if `{{request}}`
        - div role=“status”
          - component **MarkIcon**
          - “Priya asks to join”
          - “priya@example.com, 2 hours ago. Joins as a Member”
          - button type=“button” “Decline”
          - button type=“button” “Approve”
      - section aria-label=“People”
        - if `{{many}}`
          - svg
          - “Find a person”
        - each `{{people}}` as `p`
          - component **MarkIcon**
          - “{{p.name}}”
          - if `{{p.you}}` “You”
          - “{{p.email}}”
          - if `{{p.fixed}}` “{{p.role}}”
          - if `{{p.canChange}}`
            - button aria-label=“Role of {{p.name}}: {{p.role}}” type=“button”
              - “{{p.role}}”
              - svg
            - if `{{p.roleMenu}}`
              - div role=“menu” aria-label=“Role of {{p.name}}”
                - button role=“menuitemradio” aria-checked=“true” type=“button”
                  - “Member”
                  - “Creates and changes things”
                  - svg
                - button role=“menuitemradio” aria-checked=“false” type=“button”
                  - “Guest”
                  - “Reads, comments and reviews”
          - if `{{p.canChange}}`
            - button aria-label=“More for {{p.name}}” type=“button”
              - svg
            - if `{{p.menu}}`
              - div role=“menu” aria-label=“{{p.name}}”
                - p “Joined Nov 12, 2 Bots work here”
                - button role=“menuitem” type=“button” “Make Owner…”
                - button role=“menuitem” type=“button” “Remove…”
        - if `{{many}}`
          - button type=“button” “Show 18 more”
      - if `{{changes}}`
        - section
          - h2 “Invited”
          - component **MarkIcon**
          - “dana@example.com”
          - “Ends in 6 days”
          - button aria-label=“More for dana@example.com” type=“button”
            - svg
        - section
          - h2 “Inviting”
          - label “Members can invite”
          - button role=“switch” aria-checked=“true” type=“button”
          - label “Invite link”
          - “Anyone who has it joins as a Member”
          - button type=“button” “Copy link”
          - button aria-label=“More for the invite link” type=“button”
            - svg
          - button role=“switch” aria-checked=“true” type=“button”
      - if `{{isMember}}`
        - section
          - h2
            - “Your Bots here”
            - button aria-label=“Add a Bot” type=“button”
              - svg
            - if `{{adding}}`
              - div role=“menu” aria-label=“Add a Bot”
                - button role=“menuitem” type=“button”
                  - component **MarkIcon**
                  - “Sentry on-call”
                - button role=“menuitem” type=“button”
                  - svg
                  - “New Bot…”
          - component **MarkIcon**
          - “Iris”
          - “Cloud computer”
          - “3 Tasks”
          - button aria-label=“More for Iris” type=“button”
            - svg
          - component **MarkIcon**
          - “PR acceptance”
          - “MacBook Pro”
          - “1 Task”
          - button aria-label=“More for PR acceptance” type=“button”
            - svg
          - label “Start without asking me”
          - “When someone hands them a Task. They use your models”
          - button role=“switch” aria-checked=“false” type=“button”
      - section
        - a
          - “History”
          - svg
  - if `{{removing}}`
    - div role=“alertdialog” aria-modal=“true”
      - h2 “Remove Ken from Payments?”
      - p “Ken loses access now, and the 2 Bots Ken brought stop working in it. Ken’s 4 open Tasks and all comments stay.”
      - button type=“button” “Cancel”
      - button type=“button”
        - “Remove”
        - kbd “⌘⏎”
  - if `{{toast}}`
    - div role=“status”
      - “{{toast.text}}”
      - “{{toast.more}}”
      - if `{{toast.undo}}`
        - button type=“button”
          - “Undo”
          - “⌘Z”
      - button aria-label=“Close message” type=“button”
        - svg

## Copy

### Template

- “Payments settings”
- “Window controls”
- “Close Workspace settings”
- “Minimize”
- “Zoom”
- “Workspace”
- “P”
- “Payments”
- “Workspace settings”
- “General”
- “Members”
- “Statuses”
- “Labels”
- “Back to Members”
- “Invite”
- “History”
- “You are offline. You can change these when you are back.”
- “Priya asks to join”
- “priya@example.com, 2 hours ago. Joins as a Member”
- “Decline”
- “Approve”
- “People”
- “Find a person”
- “You”
- “Role of {{p.name}}: {{p.role}}”
- “Role of {{p.name}}”
- “Member”
- “Creates and changes things”
- “Guest”
- “Reads, comments and reviews”
- “More for {{p.name}}”
- “Joined Nov 12, 2 Bots work here”
- “Make Owner…”
- “Remove…”
- “Show 18 more”
- “Invited”
- “dana@example.com”
- “Ends in 6 days”
- “More for dana@example.com”
- “Inviting”
- “Members can invite”
- “Invite link”
- “Anyone who has it joins as a Member”
- “Copy link”
- “More for the invite link”
- “Your Bots here”
- “Add a Bot”
- “Sentry on-call”
- “New Bot…”
- “Iris”
- “Cloud computer”
- “3 Tasks”
- “More for Iris”
- “PR acceptance”
- “MacBook Pro”
- “1 Task”
- “More for PR acceptance”
- “Start without asking me”
- “When someone hands them a Task. They use your models”
- “Remove Ken from Payments?”
- “Ken loses access now, and the 2 Bots Ken brought stop working in it. Ken’s 4 open Tasks and all comments stay.”
- “Cancel”
- “Remove”
- “⌘⏎”
- “Undo”
- “⌘Z”
- “Close message”

### Script (default data and state-switched copy)

- “Leen”
- “Owner”
- “Ana”
- “Member”
- “Ken”
- “Guest”
- “Mei”
- “Sam”
- “Konstantin Papadimitriou-Vandenberghe”
- “Lucia”
- “Marta”
- “zio@example.com”
- “konstantin.papadimitriou-vandenberghe@payments.example.com”
- “@example.com”
- “History”
- “Members”
- “Ken is a Guest now”
- “Ken reads and comments. The 2 Bots Ken brought have left”
- “Leen invited dana@example.com”
- “Dec 22”
- “Sam joined as a Guest”
- “Dec 5”
- “Ana joined with the invite link”
- “Dec 3”
- “Leen turned on the invite link”
- “Dec 1”
- “Ken joined, Mei approved it”
- “Nov 12”
- “zio-314 joined”
- “Oct 14”
- “Mei joined”
- “Oct 3”
- “Leen created Payments”
- “Oct 2”
