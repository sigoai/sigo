<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · Plan and usage (DeskPlanUsage)

- Source: [DeskPlanUsage.dc.html](../DeskPlanUsage.dc.html)
- Source hash: `sha256:b481c9a4ce68b9f4`
- Page title: Desktop · Plan and usage
- Group: Desktop / Web
- Preview size: 1440 × 900
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `platform` | enum | desktop / web | "desktop" |
| `plan` | enum | freeTrial / pro / quotaExhausted | "pro" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Deviations |
| --- | --- | --- | --- |
| platform=desktop, plan=freeTrial / pro / quotaExhausted | desktop | implemented | 1 |
| platform=web, plan=pro | web | implemented | 0 |

State screenshots (run `pnpm design:render DeskPlanUsage` into `docs/design/export/DeskPlanUsage/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| platform=desktop, plan=freeTrial | dark | `DeskPlanUsage/platform-desktop__plan-freeTrial.dark.png` |
| platform=desktop, plan=freeTrial | light | `DeskPlanUsage/platform-desktop__plan-freeTrial.light.png` |
| platform=desktop, plan=pro | dark | `DeskPlanUsage/platform-desktop__plan-pro.dark.png` |
| platform=desktop, plan=pro | light | `DeskPlanUsage/platform-desktop__plan-pro.light.png` |
| platform=desktop, plan=quotaExhausted | dark | `DeskPlanUsage/platform-desktop__plan-quotaExhausted.dark.png` |
| platform=desktop, plan=quotaExhausted | light | `DeskPlanUsage/platform-desktop__plan-quotaExhausted.light.png` |
| platform=web, plan=pro | dark | `DeskPlanUsage/platform-web__plan-pro.dark.png` |
| platform=web, plan=pro | light | `DeskPlanUsage/platform-web__plan-pro.light.png` |

## Shared components

- **DeskShell** (theme={{theme}}, platform={{platform}}, bots={{shellBots}})
- **DeskSettingsNav** (theme={{theme}}, page=plan, platform={{platform}})

## Token

`--accent`, `--elevation-modal`, `--fg`, `--fg-muted`, `--fg-on-accent`, `--fg-subtle`, `--fill-regular`, `--fill-scrim`, `--fill-strong`, `--font-sans`, `--line-hair`, `--radius-capsule`, `--radius-card`, `--radius-panel`, `--status-done`, `--surface-card`, `--surface-card-dim`, `--surface-ground`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- component **DeskShell**
- section role=“dialog” aria-label=“Settings” aria-modal=“true”
  - aside
    - h2 “Settings”
    - component **DeskSettingsNav**
  - header
    - h3 “Plan and usage”
    - button aria-label=“Close settings” type=“button”
      - svg
  - main
    - section
      - h2 “Current plan”
      - “{{planName}}”
      - “{{planTag}}”
      - “{{planDesc}}”
      - button type=“button” “{{planBtn}}”
      - svg
      - “Local environment is free forever: Bots, terminals and Inbox on this computer don’t count toward usage time”
    - section
      - h2 “{{usageTitle}}”
      - “{{used}}”
      - “/ {{total}}”
      - “{{resetNote}}”
      - div role=“progressbar” aria-label=“{{usageTitle}}”
      - if `{{isExhausted}}`
        - p
          - svg
          - “Bots on the cloud environment are paused and new events are queued. History, tasks, delivery evidence and terminals stay viewable; you can also move the Bot back to this computer to keep it running.”
    - section
      - h2 “Cloud environment”
      - each `{{envs}}` as `e`
        - svg
        - “{{e.name}}”
        - “{{e.bots}}”
        - “{{e.status}}”
      - “Sleep and wake are automatic: it sleeps after 30 min of no use and wakes within seconds when an event arrives.”

## Copy

### Template

- “Settings”
- “Plan and usage”
- “Close settings”
- “Current plan”
- “Local environment is free forever: Bots, terminals and Inbox on this computer don’t count toward usage time”
- “/ {{total}}”
- “Bots on the cloud environment are paused and new events are queued. History, tasks, delivery evidence and terminals stay viewable; you can also move the Bot back to this computer to keep it running.”
- “Cloud environment”
- “Sleep and wake are automatic: it sleeps after 30 min of no use and wakes within seconds when an event arrives.”

### Script (default data and state-switched copy)

- “Free”
- “Cloud trial”
- “Try 5 hours of cloud environment first: close your computer and the Bot keeps working”
- “Upgrade to Pro”
- “Trial quota is one-time and does not reset”
- “Pro”
- “Used up this month”
- “Includes 200 cloud hours per month, up to 3 cloud environments”
- “Buy more hours”
- “Cloud hours this month”
- “Restores Jan 1”
- “Manage subscription”
- “Resets Jan 1”
- “Nova”
- “Running”
- “Iris, Sentry on-call”
- “Paused”
- “No Bot in use”
- “Asleep”
- “Dependency check”
