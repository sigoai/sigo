<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · Transfer a Space (DeskSpaceTransfer)

- Source: [DeskSpaceTransfer.dc.html](../DeskSpaceTransfer.dc.html)
- Source hash: `sha256:c68e2be61744e02f`
- Page title: Desktop · Transfer a Space
- Group: Desktop / Web
- Preview size: 1440 × 900
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "light" |
| `platform` | enum | desktop / web | "desktop" |
| `state` | enum | all / send / receive / followUps | "all" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| platform=desktop, state=all / send / receive / followUps | desktop | not-started | 0 |
| platform=web, state=all / send / receive / followUps | web | not-started | 0 |

State screenshots (run `pnpm design:render DeskSpaceTransfer` into `docs/design/export/DeskSpaceTransfer/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| platform=desktop, state=all | dark | `DeskSpaceTransfer/platform-desktop__state-all.dark.png` |
| platform=desktop, state=all | light | `DeskSpaceTransfer/platform-desktop__state-all.light.png` |
| platform=desktop, state=send | dark | `DeskSpaceTransfer/platform-desktop__state-send.dark.png` |
| platform=desktop, state=send | light | `DeskSpaceTransfer/platform-desktop__state-send.light.png` |
| platform=desktop, state=receive | dark | `DeskSpaceTransfer/platform-desktop__state-receive.dark.png` |
| platform=desktop, state=receive | light | `DeskSpaceTransfer/platform-desktop__state-receive.light.png` |
| platform=desktop, state=followUps | dark | `DeskSpaceTransfer/platform-desktop__state-followUps.dark.png` |
| platform=desktop, state=followUps | light | `DeskSpaceTransfer/platform-desktop__state-followUps.light.png` |
| platform=web, state=all | dark | `DeskSpaceTransfer/platform-web__state-all.dark.png` |
| platform=web, state=all | light | `DeskSpaceTransfer/platform-web__state-all.light.png` |
| platform=web, state=send | dark | `DeskSpaceTransfer/platform-web__state-send.dark.png` |
| platform=web, state=send | light | `DeskSpaceTransfer/platform-web__state-send.light.png` |
| platform=web, state=receive | dark | `DeskSpaceTransfer/platform-web__state-receive.dark.png` |
| platform=web, state=receive | light | `DeskSpaceTransfer/platform-web__state-receive.light.png` |
| platform=web, state=followUps | dark | `DeskSpaceTransfer/platform-web__state-followUps.dark.png` |
| platform=web, state=followUps | light | `DeskSpaceTransfer/platform-web__state-followUps.light.png` |

## Shared components

- **DeskShell** (theme={{theme}}, platform={{platform}}, bots=populated, boards=shared, boards-active=true)

## Token

`--accent`, `--elevation-modal`, `--fg`, `--fg-muted`, `--fg-on-accent`, `--fill-regular`, `--fill-scrim`, `--fill-strong`, `--font-sans`, `--line-hair`, `--line-well`, `--radius-capsule`, `--radius-card`, `--radius-panel`, `--surface-card`, `--surface-ground`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- component **DeskShell**
- if `{{showSend}}`
  - “You · Space settings › General › Transfer”
  - section role=“dialog” aria-modal=“true”
    - h2 “Transfer Payments”
    - p “Pick the member who becomes its Owner. Payments will run on their plan, and you stay on as a Member.”
    - div role=“radiogroup” aria-label=“New Owner”
      - each `{{people}}` as `p`
        - div role=“radio” aria-checked=“{{p.checked}}”
          - “{{p.letter}}”
          - “{{p.name}}”
          - “{{p.sub}}”
    - p “Mei gets a request. Nothing changes until they accept, and nothing in the Space moves.”
    - button type=“button” “Cancel”
    - button type=“button” “Send request”
- if `{{showReceive}}`
  - “Mei · request in Inbox”
  - section role=“dialog” aria-modal=“true”
    - h2 “Become the Owner of Payments?”
    - p “zio-314 wants to make you the Owner. Payments will run on your plan, and zio-314 stays on as a Member.”
    - ul
      - each `{{impact}}` as `i`
        - li
          - “{{i.name}}”
          - “{{i.value}}”
    - p “Fits your Pro plan. If you later move to a smaller plan, you’ll choose which Spaces stay active.”
    - button type=“button” “Decline”
    - button type=“button” “Accept”
- if `{{showMore}}`
  - each `{{more}}` as `m`
    - “{{m.caption}}”
    - section role=“{{m.role}}” aria-label=“{{m.title}}”
      - “{{m.title}}”
      - “{{m.body}}”
      - if `{{m.hasSecondary}}`
        - button type=“button” “{{m.secondary}}”
      - button type=“button” “{{m.primary}}”

## Copy

### Template

- “You · Space settings › General › Transfer”
- “Transfer Payments”
- “Pick the member who becomes its Owner. Payments will run on their plan, and you stay on as a Member.”
- “New Owner”
- “Mei gets a request. Nothing changes until they accept, and nothing in the Space moves.”
- “Cancel”
- “Send request”
- “Mei · request in Inbox”
- “Become the Owner of Payments?”
- “zio-314 wants to make you the Owner. Payments will run on your plan, and zio-314 stays on as a Member.”
- “Fits your Pro plan. If you later move to a smaller plan, you’ll choose which Spaces stay active.”
- “Decline”
- “Accept”

### Script (default data and state-switched copy)

- “Mei”
- “M”
- “Member since Oct”
- “Leen”
- “L”
- “Member since Nov”
- “Ana”
- “A”
- “Invited · can’t take over until they join”
- “Spaces you own”
- “Members”
- “Active Tasks”
- “Storage”
- “You · after sending”
- “Waiting for Mei”
- “You asked Mei to take over Payments. Nothing changes until they accept.”
- “Cancel request”
- “You · Mei declined”
- “Mei declined”
- “You’re still the Owner of Payments. You can ask another member any time.”
- “OK”
- “Mei · their plan is too small”
- “Payments doesn’t fit your plan”
- “It has 8 members and your plan fits 3 per Space. Upgrade first, or decline.”
- “Upgrade to accept”
- “Decline”
- “You · Mei accepted”
- “Mei is now the Owner of Payments”
- “Payments runs on Mei’s plan. You’re a Member and keep your access.”
