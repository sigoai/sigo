<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · Transfer a Workspace (DeskWorkspaceTransfer)

- Source: [DeskWorkspaceTransfer.dc.html](../DeskWorkspaceTransfer.dc.html)
- Source hash: `sha256:0c38342cfb0ee09d`
- Page title: Desktop · Transfer a Workspace
- Group: Desktop / Web
- Preview size: 1440 × 900
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "light" |
| `platform` | enum | desktop / web | "desktop" |
| `state` | enum | choose / notSent / accept / upgrade | "choose" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| platform=desktop, state=choose / accept | desktop | partial | 0 |
| platform=web, state=choose / accept | web | partial | 0 |
| platform=desktop, state=notSent / upgrade | desktop | not-started | 0 |
| platform=web, state=notSent / upgrade | web | not-started | 0 |

State screenshots (run `pnpm design:render DeskWorkspaceTransfer` into `docs/design/export/DeskWorkspaceTransfer/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| platform=desktop, state=choose | dark | `DeskWorkspaceTransfer/platform-desktop__state-choose.dark.png` |
| platform=desktop, state=choose | light | `DeskWorkspaceTransfer/platform-desktop__state-choose.light.png` |
| platform=desktop, state=accept | dark | `DeskWorkspaceTransfer/platform-desktop__state-accept.dark.png` |
| platform=desktop, state=accept | light | `DeskWorkspaceTransfer/platform-desktop__state-accept.light.png` |
| platform=web, state=choose | dark | `DeskWorkspaceTransfer/platform-web__state-choose.dark.png` |
| platform=web, state=choose | light | `DeskWorkspaceTransfer/platform-web__state-choose.light.png` |
| platform=web, state=accept | dark | `DeskWorkspaceTransfer/platform-web__state-accept.dark.png` |
| platform=web, state=accept | light | `DeskWorkspaceTransfer/platform-web__state-accept.light.png` |
| platform=desktop, state=notSent | dark | `DeskWorkspaceTransfer/platform-desktop__state-notSent.dark.png` |
| platform=desktop, state=notSent | light | `DeskWorkspaceTransfer/platform-desktop__state-notSent.light.png` |
| platform=desktop, state=upgrade | dark | `DeskWorkspaceTransfer/platform-desktop__state-upgrade.dark.png` |
| platform=desktop, state=upgrade | light | `DeskWorkspaceTransfer/platform-desktop__state-upgrade.light.png` |
| platform=web, state=notSent | dark | `DeskWorkspaceTransfer/platform-web__state-notSent.dark.png` |
| platform=web, state=notSent | light | `DeskWorkspaceTransfer/platform-web__state-notSent.light.png` |
| platform=web, state=upgrade | dark | `DeskWorkspaceTransfer/platform-web__state-upgrade.dark.png` |
| platform=web, state=upgrade | light | `DeskWorkspaceTransfer/platform-web__state-upgrade.light.png` |

## Shared components

- **DeskWorkspaceGeneral** (theme={{theme}}, platform={{platform}}, state=owner)
- **MarkIcon** (theme={{theme}}, platform=desk, who=person, letter={{p.letter}}, size=22)
- **DeskWorkspaceWaiting** (theme={{theme}}, platform={{platform}}, state=transfer)

## Token

`--accent`, `--danger`, `--elevation-modal`, `--elevation-overlay`, `--fg`, `--fg-disabled`, `--fg-muted`, `--fg-on-popover`, `--fg-on-primary`, `--fg-subtle`, `--fill-faint`, `--fill-primary`, `--fill-regular`, `--fill-scrim`, `--fill-selected`, `--font-sans`, `--line`, `--line-focus`, `--line-overlay`, `--line-well`, `--radius-capsule`, `--radius-card`, `--radius-panel`, `--radius-row`, `--surface-float`, `--surface-ground`, `--surface-popover`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- if `{{sending}}`
  - component **DeskWorkspaceGeneral**
  - form role=“dialog” aria-modal=“true”
    - h2 “Transfer Payments”
    - p “Choose its new Owner. Nothing changes until they accept, and you stay as a Member.”
    - div role=“radiogroup” aria-label=“New Owner”
      - each `{{people}}` as `p`
        - button role=“radio” aria-checked=“{{p.on}}” type=“button”
          - component **MarkIcon**
          - “{{p.name}}”
          - if `{{p.chosen}}`
            - svg
    - if `{{problem}}`
      - p role=“alert” “{{problem}}”
    - button type=“button” “Cancel”
    - button type=“submit”
      - “Ask Mei”
      - kbd “⌘⏎”
- if `{{answering}}`
  - component **DeskWorkspaceWaiting**
  - div role=“dialog” aria-modal=“true”
    - h2 “Take over Design Crit?”
    - p “{{takeText}}”
    - button type=“button” “Decline”
    - button type=“button” “Cancel”
    - button type=“button”
      - “{{takeAction}}”
      - kbd “⌘⏎”

## Copy

### Template

- “Transfer Payments”
- “Choose its new Owner. Nothing changes until they accept, and you stay as a Member.”
- “New Owner”
- “Cancel”
- “Ask Mei”
- “⌘⏎”
- “Take over Design Crit?”
- “Decline”

### Script (default data and state-switched copy)

- “Ana”
- “Ken”
- “Mei”
- “Not sent. You are offline.”
- “Free includes one Workspace that you own, and you have one. With Pro you can own as many as you like.”
- “You become its Owner and it counts toward your plan. Ana stays as a Member.”
- “Upgrade”
- “Take over”
