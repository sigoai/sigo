<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · Choose what stays active (DeskDowngrade)

- Source: [DeskDowngrade.dc.html](../DeskDowngrade.dc.html)
- Source hash: `sha256:467285049906a4be`
- Page title: Desktop · Choose what stays active
- Group: Desktop / Web
- Preview size: 1440 × 900
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `platform` | enum | desktop / web | "desktop" |
| `state` | enum | pro / owner / max | "pro" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| platform=desktop, state=pro / owner / max | desktop | not-started | 0 |
| platform=web, state=pro / owner / max | web | not-started | 0 |

State screenshots (run `pnpm design:render DeskDowngrade` into `docs/design/export/DeskDowngrade/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| platform=desktop, state=pro | dark | `DeskDowngrade/platform-desktop__state-pro.dark.png` |
| platform=desktop, state=pro | light | `DeskDowngrade/platform-desktop__state-pro.light.png` |
| platform=desktop, state=owner | dark | `DeskDowngrade/platform-desktop__state-owner.dark.png` |
| platform=desktop, state=owner | light | `DeskDowngrade/platform-desktop__state-owner.light.png` |
| platform=desktop, state=max | dark | `DeskDowngrade/platform-desktop__state-max.dark.png` |
| platform=desktop, state=max | light | `DeskDowngrade/platform-desktop__state-max.light.png` |
| platform=web, state=pro | dark | `DeskDowngrade/platform-web__state-pro.dark.png` |
| platform=web, state=pro | light | `DeskDowngrade/platform-web__state-pro.light.png` |
| platform=web, state=owner | dark | `DeskDowngrade/platform-web__state-owner.dark.png` |
| platform=web, state=owner | light | `DeskDowngrade/platform-web__state-owner.light.png` |
| platform=web, state=max | dark | `DeskDowngrade/platform-web__state-max.dark.png` |
| platform=web, state=max | light | `DeskDowngrade/platform-web__state-max.light.png` |

## Shared components

- **DeskShell** (theme={{theme}}, platform={{platform}}, bots=populated)
- **MarkIcon** (theme={{theme}}, platform=desk, who={{r.who}}, letter={{r.letter}}, size=20)

## Token

`--danger`, `--elevation-modal`, `--fg`, `--fg-muted`, `--fg-on-danger`, `--fg-on-primary`, `--fg-subtle`, `--fill-hover`, `--fill-primary`, `--fill-regular`, `--fill-scrim`, `--fill-selected`, `--font-sans`, `--line`, `--radius-capsule`, `--radius-panel`, `--radius-row`, `--surface-float`, `--surface-ground`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- component **DeskShell**
- section role=“dialog” aria-modal=“true”
  - h2 “{{title}}”
  - p “Sigo kept what you use most. The rest pauses, and nothing is deleted.”
  - each `{{groups}}` as `g`
    - “{{g.name}}”
    - “{{g.count}}”
    - each `{{g.rows}}` as `r`
      - button role=“{{r.role}}” aria-checked=“{{r.on}}” type=“button”
        - component **MarkIcon**
        - “{{r.name}}”
        - if `{{r.sub}}` “{{r.sub}}”
        - “{{r.will}}”
        - if `{{r.kept}}`
          - svg
  - section
    - h3 “Also”
    - each `{{also}}` as `a`
      - “{{a.name}}”
      - “{{a.text}}”
  - button type=“button” “Get {{from}} back”
  - button type=“button”
    - “Keep these”
    - “⌘⏎”

## Copy

### Template

- “Sigo kept what you use most. The rest pauses, and nothing is deleted.”
- “Also”
- “Get {{from}} back”
- “Keep these”
- “⌘⏎”

### Script (default data and state-switched copy)

- “Max”
- “Pro”
- “One Bot goes on”
- “Pauses”
- “Sentry on-call”
- “PR acceptance”
- “Iris”
- “Would move from the cloud computer to MacBook Pro”
- “One joined Workspace you can edit”
- “Read only”
- “Payments”
- “Design Crit”
- “One Workspace of yours goes on”
- “Side project”
- “Home lab”
- “For Ken too, unless you hand it over to him”
- “has ended. What should go on?”
- “Five Bots go on”
- “Release notes”
- “Triage”
- “Docs sync”
- “Routines”
- “The 50 you use most go on”
- “Cloud computer”
- “History”
- “You see the last 90 days”
- “The 5 you use most go on”
- “Files”
- “All 6.4 GB stay, new ones wait”
- “You see the last 7 days”
