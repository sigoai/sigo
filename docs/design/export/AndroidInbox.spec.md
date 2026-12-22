<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Android · Inbox (AndroidInbox)

- Source: [AndroidInbox.dc.html](../AndroidInbox.dc.html)
- Source hash: `sha256:e9f26bc927c32c72`
- Page title: Sigo Android Inbox
- Group: iPad / Android
- Preview size: 412 × 915
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `pins` | enum | none / pinned / menu | "none" |
| `scroll` | enum | top / scrolled | "top" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| pins=none, scroll=top | android | partial | 1 |
| pins=pinned / menu, scroll=top | android | not-started | 0 |
| scroll=scrolled | android | partial | 1 |

State screenshots (run `pnpm design:render AndroidInbox` into `docs/design/export/AndroidInbox/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| pins=none, scroll=top | dark | `AndroidInbox/pins-none__scroll-top.dark.png` |
| pins=none, scroll=top | light | `AndroidInbox/pins-none__scroll-top.light.png` |
| pins=pinned, scroll=top | dark | `AndroidInbox/pins-pinned__scroll-top.dark.png` |
| pins=pinned, scroll=top | light | `AndroidInbox/pins-pinned__scroll-top.light.png` |
| pins=menu, scroll=top | dark | `AndroidInbox/pins-menu__scroll-top.dark.png` |
| pins=menu, scroll=top | light | `AndroidInbox/pins-menu__scroll-top.light.png` |
| scroll=scrolled | dark | `AndroidInbox/scroll-scrolled.dark.png` |
| scroll=scrolled | light | `AndroidInbox/scroll-scrolled.light.png` |

## Shared components

Does not reference shared components.

## Token

`--accent`, `--accent-dim`, `--danger`, `--elevation-overlay`, `--fg`, `--fg-muted`, `--fg-on-accent`, `--fg-on-accent-dim`, `--fg-on-danger`, `--fg-on-tile-`, `--fg-subtle`, `--fill-regular`, `--fill-selected`, `--line`, `--line-hair`, `--status-active`, `--status-attention`, `--status-attention-ring`, `--status-done`, `--status-idle`, `--surface-canvas`, `--surface-card`, `--surface-float`, `--tile-`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- div role=“group” aria-label=“Filter”
  - button aria-pressed=“true” type=“button”
    - svg
    - “All computers”
  - button aria-pressed=“false” type=“button” “MacBook Pro”
  - button aria-pressed=“false” type=“button” “vps-tokyo”
- a
  - “Just left MacBook Pro”
  - “Pick up SIGO-13 wrap-up”
  - “Open”
- each `{{groups}}` as `g`
  - section aria-label=“{{g.label}}”
    - button aria-expanded=“{{g.expanded}}” type=“button”
      - “{{g.label}}”
      - svg
    - if `{{g.full}}`
      - each `{{g.items}}` as `a`
        - article aria-label=“{{a.label}}”
          - a
            - “{{a.letter}}”
            - “{{a.title}}”
            - “{{a.meta}}”
            - if `{{a.unread}}` “Unread”
            - if `{{a.pinned}}`
              - svg role=“img” aria-label=“Pinned”
            - “{{a.elapsed}}”
            - “?”
            - “{{a.text}}”
          - if `{{a.options}}`
            - div role=“group” aria-label=“Options”
              - each `{{a.options}}` as `o`
                - button type=“button”
                  - “{{o.key}}”
                  - “{{o.text}}”
    - if `{{g.compact}}`
      - each `{{g.items}}` as `a`
        - article aria-label=“{{a.label}}”
          - a
            - “{{a.letter}}”
            - “{{a.title}}”
            - if `{{a.unread}}` “Unread”
            - if `{{a.pinned}}`
              - svg role=“img” aria-label=“Pinned”
            - “{{a.elapsed}}”
            - if `{{a.pinned}}`
            - “{{a.machine}} ·”
            - “{{a.text}}”
- header aria-label=“Inbox top app bar”
  - h1 “Inbox”
  - button aria-label=“Search” type=“button”
    - svg
  - button aria-label=“Settings” type=“button”
    - svg
- button type=“button”
  - svg
  - “New terminal”
- if `{{showMenu}}`
  - div role=“menu” aria-label=“{{menuLabel}}”
    - each `{{menuItems}}` as `m`
      - button role=“menuitem” type=“button”
        - svg
        - “{{m.label}}”
- nav aria-label=“Main navigation”
  - each `{{tabs}}` as `t`
    - a
      - svg
      - if `{{t.hasBadge}}`
        - span aria-label=“2 need you” “2”
      - “{{t.label}}”

## Copy

### Template

- “Filter”
- “All computers”
- “MacBook Pro”
- “vps-tokyo”
- “Just left MacBook Pro”
- “Pick up SIGO-13 wrap-up”
- “Open”
- “Unread”
- “Pinned”
- “?”
- “Options”
- “{{a.machine}} ·”
- “Inbox top app bar”
- “Inbox”
- “Search”
- “Settings”
- “New terminal”
- “Main navigation”
- “2 need you”
- “2”

### Script (default data and state-switched copy)

- “Needs you”
- “Done”
- “Idle”
- “In progress”
- “, Pinned”
- “H”
- “SIGO-13 wrap-up”
- “claude · sigo-13 · MacBook Pro”
- “Log Android observing, take control and input as "unverified items", and move to done?”
- “S”
- “Metrics API”
- “go test ./metrics/... passes; adding pagination params to /v1/metrics.”
- “B”
- “Publish Relay Worker”
- “MacBook Pro”
- “Worker published; health check passed.”
- “Needs you · 2”
- “Mark as unverified, advance to done”
- “Wait for me to finish testing on Android”
- “Other reply…”
- “Computer slowdown check”
- “claude · sigo · MacBook Pro”
- “Reading powermetrics needs sudo. Continue?”
- “Pinned · 2”
- “In progress · 1”
- “In progress · 2”
- “E”
- “Review MR 769”
- “Checking expiry logic in src/auth/session.ts; found 2 suspicious spots.”
- “Done · 1”
- “Done · 2”
- “Review terminal shortcuts”
- “Common shortcuts organized.”
- “Idle · 1”
- “Check GitHub Runner”
- “Waiting for next task.”
- “Unpin”
- “M12 17v5M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1zM3 3l18 18”
- “Mark as unread”
- “M12 7a5 5 0 1 0 0 10 5 5 0 1 0 0-10z”
- “Remind in 1 h”
- “M12 3a9 9 0 1 0 0 18 9 9 0 1 0 0-18zM12 7v5l3 2”
- “Mute”
- “M8.7 3A6 6 0 0 1 18 8a21.3 21.3 0 0 0 .6 5M17 17H3s3-2 3-9a4.67 4.67 0 0 1 .3-1.7M10.3 21a1.94 1.94 0 0 0 3.4 0M2 2l20 20”
- “Inbox”
- “M3.5 13.5l2.6-7.2A2 2 0 0 1 8 5h8a2 2 0 0 1 1.9 1.3l2.6 7.2V18a1.5 1.5 0 0 1-1.5 1.5H5A1.5 1.5 0 0 1 3.5 18zM3.5 13.5H8l1.5 2.5h5l1.5-2.5h4.5”
- “Spaces”
- “M3.5 4.5h17v15h-17zM12 4.5v15M12 12h8.5”
- “Computers”
- “M4 5h16v10H4zM2 19h20”
- “Actions for Publish Relay Worker”
