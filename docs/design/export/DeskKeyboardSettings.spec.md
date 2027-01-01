<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · Keyboard settings (DeskKeyboardSettings)

- Source: [DeskKeyboardSettings.dc.html](../DeskKeyboardSettings.dc.html)
- Source hash: `sha256:8608d76c7762d158`
- Page title: Desktop · Keyboard settings
- Group: Desktop / Web
- Preview size: 1440 × 900
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `platform` | enum | desktop / web | "desktop" |
| `state` | enum | list / menu / recording / position / conflict / terminalConflict / protected / unavailable / disabled / terminal / layoutConflict / terminalKeys / browserConflicts / restore | "list" |
| `exitUnbound` | data | — | — |
| `dimmed` | data | — | — |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| platform=desktop, state=menu | desktop | partial | 0 |
| platform=web, state=menu | web | not-started | 0 |
| platform=desktop, state=list / recording / position / conflict / terminalConflict / protected / unavailable / disabled / terminal / layoutConflict | desktop | partial | 0 |
| platform=desktop, state=terminalKeys | desktop | partial | 0 |
| platform=web, state=list / recording / position / conflict / protected / unavailable / disabled / terminal / layoutConflict | web | partial | 1 |
| platform=desktop, state=restore | desktop | partial | 0 |
| platform=web, state=browserConflicts / restore | web | partial | 0 |

