<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Component · LimitNotice plan limit notice (LimitNotice)

- Source: [LimitNotice.dc.html](../LimitNotice.dc.html)
- Source hash: `sha256:fc0fa9ed223ae94d`
- Page title: Component · LimitNotice
- Group: Shared components
- Preview size: 720 × 1060
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `kind` | enum | all / workspaces / join / bots / needsMax / guests / storage / history / tasksMember | "all" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| kind=all / workspaces / join / bots / needsMax / guests / storage / history / tasksMember | desktop | implemented | 0 |
| kind=all / workspaces / join / bots / needsMax / guests / storage / history / tasksMember | web | implemented | 0 |

State screenshots (run `pnpm design:render LimitNotice` into `docs/design/export/LimitNotice/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| kind=all | dark | `LimitNotice/kind-all.dark.png` |
| kind=all | light | `LimitNotice/kind-all.light.png` |
| kind=workspaces | dark | `LimitNotice/kind-workspaces.dark.png` |
| kind=workspaces | light | `LimitNotice/kind-workspaces.light.png` |
| kind=join | dark | `LimitNotice/kind-join.dark.png` |
| kind=join | light | `LimitNotice/kind-join.light.png` |
| kind=bots | dark | `LimitNotice/kind-bots.dark.png` |
| kind=bots | light | `LimitNotice/kind-bots.light.png` |
| kind=needsMax | dark | `LimitNotice/kind-needsMax.dark.png` |
| kind=needsMax | light | `LimitNotice/kind-needsMax.light.png` |
| kind=guests | dark | `LimitNotice/kind-guests.dark.png` |
| kind=guests | light | `LimitNotice/kind-guests.light.png` |
| kind=storage | dark | `LimitNotice/kind-storage.dark.png` |
| kind=storage | light | `LimitNotice/kind-storage.light.png` |
| kind=history | dark | `LimitNotice/kind-history.dark.png` |
| kind=history | light | `LimitNotice/kind-history.light.png` |
| kind=tasksMember | dark | `LimitNotice/kind-tasksMember.dark.png` |
| kind=tasksMember | light | `LimitNotice/kind-tasksMember.light.png` |

## Shared components

Does not reference shared components.

## Token

`--fg`, `--fg-muted`, `--fg-on-primary`, `--fill-primary`, `--fill-regular`, `--fill-strong`, `--font-sans`, `--line-hair`, `--radius-capsule`, `--radius-card`, `--status-attention`, `--surface-card`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- each `{{items}}` as `n`
  - “{{n.caption}}”
  - div role=“status”
    - if `{{n.isLimit}}`
      - svg
    - if `{{n.isInfo}}`
      - svg
    - “{{n.title}}”
    - “{{n.body}}”
    - if `{{n.canBuy}}`
      - a → DeskPlans “Compare plans”
      - a → DeskPlans “{{n.cta}}”
    - if `{{n.hasAsk}}`
      - button type=“button” “{{n.ask}}”

## Copy

### Template

- “Compare plans”

### Script (default data and state-switched copy)

- “New Workspace · on Free”
- “You own 1 of 1 Workspaces”
- “Free includes one Workspace you own. Delete one you’re done with, or upgrade for unlimited Workspaces.”
- “Upgrade to Pro”
- “Join a Workspace as a Member · your account on Free”
- “You’ve joined 1 of 1 Workspaces”
- “On Free, you can join one other Workspace as a Member. Upgrade to join more. Joining as a Guest is always free.”
- “New Bot · on Free”
- “Free includes 1 Bot”
- “Iris is your Bot on Free. Pro adds up to 5 Bots and a cloud computer for when this Mac sleeps.”
- “New Bot · on Pro (Routines and MCP servers read the same)”
- “You have 5 of 5 Bots”
- “Max fits up to 20 Bots, 200 Routines and 4 hours of cloud computer a day.”
- “Upgrade to Max”
- “Invite a guest · every plan (note, no upgrade)”
- “Guests are free”
- “Guests can view, comment, and review, but can’t edit. Inviting guests is free on every plan.”
- “Upload · on Free”
- “Storage is full: 1 GB of 1 GB”
- “Remove large attachments to make room, or upgrade for 50 GB. Nothing you saved is removed.”
- “Version history · on Free”
- “Free shows the last 7 days”
- “Older versions are kept, not deleted. Pro shows 90 days, Max shows everything.”
- “New Task · member of someone else’s Workspace”
- “Payments has 250 of 250 active Tasks”
- “Archive finished Tasks to make room, or ask Mei, who owns this Workspace.”
- “Ask Mei”
