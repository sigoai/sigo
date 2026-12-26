<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · Connectors settings (DeskConnectors)

- Source: [DeskConnectors.dc.html](../DeskConnectors.dc.html)
- Source hash: `sha256:5f3b910f3eeae09b`
- Page title: Desktop · Connectors settings
- Group: Desktop / Web
- Preview size: 1440 × 1120
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `platform` | enum | desktop / web | "desktop" |
| `view` | enum | list / menu / broken / empty / loading / slow / error / disconnect / disconnecting / disconnectUnused / notConfirmed | "list" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| platform=desktop, view=list / menu / broken / empty / loading / slow / error / disconnect / disconnecting / disconnectUnused / notConfirmed | desktop | not-started | 0 |
| platform=web, view=list / menu / broken / empty / loading / slow / error / disconnect / disconnecting / disconnectUnused / notConfirmed | web | not-started | 0 |

State screenshots (run `pnpm design:render DeskConnectors` into `docs/design/export/DeskConnectors/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| platform=desktop, view=list | dark | `DeskConnectors/platform-desktop__view-list.dark.png` |
| platform=desktop, view=list | light | `DeskConnectors/platform-desktop__view-list.light.png` |
| platform=desktop, view=menu | dark | `DeskConnectors/platform-desktop__view-menu.dark.png` |
| platform=desktop, view=menu | light | `DeskConnectors/platform-desktop__view-menu.light.png` |
| platform=desktop, view=broken | dark | `DeskConnectors/platform-desktop__view-broken.dark.png` |
| platform=desktop, view=broken | light | `DeskConnectors/platform-desktop__view-broken.light.png` |
| platform=desktop, view=empty | dark | `DeskConnectors/platform-desktop__view-empty.dark.png` |
| platform=desktop, view=empty | light | `DeskConnectors/platform-desktop__view-empty.light.png` |
| platform=desktop, view=loading | dark | `DeskConnectors/platform-desktop__view-loading.dark.png` |
| platform=desktop, view=loading | light | `DeskConnectors/platform-desktop__view-loading.light.png` |
| platform=desktop, view=slow | dark | `DeskConnectors/platform-desktop__view-slow.dark.png` |
| platform=desktop, view=slow | light | `DeskConnectors/platform-desktop__view-slow.light.png` |
| platform=desktop, view=error | dark | `DeskConnectors/platform-desktop__view-error.dark.png` |
| platform=desktop, view=error | light | `DeskConnectors/platform-desktop__view-error.light.png` |
| platform=desktop, view=disconnect | dark | `DeskConnectors/platform-desktop__view-disconnect.dark.png` |
| platform=desktop, view=disconnect | light | `DeskConnectors/platform-desktop__view-disconnect.light.png` |
| platform=desktop, view=disconnecting | dark | `DeskConnectors/platform-desktop__view-disconnecting.dark.png` |
| platform=desktop, view=disconnecting | light | `DeskConnectors/platform-desktop__view-disconnecting.light.png` |
| platform=desktop, view=disconnectUnused | dark | `DeskConnectors/platform-desktop__view-disconnectUnused.dark.png` |
| platform=desktop, view=disconnectUnused | light | `DeskConnectors/platform-desktop__view-disconnectUnused.light.png` |
| platform=desktop, view=notConfirmed | dark | `DeskConnectors/platform-desktop__view-notConfirmed.dark.png` |
| platform=desktop, view=notConfirmed | light | `DeskConnectors/platform-desktop__view-notConfirmed.light.png` |
| platform=web, view=list | dark | `DeskConnectors/platform-web__view-list.dark.png` |
| platform=web, view=list | light | `DeskConnectors/platform-web__view-list.light.png` |
| platform=web, view=menu | dark | `DeskConnectors/platform-web__view-menu.dark.png` |
| platform=web, view=menu | light | `DeskConnectors/platform-web__view-menu.light.png` |
| platform=web, view=broken | dark | `DeskConnectors/platform-web__view-broken.dark.png` |
| platform=web, view=broken | light | `DeskConnectors/platform-web__view-broken.light.png` |
| platform=web, view=empty | dark | `DeskConnectors/platform-web__view-empty.dark.png` |
| platform=web, view=empty | light | `DeskConnectors/platform-web__view-empty.light.png` |
| platform=web, view=loading | dark | `DeskConnectors/platform-web__view-loading.dark.png` |
| platform=web, view=loading | light | `DeskConnectors/platform-web__view-loading.light.png` |
| platform=web, view=slow | dark | `DeskConnectors/platform-web__view-slow.dark.png` |
| platform=web, view=slow | light | `DeskConnectors/platform-web__view-slow.light.png` |
| platform=web, view=error | dark | `DeskConnectors/platform-web__view-error.dark.png` |
| platform=web, view=error | light | `DeskConnectors/platform-web__view-error.light.png` |
| platform=web, view=disconnect | dark | `DeskConnectors/platform-web__view-disconnect.dark.png` |
| platform=web, view=disconnect | light | `DeskConnectors/platform-web__view-disconnect.light.png` |
| platform=web, view=disconnecting | dark | `DeskConnectors/platform-web__view-disconnecting.dark.png` |
| platform=web, view=disconnecting | light | `DeskConnectors/platform-web__view-disconnecting.light.png` |
| platform=web, view=disconnectUnused | dark | `DeskConnectors/platform-web__view-disconnectUnused.dark.png` |
| platform=web, view=disconnectUnused | light | `DeskConnectors/platform-web__view-disconnectUnused.light.png` |
| platform=web, view=notConfirmed | dark | `DeskConnectors/platform-web__view-notConfirmed.dark.png` |
| platform=web, view=notConfirmed | light | `DeskConnectors/platform-web__view-notConfirmed.light.png` |

## Shared components

- **DeskShell** (theme={{theme}}, platform={{platform}})
- **DeskSettingsNav** (theme={{theme}}, page=connectors, platform={{platform}})
- **MarkIcon** (theme={{theme}}, platform=desk, who={{b.who}}, size=16)
- **ConnectorMark** (theme={{theme}}, of={{r.of}}, quiet={{r.quiet}}, size=16)
- **MarkIcon** (theme={{theme}}, platform=desk, who={{b.who}}, size=14, quiet={{r.quiet}})
- **MarkIcon** (theme={{theme}}, platform=desk, who={{b.who}}, size=16)

## Token

`--danger`, `--elevation-modal`, `--elevation-overlay`, `--elevation-rest`, `--fg`, `--fg-disabled`, `--fg-muted`, `--fg-on-danger`, `--fg-on-popover`, `--fg-on-primary`, `--fg-subtle`, `--fill-faint`, `--fill-hover`, `--fill-primary`, `--fill-regular`, `--fill-scrim`, `--fill-switch-off`, `--fill-switch-on`, `--fill-switch-thumb`, `--font-mono`, `--font-sans`, `--line`, `--line-control`, `--line-focus`, `--line-overlay`, `--line-well`, `--radius-capsule`, `--radius-card`, `--radius-panel`, `--radius-row`, `--surface-canvas`, `--surface-float`, `--surface-pane`, `--surface-popover`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- component **DeskShell**
- section role=“dialog” aria-label=“Settings” aria-modal=“{{modal}}”
  - aside
    - if `{{isDesktop}}`
      - div role=“group” aria-label=“Window controls”
        - button aria-label=“Close Settings” type=“button”
        - button aria-label=“Minimize” type=“button”
        - button aria-label=“Zoom” type=“button”
    - if `{{isWeb}}` “Settings”
    - component **DeskSettingsNav**
  - header
    - h1 “Connectors”
    - if `{{isWeb}}`
      - button aria-label=“Close Settings” type=“button”
        - svg
  - main
    - if `{{note}}`
      - div role=“status”
        - “{{note.title}}”
        - “{{note.body}}”
        - if `{{note.close}}`
          - button type=“button” “Dismiss”
        - button type=“button” “{{note.button}}”
    - if `{{bars}}`
      - section aria-label=“Loading connectors”
        - each `{{bars}}` as `b`
    - if `{{isEmpty}}`
      - h2 “No connectors yet”
      - p “With one, a Bot can read and change things in services like GitHub and Linear. Which Bot needs one first?”
      - section
        - each `{{bots}}` as `b`
          - a → DeskAddConnector
            - component **MarkIcon**
            - “{{b.name}}”
            - “{{b.place}}”
            - svg
    - each `{{computers}}` as `c`
      - section aria-label=“{{c.name}}”
        - h2 “{{c.name}}”
        - if `{{c.away}}`
          - div role=“status”
            - “{{c.name}} is offline”
            - “Wake it or turn it on. Then its connectors can be changed.”
            - button type=“button” “Try again”
        - each `{{c.rows}}` as `r`
          - div role=“group” aria-label=“{{r.label}}”
            - component **ConnectorMark**
            - “{{r.name}}”
            - “{{r.account}} ·”
            - “{{r.state}}”
            - if `{{r.fix}}`
              - button aria-label=“{{r.fix}} {{r.name}}, {{r.account}}” type=“button” “{{r.fix}}”
            - if `{{r.more}}`
              - button aria-label=“More for {{r.name}}, {{r.account}}” aria-expanded=“{{r.open}}” type=“button”
                - svg
              - if `{{r.menu}}`
                - div role=“menu”
                  - button role=“menuitem” type=“button” “Sign in again”
                  - p “To change what {{r.name}} shares with Sigo”
                  - button role=“menuitem” type=“button” “Disconnect…”
            - if `{{r.why}}` “{{r.why}}”
            - each `{{r.bots}}` as `b`
              - a → DeskBotConnectors
                - component **MarkIcon**
                - “{{b.name}}”
                - “{{b.level}}”
            - if `{{r.unused}}` “No Bot uses it”
  - if `{{ask}}`
    - div role=“alertdialog” aria-modal=“true”
      - h2 “{{ask.title}}”
      - p “{{ask.body}}”
      - if `{{ask.bots}}`
        - div role=“list” aria-label=“Bots that lose it”
          - each `{{ask.bots}}` as `b`
            - div role=“listitem”
              - component **MarkIcon**
              - “{{b.name}}”
              - “{{b.level}}”
      - button type=“button” “Cancel”
      - button type=“button”
        - if `{{ask.spins}}`
          - svg
        - “{{ask.button}}”
        - if `{{ask.key}}` “⌘⏎”

## Copy

### Template

- “Settings”
- “Window controls”
- “Close Settings”
- “Minimize”
- “Zoom”
- “Connectors”
- “Dismiss”
- “Loading connectors”
- “No connectors yet”
- “With one, a Bot can read and change things in services like GitHub and Linear. Which Bot needs one first?”
- “{{c.name}} is offline”
- “Wake it or turn it on. Then its connectors can be changed.”
- “Try again”
- “{{r.account}} ·”
- “{{r.fix}} {{r.name}}, {{r.account}}”
- “More for {{r.name}}, {{r.account}}”
- “Sign in again”
- “To change what {{r.name}} shares with Sigo”
- “Disconnect…”
- “No Bot uses it”
- “Bots that lose it”
- “Cancel”
- “⌘⏎”

### Script (default data and state-switched copy)

- “Iris”
- “Nova”
- “Sentry on-call”
- “PR acceptance”
- “Connected”
- “Changed”
- “Its tools changed. No Bot can use it until you review them.”
- “Sign-in expired”
- “Reconnect”
- “Review”
- “Computer offline”
- “Read and write”
- “Read only”
- “Cloud computer”
- “GitHub”
- “zio-314, only acme-app”
- “Linear”
- “Payments”
- “Sentry”
- “Notion”
- “Payments wiki”
- “Acme wiki”
- “MacBook Pro”
- “Vercel”
- “Mac mini”
- “Still waiting for your computers”
- “Sign-ins are kept on them, so Sigo has to ask each one.”
- “Try again”
- “The connectors could not be loaded”
- “Check your network. Your Bots are not affected.”
- “Linear is disconnected, but did not confirm it”
- “The sign-in is deleted from Cloud computer. To be sure, also remove Sigo in the settings of Linear.”
- “Open Linear”
- “Disconnect Linear?”
- “Disconnect Vercel?”
- “The sign-in for zio-314 is deleted from MacBook Pro, and Vercel is asked to end it. No Bot uses it.”
- “Disconnecting…”
- “Disconnect”
