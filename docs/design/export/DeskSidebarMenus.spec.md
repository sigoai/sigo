<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Component · Sidebar and title menus (DeskSidebarMenus)

- Source: [DeskSidebarMenus.dc.html](../DeskSidebarMenus.dc.html)
- Source hash: `sha256:9ab9d2372c14e8ed`
- Page title: Component · Sidebar context menus
- Group: Shared components
- Preview size: 1904 × 3346
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| — | desktop | partial | 3 |

State screenshots (run `pnpm design:render DeskSidebarMenus` into `docs/design/export/DeskSidebarMenus/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| default | dark | `DeskSidebarMenus/default.dark.png` |
| default | light | `DeskSidebarMenus/default.light.png` |

## Shared components

- **StateMark** (theme={{theme}}, state={{r.ends}})
- **MarkIcon** (theme={{theme}}, platform=desk, who={{m.who}}, size=16)

## Token

`--danger`, `--elevation-composer-focus`, `--elevation-modal`, `--elevation-overlay`, `--fg`, `--fg-bot-1`, `--fg-bot-2`, `--fg-bot-3`, `--fg-disabled`, `--fg-muted`, `--fg-on-danger`, `--fg-on-popover`, `--fg-on-primary`, `--fg-subtle`, `--fill-hover`, `--fill-primary`, `--fill-strong`, `--font-sans`, `--label-blue`, `--label-teal`, `--label-violet`, `--line`, `--line-overlay`, `--line-overlay-divider`, `--radius-capsule`, `--radius-card`, `--radius-inner`, `--radius-panel`, `--radius-row`, `--radius-tile`, `--surface-float`, `--surface-ground`, `--surface-popover`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- main
  - each `{{cells}}` as `c`
    - section aria-label=“{{c.title}} menu”
      - h2 “{{c.title}}”
      - p “{{c.sub}}”
      - each `{{c.rows}}` as `r`
        - a
          - if `{{r.icon}}`
            - svg
          - if `{{r.dots}}`
            - svg
          - if `{{r.img}}`
            - img
          - if `{{r.letter}}` “{{r.letter}}”
          - “{{r.name}}”
          - “{{r.count}}”
          - “{{r.extra}}”
          - if `{{r.ends}}`
            - component **StateMark**
          - if `{{r.choose}}`
            - svg
          - if `{{r.add}}`
            - svg
          - if `{{r.end}}`
            - span role=“button” aria-label=“Delete {{r.name}}” title=“Delete…”
              - svg
      - div role=“menu” aria-label=“{{c.menuLabel}}”
        - each `{{c.items}}` as `m`
          - if `{{m.sep}}`
            - div role=“separator”
          - if `{{m.head}}` “{{m.head}}”
          - if `{{m.label}}`
            - button role=“{{m.role}}” aria-checked=“{{m.checked}}” type=“button”
              - if `{{m.choice}}`
                - svg
              - if `{{m.icon}}`
                - svg
              - if `{{m.who}}`
                - component **MarkIcon**
              - “{{m.label}}”
              - “{{m.note}}”
        - if `{{c.foot}}`
          - div role=“separator”
          - p “{{c.foot}}”
      - if `{{c.picker}}`
        - div role=“dialog” aria-label=“Icon of sigo”
          - each `{{picker}}` as `g`
            - “{{g.label}}”
            - div role=“radiogroup” aria-label=“{{g.label}}”
              - each `{{g.options}}` as `p`
                - button role=“radio” aria-label=“{{p.name}}” aria-checked=“{{p.checked}}” type=“button” title=“{{p.name}}”
                  - svg
      - if `{{c.bar}}`
        - div role=“toolbar” aria-label=“Selected agents”
          - “{{c.bar}} selected”
          - button type=“button”
            - “Delete…”
            - kbd “⌘⌫”
          - button aria-label=“Clear selection” type=“button”
            - svg
      - if `{{c.notice}}`
        - div role=“status”
          - “{{c.notice}}”
          - button type=“button” “Undo”
          - button aria-label=“Close message” type=“button”
            - svg
      - if `{{c.ask}}`
        - div role=“alertdialog” aria-label=“{{c.ask}}”
          - h3 “{{c.ask}}”
          - p “{{c.askWhy}}”
          - if `{{c.askOnce}}`
            - button role=“checkbox” aria-checked=“true” type=“button”
              - svg
              - “Don't ask again”
          - button type=“button” “Cancel”
          - button type=“button”
            - “{{c.askDo}}”
            - if `{{c.askKeys}}` “⌘⏎”

## Copy

### Template

- “{{c.title}} menu”
- “Delete {{r.name}}”
- “Delete…”
- “Icon of sigo”
- “Selected agents”
- “{{c.bar}} selected”
- “⌘⌫”
- “Clear selection”
- “Undo”
- “Close message”
- “Don't ask again”
- “Cancel”
- “⌘⏎”

### Script (default data and state-switched copy)

- “M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2M12 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8z”
- “M4 7h16M7 12h10M10 17h4”
- “M4 8h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2zM17.500 12.500h.01”
- “m12 2 10 5-10 5L2 7zM2 12l10 5 10-5M2 17l10 5 10-5”
- “M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.900a2 2 0 0 1-1.690-.900L9.600 3.900A2 2 0 0 0 7.930 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2z”
- “m6 14 1.5-2.9A2 2 0 0 1 9.24 10H20a2 2 0 0 1 1.94 2.5l-1.54 6a2 2 0 0 1-1.95 1.5H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h3.9a2 2 0 0 1 1.69.9l.81 1.2a2 2 0 0 0 1.67.9H18a2 2 0 0 1 2 2v2”
- “M5 12h14M12 5v14”
- “M21.174 6.812a1 1 0 0 0-3.986-3.987L3.842 16.174a2 2 0 0 0-.5.83l-1.321 4.352a.5.5 0 0 0 .623.622l4.353-1.32a2 2 0 0 0 .83-.497z”
- “M10 8h10a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H10a2 2 0 0 1-2-2V10a2 2 0 0 1 2-2zM4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2”
- “M12 19V5M5 12l7-7 7 7”
- “M12 5v14M19 12l-7 7-7-7”
- “M6 3v12M18 9a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM6 21a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM18 9a9 9 0 0 1-9 9”
- “M5 4h14a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1zM2 20h20”
- “M3 6h18M7 12h10M10 18h4”
- “m17 11-5-5-5 5M17 18l-5-5-5 5”
- “M12 17v5M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z”
- “M20 6 9 17l-5-5”
- “M6 4.6a2.4 2.4 0 1 0 0 4.8a2.4 2.4 0 1 0 0-4.8M6 6.1a.9.9 0 1 0 0 1.8a.9.9 0 1 0 0-1.8M6 14.4a2.6 2.6 0 1 0 0 5.2a2.6 2.6 0 1 0 0-5.2M13 7h8M13 17h8”
- “M12 2a10 10 0 1 0 0 20a10 10 0 1 0 0-20M12 6v6l4 2”
- “M10.268 21a2 2 0 0 0 3.464 0M17 17H4a1 1 0 0 1-.74-1.673C4.59 13.956 6 12.499 6 8a6 6 0 0 1 .258-1.742M2 2l20 20M8.668 3.01A6 6 0 0 1 18 8c0 2.687.77 4.653 1.707 6.05”
- “M4 4h16a1 1 0 0 1 1 1v5a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1zM4 13h16a1 1 0 0 1 1 1v5a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1v-5a1 1 0 0 1 1-1zM7 7.500h.01M7 16.500h.01”
- “m4 17 6-6-6-6M12 19h8”
- “M12 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7M18.4 2.6a2.1 2.1 0 0 1 3 3L12 15l-4 1 1-4z”
- “M5 3h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z”
- “M5 4h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2zM12 4v16”
- “M5 4h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2zM3 12h18”
- “M12 5v8M8 9h8M8 18h8”
- “M3 3l18 18M10.6 10.6a2 2 0 0 0 2.8 2.8M6.700 6.700C4.300 8.200 2.700 10.600 2 12c1.500 3.200 5 7 10 7 1.900 0 3.600-.5 5-1.300M10 5.200C10.600 5.100 11.300 5 12 5c5 0 8.500 3.800 10 7-.5 1-1.200 2.200-2.200 3.300”
- “M12 3v18M3 12h18M5.600 5.600l12.800 12.800M18.400 5.600 5.600 18.400”
- “M5 4a1 1 0 1 0 0 2a1 1 0 1 0 0-2M12 4a1 1 0 1 0 0 2a1 1 0 1 0 0-2M19 4a1 1 0 1 0 0 2a1 1 0 1 0 0-2M5 11a1 1 0 1 0 0 2a1 1 0 1 0 0-2M12 11a1 1 0 1 0 0 2a1 1 0 1 0 0-2M19 11a1 1 0 1 0 0 2a1 1 0 1 0 0-2M5 18a1 1 0 1 0 0 2a1 1 0 1 0 0-2M12 18a1 1 0 1 0 0 2a1 1 0 1 0 0-2M19 18a1 1 0 1 0 0 2a1 1 0 1 0 0-2”
- “M18 6 6 18M6 6l12 12”
- “M3 6h18M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2”
- “M3 12a9 9 0 0 1 15-6.700L21 8M21 3v5h-5M21 12a9 9 0 0 1-15 6.700L3 16M3 21v-5h5”
- “M4 6.500h16v11H4zM4 10.500h16”
- “M6 21V4M6 5h12l-3 4 3 4H6”
- “M7 17L17 7M8 7h9v9”
- “M10 13a5 5 0 0 0 7.500.500l3-3a5 5 0 0 0-7-7l-1.700 1.700M14 11a5 5 0 0 0-7.500-.500l-3 3a5 5 0 0 0 7 7l1.700-1.700”
- “M21 11.500l-8.600 8.600a5.500 5.500 0 0 1-7.800-7.800l8.600-8.600a3.700 3.700 0 0 1 5.200 5.200l-8.600 8.600a1.800 1.800 0 0 1-2.600-2.600l7.900-7.900”
- “M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.730l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2zM12 9a3 3 0 1 0 0 6a3 3 0 1 0 0-6”
- “M8 2h8a2 2 0 0 1 2 2v16a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2zM12 18h.01”
- “M7 3h10a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2zM9 9h6M9 13h6”
- “M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9”
- “data:image/svg+xml;base64,PHN2ZyBoZWlnaHQ9IjFlbSIgc3R5bGU9ImZsZXg6bm9uZTtsaW5lLWhlaWdodDoxIiB2aWV3Qm94PSIwIDAgMjQgMjQiIHdpZHRoPSIxZW0iIHhtbG5zPSJodHRwOi8vd3d3LnczLm9yZy8yMDAwL3N2ZyI+PHRpdGxlPkNsYXVkZSBDb2RlPC90aXRsZT48cGF0aCBjbGlwLXJ1bGU9ImV2ZW5vZGQiIGQ9Ik0yMC45OTggMTAuOTQ5SDI0djMuMTAyaC0zdjMuMDI4aC0xLjQ4N1YyMEgxOHYtMi45MjFoLTEuNDg3VjIwSDE1di0yLjkyMUg5VjIwSDcuNDg4di0yLjkyMUg2VjIwSDQuNDg3di0yLjkyMUgzVjE0LjA1SDBWMTAuOTVoM1Y1aDE3Ljk5OHY1Ljk0OXpNNiAxMC45NDloMS40ODhWOC4xMDJINnYyLjg0N3ptMTAuNTEgMEgxOFY4LjEwMmgtMS40OXYyLjg0N3oiIGZpbGw9IiNEOTc3NTciIGZpbGwtcnVsZT0iZXZlbm9kZCI+PC9wYXRoPjwvc3ZnPg==”
- “bottom left”
- “top right”
- “top left”
- “bottom right”
- “M”
- “0Z”
- “Offline”
- “Color”
- “Dots”
- “sigo ·”
- “Done”
- “Pinned”
- “Payments v2”
- “Unpin”
- “Move Up”
- “Move Down”
- “Audit terminal shortcuts”
- “SIGO-19 mobile forms”
- “SIGO-20 mobile overlays”
- “SIGO-21 mobile display”
- “Computer”
- “This one is This computer; the others have their own names”
- “This computer”
- “New Space”
- “⌘N”
- “Show all computers”
- “Computer settings…”
- “Another computer”
- “No settings row; offline, the footer says since when”
- “Show only vps-tokyo”
- “Offline 12 min”
- “Remote machine”
- “As small as a computer, and folds like one”
- “Reconnect”
- “Remove…”
- “ssh could not reach it. Offline 2 min”
- “Space”
- “Its agents end 5 seconds later, unless Undo. It asks first when one works”
- “Reveal in Finder”
- “Rename”
- “Icon…”
- “Copy path”
- “Pin”
- “New worktree…”
- “Open worktree…”
- “Close Space”
- “main · 3 commits behind remote”
- “Closed sigo and its 3 agents”
- “Icon of a Space”
- “From Icon… in its menu. The row changes at once”
- “Worktree”
- “Indented under its Space”
- “Remove worktree…”
- “Worktree of shop-web”
- “Space on another computer”
- “Offline, or on a Remote machine: what is off says why”
- “+ of a Space”
- “Click. The same as the + after the tabs”
- “Terminal”
- “⌘T”
- “Start an agent”
- “Claude Code”
- “Codex”
- “OpenCode”
- “Antigravity”
- “Pi”
- “New terminal…”
- “New scratch terminal”
- “⌘J”
- “New in sigo”
- “Agent”
- “On its tab the last row is Close. Delete… asks once”
- “Mark as unread”
- “Remind in 1 hour”
- “Mute”
- “push only”
- “Delete…”
- “Group of agents”
- “Done and Idle only: what works or needs you is deleted one by one”
- “Mark all as read”
- “Delete all 9…”
- “Bots label”
- “The Spaces label has no menu, only its two buttons”
- “Bots”
- “Spaces”
- “New Bot”
- “Hide from sidebar”
- “Bot”
- “Delete… asks once. While its computer is offline it is off and says so”
- “Iris”
- “Sentry on-call”
- “PR acceptance”
- “Delete Iris?”
- “Its Tasks are assigned to you. Work in progress continues. Its conversation and memory are deleted.”
- “Delete Bot”
- “Name at the foot”
- “Click. Signed out, Sign in stands there and has no menu”
- “Z”
- “zio@example.com”
- “Add phone…”
- “Account”
- “Sign out”
- “A computer that is too old”
- “The footer says where to update; a click on the row tries again too”
- “Needs an update”
- “Try again”
- “Update Sigo on vps-tokyo”
- “A computer newer than this app”
- “Update Sigo… opens General in Settings, and so does a click on the row”
- “Update Sigo”
- “Update Sigo…”
- “Update Sigo first”
- “vps-tokyo has a newer Sigo. Update Sigo on this computer”
- “Closing an agent at work”
- “The only question that can be turned off, as Undo follows it”
- “SIGO-13 wrap-up”
- “Close this pane?”
- “SIGO-13 wrap-up is still working. Closing ends it.”
- “Close pane”
- “Agent under the pointer”
- “The time gives way to Delete, which asks once”
- “Agents label”
- “The button at its end. Its icon is the one of the choice”
- “Agents”
- “Needs you”
- “Group by”
- “State”
- “Filter by computer”
- “The first button of Spaces. It says who waits elsewhere”
- “All computers”
- “Mac mini (2 need you)”
- “vps-tokyo (offline)”
- “Several agents”
- “⌘-click adds or drops one, ⇧-click takes all from the last one”
- “Menu of several agents”
- “On any of them. On another row it lets go of them first”
- “Mark as read”
- “Delete 3…”
- “Agents without a tab”
- “Idle, or done for more than a day. A click shows one over the page”
- “Without a tab”
- “Delete all 37…”
- “Pinned Bot”
- “A pinned Bot is always shown, so nothing here hides it”
- “Pinned Space”
- “It takes its worktrees along. A worktree can be pinned alone”
- “Pinned agent”
- “It stays here when it needs you, and is not in Needs you”
- “Pinned Project”
- “A row names its Workspace only when they come from several”
- “Payments”
- “First customers”
- “Side project”
- “Open”
- “Copy link”
- “Delete”
- “Pinned, and its computer is offline”
- “The computer keeps the pin, this device the order: only the moves work”
- “A pinned row is dragged”
- “The others make room. Outside of Pinned a drop does nothing”
