<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# iOS · Inbox (IOSInbox)

- Source: [IOSInbox.dc.html](../IOSInbox.dc.html)
- Source hash: `sha256:8435934b3cbe05e7`
- Page title: Sigo iOS Inbox
- Group: iOS
- Preview size: 390 × 844
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `handoff` | boolean | true / false | true |
| `pins` | enum | none / pinned / menu | "none" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| handoff=true / false, pins=none | ios | partial | 0 |
| handoff=true / false, pins=pinned / menu | ios | not-started | 0 |

State screenshots (run `pnpm design:render IOSInbox` into `docs/design/export/IOSInbox/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| handoff=true, pins=none | dark | `IOSInbox/handoff-true__pins-none.dark.png` |
| handoff=true, pins=none | light | `IOSInbox/handoff-true__pins-none.light.png` |
| handoff=false, pins=none | dark | `IOSInbox/handoff-false__pins-none.dark.png` |
| handoff=false, pins=none | light | `IOSInbox/handoff-false__pins-none.light.png` |
| handoff=true, pins=pinned | dark | `IOSInbox/handoff-true__pins-pinned.dark.png` |
| handoff=true, pins=pinned | light | `IOSInbox/handoff-true__pins-pinned.light.png` |
| handoff=true, pins=menu | dark | `IOSInbox/handoff-true__pins-menu.dark.png` |
| handoff=true, pins=menu | light | `IOSInbox/handoff-true__pins-menu.light.png` |
| handoff=false, pins=pinned | dark | `IOSInbox/handoff-false__pins-pinned.dark.png` |
| handoff=false, pins=pinned | light | `IOSInbox/handoff-false__pins-pinned.light.png` |
| handoff=false, pins=menu | dark | `IOSInbox/handoff-false__pins-menu.dark.png` |
| handoff=false, pins=menu | light | `IOSInbox/handoff-false__pins-menu.light.png` |

## Shared components

Does not reference shared components.

## Token

`--accent`, `--accent-dim`, `--elevation-floating`, `--elevation-overlay`, `--fg`, `--fg-muted`, `--fg-on-accent`, `--fg-on-danger`, `--fg-on-tile-`, `--fg-subtle`, `--fill-badge`, `--fill-scrim`, `--fill-selected`, `--fill-strong`, `--line-glass`, `--line-glass-highlight`, `--line-hair`, `--status-active`, `--status-attention`, `--status-attention-ring`, `--status-done`, `--status-idle`, `--surface-card`, `--surface-float`, `--surface-glass`, `--surface-grouped`, `--tile-`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- button type=“button”
  - “All computers”
  - svg
- button aria-label=“New terminal” type=“button”
  - svg
- button aria-label=“Settings” type=“button”
  - svg
- h1 “Inbox”
- if `{{showHandoff}}`
  - a → IOSTerminal
    - svg
    - “Just left MacBook Pro”
    - “Pick up SIGO-13 wrap-up”
    - “Open”
- each `{{groups}}` as `g`
  - section aria-label=“{{g.label}}”
    - button aria-expanded=“{{g.expanded}}” type=“button”
      - “{{g.label}}”
      - “{{g.count}}”
      - svg
    - if `{{g.full}}`
      - each `{{g.items}}` as `a`
        - article aria-label=“{{a.label}}”
          - a → IOSChat
            - “{{a.letter}}”
            - “{{a.title}}”
            - “{{a.meta}}”
            - if `{{a.unread}}` “Unread”
            - if `{{a.pinned}}`
              - svg role=“img” aria-label=“Pinned”
            - “{{a.elapsed}}”
            - “?”
            - “{{a.text}}”
    - if `{{g.compact}}`
      - each `{{g.items}}` as `a`
        - if `{{a.swiped}}`
          - if `{{a.swipePin}}`
            - button aria-label=“Pin” type=“button”
              - svg
              - “Pin”
          - button type=“button” “Mark read”
          - button type=“button” “In 1 hr”
        - article aria-label=“{{a.label}}”
          - a → IOSChat
            - “{{a.letter}}”
            - “{{a.title}}”
            - if `{{a.unread}}` “Unread”
            - if `{{a.pinned}}`
              - svg role=“img” aria-label=“Pinned”
            - “{{a.elapsed}}”
            - if `{{a.pinned}}`
            - “{{a.machine}} ·”
            - “{{a.text}}”
- nav aria-label=“Main navigation”
  - a aria-current=“page”
    - svg
    - “Inbox”
    - span aria-label=“2 items need you” “2”
  - a → IOSSpaces
    - svg
    - “Projects”
  - button aria-label=“Go to terminal” type=“button”
    - svg
- if `{{showMenu}}`
  - article aria-label=“{{menuCard.label}}”
    - “{{menuCard.letter}}”
    - “{{menuCard.title}}”
    - “{{menuCard.meta}}”
    - svg role=“img” aria-label=“Pinned”
    - “{{menuCard.elapsed}}”
    - “{{menuCard.text}}”
  - div role=“menu” aria-label=“{{menuLabel}}”
    - each `{{menuItems}}` as `m`
      - button role=“menuitem” type=“button”
        - “{{m.label}}”
        - svg

## Copy

### Template

- “All computers”
- “New terminal”
- “Settings”
- “Inbox”
- “Just left MacBook Pro”
- “Pick up SIGO-13 wrap-up”
- “Open”
- “Unread”
- “Pinned”
- “?”
- “Pin”
- “Mark read”
- “In 1 hr”
- “{{a.machine}} ·”
- “Main navigation”
- “2 items need you”
- “2”
- “Projects”
- “Go to terminal”

### Script (default data and state-switched copy)

- “Needs you”
- “Done”
- “Idle”
- “In progress”
- “, Pinned”
- “H”
- “SIGO-13 wrap-up”
- “claude · sigo-13 · MacBook Pro”
- “MacBook Pro”
- “Mark Android observing, take control and input as “unverified” and move to done?”
- “S”
- “Metrics API”
- “go test ./metrics/... passing; adding pagination params to /v1/metrics.”
- “B”
- “Publish Relay Worker”
- “claude · sigo · MacBook Pro”
- “Worker published, health check passed.”
- “Computer slowdown triage”
- “Reading powermetrics needs sudo. Continue?”
- “Pinned”
- “E”
- “MR 769 review”
- “Reviewing expiry checks in src/auth/session.ts; found 2 suspicious spots.”
- “Audit terminal shortcuts”
- “Common shortcuts organized.”
- “Check GitHub Runner”
- “Waiting for next task.”
- “M12 17v5M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1zM3 3l18 18”
- “Unpin”
- “Mark as unread”
- “M12 7a5 5 0 1 0 0 10 5 5 0 1 0 0-10z”
- “Remind in 1 hr”
- “M12 3a9 9 0 1 0 0 18 9 9 0 1 0 0-18zM12 7v5l3 2”
- “Mute”
- “M8.7 3A6 6 0 0 1 18 8a21.3 21.3 0 0 0 .6 5M17 17H3s3-2 3-9a4.67 4.67 0 0 1 .3-1.7M10.3 21a1.94 1.94 0 0 0 3.4 0M2 2l20 20”
- “Actions for Publish Relay Worker”
