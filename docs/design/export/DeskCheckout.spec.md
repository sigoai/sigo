<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · Checkout handoff (DeskCheckout)

- Source: [DeskCheckout.dc.html](../DeskCheckout.dc.html)
- Source hash: `sha256:4912f07056a58984`
- Page title: Desktop · Checkout handoff
- Group: Desktop / Web
- Preview size: 1440 × 900
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `platform` | enum | desktop / web | "desktop" |
| `state` | enum | waiting / unconfirmed / paid / paidAfterLimit / paidAgain / canceled | "waiting" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| platform=desktop, state=waiting / unconfirmed / paid / paidAfterLimit / paidAgain / canceled | desktop | not-started | 0 |
| platform=web, state=waiting / unconfirmed / paid / paidAfterLimit / paidAgain / canceled | web | not-started | 0 |

State screenshots (run `pnpm design:render DeskCheckout` into `docs/design/export/DeskCheckout/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| platform=desktop, state=waiting | dark | `DeskCheckout/platform-desktop__state-waiting.dark.png` |
| platform=desktop, state=waiting | light | `DeskCheckout/platform-desktop__state-waiting.light.png` |
| platform=desktop, state=unconfirmed | dark | `DeskCheckout/platform-desktop__state-unconfirmed.dark.png` |
| platform=desktop, state=unconfirmed | light | `DeskCheckout/platform-desktop__state-unconfirmed.light.png` |
| platform=desktop, state=paid | dark | `DeskCheckout/platform-desktop__state-paid.dark.png` |
| platform=desktop, state=paid | light | `DeskCheckout/platform-desktop__state-paid.light.png` |
| platform=desktop, state=paidAfterLimit | dark | `DeskCheckout/platform-desktop__state-paidAfterLimit.dark.png` |
| platform=desktop, state=paidAfterLimit | light | `DeskCheckout/platform-desktop__state-paidAfterLimit.light.png` |
| platform=desktop, state=paidAgain | dark | `DeskCheckout/platform-desktop__state-paidAgain.dark.png` |
| platform=desktop, state=paidAgain | light | `DeskCheckout/platform-desktop__state-paidAgain.light.png` |
| platform=desktop, state=canceled | dark | `DeskCheckout/platform-desktop__state-canceled.dark.png` |
| platform=desktop, state=canceled | light | `DeskCheckout/platform-desktop__state-canceled.light.png` |
| platform=web, state=waiting | dark | `DeskCheckout/platform-web__state-waiting.dark.png` |
| platform=web, state=waiting | light | `DeskCheckout/platform-web__state-waiting.light.png` |
| platform=web, state=unconfirmed | dark | `DeskCheckout/platform-web__state-unconfirmed.dark.png` |
| platform=web, state=unconfirmed | light | `DeskCheckout/platform-web__state-unconfirmed.light.png` |
| platform=web, state=paid | dark | `DeskCheckout/platform-web__state-paid.dark.png` |
| platform=web, state=paid | light | `DeskCheckout/platform-web__state-paid.light.png` |
| platform=web, state=paidAfterLimit | dark | `DeskCheckout/platform-web__state-paidAfterLimit.dark.png` |
| platform=web, state=paidAfterLimit | light | `DeskCheckout/platform-web__state-paidAfterLimit.light.png` |
| platform=web, state=paidAgain | dark | `DeskCheckout/platform-web__state-paidAgain.dark.png` |
| platform=web, state=paidAgain | light | `DeskCheckout/platform-web__state-paidAgain.light.png` |
| platform=web, state=canceled | dark | `DeskCheckout/platform-web__state-canceled.dark.png` |
| platform=web, state=canceled | light | `DeskCheckout/platform-web__state-canceled.light.png` |

## Shared components

- **DeskShell** (theme={{theme}}, platform={{platform}}, bots=populated)

## Token

`--danger`, `--elevation-modal`, `--fg`, `--fg-muted`, `--fg-on-danger`, `--fg-on-primary`, `--fg-subtle`, `--fill-hover`, `--fill-primary`, `--fill-regular`, `--fill-scrim`, `--font-sans`, `--line`, `--radius-capsule`, `--radius-panel`, `--surface-float`, `--surface-ground`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- component **DeskShell**
- section role=“dialog” aria-modal=“true”
  - h2 “{{title}}”
  - p role=“status” “{{body}}”
  - if `{{closes}}`
    - button aria-label=“Close” type=“button”
      - svg
  - if `{{news}}`
    - ul
      - each `{{news}}` as `n`
        - li
          - svg
          - “{{n}}”
  - if `{{waits}}`
    - svg
    - “Waiting”
  - if `{{cancel}}`
    - button type=“button” “{{cancel}}”
  - button type=“button”
    - “{{action}}”
    - if `{{shortcut}}` “⌘⏎”

## Copy

### Template

- “Close”
- “Waiting”
- “⌘⏎”

### Script (default data and state-switched copy)

- “Finish paying in your browser”
- “Pro is $96 a year. Sigo goes on by itself once it is paid.”
- “Open page again”
- “Cancel”
- “Sigo can’t see the payment yet”
- “If you paid, it shows up here by itself, and you are not charged twice. Check your network if it takes long.”
- “Check again”
- “Close”
- “You’re on Pro”
- “The receipt is on its way to zio@example.com.”
- “Start using Pro”
- “Your new Bot is ready to create. What you typed is still there.”
- “Create Bot”
- “Welcome back to Pro”
- “What was paused is on again.”
- “You didn’t finish paying”
- “Nothing was charged, and you are still on Free.”
- “Try again”
- “Stay on Free”
- “Iris and PR acceptance work again”
- “You can edit Design Crit again”
