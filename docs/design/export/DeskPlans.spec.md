<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · Compare plans (DeskPlans)

- Source: [DeskPlans.dc.html](../DeskPlans.dc.html)
- Source hash: `sha256:c5fe36cdbed56793`
- Page title: Desktop · Compare plans
- Group: Desktop / Web
- Preview size: 1440 × 900
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `platform` | enum | desktop / web | "desktop" |
| `billing` | enum | monthly / yearly | "yearly" |
| `current` | enum | free / pro / max | "free" |
| `currentBilling` | enum | monthly / yearly | "monthly" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| platform=desktop, billing=monthly / yearly, current=free / pro / max, currentBilling=monthly / yearly | desktop | not-started | 0 |
| platform=web, billing=monthly / yearly, current=free / pro / max, currentBilling=monthly / yearly | web | not-started | 0 |

State screenshots (run `pnpm design:render DeskPlans` into `docs/design/export/DeskPlans/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| platform=desktop, billing=monthly, current=free, currentBilling=monthly | dark | `DeskPlans/platform-desktop__billing-monthly__current-free__currentBilling-monthly.dark.png` |
| platform=desktop, billing=monthly, current=free, currentBilling=monthly | light | `DeskPlans/platform-desktop__billing-monthly__current-free__currentBilling-monthly.light.png` |
| platform=desktop, billing=monthly, current=free, currentBilling=yearly | dark | `DeskPlans/platform-desktop__billing-monthly__current-free__currentBilling-yearly.dark.png` |
| platform=desktop, billing=monthly, current=free, currentBilling=yearly | light | `DeskPlans/platform-desktop__billing-monthly__current-free__currentBilling-yearly.light.png` |
| platform=desktop, billing=monthly, current=pro, currentBilling=monthly | dark | `DeskPlans/platform-desktop__billing-monthly__current-pro__currentBilling-monthly.dark.png` |
| platform=desktop, billing=monthly, current=pro, currentBilling=monthly | light | `DeskPlans/platform-desktop__billing-monthly__current-pro__currentBilling-monthly.light.png` |
| platform=desktop, billing=monthly, current=pro, currentBilling=yearly | dark | `DeskPlans/platform-desktop__billing-monthly__current-pro__currentBilling-yearly.dark.png` |
| platform=desktop, billing=monthly, current=pro, currentBilling=yearly | light | `DeskPlans/platform-desktop__billing-monthly__current-pro__currentBilling-yearly.light.png` |
| platform=desktop, billing=monthly, current=max, currentBilling=monthly | dark | `DeskPlans/platform-desktop__billing-monthly__current-max__currentBilling-monthly.dark.png` |
| platform=desktop, billing=monthly, current=max, currentBilling=monthly | light | `DeskPlans/platform-desktop__billing-monthly__current-max__currentBilling-monthly.light.png` |
| platform=desktop, billing=monthly, current=max, currentBilling=yearly | dark | `DeskPlans/platform-desktop__billing-monthly__current-max__currentBilling-yearly.dark.png` |
| platform=desktop, billing=monthly, current=max, currentBilling=yearly | light | `DeskPlans/platform-desktop__billing-monthly__current-max__currentBilling-yearly.light.png` |
| platform=desktop, billing=yearly, current=free, currentBilling=monthly | dark | `DeskPlans/platform-desktop__billing-yearly__current-free__currentBilling-monthly.dark.png` |
| platform=desktop, billing=yearly, current=free, currentBilling=monthly | light | `DeskPlans/platform-desktop__billing-yearly__current-free__currentBilling-monthly.light.png` |
| platform=desktop, billing=yearly, current=free, currentBilling=yearly | dark | `DeskPlans/platform-desktop__billing-yearly__current-free__currentBilling-yearly.dark.png` |
| platform=desktop, billing=yearly, current=free, currentBilling=yearly | light | `DeskPlans/platform-desktop__billing-yearly__current-free__currentBilling-yearly.light.png` |
| platform=desktop, billing=yearly, current=pro, currentBilling=monthly | dark | `DeskPlans/platform-desktop__billing-yearly__current-pro__currentBilling-monthly.dark.png` |
| platform=desktop, billing=yearly, current=pro, currentBilling=monthly | light | `DeskPlans/platform-desktop__billing-yearly__current-pro__currentBilling-monthly.light.png` |
| platform=desktop, billing=yearly, current=pro, currentBilling=yearly | dark | `DeskPlans/platform-desktop__billing-yearly__current-pro__currentBilling-yearly.dark.png` |
| platform=desktop, billing=yearly, current=pro, currentBilling=yearly | light | `DeskPlans/platform-desktop__billing-yearly__current-pro__currentBilling-yearly.light.png` |
| platform=desktop, billing=yearly, current=max, currentBilling=monthly | dark | `DeskPlans/platform-desktop__billing-yearly__current-max__currentBilling-monthly.dark.png` |
| platform=desktop, billing=yearly, current=max, currentBilling=monthly | light | `DeskPlans/platform-desktop__billing-yearly__current-max__currentBilling-monthly.light.png` |
| platform=desktop, billing=yearly, current=max, currentBilling=yearly | dark | `DeskPlans/platform-desktop__billing-yearly__current-max__currentBilling-yearly.dark.png` |
| platform=desktop, billing=yearly, current=max, currentBilling=yearly | light | `DeskPlans/platform-desktop__billing-yearly__current-max__currentBilling-yearly.light.png` |
| platform=web, billing=monthly, current=free, currentBilling=monthly | dark | `DeskPlans/platform-web__billing-monthly__current-free__currentBilling-monthly.dark.png` |
| platform=web, billing=monthly, current=free, currentBilling=monthly | light | `DeskPlans/platform-web__billing-monthly__current-free__currentBilling-monthly.light.png` |
| platform=web, billing=monthly, current=free, currentBilling=yearly | dark | `DeskPlans/platform-web__billing-monthly__current-free__currentBilling-yearly.dark.png` |
| platform=web, billing=monthly, current=free, currentBilling=yearly | light | `DeskPlans/platform-web__billing-monthly__current-free__currentBilling-yearly.light.png` |
| platform=web, billing=monthly, current=pro, currentBilling=monthly | dark | `DeskPlans/platform-web__billing-monthly__current-pro__currentBilling-monthly.dark.png` |
| platform=web, billing=monthly, current=pro, currentBilling=monthly | light | `DeskPlans/platform-web__billing-monthly__current-pro__currentBilling-monthly.light.png` |
| platform=web, billing=monthly, current=pro, currentBilling=yearly | dark | `DeskPlans/platform-web__billing-monthly__current-pro__currentBilling-yearly.dark.png` |
| platform=web, billing=monthly, current=pro, currentBilling=yearly | light | `DeskPlans/platform-web__billing-monthly__current-pro__currentBilling-yearly.light.png` |
| platform=web, billing=monthly, current=max, currentBilling=monthly | dark | `DeskPlans/platform-web__billing-monthly__current-max__currentBilling-monthly.dark.png` |
| platform=web, billing=monthly, current=max, currentBilling=monthly | light | `DeskPlans/platform-web__billing-monthly__current-max__currentBilling-monthly.light.png` |
| platform=web, billing=monthly, current=max, currentBilling=yearly | dark | `DeskPlans/platform-web__billing-monthly__current-max__currentBilling-yearly.dark.png` |
| platform=web, billing=monthly, current=max, currentBilling=yearly | light | `DeskPlans/platform-web__billing-monthly__current-max__currentBilling-yearly.light.png` |
| platform=web, billing=yearly, current=free, currentBilling=monthly | dark | `DeskPlans/platform-web__billing-yearly__current-free__currentBilling-monthly.dark.png` |
| platform=web, billing=yearly, current=free, currentBilling=monthly | light | `DeskPlans/platform-web__billing-yearly__current-free__currentBilling-monthly.light.png` |
| platform=web, billing=yearly, current=free, currentBilling=yearly | dark | `DeskPlans/platform-web__billing-yearly__current-free__currentBilling-yearly.dark.png` |
| platform=web, billing=yearly, current=free, currentBilling=yearly | light | `DeskPlans/platform-web__billing-yearly__current-free__currentBilling-yearly.light.png` |
| platform=web, billing=yearly, current=pro, currentBilling=monthly | dark | `DeskPlans/platform-web__billing-yearly__current-pro__currentBilling-monthly.dark.png` |
| platform=web, billing=yearly, current=pro, currentBilling=monthly | light | `DeskPlans/platform-web__billing-yearly__current-pro__currentBilling-monthly.light.png` |
| platform=web, billing=yearly, current=pro, currentBilling=yearly | dark | `DeskPlans/platform-web__billing-yearly__current-pro__currentBilling-yearly.dark.png` |
| platform=web, billing=yearly, current=pro, currentBilling=yearly | light | `DeskPlans/platform-web__billing-yearly__current-pro__currentBilling-yearly.light.png` |
| platform=web, billing=yearly, current=max, currentBilling=monthly | dark | `DeskPlans/platform-web__billing-yearly__current-max__currentBilling-monthly.dark.png` |
| platform=web, billing=yearly, current=max, currentBilling=monthly | light | `DeskPlans/platform-web__billing-yearly__current-max__currentBilling-monthly.light.png` |
| platform=web, billing=yearly, current=max, currentBilling=yearly | dark | `DeskPlans/platform-web__billing-yearly__current-max__currentBilling-yearly.dark.png` |
| platform=web, billing=yearly, current=max, currentBilling=yearly | light | `DeskPlans/platform-web__billing-yearly__current-max__currentBilling-yearly.light.png` |

## Shared components

- **DeskShell** (theme={{theme}}, platform={{platform}}, bots=populated)

## Token

`--accent`, `--accent-dim`, `--elevation-modal`, `--elevation-rest`, `--fg`, `--fg-disabled`, `--fg-muted`, `--fg-on-primary`, `--fill-faint`, `--fill-primary`, `--fill-regular`, `--fill-scrim`, `--fill-strong`, `--font-sans`, `--line-hair`, `--radius-capsule`, `--radius-card`, `--radius-panel`, `--status-done`, `--surface-card`, `--surface-ground`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- component **DeskShell**
- section role=“dialog” aria-modal=“true”
  - header
    - h2 “Choose a plan”
    - “Plans unlock what Sigo can do. AI models aren’t sold: chat runs on Sigo’s free model or your own key.”
    - span role=“radiogroup” aria-label=“Billing period”
      - button role=“radio” aria-checked=“{{monthlyOn}}” type=“button” “Monthly”
      - button role=“radio” aria-checked=“{{yearlyOn}}” type=“button”
        - “Yearly”
        - “Save 20%”
    - button aria-label=“Close” type=“button”
      - svg
  - div role=“table” aria-label=“Plan comparison”
    - div role=“row”
      - span role=“cell” “{{headNote}}”
      - each `{{plans}}` as `p`
        - div role=“columnheader”
          - “{{p.name}}”
          - “{{p.badge}}”
          - “{{p.price}}”
          - “{{p.per}}”
          - “{{p.billed}}”
          - “{{p.pitch}}”
          - button type=“button” “{{p.cta}}”
    - each `{{groups}}` as `g`
      - div role=“rowgroup”
        - div role=“row”
          - span role=“rowheader” “{{g.name}}”
        - each `{{g.rows}}` as `r`
          - div role=“row”
            - span role=“rowheader” “{{r.name}}”
            - each `{{r.cells}}` as `c`
              - span role=“cell”
                - if `{{c.isCheck}}`
                  - svg role=“img” aria-label=“Included”
                - if `{{c.isDash}}`
                  - span role=“img” aria-label=“Not included” “—”
                - if `{{c.isText}}` “{{c.text}}”
  - footer
    - svg
    - “On every plan:”
    - “Sigo’s free model, your own model key, official connectors, Bots on this computer, and full export of your data.”
    - “Upgrades start right away and you pay only the difference for this period. Moving to a smaller plan takes effect when the period ends.”

## Copy

### Template

- “Choose a plan”
- “Plans unlock what Sigo can do. AI models aren’t sold: chat runs on Sigo’s free model or your own key.”
- “Billing period”
- “Monthly”
- “Yearly”
- “Save 20%”
- “Close”
- “Plan comparison”
- “Included”
- “Not included”
- “—”
- “On every plan:”
- “Sigo’s free model, your own model key, official connectors, Bots on this computer, and full export of your data.”
- “Upgrades start right away and you pay only the difference for this period. Moving to a smaller plan takes effect when the period ends.”

### Script (default data and state-switched copy)

- “Free”
- “For one person getting started.”
- “Pro”
- “For working across many Workspaces, with Bots that run in the background.”
- “Max”
- “For heavy automation and more cloud computer time.”
- “per month”
- “billed yearly”
- “billed monthly”
- “Current”
- “Popular”
- “Switch to yearly”
- “Switch to monthly”
- “Current plan”
- “Switch to”
- “Upgrade to”
- “Workspaces and collaboration”
- “Workspaces you own”
- “Unlimited”
- “Workspaces you join as a Member”
- “Active Tasks”
- “Version history”
- “Storage”
- “Bots”
- “Routines”
- “Custom MCP servers”
- “Cloud computer”
- “Prices in USD. Every Workspace has unlimited members. Guests are free on every plan.”