State screenshots (run `pnpm design:render DeskKeyboardSettings` into `docs/design/export/DeskKeyboardSettings/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| platform=desktop, state=menu | dark | `DeskKeyboardSettings/platform-desktop__state-menu.dark.png` |
| platform=desktop, state=menu | light | `DeskKeyboardSettings/platform-desktop__state-menu.light.png` |
| platform=web, state=menu | dark | `DeskKeyboardSettings/platform-web__state-menu.dark.png` |
| platform=web, state=menu | light | `DeskKeyboardSettings/platform-web__state-menu.light.png` |
| platform=desktop, state=list | dark | `DeskKeyboardSettings/platform-desktop__state-list.dark.png` |
| platform=desktop, state=list | light | `DeskKeyboardSettings/platform-desktop__state-list.light.png` |
| platform=desktop, state=recording | dark | `DeskKeyboardSettings/platform-desktop__state-recording.dark.png` |
| platform=desktop, state=recording | light | `DeskKeyboardSettings/platform-desktop__state-recording.light.png` |
| platform=desktop, state=position | dark | `DeskKeyboardSettings/platform-desktop__state-position.dark.png` |
| platform=desktop, state=position | light | `DeskKeyboardSettings/platform-desktop__state-position.light.png` |
| platform=desktop, state=conflict | dark | `DeskKeyboardSettings/platform-desktop__state-conflict.dark.png` |
| platform=desktop, state=conflict | light | `DeskKeyboardSettings/platform-desktop__state-conflict.light.png` |
| platform=desktop, state=terminalConflict | dark | `DeskKeyboardSettings/platform-desktop__state-terminalConflict.dark.png` |
| platform=desktop, state=terminalConflict | light | `DeskKeyboardSettings/platform-desktop__state-terminalConflict.light.png` |
| platform=desktop, state=protected | dark | `DeskKeyboardSettings/platform-desktop__state-protected.dark.png` |
| platform=desktop, state=protected | light | `DeskKeyboardSettings/platform-desktop__state-protected.light.png` |
| platform=desktop, state=unavailable | dark | `DeskKeyboardSettings/platform-desktop__state-unavailable.dark.png` |
| platform=desktop, state=unavailable | light | `DeskKeyboardSettings/platform-desktop__state-unavailable.light.png` |
| platform=desktop, state=disabled | dark | `DeskKeyboardSettings/platform-desktop__state-disabled.dark.png` |
| platform=desktop, state=disabled | light | `DeskKeyboardSettings/platform-desktop__state-disabled.light.png` |
| platform=desktop, state=terminal | dark | `DeskKeyboardSettings/platform-desktop__state-terminal.dark.png` |
| platform=desktop, state=terminal | light | `DeskKeyboardSettings/platform-desktop__state-terminal.light.png` |
| platform=desktop, state=layoutConflict | dark | `DeskKeyboardSettings/platform-desktop__state-layoutConflict.dark.png` |
| platform=desktop, state=layoutConflict | light | `DeskKeyboardSettings/platform-desktop__state-layoutConflict.light.png` |
| platform=desktop, state=terminalKeys | dark | `DeskKeyboardSettings/platform-desktop__state-terminalKeys.dark.png` |
| platform=desktop, state=terminalKeys | light | `DeskKeyboardSettings/platform-desktop__state-terminalKeys.light.png` |
| platform=web, state=list | dark | `DeskKeyboardSettings/platform-web__state-list.dark.png` |
| platform=web, state=list | light | `DeskKeyboardSettings/platform-web__state-list.light.png` |
| platform=web, state=recording | dark | `DeskKeyboardSettings/platform-web__state-recording.dark.png` |
| platform=web, state=recording | light | `DeskKeyboardSettings/platform-web__state-recording.light.png` |
| platform=web, state=position | dark | `DeskKeyboardSettings/platform-web__state-position.dark.png` |
| platform=web, state=position | light | `DeskKeyboardSettings/platform-web__state-position.light.png` |
| platform=web, state=conflict | dark | `DeskKeyboardSettings/platform-web__state-conflict.dark.png` |
| platform=web, state=conflict | light | `DeskKeyboardSettings/platform-web__state-conflict.light.png` |
| platform=web, state=protected | dark | `DeskKeyboardSettings/platform-web__state-protected.dark.png` |
| platform=web, state=protected | light | `DeskKeyboardSettings/platform-web__state-protected.light.png` |
| platform=web, state=unavailable | dark | `DeskKeyboardSettings/platform-web__state-unavailable.dark.png` |
| platform=web, state=unavailable | light | `DeskKeyboardSettings/platform-web__state-unavailable.light.png` |
| platform=web, state=disabled | dark | `DeskKeyboardSettings/platform-web__state-disabled.dark.png` |
| platform=web, state=disabled | light | `DeskKeyboardSettings/platform-web__state-disabled.light.png` |
| platform=web, state=terminal | dark | `DeskKeyboardSettings/platform-web__state-terminal.dark.png` |
| platform=web, state=terminal | light | `DeskKeyboardSettings/platform-web__state-terminal.light.png` |
| platform=web, state=layoutConflict | dark | `DeskKeyboardSettings/platform-web__state-layoutConflict.dark.png` |
| platform=web, state=layoutConflict | light | `DeskKeyboardSettings/platform-web__state-layoutConflict.light.png` |
| platform=desktop, state=restore | dark | `DeskKeyboardSettings/platform-desktop__state-restore.dark.png` |
| platform=desktop, state=restore | light | `DeskKeyboardSettings/platform-desktop__state-restore.light.png` |
| platform=web, state=browserConflicts | dark | `DeskKeyboardSettings/platform-web__state-browserConflicts.dark.png` |
| platform=web, state=browserConflicts | light | `DeskKeyboardSettings/platform-web__state-browserConflicts.light.png` |
| platform=web, state=restore | dark | `DeskKeyboardSettings/platform-web__state-restore.dark.png` |
| platform=web, state=restore | light | `DeskKeyboardSettings/platform-web__state-restore.light.png` |

## Shared components

- **DeskShell** (theme={{theme}}, platform={{platform}})
- **DeskSettingsNav** (theme={{theme}}, page=keyboard, platform={{platform}})

## Token

`--accent`, `--danger`, `--elevation-modal`, `--elevation-overlay`, `--elevation-rest`, `--fg`, `--fg-disabled`, `--fg-muted`, `--fg-on-danger`, `--fg-on-popover`, `--fg-on-primary`, `--fg-subtle`, `--fill-faint`, `--fill-hover`, `--fill-primary`, `--fill-regular`, `--fill-scrim`, `--fill-switch-off`, `--fill-switch-on`, `--fill-switch-thumb`, `--font-mono`, `--font-sans`, `--line`, `--line-control`, `--line-focus`, `--line-overlay`, `--line-well`, `--radius-capsule`, `--radius-card`, `--radius-panel`, `--radius-row`, `--surface-canvas`, `--surface-float`, `--surface-pane`, `--surface-popover`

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
    - h1 “Keyboard”
    - button aria-label=“More” type=“button”
      - svg
    - if `{{menuOpen}}`
      - div role=“menu” aria-label=“More”
        - button role=“menuitem” type=“button” “Test a shortcut…”
        - button role=“menuitem” type=“button” “Export…”
        - button role=“menuitem” type=“button” “Import…”
        - button role=“menuitem” type=“button” “Restore defaults”
    - if `{{isWeb}}`
      - button aria-label=“Close Settings” type=“button”
        - svg
  - main
    - section
      - h2 “In terminals”
      - label “Copy on select”
      - button role=“switch” aria-checked=“false” type=“button”
      - “Use Option as Alt”
      - button type=“button”
        - “Off”
        - svg
      - if `{{isDesktop}}`
        - label “Secure Keyboard Entry”
        - “Other apps can't read what you type.”
        - button role=“switch” aria-checked=“false” type=“button”
    - section
      - h2 “Shortcuts”
      - if `{{isDesktop}}`
        - label “Press Command twice to show all panes”
        - “Every pane of the Space, one card each”
        - button role=“switch” aria-checked=“true” type=“button”
      - label
        - svg
        - input aria-label=“Search shortcuts by name or key” type=“search” placeholder=“Search by name or key”
      - if `{{isWeb}}`
        - “In a terminal, 3 shortcuts take over browser keys.”
        - button aria-expanded=“{{conflictsOpen}}” type=“button” “{{conflictToggle}}”
      - ul aria-label=“Shortcuts”
        - each `{{rows}}` as `r`
          - if `{{r.plain}}`
            - li
              - button aria-label=“Change {{r.name}}” type=“button”
                - “{{r.name}}”
                - if `{{r.sub}}` “{{r.sub}}”
                - “{{r.key}}”
          - if `{{r.fixed}}`
            - li
              - “{{r.name}}”
              - “Fixed”
              - “{{r.key}}”
          - if `{{r.editing}}`
            - li
              - “{{r.name}}”
              - button type=“button” “{{recorded}}”
              - p role=“status” “{{help}}”
              - if `{{options}}`
                - “Current key”
                - button type=“button”
                  - “{{useValue}}”
                  - svg
                - “Follow”
                - button type=“button”
                  - “Key position”
                  - svg
                - “Works”
                - button type=“button”
                  - “{{whereValue}}”
                  - svg
                - “Or”
                - button type=“button” “No key”
                - button type=“button” “Pass to terminal”
              - button aria-expanded=“{{optionsOpen}}” type=“button”
                - “Options”
                - svg
              - button type=“button” “Cancel”
              - button type=“button” “{{save}}”
  - if `{{dimmed}}`
  - if `{{restored}}`
    - div role=“status”
      - “Shortcuts are back to the defaults”
      - button type=“button”
        - “Undo”
        - “⌘Z”

## Copy

### Template

- “Settings”
- “Window controls”
- “Close Settings”
- “Minimize”
- “Zoom”
- “Keyboard”
- “More”
- “Test a shortcut…”
- “Export…”
- “Import…”
- “Restore defaults”
- “In terminals”
- “Copy on select”
- “Use Option as Alt”
- “Off”
- “Secure Keyboard Entry”
- “Other apps can't read what you type.”
- “Shortcuts”
- “Press Command twice to show all panes”
- “Every pane of the Space, one card each”
- “Search shortcuts by name or key”
- “Search by name or key”
- “In a terminal, 3 shortcuts take over browser keys.”
- “Change {{r.name}}”
- “Fixed”
- “Current key”
- “Follow”
- “Key position”
- “Works”
- “Or”
- “No key”
- “Pass to terminal”
- “Options”
- “Cancel”
- “Shortcuts are back to the defaults”
- “Undo”
- “⌘Z”

### Script (default data and state-switched copy)

- “Esc cancels.”
- “Save”
- “Ctrl+Shift+M”
- “Follows the place of the key, whatever is printed on it.”
- “⌘J”
- “New Scratch Terminal uses ⌘J. It will be left without a key.”
- “Use anyway”
- “⌘K”
- “Command palette uses ⌘K. It will be left without a key.”
- “Pass to terminal”
- “Ctrl+C”
- “Programs in a terminal stop with Ctrl+C. They won't get it any more.”
- “⌘Q”
- “The browser keeps ⌘Q. Try another.”
- “⌘Q quits Sigo. Try another.”
- “No key”
- “Goes to the terminal”
- “Off in this keyboard layout”
- “Move back one word”
- “Move forward one word”
- “Delete previous word”
- “Move to start of line”
- “Move to end of line”
- “Delete to start of line”
- “Next match”
- “Enter or ⌘G”
- “Previous match”
- “⇧Enter or ⇧⌘G”
- “Enter terminal input”
- “Enter”
- “Return to terminal output”
- “⇧Esc”
- “Next that needs you”
- “⇧⌘J”
- “Command palette”
- “New Space”
- “⌘N”
- “New terminal”
- “⌘T”
- “New Scratch Terminal”
- “Split right”
- “⌘D”
- “Instead of the browser's bookmark”
- “Split down”
- “⇧⌘D”
- “Instead of the browser's bookmark all tabs”
- “Collapse sidebar”
- “⌘B”
- “Files”
- “⇧⌘E”
- “Search terminal”
- “⌘F”
- “Instead of the browser's find”
- “Leave the terminal”
- “Set a key”
- “Ctrl+Shift+F9”
- “Bigger terminal text”
- “⌘+ or ⌘=”
- “Hide”
- “Show”
- “Press the new keys…”
- “Replace”
- “Replace ⌘B”
- “In terminals”
- “Everywhere”
