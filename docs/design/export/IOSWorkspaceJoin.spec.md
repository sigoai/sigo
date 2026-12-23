<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# iOS · Join a Workspace (IOSWorkspaceJoin)

- Source: [IOSWorkspaceJoin.dc.html](../IOSWorkspaceJoin.dc.html)
- Source hash: `sha256:d1f384e0ea9527b5`
- Page title: iOS · Join a Workspace
- Group: iOS
- Preview size: 390 × 844
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `state` | enum | ready / joining / failed / otherAccount / upgrade / expired / asked / removed | "ready" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| state=ready / otherAccount / upgrade / expired / removed | ios | partial | 0 |
| state=joining / failed / asked | ios | not-started | 0 |

State screenshots (run `pnpm design:render IOSWorkspaceJoin` into `docs/design/export/IOSWorkspaceJoin/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| state=ready | dark | `IOSWorkspaceJoin/state-ready.dark.png` |
| state=ready | light | `IOSWorkspaceJoin/state-ready.light.png` |
| state=otherAccount | dark | `IOSWorkspaceJoin/state-otherAccount.dark.png` |
| state=otherAccount | light | `IOSWorkspaceJoin/state-otherAccount.light.png` |
| state=upgrade | dark | `IOSWorkspaceJoin/state-upgrade.dark.png` |
| state=upgrade | light | `IOSWorkspaceJoin/state-upgrade.light.png` |
| state=expired | dark | `IOSWorkspaceJoin/state-expired.dark.png` |
| state=expired | light | `IOSWorkspaceJoin/state-expired.light.png` |
| state=removed | dark | `IOSWorkspaceJoin/state-removed.dark.png` |
| state=removed | light | `IOSWorkspaceJoin/state-removed.light.png` |
| state=joining | dark | `IOSWorkspaceJoin/state-joining.dark.png` |
| state=joining | light | `IOSWorkspaceJoin/state-joining.light.png` |
| state=failed | dark | `IOSWorkspaceJoin/state-failed.dark.png` |
| state=failed | light | `IOSWorkspaceJoin/state-failed.light.png` |
| state=asked | dark | `IOSWorkspaceJoin/state-asked.dark.png` |
| state=asked | light | `IOSWorkspaceJoin/state-asked.light.png` |

## Shared components

- **IOSInbox** (theme={{theme}}, state={{behind}})
- **MarkIcon** (theme={{theme}}, platform=ios, who=person, letter={{p.letter}}, size=32)

## Token

`--danger`, `--fg`, `--fg-muted`, `--fg-on-primary`, `--fill-primary`, `--fill-scrim`, `--fill-strong`, `--surface-grouped`, `--surface-modal`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- component **IOSInbox**
- section role=“dialog” aria-label=“{{title}}” aria-modal=“true”
  - header
    - h1 “{{title}}”
    - button aria-label=“Close” type=“button”
      - svg
  - p “{{text}}”
  - if `{{people}}`
    - each `{{people}}` as `p`
      - component **MarkIcon**
    - “Leen, Mei and 3 others are there”
  - if `{{problem}}`
    - p role=“alert” “{{problem}}”
  - button type=“button”
    - if `{{busy}}`
      - svg
    - “{{primary}}”
  - if `{{quiet}}`
    - button type=“button” “{{quiet}}”

## Copy

### Template

- “Close”
- “Leen, Mei and 3 others are there”

### Script (default data and state-switched copy)

- “Leen invited you as a Member. You will see its Tasks, Projects and Documents.”
- “Join Payments?”
- “Join”
- “Decline”
- “Joining…”
- “Try again”
- “Join as zio@example.com?”
- “Leen invited zio@work.example to Payments. This phone uses another account.”
- “Switch account”
- “Upgrade to join Payments”
- “On Free you can join one Workspace, and you are in Design Crit.”
- “See plans”
- “Not now”
- “This invitation has expired”
- “Leen can send you a new one for Payments.”
- “Ask Leen”
- “Leen was asked”
- “You get a notification when there is a new invitation.”
- “Close”
- “You no longer have access to Payments”
- “Ask one of its owners if you need it back.”
- “L”
- “M”
- “A”
- “You did not join yet. Check your connection.”
