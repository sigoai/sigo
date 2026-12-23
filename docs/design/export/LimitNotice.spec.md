<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Component · LimitNotice plan limit notice (LimitNotice)

- Source: [LimitNotice.dc.html](../LimitNotice.dc.html)
- Source hash: `sha256:25791dbe2bc04eeb`
- Page title: Component · LimitNotice
- Group: Shared components
- Preview size: 528 × 160
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `kind` | enum | workspaces / join / bots / needsMax / storage / history / tasksMember / readOnlyOwner / readOnlyJoined / readOnlyMember | "bots" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| kind=workspaces / join / bots / needsMax / storage / history / tasksMember | desktop | implemented | 0 |
| kind=workspaces / join / bots / needsMax / storage / history / tasksMember | web | implemented | 0 |
| kind=readOnlyOwner / readOnlyJoined / readOnlyMember | desktop | not-started | 0 |
| kind=readOnlyOwner / readOnlyJoined / readOnlyMember | web | not-started | 0 |

State screenshots (run `pnpm design:render LimitNotice` into `docs/design/export/LimitNotice/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| kind=workspaces | dark | `LimitNotice/kind-workspaces.dark.png` |
| kind=workspaces | light | `LimitNotice/kind-workspaces.light.png` |
| kind=join | dark | `LimitNotice/kind-join.dark.png` |
| kind=join | light | `LimitNotice/kind-join.light.png` |
| kind=bots | dark | `LimitNotice/kind-bots.dark.png` |
| kind=bots | light | `LimitNotice/kind-bots.light.png` |
| kind=needsMax | dark | `LimitNotice/kind-needsMax.dark.png` |
| kind=needsMax | light | `LimitNotice/kind-needsMax.light.png` |
| kind=storage | dark | `LimitNotice/kind-storage.dark.png` |
| kind=storage | light | `LimitNotice/kind-storage.light.png` |
| kind=history | dark | `LimitNotice/kind-history.dark.png` |
| kind=history | light | `LimitNotice/kind-history.light.png` |
| kind=tasksMember | dark | `LimitNotice/kind-tasksMember.dark.png` |
| kind=tasksMember | light | `LimitNotice/kind-tasksMember.light.png` |
| kind=readOnlyOwner | dark | `LimitNotice/kind-readOnlyOwner.dark.png` |
| kind=readOnlyOwner | light | `LimitNotice/kind-readOnlyOwner.light.png` |
| kind=readOnlyJoined | dark | `LimitNotice/kind-readOnlyJoined.dark.png` |
| kind=readOnlyJoined | light | `LimitNotice/kind-readOnlyJoined.light.png` |
| kind=readOnlyMember | dark | `LimitNotice/kind-readOnlyMember.dark.png` |
| kind=readOnlyMember | light | `LimitNotice/kind-readOnlyMember.light.png` |

## Shared components

Does not reference shared components.

## Token

`--danger`, `--fg`, `--fg-muted`, `--fg-on-danger`, `--fg-on-primary`, `--fg-subtle`, `--fill-hover`, `--fill-primary`, `--fill-regular`, `--font-sans`, `--radius-capsule`, `--surface-float`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- div role=“status”
  - p “{{title}}”
  - p “{{body}}”
  - button type=“button” “{{action}}”
  - if `{{second}}`
    - button type=“button” “{{second}}”

## Copy

### Template

The template has no copy.

### Script (default data and state-switched copy)

- “Free has room for one Workspace you own”
- “Delete that one, or upgrade to have as many as you like. What you typed stays here.”
- “Upgrade to Pro”
- “Compare plans”
- “Free has room for one joined Workspace”
- “Leave the other one, upgrade, or ask to come in as a guest, which is always free.”
- “Free has room for one Bot, and that is Iris”
- “Pro has five, and a cloud computer that keeps them going while yours sleep. What you typed stays here.”
- “All five of your Bots are taken”
- “Delete one, or upgrade to Max for twenty. What you typed stays here.”
- “Upgrade to Max”
- “There is no room for this file”
- “Your 1 GB is full. Delete some files, or upgrade for 50 GB. Nothing you have is removed.”
- “Free shows the last 7 days”
- “Older versions are kept. Pro shows 90 days, Max shows all of them.”
- “Payments has no room for another Task”
- “All 250 are taken. Archive some that are done, or ask Leen, who owns it. What you typed stays here.”
- “Ask Leen”
- “Home lab can only be read”
- “Free has room for one Workspace you own, and Side project has it. Everything here is still yours.”
- “Swap Workspaces”
- “You can only read Design Crit”
- “Free has room for one joined Workspace, and Payments has it. The others here can still edit.”
- “Design Crit can only be read for now”
- “Everything is still here. Ana, who owns it, can open it again.”
- “Ask Ana”
- “Ask”
