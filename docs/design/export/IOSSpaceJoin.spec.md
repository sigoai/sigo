<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# iOS · Join a Space (IOSSpaceJoin)

- Source: [IOSSpaceJoin.dc.html](../IOSSpaceJoin.dc.html)
- Source hash: `sha256:159bc84467b311ae`
- Page title: Sigo iOS Join a Space
- Group: iOS
- Preview size: 390 × 844
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `state` | enum | ready / otherAccount / upgrade / expired / removed | "ready" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| state=ready / otherAccount / upgrade / expired / removed | ios | not-started | 0 |

State screenshots (run `pnpm design:render IOSSpaceJoin` into `docs/design/export/IOSSpaceJoin/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| state=ready | dark | `IOSSpaceJoin/state-ready.dark.png` |
| state=ready | light | `IOSSpaceJoin/state-ready.light.png` |
| state=otherAccount | dark | `IOSSpaceJoin/state-otherAccount.dark.png` |
| state=otherAccount | light | `IOSSpaceJoin/state-otherAccount.light.png` |
| state=upgrade | dark | `IOSSpaceJoin/state-upgrade.dark.png` |
| state=upgrade | light | `IOSSpaceJoin/state-upgrade.light.png` |
| state=expired | dark | `IOSSpaceJoin/state-expired.dark.png` |
| state=expired | light | `IOSSpaceJoin/state-expired.light.png` |
| state=removed | dark | `IOSSpaceJoin/state-removed.dark.png` |
| state=removed | light | `IOSSpaceJoin/state-removed.light.png` |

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
  - if `{{showSpace}}`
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
    - p “You'll see every Task, Page, Design, and published evidence here, including what already exists.”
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
- “You'll see every Task, Page, Design, and published evidence here, including what already exists.”

### Script (default data and state-switched copy)

- “Leen invited you to join Payments as a Member”
- “This invitation expired”
- “You no longer have access to Payments”
- “Ask Leen for a new one.”
- “This invitation was sent to mei@example.com. You're signed in as mei.w@gmail.com.”
- “You're already a member of Design Crit. On Free, you can join one other Space as a Member.”
- “Join Payments”
- “Join as mei.w@gmail.com”
- “Upgrade to join”
- “Request access”
- “Go to Inbox”
- “Decline”
- “Use another account”
- “Not now”
- “L”
- “K”
- “A”
