<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · Checkout handoff (DeskCheckout)

- Source: [DeskCheckout.dc.html](../DeskCheckout.dc.html)
- Source hash: `sha256:432b9bc8121c01b2`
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
| `state` | enum | all / waiting / success / canceled | "all" |
| `plan` | enum | pro / max | "pro" |
| `returning` | boolean | true / false | true |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| platform=desktop, state=all / waiting / success / canceled, plan=pro / max, returning=true / false | desktop | not-started | 0 |
| platform=web, state=all / waiting / success / canceled, plan=pro / max, returning=true / false | web | not-started | 0 |

State screenshots (run `pnpm design:render DeskCheckout` into `docs/design/export/DeskCheckout/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| platform=desktop, state=all, plan=pro, returning=true | dark | `DeskCheckout/platform-desktop__state-all__plan-pro__returning-true.dark.png` |
| platform=desktop, state=all, plan=pro, returning=true | light | `DeskCheckout/platform-desktop__state-all__plan-pro__returning-true.light.png` |
| platform=desktop, state=all, plan=pro, returning=false | dark | `DeskCheckout/platform-desktop__state-all__plan-pro__returning-false.dark.png` |
| platform=desktop, state=all, plan=pro, returning=false | light | `DeskCheckout/platform-desktop__state-all__plan-pro__returning-false.light.png` |
| platform=desktop, state=all, plan=max, returning=true | dark | `DeskCheckout/platform-desktop__state-all__plan-max__returning-true.dark.png` |
| platform=desktop, state=all, plan=max, returning=true | light | `DeskCheckout/platform-desktop__state-all__plan-max__returning-true.light.png` |
| platform=desktop, state=all, plan=max, returning=false | dark | `DeskCheckout/platform-desktop__state-all__plan-max__returning-false.dark.png` |
| platform=desktop, state=all, plan=max, returning=false | light | `DeskCheckout/platform-desktop__state-all__plan-max__returning-false.light.png` |
| platform=desktop, state=waiting, plan=pro, returning=true | dark | `DeskCheckout/platform-desktop__state-waiting__plan-pro__returning-true.dark.png` |
| platform=desktop, state=waiting, plan=pro, returning=true | light | `DeskCheckout/platform-desktop__state-waiting__plan-pro__returning-true.light.png` |
| platform=desktop, state=waiting, plan=pro, returning=false | dark | `DeskCheckout/platform-desktop__state-waiting__plan-pro__returning-false.dark.png` |
| platform=desktop, state=waiting, plan=pro, returning=false | light | `DeskCheckout/platform-desktop__state-waiting__plan-pro__returning-false.light.png` |
| platform=desktop, state=waiting, plan=max, returning=true | dark | `DeskCheckout/platform-desktop__state-waiting__plan-max__returning-true.dark.png` |
| platform=desktop, state=waiting, plan=max, returning=true | light | `DeskCheckout/platform-desktop__state-waiting__plan-max__returning-true.light.png` |
| platform=desktop, state=waiting, plan=max, returning=false | dark | `DeskCheckout/platform-desktop__state-waiting__plan-max__returning-false.dark.png` |
| platform=desktop, state=waiting, plan=max, returning=false | light | `DeskCheckout/platform-desktop__state-waiting__plan-max__returning-false.light.png` |
| platform=desktop, state=success, plan=pro, returning=true | dark | `DeskCheckout/platform-desktop__state-success__plan-pro__returning-true.dark.png` |
| platform=desktop, state=success, plan=pro, returning=true | light | `DeskCheckout/platform-desktop__state-success__plan-pro__returning-true.light.png` |
| platform=desktop, state=success, plan=pro, returning=false | dark | `DeskCheckout/platform-desktop__state-success__plan-pro__returning-false.dark.png` |
| platform=desktop, state=success, plan=pro, returning=false | light | `DeskCheckout/platform-desktop__state-success__plan-pro__returning-false.light.png` |
| platform=desktop, state=success, plan=max, returning=true | dark | `DeskCheckout/platform-desktop__state-success__plan-max__returning-true.dark.png` |
| platform=desktop, state=success, plan=max, returning=true | light | `DeskCheckout/platform-desktop__state-success__plan-max__returning-true.light.png` |
| platform=desktop, state=success, plan=max, returning=false | dark | `DeskCheckout/platform-desktop__state-success__plan-max__returning-false.dark.png` |
| platform=desktop, state=success, plan=max, returning=false | light | `DeskCheckout/platform-desktop__state-success__plan-max__returning-false.light.png` |
| platform=desktop, state=canceled, plan=pro, returning=true | dark | `DeskCheckout/platform-desktop__state-canceled__plan-pro__returning-true.dark.png` |
| platform=desktop, state=canceled, plan=pro, returning=true | light | `DeskCheckout/platform-desktop__state-canceled__plan-pro__returning-true.light.png` |
| platform=desktop, state=canceled, plan=pro, returning=false | dark | `DeskCheckout/platform-desktop__state-canceled__plan-pro__returning-false.dark.png` |
| platform=desktop, state=canceled, plan=pro, returning=false | light | `DeskCheckout/platform-desktop__state-canceled__plan-pro__returning-false.light.png` |
| platform=desktop, state=canceled, plan=max, returning=true | dark | `DeskCheckout/platform-desktop__state-canceled__plan-max__returning-true.dark.png` |
| platform=desktop, state=canceled, plan=max, returning=true | light | `DeskCheckout/platform-desktop__state-canceled__plan-max__returning-true.light.png` |
| platform=desktop, state=canceled, plan=max, returning=false | dark | `DeskCheckout/platform-desktop__state-canceled__plan-max__returning-false.dark.png` |
| platform=desktop, state=canceled, plan=max, returning=false | light | `DeskCheckout/platform-desktop__state-canceled__plan-max__returning-false.light.png` |
| platform=web, state=all, plan=pro, returning=true | dark | `DeskCheckout/platform-web__state-all__plan-pro__returning-true.dark.png` |
| platform=web, state=all, plan=pro, returning=true | light | `DeskCheckout/platform-web__state-all__plan-pro__returning-true.light.png` |
| platform=web, state=all, plan=pro, returning=false | dark | `DeskCheckout/platform-web__state-all__plan-pro__returning-false.dark.png` |
| platform=web, state=all, plan=pro, returning=false | light | `DeskCheckout/platform-web__state-all__plan-pro__returning-false.light.png` |
| platform=web, state=all, plan=max, returning=true | dark | `DeskCheckout/platform-web__state-all__plan-max__returning-true.dark.png` |
| platform=web, state=all, plan=max, returning=true | light | `DeskCheckout/platform-web__state-all__plan-max__returning-true.light.png` |
| platform=web, state=all, plan=max, returning=false | dark | `DeskCheckout/platform-web__state-all__plan-max__returning-false.dark.png` |
| platform=web, state=all, plan=max, returning=false | light | `DeskCheckout/platform-web__state-all__plan-max__returning-false.light.png` |
| platform=web, state=waiting, plan=pro, returning=true | dark | `DeskCheckout/platform-web__state-waiting__plan-pro__returning-true.dark.png` |
| platform=web, state=waiting, plan=pro, returning=true | light | `DeskCheckout/platform-web__state-waiting__plan-pro__returning-true.light.png` |
| platform=web, state=waiting, plan=pro, returning=false | dark | `DeskCheckout/platform-web__state-waiting__plan-pro__returning-false.dark.png` |
| platform=web, state=waiting, plan=pro, returning=false | light | `DeskCheckout/platform-web__state-waiting__plan-pro__returning-false.light.png` |
| platform=web, state=waiting, plan=max, returning=true | dark | `DeskCheckout/platform-web__state-waiting__plan-max__returning-true.dark.png` |
| platform=web, state=waiting, plan=max, returning=true | light | `DeskCheckout/platform-web__state-waiting__plan-max__returning-true.light.png` |
| platform=web, state=waiting, plan=max, returning=false | dark | `DeskCheckout/platform-web__state-waiting__plan-max__returning-false.dark.png` |
| platform=web, state=waiting, plan=max, returning=false | light | `DeskCheckout/platform-web__state-waiting__plan-max__returning-false.light.png` |
| platform=web, state=success, plan=pro, returning=true | dark | `DeskCheckout/platform-web__state-success__plan-pro__returning-true.dark.png` |
| platform=web, state=success, plan=pro, returning=true | light | `DeskCheckout/platform-web__state-success__plan-pro__returning-true.light.png` |
| platform=web, state=success, plan=pro, returning=false | dark | `DeskCheckout/platform-web__state-success__plan-pro__returning-false.dark.png` |
| platform=web, state=success, plan=pro, returning=false | light | `DeskCheckout/platform-web__state-success__plan-pro__returning-false.light.png` |
| platform=web, state=success, plan=max, returning=true | dark | `DeskCheckout/platform-web__state-success__plan-max__returning-true.dark.png` |
| platform=web, state=success, plan=max, returning=true | light | `DeskCheckout/platform-web__state-success__plan-max__returning-true.light.png` |
| platform=web, state=success, plan=max, returning=false | dark | `DeskCheckout/platform-web__state-success__plan-max__returning-false.dark.png` |
| platform=web, state=success, plan=max, returning=false | light | `DeskCheckout/platform-web__state-success__plan-max__returning-false.light.png` |
| platform=web, state=canceled, plan=pro, returning=true | dark | `DeskCheckout/platform-web__state-canceled__plan-pro__returning-true.dark.png` |
| platform=web, state=canceled, plan=pro, returning=true | light | `DeskCheckout/platform-web__state-canceled__plan-pro__returning-true.light.png` |
| platform=web, state=canceled, plan=pro, returning=false | dark | `DeskCheckout/platform-web__state-canceled__plan-pro__returning-false.dark.png` |
| platform=web, state=canceled, plan=pro, returning=false | light | `DeskCheckout/platform-web__state-canceled__plan-pro__returning-false.light.png` |
| platform=web, state=canceled, plan=max, returning=true | dark | `DeskCheckout/platform-web__state-canceled__plan-max__returning-true.dark.png` |
| platform=web, state=canceled, plan=max, returning=true | light | `DeskCheckout/platform-web__state-canceled__plan-max__returning-true.light.png` |
| platform=web, state=canceled, plan=max, returning=false | dark | `DeskCheckout/platform-web__state-canceled__plan-max__returning-false.dark.png` |
| platform=web, state=canceled, plan=max, returning=false | light | `DeskCheckout/platform-web__state-canceled__plan-max__returning-false.light.png` |

## Shared components

- **DeskShell** (theme={{theme}}, platform={{platform}}, bots=populated)

## Token

`--accent`, `--accent-dim`, `--elevation-modal`, `--fg`, `--fg-muted`, `--fg-on-accent`, `--fill-regular`, `--fill-scrim`, `--fill-strong`, `--font-sans`, `--line-hair`, `--radius-capsule`, `--radius-card`, `--radius-panel`, `--status-done`, `--surface-card`, `--surface-ground`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- component **DeskShell**
- each `{{cards}}` as `c`
  - “{{c.caption}}”
  - section role=“dialog” aria-label=“{{c.title}}” aria-modal=“true”
    - if `{{c.isWait}}`
      - svg
    - if `{{c.isDone}}`
      - svg
    - if `{{c.isCancel}}`
      - svg
    - h2 “{{c.title}}”
    - p role=“{{c.bodyRole}}” “{{c.body}}”
    - if `{{c.isDone}}`
      - ul
        - each `{{unlocked}}` as `u`
          - li
            - svg
            - “{{u}}”
    - if `{{c.hasSecondary}}`
      - button type=“button” “{{c.secondary}}”
    - button type=“button” “{{c.primary}}”
    - “{{c.foot}}”

## Copy

### Template

The template has no copy.

### Script (default data and state-switched copy)

- “Max”
- “Pro”
- “Finish in your browser”
- “We opened a secure Stripe page for”
- “billed yearly. This window updates as soon as payment goes through.”
- “Reopen payment page”
- “Cancel”
- “Card declined? You can try another card or Apple Pay on that page.”
- “You’re on”
- “Thanks. Everything that was read-only is active again, and your receipt is on its way.”
- “Thanks. Your receipt is on its way to your email.”
- “Done”
- “Manage billing any time in Settings › Plan.”
- “Payment not completed”
- “Nothing was charged. You’re still on Free, and everything you made is right where you left it.”
- “Try again”
- “Close”
- “Changed your mind? Upgrade any time from Settings › Plan.”
- “Q1 launch, Hiring and 2 more Spaces are active again”
- “PR acceptance and Sentry on-call are running again”
- “Unlimited members, plus guests”
- “Up to 20 Bots and 200 Routines”
- “Cloud computer, 4 hours a day”
- “Unlimited Spaces, 10 people each”
- “Up to 5 Bots and 50 Routines”
- “Cloud computer, 1 hour a day”
