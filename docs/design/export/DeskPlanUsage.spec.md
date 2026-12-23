<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · Plan (DeskPlanUsage)

- Source: [DeskPlanUsage.dc.html](../DeskPlanUsage.dc.html)
- Source hash: `sha256:017f7d632eaa9ccb`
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
| `plan` | enum | free / pro / proYearly / max / canceling / pastDue / appStore / error | "pro" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| platform=desktop, plan=proYearly / canceling / pastDue / appStore | desktop | not-started | 0 |
| platform=desktop, plan=free / pro / max | desktop | partial | 2 |
| platform=web, plan=proYearly / canceling / pastDue / appStore | web | not-started | 0 |
| platform=web, plan=free / pro / max | web | partial | 2 |
| platform=desktop, plan=error | desktop | not-started | 0 |
| platform=web, plan=error | web | not-started | 0 |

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
| platform=desktop, plan=error | dark | `DeskPlanUsage/platform-desktop__plan-error.dark.png` |
| platform=desktop, plan=error | light | `DeskPlanUsage/platform-desktop__plan-error.light.png` |
| platform=web, plan=error | dark | `DeskPlanUsage/platform-web__plan-error.dark.png` |
| platform=web, plan=error | light | `DeskPlanUsage/platform-web__plan-error.light.png` |

## Shared components

- **DeskShell** (theme={{theme}}, platform={{platform}})
- **DeskSettingsNav** (theme={{theme}}, page=account, platform={{platform}})

## Token

`--accent`, `--danger`, `--elevation-modal`, `--elevation-overlay`, `--elevation-rest`, `--fg`, `--fg-disabled`, `--fg-muted`, `--fg-on-danger`, `--fg-on-popover`, `--fg-on-primary`, `--fg-subtle`, `--fill-faint`, `--fill-hover`, `--fill-primary`, `--fill-regular`, `--fill-scrim`, `--fill-switch-off`, `--fill-switch-on`, `--fill-switch-thumb`, `--font-mono`, `--font-sans`, `--line`, `--line-control`, `--line-focus`, `--line-overlay`, `--line-well`, `--radius-capsule`, `--radius-card`, `--radius-panel`, `--radius-row`, `--surface-canvas`, `--surface-float`, `--surface-pane`, `--surface-popover`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- component **DeskShell**
- section role=“dialog” aria-label=“Settings” aria-modal=“{{modal}}”
  - aside
    - if `{{isDesktop}}`
      - div role=“group” aria-label=“Window controls”
        - button aria-label=“Close Settings” type=“button”
        - button aria-label=“Minimize” type=“button”
        - button aria-label=“Zoom” type=“button”
    - if `{{isWeb}}` “Settings”
    - component **DeskSettingsNav**
  - header
    - button aria-label=“Back to Account” type=“button”
      - svg
    - h1 “Plan”
    - if `{{isWeb}}`
      - button aria-label=“Close Settings” type=“button”
        - svg
  - main
    - if `{{note}}`
      - div role=“status”
        - “{{note}}”
        - “{{noteSub}}”
        - button type=“button” “{{noteAction}}”
    - if `{{hasPlan}}`
      - section aria-label=“Current plan”
        - “{{name}}”
        - “{{desc}}”
        - if `{{action}}`
          - button type=“button” “{{action}}”
        - a → DeskPlans
          - “Compare plans”
          - svg
      - section
        - h2 “Usage”
        - each `{{usage}}` as `u`
          - “{{u.name}}”
          - “{{u.value}}”

## Copy

### Template

- “Settings”
- “Window controls”
- “Close Settings”
- “Minimize”
- “Zoom”
- “Back to Account”
- “Plan”
- “Current plan”
- “Compare plans”
- “Usage”

### Script (default data and state-switched copy)

- “Free”
- “Pro”
- “Max”
- “For trying Sigo on your own”
- “Upgrade to Pro”
- “$10 per month, renews Jan 9”
- “Manage billing”
- “$96 per year, renews Dec 9, 2027”
- “$25 per month, renews Jan 9”
- “You will not be charged again.”
- “$10 per month”
- “Billed by the App Store, renews Jan 9”
- “Open App Store”
- “Pro ends on Jan 9”
- “Nothing is deleted. What Free has no room for pauses, and you choose what stays on.”
- “Keep Pro”
- “Your card was declined”
- “Visa ending in 4242. Pro stays on until Dec 29 while we try again.”
- “Update payment”
- “Your plan could not be loaded”
- “Check your network. What you pay for keeps working.”
- “Try again”
- “Workspaces you own”
- “Workspaces you joined”
- “Active Tasks”
- “Bots”
- “Routines”
- “MCP servers”
- “Files”
- “Cloud computer today”
