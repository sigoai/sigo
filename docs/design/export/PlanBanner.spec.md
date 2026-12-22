<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Component · PlanBanner plan status banner (PlanBanner)

- Source: [PlanBanner.dc.html](../PlanBanner.dc.html)
- Source hash: `sha256:359cf3a8330a20e2`
- Page title: Component · PlanBanner
- Group: Shared components
- Preview size: 960 × 560
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `kind` | enum | all / pastDue / pastDueApple / ending / frozenHolder / frozenMember / frozenJoin | "all" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| kind=all / pastDue / pastDueApple / ending / frozenHolder / frozenMember / frozenJoin | desktop | not-started | 0 |
| kind=all / pastDue / pastDueApple / ending / frozenHolder / frozenMember / frozenJoin | web | not-started | 0 |

State screenshots (run `pnpm design:render PlanBanner` into `docs/design/export/PlanBanner/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| kind=all | dark | `PlanBanner/kind-all.dark.png` |
| kind=all | light | `PlanBanner/kind-all.light.png` |
| kind=pastDue | dark | `PlanBanner/kind-pastDue.dark.png` |
| kind=pastDue | light | `PlanBanner/kind-pastDue.light.png` |
| kind=pastDueApple | dark | `PlanBanner/kind-pastDueApple.dark.png` |
| kind=pastDueApple | light | `PlanBanner/kind-pastDueApple.light.png` |
| kind=ending | dark | `PlanBanner/kind-ending.dark.png` |
| kind=ending | light | `PlanBanner/kind-ending.light.png` |
| kind=frozenHolder | dark | `PlanBanner/kind-frozenHolder.dark.png` |
| kind=frozenHolder | light | `PlanBanner/kind-frozenHolder.light.png` |
| kind=frozenMember | dark | `PlanBanner/kind-frozenMember.dark.png` |
| kind=frozenMember | light | `PlanBanner/kind-frozenMember.light.png` |
| kind=frozenJoin | dark | `PlanBanner/kind-frozenJoin.dark.png` |
| kind=frozenJoin | light | `PlanBanner/kind-frozenJoin.light.png` |

## Shared components

Does not reference shared components.

## Token

`--fg`, `--fg-muted`, `--fg-on-primary`, `--fg-subtle`, `--fill-primary`, `--fill-regular`, `--fill-strong`, `--font-sans`, `--line-hair`, `--radius-capsule`, `--radius-card`, `--status-attention`, `--surface-card`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- each `{{items}}` as `b`
  - “{{b.caption}}”
  - div role=“{{b.role}}”
    - “{{b.title}}”
    - “{{b.body}}”
    - if `{{b.hasCta2}}`
      - button type=“button” “{{b.cta2}}”
    - button type=“button” “{{b.cta}}”
    - if `{{b.dismissible}}`
      - button aria-label=“Dismiss” type=“button”
        - svg

## Copy

### Template

- “Dismiss”

### Script (default data and state-switched copy)

- “Payment failed · web billing, 7-day grace, can’t dismiss”
- “We couldn’t charge your card.”
- “Pro stays on until Dec 16 while you update it.”
- “Update payment”
- “Payment failed · App Store billing, Apple retries”
- “Apple couldn’t renew Pro.”
- “Pro stays on while Apple retries. Check the payment method on your Apple Account.”
- “Open App Store”
- “Canceled · shows in the last 7 days”
- “Pro ends Jan 9.”
- “After that, anything over Free limits turns read-only. Nothing is deleted.”
- “Keep Pro”
- “Read-only Workspace · seen by its Owner”
- “Q1 launch is read-only.”
- “You didn’t keep it active on Free. Swap it for another Workspace, or upgrade.”
- “Upgrade”
- “Choose what stays active”
- “Read-only Workspace · seen by members”
- “Ask Mei, who owns it. Everything is still here.”
- “Ask Mei”
- “Read-only for you · a Workspace you joined beyond your Free quota”
- “Platform is read-only for you.”
- “You didn’t keep it active on Free. Swap it, or upgrade.”
