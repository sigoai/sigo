<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# iOS · Join a Workspace (IOSWorkspaceJoin)

- Source: [IOSWorkspaceJoin.dc.html](../IOSWorkspaceJoin.dc.html)
- Source hash: `sha256:c0b7053f422aaa1b`
- Page title: Sigo iOS Join a Workspace
- Group: iOS
- Preview size: 390 × 844
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `state` | enum | ready / otherAccount / upgrade / joinLimit / expired / removed | "ready" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| state=ready / otherAccount / upgrade / joinLimit / expired / removed | ios | implemented | 1 |

State screenshots (run `pnpm design:render IOSWorkspaceJoin` into `docs/design/export/IOSWorkspaceJoin/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| state=ready | dark | `IOSWorkspaceJoin/state-ready.dark.png` |
| state=ready | light | `IOSWorkspaceJoin/state-ready.light.png` |
| state=otherAccount | dark | `IOSWorkspaceJoin/state-otherAccount.dark.png` |
| state=otherAccount | light | `IOSWorkspaceJoin/state-otherAccount.light.png` |
| state=upgrade | dark | `IOSWorkspaceJoin/state-upgrade.dark.png` |
| state=upgrade | light | `IOSWorkspaceJoin/state-upgrade.light.png` |
| state=joinLimit | dark | `IOSWorkspaceJoin/state-joinLimit.dark.png` |
| state=joinLimit | light | `IOSWorkspaceJoin/state-joinLimit.light.png` |
| state=expired | dark | `IOSWorkspaceJoin/state-expired.dark.png` |
| state=expired | light | `IOSWorkspaceJoin/state-expired.light.png` |
| state=removed | dark | `IOSWorkspaceJoin/state-removed.dark.png` |
| state=removed | light | `IOSWorkspaceJoin/state-removed.light.png` |

## Shared components

Does not reference shared components.

## Token

`--accent`, `--accent-dim`, `--fg`, `--fg-muted`, `--fg-on-accent`, `--fg-on-tile-1`, `--fg-subtle`, `--fill-regular`, `--fill-scrim`, `--fill-strong`, `--status-active`, `--status-active-dim`, `--surface-card`, `--surface-grouped`, `--surface-modal`, `--tile-1`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- “Inbox”
- section role=“dialog” aria-label=“{{heading}}” aria-modal=“true”
  - button aria-label=“Close” type=“button”
    - svg
  - if `{{showWorkspace}}`
    - “P”
    - “Payments”
  - if `{{showGlyph}}`
    - if `{{isExpired}}`
      - svg
    - if `{{isRemoved}}`
      - svg
  - h1 “{{heading}}”
  - if `{{hasSub}}`
    - p “{{sub}}”
  - if `{{showPeople}}`
    - each `{{avatars}}` as `p` “{{p.letter}}”
    - “Leen, Ken, and 3 others are here”
  - if `{{showNotice}}`
    - div role=“status”
      - svg
      - p “{{notice}}”
  - if `{{showDisclosure}}`
    - p “You'll see every Task, Document, Design, and published evidence here, including what already exists.”
  - button type=“button” “{{primary}}”
  - if `{{hasSecondary}}`
    - button type=“button” “{{secondary}}”

## Copy

### Template

- “Inbox”
- “Close”
- “P”
- “Payments”
- “Leen, Ken, and 3 others are here”
- “You'll see every Task, Document, Design, and published evidence here, including what already exists.”

### Script (default data and state-switched copy)

- “Leen invited you to join Payments as a Member”
- “This invitation expired”
- “You no longer have access to Payments”
- “Ask Leen for a new one.”
- “This invitation was sent to mei@example.com. You're signed in as mei.w@gmail.com.”
- “You're already a member of Design Crit. On Free, you can join one other Workspace as a Member.”
- “You're already a member of Design Crit. On Free, you can join one other Workspace as a Member. You can't buy a plan yet. Ask Leen to invite you as a Guest instead, which is always free.”
- “Join Payments”
- “Join as mei.w@gmail.com”
- “Upgrade to join”
- “Go to Inbox”
- “Request access”
- “Decline”
- “Use another account”
- “Not now”
- “L”
- “K”
- “A”
