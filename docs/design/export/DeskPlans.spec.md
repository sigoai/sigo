<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · Compare plans (DeskPlans)

- Source: [DeskPlans.dc.html](../DeskPlans.dc.html)
- Source hash: `sha256:f93e34aae9468e3a`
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
| `state` | enum | free / freeMonthly / pro / proToYearly / max / compare | "free" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| platform=desktop, state=free / freeMonthly / pro / proToYearly / max / compare | desktop | not-started | 0 |
| platform=web, state=free / freeMonthly / pro / proToYearly / max / compare | web | not-started | 0 |

State screenshots (run `pnpm design:render DeskPlans` into `docs/design/export/DeskPlans/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| platform=desktop, state=free | dark | `DeskPlans/platform-desktop__state-free.dark.png` |
| platform=desktop, state=free | light | `DeskPlans/platform-desktop__state-free.light.png` |
| platform=desktop, state=freeMonthly | dark | `DeskPlans/platform-desktop__state-freeMonthly.dark.png` |
| platform=desktop, state=freeMonthly | light | `DeskPlans/platform-desktop__state-freeMonthly.light.png` |
| platform=desktop, state=pro | dark | `DeskPlans/platform-desktop__state-pro.dark.png` |
| platform=desktop, state=pro | light | `DeskPlans/platform-desktop__state-pro.light.png` |
| platform=desktop, state=proToYearly | dark | `DeskPlans/platform-desktop__state-proToYearly.dark.png` |
| platform=desktop, state=proToYearly | light | `DeskPlans/platform-desktop__state-proToYearly.light.png` |
| platform=desktop, state=max | dark | `DeskPlans/platform-desktop__state-max.dark.png` |
| platform=desktop, state=max | light | `DeskPlans/platform-desktop__state-max.light.png` |
| platform=desktop, state=compare | dark | `DeskPlans/platform-desktop__state-compare.dark.png` |
| platform=desktop, state=compare | light | `DeskPlans/platform-desktop__state-compare.light.png` |
| platform=web, state=free | dark | `DeskPlans/platform-web__state-free.dark.png` |
| platform=web, state=free | light | `DeskPlans/platform-web__state-free.light.png` |
| platform=web, state=freeMonthly | dark | `DeskPlans/platform-web__state-freeMonthly.dark.png` |
| platform=web, state=freeMonthly | light | `DeskPlans/platform-web__state-freeMonthly.light.png` |
| platform=web, state=pro | dark | `DeskPlans/platform-web__state-pro.dark.png` |
| platform=web, state=pro | light | `DeskPlans/platform-web__state-pro.light.png` |
| platform=web, state=proToYearly | dark | `DeskPlans/platform-web__state-proToYearly.dark.png` |
| platform=web, state=proToYearly | light | `DeskPlans/platform-web__state-proToYearly.light.png` |
| platform=web, state=max | dark | `DeskPlans/platform-web__state-max.dark.png` |
| platform=web, state=max | light | `DeskPlans/platform-web__state-max.light.png` |
| platform=web, state=compare | dark | `DeskPlans/platform-web__state-compare.dark.png` |
| platform=web, state=compare | light | `DeskPlans/platform-web__state-compare.light.png` |

## Shared components

- **DeskShell** (theme={{theme}}, platform={{platform}}, bots=populated)

## Token

`--danger`, `--elevation-modal`, `--elevation-rest`, `--fg`, `--fg-muted`, `--fg-on-danger`, `--fg-on-primary`, `--fg-subtle`, `--fill-faint`, `--fill-hover`, `--fill-primary`, `--fill-regular`, `--fill-scrim`, `--fill-segment`, `--fill-segment-on`, `--font-sans`, `--line`, `--radius-capsule`, `--radius-card`, `--radius-panel`, `--surface-float`, `--surface-ground`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- component **DeskShell**
- section role=“dialog” aria-modal=“true”
  - header
    - h2 “Choose a plan”
    - p “Every plan runs agents on your own computers, as many as you like.”
    - span role=“radiogroup” aria-label=“Billing”
      - button role=“radio” aria-checked=“{{yearlyOn}}” type=“button” “Yearly, 20% less”
      - button role=“radio” aria-checked=“{{monthlyOn}}” type=“button” “Monthly”
  - button aria-label=“Close” type=“button”
    - svg
  - each `{{plans}}` as `p`
    - section aria-label=“{{p.name}}”
      - h3 “{{p.name}}”
      - p “{{p.who}}”
      - “{{p.price}}”
      - “{{p.per}}”
      - “{{p.billed}}”
      - if `{{p.yours}}`
        - svg
        - “Your plan”
      - if `{{p.action}}`
        - button type=“button” “{{p.action}}”
      - ul
        - each `{{p.lines}}` as `l`
          - li “{{l.text}}”
  - if `{{all}}`
    - div role=“table” aria-label=“Everything in each plan”
      - each `{{rows}}` as `r`
        - div role=“row”
          - span role=“rowheader” “{{r.name}}”
          - each `{{r.cells}}` as `c`
            - span role=“cell” “{{c}}”
  - footer
    - p “{{note}}”
    - button aria-expanded=“{{allOpen}}” type=“button” “{{allLabel}}”

## Copy

### Template

- “Choose a plan”
- “Every plan runs agents on your own computers, as many as you like.”
- “Billing”
- “Yearly, 20% less”
- “Monthly”
- “Close”
- “Your plan”
- “Everything in each plan”

### Script (default data and state-switched copy)

- “Pro”
- “Max”
- “Free”
- “You are trying Sigo on your own.”
- “-No cloud computer”
- “You work with others, or want Bots that keep going while your computers sleep.”
- “Any number of Workspaces”
- “Cloud computer, 1 hour a day”
- “Your Bots work most of the day.”
- “Cloud computer, 4 hours a day”
- “All history”
- “a month”
- “For as long as you like”
- “once a year”
- “Every month”
- “Switch to yearly”
- “Upgrade to”
- “Switch to”
- “Show less”
- “Compare everything”
- “Active Tasks”
- “No limit”
- “Files”
- “Routines”
- “MCP servers of your own”
- “Guests in your Workspaces”
- “Sigo’s free model, or your own”
- “Included”
- “You pay in your browser and can stop any time. Nothing you made is ever deleted. Prices in US dollars.”
- “Moving up starts now and costs only the difference. Moving down waits until the time you paid for is over.”
