<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · Lark verification (DeskLarkVerification)

- Source: [DeskLarkVerification.dc.html](../DeskLarkVerification.dc.html)
- Source hash: `sha256:bc587bb3036378b7`
- Page title: Desktop · Lark verification
- Group: Desktop / Web
- Preview size: 1440 × 900
- Theme: light / dark

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | light / dark | "light" |
| `platform` | enum | desktop / web | "desktop" |
| `state` | enum | review / allVerified / many / enabling / enabled / automatic / automaticOn / off / replaced / scheduled / removed / offline / stale / failed | "review" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| platform=desktop, state=review / allVerified / many / enabling / enabled / offline / stale / failed | desktop | not-started | 0 |
| platform=desktop, state=automatic / automaticOn | desktop | not-started | 0 |
| platform=desktop, state=off / replaced / scheduled / removed | desktop | not-started | 0 |
| platform=web, state=review / allVerified / many / enabling / enabled / offline / stale / failed | web | not-started | 0 |
| platform=web, state=automatic / automaticOn | web | not-started | 0 |
| platform=web, state=off / replaced / scheduled / removed | web | not-started | 0 |

State screenshots (run `pnpm design:render DeskLarkVerification` into `docs/design/export/DeskLarkVerification/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| platform=desktop, state=review | light | `DeskLarkVerification/platform-desktop__state-review.light.png` |
| platform=desktop, state=review | dark | `DeskLarkVerification/platform-desktop__state-review.dark.png` |
| platform=desktop, state=allVerified | light | `DeskLarkVerification/platform-desktop__state-allVerified.light.png` |
| platform=desktop, state=allVerified | dark | `DeskLarkVerification/platform-desktop__state-allVerified.dark.png` |
| platform=desktop, state=many | light | `DeskLarkVerification/platform-desktop__state-many.light.png` |
| platform=desktop, state=many | dark | `DeskLarkVerification/platform-desktop__state-many.dark.png` |
| platform=desktop, state=enabling | light | `DeskLarkVerification/platform-desktop__state-enabling.light.png` |
| platform=desktop, state=enabling | dark | `DeskLarkVerification/platform-desktop__state-enabling.dark.png` |
| platform=desktop, state=enabled | light | `DeskLarkVerification/platform-desktop__state-enabled.light.png` |
| platform=desktop, state=enabled | dark | `DeskLarkVerification/platform-desktop__state-enabled.dark.png` |
| platform=desktop, state=offline | light | `DeskLarkVerification/platform-desktop__state-offline.light.png` |
| platform=desktop, state=offline | dark | `DeskLarkVerification/platform-desktop__state-offline.dark.png` |
| platform=desktop, state=stale | light | `DeskLarkVerification/platform-desktop__state-stale.light.png` |
| platform=desktop, state=stale | dark | `DeskLarkVerification/platform-desktop__state-stale.dark.png` |
| platform=desktop, state=failed | light | `DeskLarkVerification/platform-desktop__state-failed.light.png` |
| platform=desktop, state=failed | dark | `DeskLarkVerification/platform-desktop__state-failed.dark.png` |
| platform=desktop, state=automatic | light | `DeskLarkVerification/platform-desktop__state-automatic.light.png` |
| platform=desktop, state=automatic | dark | `DeskLarkVerification/platform-desktop__state-automatic.dark.png` |
| platform=desktop, state=automaticOn | light | `DeskLarkVerification/platform-desktop__state-automaticOn.light.png` |
| platform=desktop, state=automaticOn | dark | `DeskLarkVerification/platform-desktop__state-automaticOn.dark.png` |
| platform=desktop, state=off | light | `DeskLarkVerification/platform-desktop__state-off.light.png` |
| platform=desktop, state=off | dark | `DeskLarkVerification/platform-desktop__state-off.dark.png` |
| platform=desktop, state=replaced | light | `DeskLarkVerification/platform-desktop__state-replaced.light.png` |
| platform=desktop, state=replaced | dark | `DeskLarkVerification/platform-desktop__state-replaced.dark.png` |
| platform=desktop, state=scheduled | light | `DeskLarkVerification/platform-desktop__state-scheduled.light.png` |
| platform=desktop, state=scheduled | dark | `DeskLarkVerification/platform-desktop__state-scheduled.dark.png` |
| platform=desktop, state=removed | light | `DeskLarkVerification/platform-desktop__state-removed.light.png` |
| platform=desktop, state=removed | dark | `DeskLarkVerification/platform-desktop__state-removed.dark.png` |
| platform=web, state=review | light | `DeskLarkVerification/platform-web__state-review.light.png` |
| platform=web, state=review | dark | `DeskLarkVerification/platform-web__state-review.dark.png` |
| platform=web, state=allVerified | light | `DeskLarkVerification/platform-web__state-allVerified.light.png` |
| platform=web, state=allVerified | dark | `DeskLarkVerification/platform-web__state-allVerified.dark.png` |
| platform=web, state=many | light | `DeskLarkVerification/platform-web__state-many.light.png` |
| platform=web, state=many | dark | `DeskLarkVerification/platform-web__state-many.dark.png` |
| platform=web, state=enabling | light | `DeskLarkVerification/platform-web__state-enabling.light.png` |
| platform=web, state=enabling | dark | `DeskLarkVerification/platform-web__state-enabling.dark.png` |
| platform=web, state=enabled | light | `DeskLarkVerification/platform-web__state-enabled.light.png` |
| platform=web, state=enabled | dark | `DeskLarkVerification/platform-web__state-enabled.dark.png` |
| platform=web, state=offline | light | `DeskLarkVerification/platform-web__state-offline.light.png` |
| platform=web, state=offline | dark | `DeskLarkVerification/platform-web__state-offline.dark.png` |
| platform=web, state=stale | light | `DeskLarkVerification/platform-web__state-stale.light.png` |
| platform=web, state=stale | dark | `DeskLarkVerification/platform-web__state-stale.dark.png` |
| platform=web, state=failed | light | `DeskLarkVerification/platform-web__state-failed.light.png` |
| platform=web, state=failed | dark | `DeskLarkVerification/platform-web__state-failed.dark.png` |
| platform=web, state=automatic | light | `DeskLarkVerification/platform-web__state-automatic.light.png` |
| platform=web, state=automatic | dark | `DeskLarkVerification/platform-web__state-automatic.dark.png` |
| platform=web, state=automaticOn | light | `DeskLarkVerification/platform-web__state-automaticOn.light.png` |
| platform=web, state=automaticOn | dark | `DeskLarkVerification/platform-web__state-automaticOn.dark.png` |
| platform=web, state=off | light | `DeskLarkVerification/platform-web__state-off.light.png` |
| platform=web, state=off | dark | `DeskLarkVerification/platform-web__state-off.dark.png` |
| platform=web, state=replaced | light | `DeskLarkVerification/platform-web__state-replaced.light.png` |
| platform=web, state=replaced | dark | `DeskLarkVerification/platform-web__state-replaced.dark.png` |
| platform=web, state=scheduled | light | `DeskLarkVerification/platform-web__state-scheduled.light.png` |
| platform=web, state=scheduled | dark | `DeskLarkVerification/platform-web__state-scheduled.dark.png` |
| platform=web, state=removed | light | `DeskLarkVerification/platform-web__state-removed.light.png` |
| platform=web, state=removed | dark | `DeskLarkVerification/platform-web__state-removed.dark.png` |

## Shared components

- **DeskTaskList** (theme={{theme}}, platform={{platform}}, state=all)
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
      - a → DeskLarkMembers
        - svg
        - “Members”
      - a → DeskWorkspaceStatuses
        - svg
        - “Statuses”
      - a → DeskWorkspaceLabels
        - svg
        - “Labels”
      - a aria-current=“page” → DeskLarkVerification
        - svg
        - “Lark”
  - header
    - h1 “Lark”
    - if `{{isWeb}}`
      - button aria-label=“Close Workspace settings” type=“button”
        - svg
  - main
    - if `{{removed}}`
      - p “Connect the company's Lark app to let Members sign in with Lark.”
      - button type=“button” “Connect Lark”
    - if `{{connected}}`
      - section aria-label=“Lark app”
        - “Company”
        - “Acme”
        - “Workspace address”
        - button type=“button” “acme”
        - “App ID”
        - “{{appId}}”
        - “App Secret”
        - button type=“button” “Replace App Secret…”
      - section aria-label=“Access”
        - “Lark verification”
        - if `{{enabled}}` “Members must verify with Acme in Lark. Owner and Guests are exempt.”
        - button type=“button” “{{toggle}}”
        - if `{{enabled}}`
          - “{{summary}}”
          - a → DeskLarkMembers “View Members”
        - “Company members join automatically”
        - “{{joinRule}}”
        - button role=“switch” aria-label=“Company members join automatically” aria-checked=“{{autoJoin}}” type=“button”
        - p “Leaving Acme does not end access. Remove people from Members when they leave.”
      - section aria-label=“Change app”
        - if `{{scheduled}}`
          - “Lark app”
          - “Removal scheduled for Dec 30, 9:41 AM”
        - if `{{canChange}}`
          - “Lark app”
          - button type=“button” “Replace Lark app…”
          - button type=“button” “Remove Lark app…”
  - if `{{showDialog}}`
    - section role=“dialog” aria-modal=“true”
      - h2 “{{title}}”
      - p “{{body}}”
      - if `{{showPeople}}`
        - ul aria-label=“Members who still need to verify”
          - each `{{people}}` as `person`
            - li
              - component **MarkIcon**
              - “{{person.name}}”
      - if `{{review}}`
        - p “New Members verify before joining. The Owner and Guests are exempt.”
      - if `{{problem}}`
        - p role=“alert” “{{problem}}”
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
- “Connect the company's Lark app to let Members sign in with Lark.”
- “Connect Lark”
- “Lark app”
- “Company”
- “Acme”
- “Workspace address”
- “acme”
- “App ID”
- “App Secret”
- “Replace App Secret…”
- “Access”
- “Lark verification”
- “Members must verify with Acme in Lark. Owner and Guests are exempt.”
- “View Members”
- “Company members join automatically”
- “Leaving Acme does not end access. Remove people from Members when they leave.”
- “Change app”
- “Removal scheduled for Dec 30, 9:41 AM”
- “Replace Lark app…”
- “Remove Lark app…”
- “Members who still need to verify”
- “New Members verify before joining. The Owner and Guests are exempt.”
- “Cancel”
- “⌘⏎”

### Script (default data and state-switched copy)

- “Ana”
- “Ken”
- “Mei”
- “Xiaoyu Chen”
- “Alexandra Montgomery from the Acme Payments Engineering Group”
- “Member”
- “Verification is still off. Try again.”
- “You are offline. Reconnect and try again.”
- “The Members list changed. Review the new list before turning on verification.”
- “Members have 7 days to verify, until Dec 30, 9:41 AM.”
- “Turn off verification”
- “Turn on verification…”
- “Acme members join as Members after verification.”
- “Without an invitation, Acme members send an Access request.”
- “Turn on Lark verification?”
- “Let Acme members join automatically?”
- “Anyone verified at Acme can join Payments as a Member without an invitation or approval.”
- “These”
- “Members have 7 days to verify with Acme in Lark. After that, their access pauses.”
- “All current Members have verified with Acme in Lark.”
- “Turning on…”
- “Turn on verification”
- “Allow automatic joining”
