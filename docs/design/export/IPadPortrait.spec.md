<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# iPad · Portrait (IPadPortrait)

- Source: [IPadPortrait.dc.html](../IPadPortrait.dc.html)
- Source hash: `sha256:707f8725d5464793`
- Page title: iPad · Portrait
- Group: iPad / Android
- Preview size: 820 × 1180
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `state` | enum | home / sidebar / handoff / chat | "home" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| state=home / sidebar / handoff / chat | ipad | not-started | 0 |

State screenshots (run `pnpm design:render IPadPortrait` into `docs/design/export/IPadPortrait/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| state=home | dark | `IPadPortrait/state-home.dark.png` |
| state=home | light | `IPadPortrait/state-home.light.png` |
| state=sidebar | dark | `IPadPortrait/state-sidebar.dark.png` |
| state=sidebar | light | `IPadPortrait/state-sidebar.light.png` |
| state=handoff | dark | `IPadPortrait/state-handoff.dark.png` |
| state=handoff | light | `IPadPortrait/state-handoff.light.png` |
| state=chat | dark | `IPadPortrait/state-chat.dark.png` |
| state=chat | light | `IPadPortrait/state-chat.light.png` |

## Shared components

- **PhoneHome** (theme={{theme}}, platform=ios, state=needsYou)
- **MarkIcon** (theme={{theme}}, platform=ios, who=claude, letter=, quiet=false, size=24)
- **MarkIcon** (theme={{theme}}, platform=ios, who={{r.who}}, letter=, quiet={{r.off}}, size=20)
- **StateMark** (theme={{theme}}, platform=ios, size=16, state=working)
- **MarkIcon** (theme={{theme}}, platform=ios, who=person, letter=Z, quiet=false, size=24)
- **MarkIcon** (theme={{theme}}, platform=ios, who={{a.who}}, letter=, quiet={{a.quiet}}, size=24)

## Token

`--accent`, `--elevation-floating`, `--fg`, `--fg-muted`, `--fg-on-primary`, `--fg-subtle`, `--fill-key-active`, `--fill-primary`, `--fill-regular`, `--fill-scrim`, `--fill-selected`, `--fill-strong`, `--line`, `--line-glass`, `--line-glass-highlight`, `--line-hair`, `--line-overlay-divider`, `--status-attention`, `--surface-card`, `--surface-glass`, `--surface-ground`, `--surface-grouped`, `--surface-modal`, `--surface-sidebar`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- main aria-label=“{{page}}”
  - if `{{home}}`
    - header
      - button aria-label=“Show sidebar” type=“button”
        - svg
      - button aria-label=“Search” type=“button”
        - svg
    - component **PhoneHome**
    - button type=“button”
      - svg
      - “Hand something off”
  - if `{{chat}}`
    - header
      - button aria-label=“Show sidebar, 2 more need you” type=“button”
        - svg
      - component **MarkIcon**
      - h1 “SIGO-13 wrap-up”
      - “sigo · MacBook Pro”
      - button aria-label=“More for SIGO-13 wrap-up” type=“button”
        - svg
    - “Today, 8:52”
    - “Wrap up SIGO-13: merge what is left, run check, then tick acceptance.”
    - p
      - “SIGO-22 is merged into feat/sigo-13 as”
      - code “5a993123”
      - “. Now the reviews and the full check.”
    - button aria-expanded=“false” type=“button”
      - “Read 7 files, ran 6 commands”
      - svg
    - p “All four sub-tickets are merged and check passes. Android was only tested up to the pairing page.”
    - p “Not tested on Android yet:”
    - ul
      - li “Watching a terminal”
      - li “Taking control of it”
      - li “Typing with the keyboard on the screen”
    - article aria-label=“Question”
      - h2 “Mark the Android items as unverified and move on to done?”
      - div role=“group” aria-label=“Options”
        - each `{{options}}` as `o`
          - button aria-label=“{{o.label}}” type=“button”
            - “{{o.text}}”
            - kbd “{{o.key}}”
      - button type=“button” “Open terminal”
    - button aria-label=“Add photo or file” type=“button”
      - svg
    - “Or answer in your own words”
    - button aria-label=“Send” type=“button”
      - svg
- if `{{sidebar}}`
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
- if `{{handoff}}`
  - section role=“dialog” aria-label=“Hand something off” aria-modal=“true”
    - header
      - h1 “Hand something off”
      - button aria-label=“Close” type=“button”
        - svg
    - div role=“textbox” aria-label=“What to work on” “Make the sidebar remember which folders are open. It closes them every time I switch Spaces, like in this screenshot.”
    - span role=“img” aria-label=“Screenshot”
      - button aria-label=“Remove screenshot” type=“button”
        - svg
    - button aria-label=“Runs in sigo on MacBook Pro” type=“button”
      - svg
      - “sigo”
      - “MacBook Pro”
      - svg
    - span role=“group” aria-label=“Agents”
      - each `{{agents}}` as `a`
        - button aria-label=“{{a.name}}” aria-pressed=“{{a.on}}” type=“button”
          - component **MarkIcon**
    - “Claude Code”
    - button aria-label=“Add photo or file” type=“button”
      - svg
    - button aria-label=“Dictate” type=“button”
      - svg
    - button type=“button” “Start”
  - each `{{kb}}` as `r`
    - each `{{r}}` as `k` “{{k.label}}”

## Copy

### Template

- “Show sidebar”
- “Search”
- “Hand something off”
- “Show sidebar, 2 more need you”
- “SIGO-13 wrap-up”
- “sigo · MacBook Pro”
- “More for SIGO-13 wrap-up”
- “Today, 8:52”
- “Wrap up SIGO-13: merge what is left, run check, then tick acceptance.”
- “SIGO-22 is merged into feat/sigo-13 as”
- “5a993123”
- “. Now the reviews and the full check.”
- “Read 7 files, ran 6 commands”
- “All four sub-tickets are merged and check passes. Android was only tested up to the pairing page.”
- “Not tested on Android yet:”
- “Watching a terminal”
- “Taking control of it”
- “Typing with the keyboard on the screen”
- “Question”
- “Mark the Android items as unverified and move on to done?”
- “Options”
- “Open terminal”
- “Add photo or file”
- “Or answer in your own words”
- “Send”
- “Main navigation”
- “Hide sidebar”
- “Needs you”
- “Settings, zio-314”
- “zio-314”
- “Close”
- “What to work on”
- “Make the sidebar remember which folders are open. It closes them every time I switch Spaces, like in this screenshot.”
- “Screenshot”
- “Remove screenshot”
- “Runs in sigo on MacBook Pro”
- “sigo”
- “MacBook Pro”
- “Agents”
- “Claude Code”
- “Dictate”
- “Start”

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
- “Mark as unverified”
- “Wait for Android”
- “, key”
- “Claude Code”
- “Codex”
- “Antigravity”
- “zxcvbnm,.”
