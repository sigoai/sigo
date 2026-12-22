<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · Plan (DeskPlanUsage)

- Source: [DeskPlanUsage.dc.html](../DeskPlanUsage.dc.html)
- Source hash: `sha256:a93e4efd13a1a55c`
- Page title: Desktop · Plan
- Group: Desktop / Web
- Preview size: 1440 × 900
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `platform` | enum | desktop / web | "desktop" |
| `plan` | enum | free / pro / proYearly / max / canceling / pastDue / appStore | "free" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| platform=desktop, plan=proYearly / canceling / pastDue / appStore | desktop | not-started | 0 |
| platform=desktop, plan=free / pro / max | desktop | partial | 3 |
| platform=web, plan=proYearly / canceling / pastDue / appStore | web | not-started | 0 |
| platform=web, plan=free / pro / max | web | implemented | 3 |

State screenshots (run `pnpm design:render DeskPlanUsage` into `docs/design/export/DeskPlanUsage/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| platform=desktop, plan=proYearly | dark | `DeskPlanUsage/platform-desktop__plan-proYearly.dark.png` |
| platform=desktop, plan=proYearly | light | `DeskPlanUsage/platform-desktop__plan-proYearly.light.png` |
| platform=desktop, plan=canceling | dark | `DeskPlanUsage/platform-desktop__plan-canceling.dark.png` |
| platform=desktop, plan=canceling | light | `DeskPlanUsage/platform-desktop__plan-canceling.light.png` |
| platform=desktop, plan=pastDue | dark | `DeskPlanUsage/platform-desktop__plan-pastDue.dark.png` |
| platform=desktop, plan=pastDue | light | `DeskPlanUsage/platform-desktop__plan-pastDue.light.png` |
| platform=desktop, plan=appStore | dark | `DeskPlanUsage/platform-desktop__plan-appStore.dark.png` |
| platform=desktop, plan=appStore | light | `DeskPlanUsage/platform-desktop__plan-appStore.light.png` |
| platform=desktop, plan=free | dark | `DeskPlanUsage/platform-desktop__plan-free.dark.png` |
| platform=desktop, plan=free | light | `DeskPlanUsage/platform-desktop__plan-free.light.png` |
| platform=desktop, plan=pro | dark | `DeskPlanUsage/platform-desktop__plan-pro.dark.png` |
| platform=desktop, plan=pro | light | `DeskPlanUsage/platform-desktop__plan-pro.light.png` |
| platform=desktop, plan=max | dark | `DeskPlanUsage/platform-desktop__plan-max.dark.png` |
| platform=desktop, plan=max | light | `DeskPlanUsage/platform-desktop__plan-max.light.png` |
| platform=web, plan=proYearly | dark | `DeskPlanUsage/platform-web__plan-proYearly.dark.png` |
| platform=web, plan=proYearly | light | `DeskPlanUsage/platform-web__plan-proYearly.light.png` |
| platform=web, plan=canceling | dark | `DeskPlanUsage/platform-web__plan-canceling.dark.png` |
| platform=web, plan=canceling | light | `DeskPlanUsage/platform-web__plan-canceling.light.png` |
| platform=web, plan=pastDue | dark | `DeskPlanUsage/platform-web__plan-pastDue.dark.png` |
| platform=web, plan=pastDue | light | `DeskPlanUsage/platform-web__plan-pastDue.light.png` |
| platform=web, plan=appStore | dark | `DeskPlanUsage/platform-web__plan-appStore.dark.png` |
| platform=web, plan=appStore | light | `DeskPlanUsage/platform-web__plan-appStore.light.png` |
| platform=web, plan=free | dark | `DeskPlanUsage/platform-web__plan-free.dark.png` |
| platform=web, plan=free | light | `DeskPlanUsage/platform-web__plan-free.light.png` |
| platform=web, plan=pro | dark | `DeskPlanUsage/platform-web__plan-pro.dark.png` |
| platform=web, plan=pro | light | `DeskPlanUsage/platform-web__plan-pro.light.png` |
| platform=web, plan=max | dark | `DeskPlanUsage/platform-web__plan-max.dark.png` |
| platform=web, plan=max | light | `DeskPlanUsage/platform-web__plan-max.light.png` |

## Shared components

- **DeskShell** (theme={{theme}}, platform={{platform}}, bots=populated)
- **DeskSettingsNav** (theme={{theme}}, page=plan, platform={{platform}}, plan-tag={{navPlanTag}})

## Token

`--accent`, `--danger`, `--elevation-modal`, `--elevation-rest`, `--fg`, `--fg-muted`, `--fg-on-accent`, `--fg-on-danger`, `--fg-subtle`, `--fill-faint`, `--fill-regular`, `--fill-scrim`, `--fill-segment`, `--fill-segment-on`, `--fill-strong`, `--font-sans`, `--line`, `--line-control`, `--line-focus`, `--line-hair`, `--line-well`, `--radius-capsule`, `--radius-card`, `--radius-panel`, `--status-attention`, `--surface-canvas`, `--surface-pane`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- component **DeskShell**
- if `{{isWeb}}`
- section role=“dialog” aria-label=“Settings” aria-modal=“{{modal}}”
  - aside
    - if `{{isDesktop}}`
      - div role=“group” aria-label=“Window controls”
        - button aria-label=“Close Settings” type=“button”
        - button aria-label=“Minimize” type=“button”
        - button aria-label=“Zoom” type=“button”
    - if `{{isWeb}}`
      - h2 “Settings”
    - component **DeskSettingsNav**
  - header
    - h1 “Plan and usage”
    - if `{{isWeb}}`
      - button aria-label=“Close settings” type=“button”
        - svg
  - main
    - section aria-label=“Current plan”
      - “{{planName}}”
      - “{{planTag}}”
      - “{{planDesc}}”
      - if `{{compareInPlan}}`
        - a → DeskPlans “Compare plans”
      - button type=“button” “{{mainBtn}}”
      - if `{{showNote}}`
        - svg
        - “{{noteText}}”
    - section
      - h2 “Usage”
      - if `{{hasUnlimited}}`
        - p “No limit on {{planShort}}: {{unlimitedLine}}”
      - each `{{limits}}` as `l`
        - “{{l.name}}”
        - “{{l.value}}”
        - span role=“meter” aria-label=“{{l.name}}”
    - if `{{hasExcluded}}`
      - section
        - h2 “Not included on {{planShort}}”
        - a → DeskPlans “Compare plans”
        - each `{{excluded}}` as `x`
          - “{{x.name}}”
          - “{{x.sub}}”
          - “{{x.where}}”
    - p “Guests never count toward a limit, and inviting people is free”
    - p
      - “{{modelNote}}”
      - a → DeskModels “Open Models”

## Copy

### Template

- “Settings”
- “Window controls”
- “Close Settings”
- “Minimize”
- “Zoom”
- “Plan and usage”
- “Close settings”
- “Current plan”
- “Compare plans”
- “Usage”
- “No limit on {{planShort}}: {{unlimitedLine}}”
- “Not included on {{planShort}}”
- “Guests never count toward a limit, and inviting people is free”
- “Open Models”

### Script (default data and state-switched copy)

- “Workspaces you own”
- “Payments”
- “Workspaces you joined”
- “Platform”
- “Active Tasks”
- “In Workspaces you own”
- “Bots”
- “Iris”
- “Routines”
- “None yet”
- “Custom MCP servers”
- “Storage”
- “Docs, Designs and attachments”
- “GB”
- “Cloud computer”
- “Keeps Bots working while this computer sleeps”
- “Ops, Payments, Side project and 4 more”
- “Platform, Design guild and Infra”
- “Iris, PR acceptance, Sentry on-call”
- “Across your Bots”
- “Linear, Postgres (staging)”
- “Cloud computer time”
- “Today · resets at 8:00”
- “Ops, Payments, Platform and 9 more”
- “Design guild, Infra and 3 more”
- “Iris, PR acceptance and 5 more”
- “Linear, Postgres and 4 more”
- “en-US”
- “Pro 1 h a day, Max 4 h”
- “active Tasks”
- “Visa ending 4242”
- “Free”
- “For one person getting started”
- “Upgrade to Pro”
- “Pro”
- “$10 per month · renews Jan 9, 2027 ·”
- “Manage billing”
- “$96 per year · renews Dec 9, 2027 ·”
- “Max”
- “$25 per month · renews Jan 9, 2027 ·”
- “Ends Jan 9”
- “$10 per month · canceled, no further charges”
- “Keep Pro”
- “Pro stays on until Jan 9, 2027, then this account moves to Free. Nothing is deleted: anything over the Free limits is frozen, and you choose what stays active.”
- “Payment failed”
- “$10 per month ·”
- “was declined on Dec 9”
- “Update payment”
- “Pro stays on until Dec 16 while we retry. If payment still fails, this account moves to Free; nothing is deleted.”
- “Billed through the App Store · renews Jan 9, 2027”
- “Manage in App Store”
- “You subscribed on iPhone, so change or cancel it in your Apple Account. Web billing stays off, so you’re never charged twice.”
- “AI models aren't part of any plan. Bots use Sigo's free model; Routines need your own”
- “AI models aren't part of any plan. Bots use your own Anthropic key”
