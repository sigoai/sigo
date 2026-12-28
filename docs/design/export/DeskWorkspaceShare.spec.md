<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · Workspace · Share popover (DeskWorkspaceShare)

- Source: [DeskWorkspaceShare.dc.html](../DeskWorkspaceShare.dc.html)
- Source hash: `sha256:0a5a53d723204762`
- Page title: Desktop · Invite people
- Group: Desktop / Web
- Preview size: 1440 × 900
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "light" |
| `platform` | enum | desktop / web | "desktop" |
| `state` | enum | blank / typing / several / problem / inviting / notSent / copied / sent | "blank" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| platform=desktop, state=blank / typing / several / sent | desktop | implemented | 0 |
| platform=web, state=blank / typing / several / sent | web | implemented | 0 |
| platform=desktop, state=problem / inviting / notSent / copied | desktop | not-started | 0 |
| platform=web, state=problem / inviting / notSent / copied | web | not-started | 0 |

State screenshots (run `pnpm design:render DeskWorkspaceShare` into `docs/design/export/DeskWorkspaceShare/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| platform=desktop, state=blank | dark | `DeskWorkspaceShare/platform-desktop__state-blank.dark.png` |
| platform=desktop, state=blank | light | `DeskWorkspaceShare/platform-desktop__state-blank.light.png` |
| platform=desktop, state=typing | dark | `DeskWorkspaceShare/platform-desktop__state-typing.dark.png` |
| platform=desktop, state=typing | light | `DeskWorkspaceShare/platform-desktop__state-typing.light.png` |
| platform=desktop, state=several | dark | `DeskWorkspaceShare/platform-desktop__state-several.dark.png` |
| platform=desktop, state=several | light | `DeskWorkspaceShare/platform-desktop__state-several.light.png` |
| platform=desktop, state=sent | dark | `DeskWorkspaceShare/platform-desktop__state-sent.dark.png` |
| platform=desktop, state=sent | light | `DeskWorkspaceShare/platform-desktop__state-sent.light.png` |
| platform=web, state=blank | dark | `DeskWorkspaceShare/platform-web__state-blank.dark.png` |
| platform=web, state=blank | light | `DeskWorkspaceShare/platform-web__state-blank.light.png` |
| platform=web, state=typing | dark | `DeskWorkspaceShare/platform-web__state-typing.dark.png` |
| platform=web, state=typing | light | `DeskWorkspaceShare/platform-web__state-typing.light.png` |
| platform=web, state=several | dark | `DeskWorkspaceShare/platform-web__state-several.dark.png` |
| platform=web, state=several | light | `DeskWorkspaceShare/platform-web__state-several.light.png` |
| platform=web, state=sent | dark | `DeskWorkspaceShare/platform-web__state-sent.dark.png` |
| platform=web, state=sent | light | `DeskWorkspaceShare/platform-web__state-sent.light.png` |
| platform=desktop, state=problem | dark | `DeskWorkspaceShare/platform-desktop__state-problem.dark.png` |
| platform=desktop, state=problem | light | `DeskWorkspaceShare/platform-desktop__state-problem.light.png` |
| platform=desktop, state=inviting | dark | `DeskWorkspaceShare/platform-desktop__state-inviting.dark.png` |
| platform=desktop, state=inviting | light | `DeskWorkspaceShare/platform-desktop__state-inviting.light.png` |
| platform=desktop, state=notSent | dark | `DeskWorkspaceShare/platform-desktop__state-notSent.dark.png` |
| platform=desktop, state=notSent | light | `DeskWorkspaceShare/platform-desktop__state-notSent.light.png` |
| platform=desktop, state=copied | dark | `DeskWorkspaceShare/platform-desktop__state-copied.dark.png` |
| platform=desktop, state=copied | light | `DeskWorkspaceShare/platform-desktop__state-copied.light.png` |
| platform=web, state=problem | dark | `DeskWorkspaceShare/platform-web__state-problem.dark.png` |
| platform=web, state=problem | light | `DeskWorkspaceShare/platform-web__state-problem.light.png` |
| platform=web, state=inviting | dark | `DeskWorkspaceShare/platform-web__state-inviting.dark.png` |
| platform=web, state=inviting | light | `DeskWorkspaceShare/platform-web__state-inviting.light.png` |
| platform=web, state=notSent | dark | `DeskWorkspaceShare/platform-web__state-notSent.dark.png` |
| platform=web, state=notSent | light | `DeskWorkspaceShare/platform-web__state-notSent.light.png` |
| platform=web, state=copied | dark | `DeskWorkspaceShare/platform-web__state-copied.dark.png` |
| platform=web, state=copied | light | `DeskWorkspaceShare/platform-web__state-copied.light.png` |

## Shared components

- **DeskTaskList** (theme={{theme}}, platform={{platform}}, state=all)
- **MarkIcon** (theme={{theme}}, platform=desk, who=person, letter={{p.letter}}, size=22)

## Token

`--accent`, `--danger`, `--elevation-composer-focus`, `--elevation-modal`, `--fg`, `--fg-disabled`, `--fg-muted`, `--fg-on-popover`, `--fg-on-primary`, `--fg-subtle`, `--fill-faint`, `--fill-primary`, `--fill-regular`, `--fill-scrim`, `--fill-selected`, `--font-sans`, `--line`, `--line-focus`, `--line-well`, `--radius-capsule`, `--radius-panel`, `--radius-row`, `--surface-float`, `--surface-ground`, `--surface-popover`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- component **DeskTaskList**
- if `{{open}}`
  - form role=“dialog” aria-modal=“true”
    - h2 “Invite people to Payments”
    - p “They see everything in it, also what is already there.”
    - label “Email”
    - if `{{text}}`
      - span role=“textbox” “{{text}}”
    - if `{{typing}}`
    - if `{{noText}}` “{{hint}}”
    - if `{{error}}`
      - span role=“alert” “{{error}}”
    - if `{{people}}`
      - div role=“list” aria-label=“To invite”
        - each `{{people}}` as `p`
          - div role=“listitem”
            - component **MarkIcon**
            - “{{p.email}}”
            - button aria-label=“Take {{p.email}} off” type=“button”
              - svg
    - “They join as a”
    - div role=“radiogroup”
      - each `{{roles}}` as `r`
        - button role=“radio” aria-checked=“{{r.on}}” type=“button” “{{r.name}}”
    - “{{roleHint}}”
    - if `{{problem}}`
      - p role=“alert” “{{problem}}”
    - button type=“button”
      - svg
      - “{{copy}}”
    - button type=“button” “Cancel”
    - button type=“submit”
      - if `{{busy}}`
        - svg
        - “Inviting…”
      - if `{{idle}}`
        - “{{action}}”
        - kbd “⌘⏎”
- if `{{sent}}`
  - div role=“status”
    - “2 people are invited”
    - “Their invitations end in 7 days”
    - button type=“button” “See members”
    - button aria-label=“Close message” type=“button”
      - svg

## Copy

### Template

- “Invite people to Payments”
- “They see everything in it, also what is already there.”
- “Email”
- “To invite”
- “Take {{p.email}} off”
- “They join as a”
- “Cancel”
- “Inviting…”
- “⌘⏎”
- “2 people are invited”
- “Their invitations end in 7 days”
- “See members”
- “Close message”

### Script (default data and state-switched copy)

- “dana@example.com”
- “ken@example.com”
- “Add another”
- “name@example.com”
- “Ken is already in Payments.”
- “Not sent. You are offline.”
- “priya@example.com”
- “Member”
- “Guest”
- “Reads, comments and reviews”
- “Creates and changes things”
- “Link copied”
- “Copy invite link”
- “Invite 2 people”
- “Invite”
