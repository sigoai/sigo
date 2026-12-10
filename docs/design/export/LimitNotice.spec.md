<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Component · LimitNotice plan limit notice (LimitNotice)

- Source: [LimitNotice.dc.html](../LimitNotice.dc.html)
- Source hash: `sha256:fb497931b9aa27b8`
- Page title: Component · LimitNotice
- Group: Shared components
- Preview size: 720 × 1060
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `kind` | enum | all / members / spaces / bots / needsMax / guests / storage / history / tasksMember | "all" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| kind=all / members / spaces / bots / needsMax / guests / storage / history / tasksMember | desktop | not-started | 0 |
| kind=all / members / spaces / bots / needsMax / guests / storage / history / tasksMember | web | not-started | 0 |

State screenshots (run `pnpm design:render LimitNotice` into `docs/design/export/LimitNotice/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| kind=all | dark | `LimitNotice/kind-all.dark.png` |
| kind=all | light | `LimitNotice/kind-all.light.png` |
| kind=members | dark | `LimitNotice/kind-members.dark.png` |
| kind=members | light | `LimitNotice/kind-members.light.png` |
| kind=spaces | dark | `LimitNotice/kind-spaces.dark.png` |
| kind=spaces | light | `LimitNotice/kind-spaces.light.png` |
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

`--accent`, `--fg`, `--fg-muted`, `--fg-on-accent`, `--fill-regular`, `--fill-strong`, `--font-sans`, `--line-hair`, `--radius-capsule`, `--radius-card`, `--status-attention`, `--surface-card`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- each `{{items}}` as `n`
  - “{{n.caption}}”
  - div role=“status”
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

- “Invite people · your Space, on Free”
- “Payments has 3 of 3 members”
- “Spaces on Free fit 3 people. Pro fits 10, Max has no limit. People you invite never pay.”
- “Upgrade to Pro”
- “New Space · on Free”
- “You own 3 of 3 Spaces”
- “Archive a Space you’re done with, or upgrade for unlimited Spaces.”
- “New Bot · on Free”
- “Free includes 1 Bot”
- “Iris is your Bot on Free. Pro adds up to 5 Bots and a cloud computer for when this Mac sleeps.”
- “New Bot · on Pro (Routines and MCP servers read the same)”
- “You have 5 of 5 Bots”
- “Max fits up to 20 Bots, 200 Routines and 4 hours of cloud computer a day.”
- “Upgrade to Max”
- “Invite a guest · on Pro”
- “Guests come with Max”
- “A guest sees only what you share with them and never pays. On Pro, invite them as a member instead.”
- “Upload · on Free”
- “Storage is full: 1 GB of 1 GB”
- “Remove large attachments to make room, or upgrade for 50 GB. Nothing you saved is removed.”
- “Version history · on Free”
- “Free shows the last 7 days”
- “Older versions are kept, not deleted. Pro shows 90 days, Max shows everything.”
- “New Task · member of someone else’s Space”
- “Payments has 250 of 250 active Tasks”
- “Archive finished Tasks to make room, or ask Mei, who owns this Space.”
- “Ask Mei”
