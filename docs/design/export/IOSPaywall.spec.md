<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# iOS · Upgrade (In-App Purchase) (IOSPaywall)

- Source: [IOSPaywall.dc.html](../IOSPaywall.dc.html)
- Source hash: `sha256:90254efedb71ab4b`
- Page title: iOS · Plans
- Group: iOS
- Preview size: 390 × 844
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `state` | enum | pro / monthly / max / buying / failed / nothingToRestore / noPrices / bought / restored / onPlan / onWeb | "pro" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| state=pro / monthly / max / onWeb | ios | partial | 1 |
| state=buying / failed / nothingToRestore / noPrices / bought / restored / onPlan | ios | not-started | 0 |

State screenshots (run `pnpm design:render IOSPaywall` into `docs/design/export/IOSPaywall/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| state=pro | dark | `IOSPaywall/state-pro.dark.png` |
| state=pro | light | `IOSPaywall/state-pro.light.png` |
| state=monthly | dark | `IOSPaywall/state-monthly.dark.png` |
| state=monthly | light | `IOSPaywall/state-monthly.light.png` |
| state=max | dark | `IOSPaywall/state-max.dark.png` |
| state=max | light | `IOSPaywall/state-max.light.png` |
| state=onWeb | dark | `IOSPaywall/state-onWeb.dark.png` |
| state=onWeb | light | `IOSPaywall/state-onWeb.light.png` |
| state=buying | dark | `IOSPaywall/state-buying.dark.png` |
| state=buying | light | `IOSPaywall/state-buying.light.png` |
| state=failed | dark | `IOSPaywall/state-failed.dark.png` |
| state=failed | light | `IOSPaywall/state-failed.light.png` |
| state=nothingToRestore | dark | `IOSPaywall/state-nothingToRestore.dark.png` |
| state=nothingToRestore | light | `IOSPaywall/state-nothingToRestore.light.png` |
| state=noPrices | dark | `IOSPaywall/state-noPrices.dark.png` |
| state=noPrices | light | `IOSPaywall/state-noPrices.light.png` |
| state=bought | dark | `IOSPaywall/state-bought.dark.png` |
| state=bought | light | `IOSPaywall/state-bought.light.png` |
| state=restored | dark | `IOSPaywall/state-restored.dark.png` |
| state=restored | light | `IOSPaywall/state-restored.light.png` |
| state=onPlan | dark | `IOSPaywall/state-onPlan.dark.png` |
| state=onPlan | light | `IOSPaywall/state-onPlan.light.png` |

## Shared components

Does not reference shared components.

## Token

`--accent`, `--danger`, `--fg`, `--fg-muted`, `--fg-on-primary`, `--fill-primary`, `--fill-segment-on`, `--fill-strong`, `--line-control`, `--line-glass`, `--line-glass-highlight`, `--line-hair`, `--surface-card`, `--surface-glass`, `--surface-grouped`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- main aria-label=“{{title}}”
  - header aria-label=“Navigation”
    - button aria-label=“Close” type=“button”
      - svg
    - if `{{shop}}`
      - button type=“button” “Restore purchase”
  - if `{{shop}}`
    - h1 “{{title}}”
    - p “{{text}}”
    - div role=“radiogroup” aria-label=“Plan”
      - each `{{plans}}` as `p`
        - button role=“radio” aria-checked=“{{p.on}}” type=“button” “{{p.name}}”
    - ul aria-label=“What you get”
      - each `{{gains}}` as `g`
        - li
          - svg
          - “{{g.what}}”
          - “{{g.why}}”
    - div role=“radiogroup” aria-label=“Pay”
      - each `{{periods}}` as `p`
        - button role=“radio” aria-checked=“{{p.on}}” type=“button”
          - “{{p.name}}”
          - “{{p.sub}}”
          - “{{p.price}}”
    - if `{{problem}}`
      - p role=“alert” “{{problem}}”
    - button type=“button”
      - if `{{busy}}`
        - svg
      - “{{action}}”
    - p
      - “Renews until you cancel it with Apple.”
      - a “Terms”
      - “·”
      - a “Privacy”
  - if `{{settled}}`
    - h1 “{{title}}”
    - p “{{text}}”
    - each `{{buttons}}` as `b`
      - button type=“button” “{{b.text}}”

## Copy

### Template

- “Navigation”
- “Close”
- “Restore purchase”
- “Plan”
- “What you get”
- “Pay”
- “Renews until you cancel it with Apple.”
- “Terms”
- “·”
- “Privacy”

### Script (default data and state-switched copy)

- “Max”
- “Pro”
- “They work alone and ask when needed”
- “A cloud computer, 4 hours a day”
- “Work goes on while your computers are off”
- “As many Workspaces as you like”
- “Your own or shared. Inviting people is free”
- “Everything you did, kept”
- “All history, and 250 GB for files”
- “A cloud computer, 1 hour a day”
- “And 50 GB for files”
- “You are on Pro”
- “You can now have 5 Bots, and they can work on a cloud computer.”
- “Create a Bot”
- “Not now”
- “Pro is back”
- “Apple found your purchase. It renews on December 23, 2027.”
- “Close”
- “$96 a year. It renews on December 23, 2027.”
- “Switch to Max”
- “Manage with Apple”
- “You pay for Pro on the web”
- “Change or cancel it in Sigo on your computer. Buying it here too would charge you twice.”
- “$20 a month”
- “$8 a month”
- “Yearly”
- “Save 20%”
- “, save 20%”
- “Monthly”
- “Stop any month”
- “Let more work run without you”
- “Your own agents and computers stay free. AI models are not part of a plan.”
- “Buying…”
- “Try again”
- “Get”
- “Payment failed. You were not charged.”
- “No Sigo purchase on this Apple Account.”
- “The App Store did not answer.”
