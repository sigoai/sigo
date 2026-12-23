<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# iPad · Split view (IPadSplit)

- Source: [IPadSplit.dc.html](../IPadSplit.dc.html)
- Source hash: `sha256:352494d76685643c`
- Page title: iPad · Home and an agent
- Group: iPad / Android
- Preview size: 1180 × 820
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `state` | enum | home / agent / calm / offline | "home" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| state=home / agent / calm / offline | ipad | not-started | 0 |

State screenshots (run `pnpm design:render IPadSplit` into `docs/design/export/IPadSplit/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| state=home | dark | `IPadSplit/state-home.dark.png` |
| state=home | light | `IPadSplit/state-home.light.png` |
| state=agent | dark | `IPadSplit/state-agent.dark.png` |
| state=agent | light | `IPadSplit/state-agent.light.png` |
| state=calm | dark | `IPadSplit/state-calm.dark.png` |
| state=calm | light | `IPadSplit/state-calm.light.png` |
| state=offline | dark | `IPadSplit/state-offline.dark.png` |
| state=offline | light | `IPadSplit/state-offline.light.png` |

## Shared components

- **MarkIcon** (theme={{theme}}, platform=ios, who={{r.who}}, letter=, quiet={{r.off}}, size=20)
- **StateMark** (theme={{theme}}, platform=ios, size=16, state=working)
- **MarkIcon** (theme={{theme}}, platform=ios, who=person, letter=Z, quiet=false, size=24)
- **PhoneHome** (theme={{theme}}, platform=ios, state={{home}})
- **MarkIcon** (theme={{theme}}, platform=ios, who=claude, letter=, quiet=false, size=24)

## Token

`--accent`, `--elevation-floating`, `--fg`, `--fg-muted`, `--fg-subtle`, `--fg-terminal`, `--fg-terminal-dim`, `--fill-faint`, `--fill-selected`, `--fill-strong`, `--line`, `--line-glass`, `--line-glass-highlight`, `--status-attention`, `--surface-glass`, `--surface-ground`, `--surface-grouped`, `--surface-pane`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- nav aria-label=“Main navigation”
  - button aria-label=“Search” type=“button”
    - svg
  - button aria-label=“Hide sidebar” type=“button”
    - svg
  - each `{{tree}}` as `r`
    - if `{{r.head}}`
      - “{{r.head}}”
      - button aria-label=“{{r.add}}” type=“button”
        - svg
    - if `{{r.name}}`
      - button aria-label=“{{r.label}}” aria-current=“{{r.current}}” type=“button”
        - if `{{r.who}}`
          - component **MarkIcon**
        - if `{{r.icon}}`
          - svg
        - “{{r.name}}”
        - if `{{r.count}}` “{{r.count}}”
        - if `{{r.needs}}`
          - span role=“img” aria-label=“Needs you”
        - if `{{r.runs}}`
          - component **StateMark**
  - button aria-label=“Settings, zio-314” type=“button”
    - component **MarkIcon**
    - “zio-314”
- main aria-label=“{{page}}”
  - if `{{home}}`
    - component **PhoneHome**
    - button type=“button”
      - svg
      - “Hand something off”
  - if `{{agent}}`
    - header
      - component **MarkIcon**
      - h1 “SIGO-13 wrap-up”
      - “sigo · MacBook Pro”
      - button aria-label=“More for SIGO-13 wrap-up” type=“button”
        - svg
    - pre aria-label=“Terminal”
      - each `{{lines}}` as `l` “{{l.text}}”
    - div role=“group” aria-label=“Options”
      - each `{{options}}` as `o`
        - button type=“button”
          - if `{{o.key}}` “{{o.key}}”
          - “{{o.text}}”
    - button aria-label=“Add photo or file” type=“button”
      - svg
    - “Or answer in your own words”
    - button aria-label=“Dictate” type=“button”
      - svg
    - button aria-label=“Send” type=“button”
      - svg

## Copy

### Template

- “Main navigation”
- “Search”
- “Hide sidebar”
- “Needs you”
- “Settings, zio-314”
- “zio-314”
- “Hand something off”
- “SIGO-13 wrap-up”
- “sigo · MacBook Pro”
- “More for SIGO-13 wrap-up”
- “Terminal”
- “Options”
- “Add photo or file”
- “Or answer in your own words”
- “Dictate”
- “Send”

### Script (default data and state-switched copy)

- “m3.500 11 8.500-7 8.500 7M5.500 9.500V20h4.500v-6h4v6h4.500V9.500”
- “M3 7a2 2 0 0 1 2-2h4l2 2.500h8a2 2 0 0 1 2 2V17a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z”
- “M5 5h14a1 1 0 0 1 1 1v10H4V6a1 1 0 0 1 1-1zM2 19h20”
- “M4 8h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2zM17.500 12.500h.01”
- “M4 4h16a1 1 0 0 1 1 1v5a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1zM4 13h16a1 1 0 0 1 1 1v5a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1v-5a1 1 0 0 1 1-1zM7 7.500h.01M7 16.500h.01”
- “Home”
- “Bots”
- “New Bot”
- “Iris”
- “Sentry on-call”
- “PR acceptance”
- “Computers”
- “Add computer”
- “MacBook Pro”
- “SIGO-13 wrap-up”
- “Computer slowdown check”
- “Audit terminal shortcuts”
- “pnpm dev:web”
- “Mac mini”
- “Offline”
- “need you”
- “Needs you”
- “Working”
- “Done”
- “● All four sub-tickets are merged.”
- “SIGO-19 mobile forms merged”
- “SIGO-20 mobile overlays merged”
- “SIGO-21 mobile display merged”
- “SIGO-22 completeness merged”
- “● pnpm check”
- “lint ✓ types ✓ tests ✓ 412 passed”
- “● Android was only tested up to the pairing page.”
- “? Mark the Android items as unverified and move on to done?”
- “❯ 1 Mark as unverified”
- “Mark as unverified”
- “Wait for Android”
