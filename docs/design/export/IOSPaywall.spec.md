<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# iOS · Upgrade (In-App Purchase) (IOSPaywall)

- Source: [IOSPaywall.dc.html](../IOSPaywall.dc.html)
- Source hash: `sha256:99d744d23a039007`
- Page title: iOS · Upgrade
- Group: iOS
- Preview size: 390 × 844
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `state` | enum | buy / onWeb | "buy" |
| `plan` | enum | pro / max | "pro" |
| `period` | enum | yearly / monthly | "yearly" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Deviations |
| --- | --- | --- | --- |
| state=buy / onWeb, plan=pro / max, period=yearly / monthly | ios | not-started | 0 |

State screenshots (run `pnpm design:render IOSPaywall` into `docs/design/export/IOSPaywall/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| state=buy, plan=pro, period=yearly | dark | `IOSPaywall/state-buy__plan-pro__period-yearly.dark.png` |
| state=buy, plan=pro, period=yearly | light | `IOSPaywall/state-buy__plan-pro__period-yearly.light.png` |
| state=buy, plan=pro, period=monthly | dark | `IOSPaywall/state-buy__plan-pro__period-monthly.dark.png` |
| state=buy, plan=pro, period=monthly | light | `IOSPaywall/state-buy__plan-pro__period-monthly.light.png` |
| state=buy, plan=max, period=yearly | dark | `IOSPaywall/state-buy__plan-max__period-yearly.dark.png` |
| state=buy, plan=max, period=yearly | light | `IOSPaywall/state-buy__plan-max__period-yearly.light.png` |
| state=buy, plan=max, period=monthly | dark | `IOSPaywall/state-buy__plan-max__period-monthly.dark.png` |
| state=buy, plan=max, period=monthly | light | `IOSPaywall/state-buy__plan-max__period-monthly.light.png` |
| state=onWeb, plan=pro, period=yearly | dark | `IOSPaywall/state-onWeb__plan-pro__period-yearly.dark.png` |
| state=onWeb, plan=pro, period=yearly | light | `IOSPaywall/state-onWeb__plan-pro__period-yearly.light.png` |
| state=onWeb, plan=pro, period=monthly | dark | `IOSPaywall/state-onWeb__plan-pro__period-monthly.dark.png` |
| state=onWeb, plan=pro, period=monthly | light | `IOSPaywall/state-onWeb__plan-pro__period-monthly.light.png` |
| state=onWeb, plan=max, period=yearly | dark | `IOSPaywall/state-onWeb__plan-max__period-yearly.dark.png` |
| state=onWeb, plan=max, period=yearly | light | `IOSPaywall/state-onWeb__plan-max__period-yearly.light.png` |
| state=onWeb, plan=max, period=monthly | dark | `IOSPaywall/state-onWeb__plan-max__period-monthly.dark.png` |
| state=onWeb, plan=max, period=monthly | light | `IOSPaywall/state-onWeb__plan-max__period-monthly.light.png` |

## Shared components

Does not reference shared components.

## Token

`--accent`, `--accent-dim`, `--elevation-rest`, `--fg`, `--fg-muted`, `--fg-on-accent`, `--fill-segment`, `--fill-segment-on`, `--line-glass`, `--line-glass-highlight`, `--line-hair`, `--surface-canvas`, `--surface-card`, `--surface-glass`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- button aria-label=“Close” type=“button”
  - svg
- if `{{canBuy}}`
  - button type=“button” “Restore”
- h1 “Choose a plan”
- p “{{intro}}”
- if `{{canBuy}}`
  - span role=“radiogroup” aria-label=“Plan”
    - button role=“radio” aria-checked=“{{proOn}}” type=“button” “Pro”
    - button role=“radio” aria-checked=“{{maxOn}}” type=“button” “Max”
- ul aria-label=“{{featuresLabel}}”
  - each `{{features}}` as `f`
    - li
      - svg
      - “{{f}}”
- if `{{canBuy}}`
  - div role=“radiogroup” aria-label=“Billing period”
    - each `{{periods}}` as `p`
      - div role=“radio” aria-checked=“{{p.checked}}”
        - “{{p.name}}”
        - “Save 20%”
        - “{{p.sub}}”
        - “{{p.price}}”
- if `{{onWeb}}`
  - div role=“note”
    - svg
    - “You pay for Pro on the web. To change or cancel it, open Settings › Plan in Sigo on your Mac. Buying here would charge you twice, so it’s turned off.”
- button type=“button” “{{cta}}”
- if `{{canBuy}}`
  - p
    - “{{legal}}”
    - a “Terms”
    - “·”
    - a “Privacy”

## Copy

### Template

- “Close”
- “Restore”
- “Choose a plan”
- “Plan”
- “Pro”
- “Max”
- “Billing period”
- “Save 20%”
- “You pay for Pro on the web. To change or cancel it, open Settings › Plan in Sigo on your Mac. Buying here would charge you twice, so it’s turned off.”
- “Terms”
- “·”
- “Privacy”

### Script (default data and state-switched copy)

- “Unlimited Spaces and members”
- “Guests in your Spaces”
- “Up to 20 Bots and 200 Routines”
- “Cloud computer, 4 hours a day”
- “Unlimited Spaces, 10 people each”
- “Up to 5 Bots and 50 Routines”
- “Cloud computer, 1 hour a day”
- “Members you invite never pay”
- “Yearly”
- “a month, billed once a year”
- “Monthly”
- “Cancel any time”
- “Max”
- “Pro”
- “You’re on Pro.”
- “You’re on Free. Plans unlock what Sigo can do; AI models aren’t sold, so use Sigo’s free model or your own key.”
- “Included in your plan”
- “Included in”
- “Done”
- “Get”
- “a year”
- “a month”
- “Renews automatically until canceled in Settings › Apple Account › Subscriptions. Payment is charged to your Apple Account.”
