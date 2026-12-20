<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · Shortcut editor (DeskKeyboardSettings)

- Source: [DeskKeyboardSettings.dc.html](../DeskKeyboardSettings.dc.html)
- Source hash: `sha256:42022775a81780cd`
- Page title: Shortcut editor
- Group: Desktop / Web
- Preview size: 1440 × 900
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `platform` | enum | desktop / web | "desktop" |
| `state` | enum | list / recording / position / conflict / terminalConflict / protected / unavailable / disabled / terminal / layoutConflict / browserConflicts / restore | "list" |
| `exitUnbound` | data | — | — |
| `embedded` | data | — | — |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| platform=desktop, state=list / recording / position / conflict / terminalConflict / protected / unavailable / disabled / terminal / layoutConflict | desktop | partial | 2 |
| platform=web, state=list / recording / position / conflict / protected / unavailable / disabled / terminal / layoutConflict | web | partial | 1 |
| platform=desktop, state=restore | desktop | partial | 1 |
| platform=web, state=browserConflicts / restore | web | implemented | 0 |

State screenshots (run `pnpm design:render DeskKeyboardSettings` into `docs/design/export/DeskKeyboardSettings/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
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

- **DeskShell** (theme={{theme}})
- **DeskSettingsNav** (theme={{theme}}, page=shortcuts, platform=macos)

## Token

`--accent`, `--danger`, `--elevation-modal`, `--elevation-rest`, `--fg`, `--fg-muted`, `--fg-on-accent`, `--fg-on-danger`, `--fg-subtle`, `--fill-faint`, `--fill-regular`, `--fill-scrim`, `--fill-segment`, `--fill-segment-on`, `--fill-strong`, `--fill-switch-off`, `--fill-switch-thumb`, `--font-sans`, `--line-control`, `--line-focus`, `--line-hair`, `--line-well`, `--radius-capsule`, `--radius-card`, `--radius-inner`, `--radius-panel`, `--status-attention`, `--surface-canvas`, `--surface-card`, `--surface-card-dim`, `--surface-group`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- if `{{showWindow}}`
  - div role=“region” aria-label=“Sigo workbench window”
    - component **DeskShell**
- div role=“{{windowRole}}” aria-label=“{{windowLabel}}”
  - if `{{showWindow}}`
    - header
      - div aria-label=“Window controls”
        - button aria-label=“Close Settings” type=“button”
        - button aria-label=“Minimize” type=“button”
        - button aria-label=“Zoom” type=“button”
      - “Settings”
  - if `{{showWindow}}`
    - aside
      - component **DeskSettingsNav**
  - if `{{showWindow}}`
    - h1 “Shortcuts”
  - div role=“{{scrollRole}}” aria-label=“{{scrollLabel}}”
    - section aria-label=“Shortcuts overview”
      - label “Search by action, key, or scope”
      - span role=“presentation”
        - svg
        - input type=“search”
      - if `{{isWeb}}`
        - “In terminal input, {{conflictCount}} shortcuts take over browser keys.”
        - button aria-expanded=“{{conflictsOpen}}” type=“button” “{{conflictToggle}}”
      - if `{{showConflicts}}`
        - each `{{pairs}}` as `p`
          - kbd “{{p.key}}”
          - “{{p.action}}”
          - “instead of {{p.browser}}”
        - p “Outside terminal input the browser keeps its keys. Tabs, windows, address bar, zoom, DevTools, and printing always stay with the browser.”
      - section
        - h2 “{{actionsTitle}}”
        - ul aria-label=“App actions”
          - li
            - “Collapse sidebar”
            - “{{scopeLabel}} · current workbench · requires sidebar”
            - if `{{hasExample}}`
              - kbd “{{exampleKey}}”
            - if `{{isDisabled}}` “No key”
            - if `{{isTerminal}}` “Passed to terminal”
            - if `{{layoutConflict}}` “Off · overlaps in this layout”
            - button aria-label=“{{editAria}}” aria-expanded=“{{expanded}}” type=“button” “{{editLabel}}”
            - if `{{showEditor}}`
              - section aria-label=“Edit the Collapse sidebar shortcut”
                - if `{{isDesktop}}`
                  - label “Recording use”
                  - button type=“button”
                    - “Replace primary binding”
                    - svg
                - “Recording mode”
                - div role=“radiogroup”
                  - button role=“radio” aria-checked=“{{characterChecked}}” type=“button” “Character”
                  - button role=“radio” aria-checked=“{{positionChecked}}” type=“button” “Physical position”
                - label “Scope”
                - button type=“button”
                  - “{{editScope}}”
                  - svg
                - “Combination”
                - button type=“button”
                  - if `{{hasRecorded}}`
                    - kbd “{{recordedKey}}”
                  - “{{captureText}}”
                - span role=“status” “{{captureStatus}}”
                - if `{{showConflict}}`
                  - “{{conflictDetail}}”
                  - label
                    - input type=“checkbox”
                    - “Unbind the conflicting action”
                - if `{{showProtected}}`
                  - “This key normally goes to the terminal program. After saving, the app action takes it in this scope.”
                  - label
                    - input type=“checkbox”
                    - “I confirm overriding program input”
                - button type=“button”
                  - “Other options”
                  - svg
                - button type=“button” “Cancel”
                - button type=“button” “{{saveLabel}}”
          - li
            - “Back to output area”
            - “Terminal input · current terminal”
            - if `{{hasExitKey}}`
              - kbd “{{exitKey}}”
            - if `{{exitUnbound}}` “Not set”
            - button aria-label=“Recalibrate exit key” type=“button” “Recalibrate”
          - if `{{isDesktop}}`
            - li
              - “Increase terminal font size”
              - “Terminal input · current pane”
              - kbd “{{zoomKey}}”
              - “or”
              - kbd “{{zoomAlias}}”
              - button aria-label=“Edit the Increase terminal font size shortcut” type=“button” “Edit”
        - p “{{managedNote}}”
      - section
        - h2 “Terminal input”
        - label “Copy on select”
        - “Selecting text in a terminal copies it. Applies to this {{appName}} only.”
        - button role=“switch” aria-checked=“false” type=“button”
        - “Option key”
        - “Option types characters and accents from your keyboard layout”
        - button type=“button”
          - “Both sides native”
          - svg
      - section
        - h2 “Advanced”
        - “Test a shortcut”
        - “See which part of Sigo receives a key press”
        - button type=“button” “Test shortcut”
        - “Backup and restore”
        - “Keyboard settings for this device and host”
        - button type=“button” “Export”
        - button type=“button” “Import...”
        - button type=“button” “Restore defaults...”
      - if `{{restoring}}`
        - div role=“alertdialog” aria-modal=“true”
          - h2 “Restore all defaults?”
          - p “Default shortcuts come back for this device and host, copy on select turns off, and the Option key goes back to native. Your calibrated exit key {{exitKey}} stays.”
          - button type=“button” “Cancel”
          - button type=“button” “Restore defaults”

## Copy

### Template

- “Sigo workbench window”
- “Window controls”
- “Close Settings”
- “Minimize”
- “Zoom”
- “Settings”
- “Shortcuts”
- “Shortcuts overview”
- “Search by action, key, or scope”
- “In terminal input, {{conflictCount}} shortcuts take over browser keys.”
- “instead of {{p.browser}}”
- “Outside terminal input the browser keeps its keys. Tabs, windows, address bar, zoom, DevTools, and printing always stay with the browser.”
- “App actions”
- “Collapse sidebar”
- “{{scopeLabel}} · current workbench · requires sidebar”
- “No key”
- “Passed to terminal”
- “Off · overlaps in this layout”
- “Edit the Collapse sidebar shortcut”
- “Recording use”
- “Replace primary binding”
- “Recording mode”
- “Character”
- “Physical position”
- “Scope”
- “Combination”
- “Unbind the conflicting action”
- “This key normally goes to the terminal program. After saving, the app action takes it in this scope.”
- “I confirm overriding program input”
- “Other options”
- “Cancel”
- “Back to output area”
- “Terminal input · current terminal”
- “Not set”
- “Recalibrate exit key”
- “Recalibrate”
- “Increase terminal font size”
- “Terminal input · current pane”
- “or”
- “Edit the Increase terminal font size shortcut”
- “Edit”
- “Terminal input”
- “Copy on select”
- “Selecting text in a terminal copies it. Applies to this {{appName}} only.”
- “Option key”
- “Option types characters and accents from your keyboard layout”
- “Both sides native”
- “Advanced”
- “Test a shortcut”
- “See which part of Sigo receives a key press”
- “Test shortcut”
- “Backup and restore”
- “Keyboard settings for this device and host”
- “Export”
- “Import...”
- “Restore defaults...”
- “Restore all defaults?”
- “Default shortcuts come back for this device and host, copy on select turns off, and the Option key goes back to native. Your calibrated exit key {{exitKey}} stays.”
- “Restore defaults”

### Script (default data and state-switched copy)

- “Ctrl+Shift+KeyM”
- “⌘J”
- “⌘K”
- “Ctrl+C”
- “⌘Q”
- “Press a combination. Tab leaves the recorder; Escape cancels.”
- “Recorded by physical position.”
- “Resolve the conflict below before saving.”
- “Confirm overriding program input before saving.”
- “This key is reserved by the host. Choose another combination.”
- “⌘F”
- “Search terminal”
- “Find in page”
- “⌘D”
- “Split right”
- “bookmark this page”
- “⇧⌘D”
- “Split down”
- “bookmark all tabs”
- “Actions”
- “Shortcuts”
- “macos-settings macos-shortcuts”
- “Settings”
- “Shortcut settings”
- “Close”
- “Edit”
- “Close the Collapse sidebar shortcut editor”
- “Edit the Collapse sidebar shortcut”
- “Workbench”
- “Terminal input”
- “Waiting for a combination...”
- “Record combination”
- “⌘B”
- “Passing to terminal leaves Command palette without a key.”
- “This key already runs Next needs you in terminal input. Saving leaves that action without a key.”
- “Confirm pass to terminal”
- “Save binding”
- “Shift + Escape”
- “Ctrl + Shift + F9”
- “Ctrl+Shift++”
- “Ctrl+Shift+=”
- “Hide, quit, edit, and window menu actions are managed by the desktop app.”
- “Tabs, windows, address bar, printing, and browser zoom are managed by the browser.”
- “Hide”
- “Show which”
