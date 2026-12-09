<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · Choose what stays active (DeskDowngrade)

- Source: [DeskDowngrade.dc.html](../DeskDowngrade.dc.html)
- Source hash: `sha256:e6ebb23d9bc37cdf`
- Page title: Desktop · Choose what stays active
- Group: Desktop / Web
- Preview size: 1440 × 900
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `platform` | enum | desktop / web | "desktop" |
| `from` | enum | pro / max | "pro" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Deviations |
| --- | --- | --- | --- |
| platform=desktop, from=pro / max | desktop | not-started | 0 |
| platform=web, from=pro / max | web | not-started | 0 |

State screenshots (run `pnpm design:render DeskDowngrade` into `docs/design/export/DeskDowngrade/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| platform=desktop, from=pro | dark | `DeskDowngrade/platform-desktop__from-pro.dark.png` |
| platform=desktop, from=pro | light | `DeskDowngrade/platform-desktop__from-pro.light.png` |
| platform=desktop, from=max | dark | `DeskDowngrade/platform-desktop__from-max.dark.png` |
| platform=desktop, from=max | light | `DeskDowngrade/platform-desktop__from-max.light.png` |
| platform=web, from=pro | dark | `DeskDowngrade/platform-web__from-pro.dark.png` |
| platform=web, from=pro | light | `DeskDowngrade/platform-web__from-pro.light.png` |
| platform=web, from=max | dark | `DeskDowngrade/platform-web__from-max.dark.png` |
| platform=web, from=max | light | `DeskDowngrade/platform-web__from-max.light.png` |

## Shared components

- **DeskShell** (theme={{theme}}, platform={{platform}}, bots=populated)

## Token

`--accent`, `--elevation-modal`, `--fg`, `--fg-muted`, `--fg-on-accent`, `--fill-regular`, `--fill-scrim`, `--fill-strong`, `--font-sans`, `--line-hair`, `--line-well`, `--radius-capsule`, `--radius-card`, `--radius-inner`, `--radius-panel`, `--status-attention`, `--surface-card`, `--surface-ground`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- component **DeskShell**
- section role=“dialog” aria-modal=“true”
  - header
    - h2 “{{title}}”
    - p “{{intro}}”
  - each `{{columns}}` as `col`
    - each `{{col.groups}}` as `g`
      - “{{g.name}}”
      - “{{g.count}}”
      - each `{{g.items}}` as `it`
        - label
          - if `{{it.on}}`
            - input type=“checkbox”
          - if `{{it.offOpen}}`
            - input type=“checkbox”
          - if `{{it.offCapped}}`
            - input type=“checkbox”
          - svg
          - “{{it.name}}”
          - “{{it.state}}”
        - if `{{it.hasAsk}}`
          - a → DeskSpaceTransfer “{{it.ask}}”
  - section
    - h3 “Handled for you”
    - each `{{auto}}` as `a`
      - “{{a.name}}”
      - “{{a.text}}”
  - footer
    - “Not now keeps the oldest ones. You can change this in Settings › Plan.”
    - button type=“button” “Not now”
    - a → DeskPlans “Upgrade instead”
    - button type=“button” “Keep selected”

## Copy

### Template

- “Handled for you”
- “Not now keeps the oldest ones. You can change this in Settings › Plan.”
- “Not now”
- “Upgrade instead”
- “Keep selected”

### Script (default data and state-switched copy)

- “Max”
- “Pro”
- “Free”
- “Active”
- “Transfer to”
- “Bots”
- “Iris”
- “PR acceptance”
- “Sentry on-call”
- “Release notes”
- “Triage”
- “Docs sync”
- “Weekly digest”
- “Paused”
- “Spaces you own”
- “Payments”
- “Ops”
- “Side project”
- “Q1 launch”
- “Ana”
- “Hiring”
- “Design review”
- “just you”
- “Archive 2026”
- “Read-only”
- “Custom MCP servers”
- “Linear”
- “Postgres (staging)”
- “Off”
- “Members”
- “Platform has 23 members. Everyone stays; new invites wait until it has fewer than 10 members.”
- “Guests”
- “The 4 guests lose access until you upgrade. What they wrote stays where it is.”
- “Routines”
- “The 50 you use most stay on. The other 114 pause and pick up again when you upgrade.”
- “Version history”
- “Pro shows the last 90 days. Older versions are kept and come back when you upgrade.”
- “Payments has 8 members. Everyone stays; new invites wait until it has fewer than 3 members.”
- “The 5 you use most stay on. The other 13 pause and pick up again when you upgrade.”
- “Active Tasks”
- “Payments has 312. Nothing is closed; new Tasks wait until it’s under 250.”
- “Storage”
- “Free shows the last 7 days. Older versions are kept and come back when you upgrade.”
- “Choose what stays active on”
- “Your”
- “plan ended on Jan 9. Nothing is deleted: anything you don’t pick turns read-only for everyone in it, and comes back the moment you upgrade again.”
