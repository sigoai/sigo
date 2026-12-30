<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Web · My computers (WebEnvironments)

- Source: [WebEnvironments.dc.html](../WebEnvironments.dc.html)
- Source hash: `sha256:1c88e878ae783ccd`
- Page title: Sigo environments
- Group: Desktop / Web
- Preview size: 1440 × 900
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `state` | enum | list / offline / menu / remove / removeFailed / approval / add / addServer / empty / loading / slow / failed | "list" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| state=remove / removeFailed | web | implemented | 0 |
| state=list / offline / empty | web | partial | 1 |
| state=menu / approval / add / addServer / slow / failed | web | not-started | 0 |
| state=loading | web | implemented | 0 |

State screenshots (run `pnpm design:render WebEnvironments` into `docs/design/export/WebEnvironments/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| state=remove | dark | `WebEnvironments/state-remove.dark.png` |
| state=remove | light | `WebEnvironments/state-remove.light.png` |
| state=removeFailed | dark | `WebEnvironments/state-removeFailed.dark.png` |
| state=removeFailed | light | `WebEnvironments/state-removeFailed.light.png` |
| state=list | dark | `WebEnvironments/state-list.dark.png` |
| state=list | light | `WebEnvironments/state-list.light.png` |
| state=offline | dark | `WebEnvironments/state-offline.dark.png` |
| state=offline | light | `WebEnvironments/state-offline.light.png` |
| state=empty | dark | `WebEnvironments/state-empty.dark.png` |
| state=empty | light | `WebEnvironments/state-empty.light.png` |
| state=menu | dark | `WebEnvironments/state-menu.dark.png` |
| state=menu | light | `WebEnvironments/state-menu.light.png` |
| state=approval | dark | `WebEnvironments/state-approval.dark.png` |
| state=approval | light | `WebEnvironments/state-approval.light.png` |
| state=add | dark | `WebEnvironments/state-add.dark.png` |
| state=add | light | `WebEnvironments/state-add.light.png` |
| state=addServer | dark | `WebEnvironments/state-addServer.dark.png` |
| state=addServer | light | `WebEnvironments/state-addServer.light.png` |
| state=slow | dark | `WebEnvironments/state-slow.dark.png` |
| state=slow | light | `WebEnvironments/state-slow.light.png` |
| state=failed | dark | `WebEnvironments/state-failed.dark.png` |
| state=failed | light | `WebEnvironments/state-failed.light.png` |
| state=loading | dark | `WebEnvironments/state-loading.dark.png` |
| state=loading | light | `WebEnvironments/state-loading.light.png` |

## Shared components

Does not reference shared components.

## Token

`--danger`, `--elevation-modal`, `--elevation-overlay`, `--fg`, `--fg-muted`, `--fg-on-danger`, `--fg-on-popover`, `--fg-on-primary`, `--fg-subtle`, `--fill-faint`, `--fill-hover`, `--fill-primary`, `--fill-regular`, `--fill-scrim`, `--fill-strong`, `--font-mono`, `--font-sans`, `--line`, `--line-focus`, `--line-overlay`, `--line-well`, `--radius-capsule`, `--radius-card`, `--radius-inner`, `--radius-panel`, `--radius-row`, `--status-attention`, `--surface-float`, `--surface-ground`, `--surface-pane`, `--surface-popover`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- main
  - header
    - svg
    - “Sigo”
    - button type=“button”
      - “Z”
      - “zio-314”
  - if `{{isList}}`
    - h1 “My computers”
    - button type=“button” “Add computer”
    - ul
      - each `{{computers}}` as `c`
        - li
          - if `{{c.opens}}`
            - a
              - svg
              - “{{c.name}}”
              - “{{c.now}}”
              - if `{{c.needs}}`
                - span role=“img” aria-label=“Needs you”
              - svg
          - if `{{c.away}}`
            - svg
            - “{{c.name}}”
            - “{{c.now}}”
            - button aria-label=“More for {{c.name}}” type=“button”
              - svg
            - if `{{c.menu}}`
              - div role=“menu” aria-label=“{{c.name}}”
                - button role=“menuitem” type=“button” “Remove…”
          - if `{{c.asks}}`
            - svg
            - “{{c.name}}”
            - “Go to it and approve this browser, if it shows”
            - “K7QM-2XFD”
  - if `{{isLoading}}`
    - h1 “My computers”
    - if `{{isSlow}}`
      - p role=“status”
        - “Still waiting for Sigo. Your agents keep running.”
        - button type=“button” “Try again”
    - ul
      - each `{{bars}}` as `b`
        - li
  - if `{{none}}`
    - h1 “{{none}}”
    - p “{{noneWhy}}”
    - button type=“button” “{{noneFix}}”
    - if `{{isEmpty}}`
      - button type=“button” “Server without a screen?”
- if `{{dialog}}`
- if `{{isRemove}}`
  - section role=“alertdialog” aria-modal=“true”
    - h2 “Remove vps-tokyo?”
    - p “It leaves your account. Everything on it stays, and signing in there adds it again.”
    - if `{{removeFailed}}`
      - p role=“alert” “It was not removed. Check your network, then try again.”
    - button type=“button” “Cancel”
    - button type=“button”
      - “Remove”
      - “⌘⏎”
- if `{{isAdd}}`
  - section role=“dialog” aria-modal=“true”
    - h2 “Add a computer”
    - p “Do this on that computer. It shows up here by itself.”
    - button aria-label=“Close” type=“button”
      - svg
    - ol
      - li
        - “1”
        - “Install Sigo”
      - li
        - “2”
        - “Sign in as zio-314”
    - p “What you see of it here is encrypted, so only your devices can read it.”
    - button type=“button” “Server without a screen?”
    - button type=“button” “Download for Mac”
- if `{{isServer}}`
  - section role=“dialog” aria-modal=“true”
    - h2 “Add a server without a screen”
    - p “Run this on the server, then type the code it shows.”
    - code “sigo computer link --device-code”
    - button type=“button” “Copy”
    - label “Code”
    - input
    - button type=“button” “Cancel”
    - button type=“button”
      - “Add server”
      - “⌘⏎”

## Copy

### Template

- “Sigo”
- “Z”
- “zio-314”
- “My computers”
- “Add computer”
- “Needs you”
- “More for {{c.name}}”
- “Remove…”
- “Go to it and approve this browser, if it shows”
- “K7QM-2XFD”
- “Still waiting for Sigo. Your agents keep running.”
- “Try again”
- “Server without a screen?”
- “Remove vps-tokyo?”
- “It leaves your account. Everything on it stays, and signing in there adds it again.”
- “It was not removed. Check your network, then try again.”
- “Cancel”
- “Remove”
- “⌘⏎”
- “Add a computer”
- “Do this on that computer. It shows up here by itself.”
- “Close”
- “1”
- “Install Sigo”
- “2”
- “Sign in as zio-314”
- “What you see of it here is encrypted, so only your devices can read it.”
- “Download for Mac”
- “Add a server without a screen”
- “Run this on the server, then type the code it shows.”
- “sigo computer link --device-code”
- “Copy”
- “Code”
- “Add server”

### Script (default data and state-switched copy)

- “No computers yet”
- “Install Sigo on your Mac and sign in there as zio-314. It shows up here by itself.”
- “Download for Mac”
- “Your computers could not be loaded”
- “Check your network. Your agents keep running.”
- “Try again”
- “M4 5h16a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1zM2 20h20”
- “M4.5 9h15a1.5 1.5 0 0 1 1.5 1.5v3a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 13.5v-3A1.5 1.5 0 0 1 4.5 9zM17.5 12h.01”
- “M5 4h14a1 1 0 0 1 1 1v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1zM5 13h14a1 1 0 0 1 1 1v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1v-5a1 1 0 0 1 1-1zM8 7.5h.01M8 16.5h.01”
- “MacBook Pro”
- “SIGO-13 wrap-up and Computer slowdown check need you”
- “Mac mini”
- “Sentry on-call is working”
- “Offline for 3 days”
- “Metrics API is working”
