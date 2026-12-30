<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · Members · Lark verification (DeskLarkMembers)

- Source: [DeskLarkMembers.dc.html](../DeskLarkMembers.dc.html)
- Source hash: `sha256:0a80d872b7bbadf4`
- Page title: Desktop · Members · Lark verification
- Group: Desktop / Web
- Preview size: 1440 × 900
- Theme: light / dark

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | light / dark | "light" |
| `platform` | enum | desktop / web | "desktop" |
| `state` | enum | owner / member / paused / actions / reassign / assigned / remove / removed / restored / promote / transfer / approved | "owner" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| platform=desktop, state=owner / member / paused / actions / reassign / assigned / remove / removed / restored / promote / transfer / approved | desktop | not-started | 0 |
| platform=web, state=owner / member / paused / actions / reassign / assigned / remove / removed / restored / promote / transfer / approved | web | not-started | 0 |

State screenshots (run `pnpm design:render DeskLarkMembers` into `docs/design/export/DeskLarkMembers/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| platform=desktop, state=owner | light | `DeskLarkMembers/platform-desktop__state-owner.light.png` |
| platform=desktop, state=owner | dark | `DeskLarkMembers/platform-desktop__state-owner.dark.png` |
| platform=desktop, state=member | light | `DeskLarkMembers/platform-desktop__state-member.light.png` |
| platform=desktop, state=member | dark | `DeskLarkMembers/platform-desktop__state-member.dark.png` |
| platform=desktop, state=paused | light | `DeskLarkMembers/platform-desktop__state-paused.light.png` |
| platform=desktop, state=paused | dark | `DeskLarkMembers/platform-desktop__state-paused.dark.png` |
| platform=desktop, state=actions | light | `DeskLarkMembers/platform-desktop__state-actions.light.png` |
| platform=desktop, state=actions | dark | `DeskLarkMembers/platform-desktop__state-actions.dark.png` |
| platform=desktop, state=reassign | light | `DeskLarkMembers/platform-desktop__state-reassign.light.png` |
| platform=desktop, state=reassign | dark | `DeskLarkMembers/platform-desktop__state-reassign.dark.png` |
| platform=desktop, state=assigned | light | `DeskLarkMembers/platform-desktop__state-assigned.light.png` |
| platform=desktop, state=assigned | dark | `DeskLarkMembers/platform-desktop__state-assigned.dark.png` |
| platform=desktop, state=remove | light | `DeskLarkMembers/platform-desktop__state-remove.light.png` |
| platform=desktop, state=remove | dark | `DeskLarkMembers/platform-desktop__state-remove.dark.png` |
| platform=desktop, state=removed | light | `DeskLarkMembers/platform-desktop__state-removed.light.png` |
| platform=desktop, state=removed | dark | `DeskLarkMembers/platform-desktop__state-removed.dark.png` |
| platform=desktop, state=restored | light | `DeskLarkMembers/platform-desktop__state-restored.light.png` |
| platform=desktop, state=restored | dark | `DeskLarkMembers/platform-desktop__state-restored.dark.png` |
| platform=desktop, state=promote | light | `DeskLarkMembers/platform-desktop__state-promote.light.png` |
| platform=desktop, state=promote | dark | `DeskLarkMembers/platform-desktop__state-promote.dark.png` |
| platform=desktop, state=transfer | light | `DeskLarkMembers/platform-desktop__state-transfer.light.png` |
| platform=desktop, state=transfer | dark | `DeskLarkMembers/platform-desktop__state-transfer.dark.png` |
| platform=desktop, state=approved | light | `DeskLarkMembers/platform-desktop__state-approved.light.png` |
| platform=desktop, state=approved | dark | `DeskLarkMembers/platform-desktop__state-approved.dark.png` |
| platform=web, state=owner | light | `DeskLarkMembers/platform-web__state-owner.light.png` |
| platform=web, state=owner | dark | `DeskLarkMembers/platform-web__state-owner.dark.png` |
| platform=web, state=member | light | `DeskLarkMembers/platform-web__state-member.light.png` |
| platform=web, state=member | dark | `DeskLarkMembers/platform-web__state-member.dark.png` |
| platform=web, state=paused | light | `DeskLarkMembers/platform-web__state-paused.light.png` |
| platform=web, state=paused | dark | `DeskLarkMembers/platform-web__state-paused.dark.png` |
| platform=web, state=actions | light | `DeskLarkMembers/platform-web__state-actions.light.png` |
| platform=web, state=actions | dark | `DeskLarkMembers/platform-web__state-actions.dark.png` |
| platform=web, state=reassign | light | `DeskLarkMembers/platform-web__state-reassign.light.png` |
| platform=web, state=reassign | dark | `DeskLarkMembers/platform-web__state-reassign.dark.png` |
| platform=web, state=assigned | light | `DeskLarkMembers/platform-web__state-assigned.light.png` |
| platform=web, state=assigned | dark | `DeskLarkMembers/platform-web__state-assigned.dark.png` |
| platform=web, state=remove | light | `DeskLarkMembers/platform-web__state-remove.light.png` |
| platform=web, state=remove | dark | `DeskLarkMembers/platform-web__state-remove.dark.png` |
| platform=web, state=removed | light | `DeskLarkMembers/platform-web__state-removed.light.png` |
| platform=web, state=removed | dark | `DeskLarkMembers/platform-web__state-removed.dark.png` |
| platform=web, state=restored | light | `DeskLarkMembers/platform-web__state-restored.light.png` |
| platform=web, state=restored | dark | `DeskLarkMembers/platform-web__state-restored.dark.png` |
| platform=web, state=promote | light | `DeskLarkMembers/platform-web__state-promote.light.png` |
| platform=web, state=promote | dark | `DeskLarkMembers/platform-web__state-promote.dark.png` |
| platform=web, state=transfer | light | `DeskLarkMembers/platform-web__state-transfer.light.png` |
| platform=web, state=transfer | dark | `DeskLarkMembers/platform-web__state-transfer.dark.png` |
| platform=web, state=approved | light | `DeskLarkMembers/platform-web__state-approved.light.png` |
| platform=web, state=approved | dark | `DeskLarkMembers/platform-web__state-approved.dark.png` |

## Shared components

- **DeskTaskList** (theme={{theme}}, platform={{platform}}, state=all)
- **MarkIcon** (theme={{theme}}, platform=desk, who=person, letter={{person.letter}}, size=22)
- **MarkIcon** (theme={{theme}}, platform=desk, who=person, letter=D, size=22)
- **MarkIcon** (theme={{theme}}, platform=desk, who=person, letter={{person.letter}}, size=22)

## Token

`--danger`, `--elevation-modal`, `--elevation-overlay`, `--elevation-rest`, `--fg`, `--fg-disabled`, `--fg-muted`, `--fg-on-danger`, `--fg-on-popover`, `--fg-on-primary`, `--fg-on-tile-1`, `--fg-subtle`, `--fill-faint`, `--fill-hover`, `--fill-primary`, `--fill-regular`, `--fill-scrim`, `--fill-selected`, `--fill-switch-off`, `--fill-switch-on`, `--fill-switch-thumb`, `--font-mono`, `--font-sans`, `--line`, `--line-control`, `--line-focus`, `--line-overlay`, `--line-well`, `--radius-capsule`, `--radius-card`, `--radius-panel`, `--radius-row`, `--radius-tile`, `--surface-canvas`, `--surface-float`, `--surface-pane`, `--surface-popover`, `--tile-1`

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
      - a aria-current=“page” → DeskLarkMembers
        - svg
        - “Members”
      - a → DeskWorkspaceStatuses
        - svg
        - “Statuses”
      - a → DeskWorkspaceLabels
        - svg
        - “Labels”
      - if `{{owner}}`
        - a → DeskLarkVerification
          - svg
          - “Lark”
  - header
    - h1 “Members”
    - if `{{isWeb}}`
      - button aria-label=“Close Workspace settings” type=“button”
        - svg
  - main
    - if `{{notice}}`
      - div role=“status”
        - “{{notice}}”
        - p “{{detail}}”
        - if `{{canReassign}}`
          - button type=“button” “Reassign Tasks…”
    - if `{{request}}`
      - “Priya asked to join Payments”
      - “Verified with Acme in Lark. Joins as a Member.”
      - button type=“button” “Decline”
      - button type=“button” “Approve”
    - section aria-label=“People”
      - each `{{people}}` as `person`
        - component **MarkIcon**
        - “{{person.name}}”
        - if `{{person.you}}` “You”
        - “{{person.role}}”
        - “{{person.status}}”
        - “{{person.deadline}}”
        - if `{{person.menu}}`
          - button aria-label=“More for {{person.name}}” type=“button”
            - svg
          - if `{{person.open}}`
            - div role=“menu” aria-label=“Ken”
              - p “4 open Tasks”
              - button role=“menuitem” type=“button” “Reassign Tasks…”
              - button role=“menuitem” type=“button” “Remove…”
    - if `{{owner}}`
      - section aria-label=“Invitations”
        - h2 “Invitations”
        - component **MarkIcon**
        - “dana@example.com”
        - “Ends in 6 days”
        - “Invite link”
        - “New Members verify before joining”
  - if `{{dialog}}`
    - section role=“dialog” aria-modal=“true”
      - h2 “{{title}}”
      - p “{{body}}”
      - if `{{assign}}`
        - div role=“radiogroup” aria-label=“New assignee”
          - each `{{choices}}` as `person`
            - button role=“radio” aria-checked=“{{person.selected}}” type=“button”
              - component **MarkIcon**
              - “{{person.name}}”
      - button type=“button” “Cancel”
      - button type=“button”
        - “{{action}}”
        - kbd “⌘⏎”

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
- “Lark”
- “Reassign Tasks…”
- “Priya asked to join Payments”
- “Verified with Acme in Lark. Joins as a Member.”
- “Decline”
- “Approve”
- “People”
- “You”
- “More for {{person.name}}”
- “Ken”
- “4 open Tasks”
- “Remove…”
- “Invitations”
- “dana@example.com”
- “Ends in 6 days”
- “Invite link”
- “New Members verify before joining”
- “New assignee”
- “Cancel”
- “⌘⏎”

### Script (default data and state-switched copy)

- “By Dec 30, 9:41 AM”
- “Leen”
- “Mei”
- “Ana”
- “Ken”
- “Sam”
- “Priya”
- “Owner”
- “Guest”
- “Member”
- “Exempt”
- “Paused”
- “Pending verification”
- “Verified”
- “Ken missed the Lark deadline. Access is paused.”
- “You assigned Ken’s 4 open Tasks to Mei.”
- “You removed Ken from Payments.”
- “Ken verified with Lark and can use Payments again.”
- “Priya joined Payments as a Member.”
- “Reassign Ken’s 4 open Tasks?”
- “Choose a Member who can use Payments now.”
- “Assign to Mei”
- “Remove Ken from Payments?”
- “Ken loses membership and cannot return by verifying. Ken’s Tasks and comments stay.”
- “Remove”
- “Make Sam a Member?”
- “Sam will have 7 days to verify with Lark. After that, access pauses until Sam verifies.”
- “Make Member”
- “Make Mei the Owner?”
- “Mei becomes exempt. You become a Member and have 7 days to verify with Lark if you have not already.”
- “Transfer ownership”
- “Offline devices keep their local copy until they reconnect.”
- “set-btn danger”
- “set-btn main”
