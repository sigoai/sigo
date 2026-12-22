<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · Shortcut editor (DeskKeyboardSettings)

- Source: [DeskKeyboardSettings.dc.html](../DeskKeyboardSettings.dc.html)
- Source hash: `sha256:12aa9c15ed628359`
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

- **DeskShell** (theme={{theme}}, platform={{platform}}, bots=populated)
- **DeskSettingsNav** (theme={{theme}}, page=shortcuts, platform={{platform}})

## Token

`--accent`, `--danger`, `--elevation-modal`, `--elevation-rest`, `--fg`, `--fg-muted`, `--fg-on-accent`, `--fg-on-danger`, `--fg-subtle`, `--fill-faint`, `--fill-regular`, `--fill-scrim`, `--fill-segment`, `--fill-segment-on`, `--fill-strong`, `--fill-switch-off`, `--fill-switch-thumb`, `--font-sans`, `--line`, `--line-control`, `--line-focus`, `--line-hair`, `--line-well`, `--radius-capsule`, `--radius-card`, `--radius-inner`, `--radius-panel`, `--status-attention`, `--surface-canvas`, `--surface-card`, `--surface-pane`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- if `{{framed}}`
  - component **DeskShell**
- if `{{webFramed}}`
- section role=“dialog” aria-label=“Settings” aria-modal=“{{modal}}”
  - if `{{framed}}`
    - aside
      - if `{{isDesktop}}`
        - div role=“group” aria-label=“Window controls”
          - button aria-label=“Close Settings” type=“button”
          - button aria-label=“Minimize” type=“button”
          - button aria-label=“Zoom” type=“button”
      - if `{{isWeb}}`
        - h2 “Settings”
      - component **DeskSettingsNav**
  - if `{{framed}}`
    - header
      - h1 “Shortcuts”
      - if `{{isWeb}}`
        - button aria-label=“Close settings” type=“button”
          - svg
  - main
    - section aria-label=“Shortcuts overview”
      - label “Search shortcuts by name or key”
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
        - h2 “Shortcuts”
        - ul aria-label=“App actions”
          - li
            - “Collapse sidebar”
            - “{{scopeLabel}}”
            - button aria-label=“{{editAria}}” aria-expanded=“{{expanded}}” type=“button”
              - if `{{hasExample}}`
                - kbd “{{exampleKey}}”
              - if `{{isDisabled}}` “No key”
              - if `{{isTerminal}}` “Passed to terminal”
              - if `{{layoutConflict}}` “Off · overlaps in this layout”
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
            - “While typing in a terminal”
            - button aria-label=“Change the exit key, {{exitKey}}” type=“button”
              - if `{{hasExitKey}}`
                - kbd “{{exitKey}}”
              - if `{{exitUnbound}}` “Set a key”
          - if `{{isDesktop}}`
            - li
              - “Increase terminal font size”
              - “In the focused terminal”
              - button aria-label=“Change the Increase terminal font size shortcut” type=“button”
                - kbd “{{zoomKey}}”
                - “or”
                - kbd “{{zoomAlias}}”
        - p “Click a key to change it. {{managedNote}}”
      - if `{{isWeb}}`
        - section
          - h2 “Terminal input”
          - label “Copy on select”
          - “Selecting text in a terminal copies it, in this {{appName}} only”
          - button role=“switch” aria-checked=“false” type=“button”
          - “Left Option key”
          - “Alt is what terminal programs read for shortcuts like Alt+B”
          - div role=“radiogroup”
            - button role=“radio” aria-checked=“true” type=“button” “Types characters”
            - button role=“radio” aria-checked=“false” type=“button” “Acts as Alt”
          - “Right Option key”
          - div role=“radiogroup”
            - button role=“radio” aria-checked=“true” type=“button” “Types characters”
            - button role=“radio” aria-checked=“false” type=“button” “Acts as Alt”
      - section
        - h2 “Advanced”
        - “Test a shortcut”
        - “See which part of Sigo receives a key press”
        - button type=“button” “Test shortcut”
        - “Back up shortcuts”
        - “Save them to a file, or load a file from another computer”
        - button type=“button” “Export”
        - button type=“button” “Import…”
        - “Restore defaults”
        - “{{restoreSub}}”
        - button type=“button” “Restore…”
      - if `{{restoring}}`
        - div role=“alertdialog” aria-modal=“true”
          - h2 “Restore all defaults?”
          - p “{{restoreBody}} Your calibrated exit key {{exitKey}} stays.”
          - button type=“button” “Cancel”
          - button type=“button” “Restore defaults”

## Copy

### Template

- “Settings”
- “Window controls”
- “Close Settings”
- “Minimize”
- “Zoom”
- “Shortcuts”
- “Close settings”
- “Shortcuts overview”
- “Search shortcuts by name or key”
- “In terminal input, {{conflictCount}} shortcuts take over browser keys.”
- “instead of {{p.browser}}”
- “Outside terminal input the browser keeps its keys. Tabs, windows, address bar, zoom, DevTools, and printing always stay with the browser.”
- “App actions”
- “Collapse sidebar”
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
- “While typing in a terminal”
- “Change the exit key, {{exitKey}}”
- “Set a key”
- “Increase terminal font size”
- “In the focused terminal”
- “Change the Increase terminal font size shortcut”
- “or”
- “Click a key to change it. {{managedNote}}”
- “Terminal input”
- “Copy on select”
- “Selecting text in a terminal copies it, in this {{appName}} only”
- “Left Option key”
- “Alt is what terminal programs read for shortcuts like Alt+B”
- “Types characters”
- “Acts as Alt”
- “Right Option key”
- “Advanced”
- “Test a shortcut”
- “See which part of Sigo receives a key press”
- “Test shortcut”
- “Back up shortcuts”
- “Save them to a file, or load a file from another computer”
- “Export”
- “Import…”
- “Restore defaults”
- “Restore…”
- “Restore all defaults?”
- “{{restoreBody}} Your calibrated exit key {{exitKey}} stays.”

### Script (default data and state-switched copy)

- “Ctrl+Shift+KeyM”
- “⌘J”
- “⌘K”
- “Ctrl+C”
- “⌘Q”
- “Press a combination. Tab leaves the recorder, Escape cancels”
- “Recorded by physical position”
- “Resolve the conflict below before saving”
- “Confirm overriding program input before saving”
- “This key is reserved by the”
- “. Choose another combination”
- “⌘F”
- “Search terminal”
- “Find in page”
- “⌘D”
- “Split right”
- “bookmark this page”
- “⇧⌘D”
- “Split down”
- “bookmark all tabs”
- “Close”
- “Edit”
- “Close the Collapse sidebar shortcut editor”
- “Edit the Collapse sidebar shortcut”
- “Workbench”
- “Terminal input”
- “Waiting for a combination…”
- “Record combination”
- “⌘B”
- “Anywhere in the workbench”
- “While typing in a terminal”
- “Passing to terminal leaves Command palette without a key.”
- “This key already runs Next needs you in terminal input. Saving leaves that action without a key.”
- “Confirm pass to terminal”
- “Save binding”
- “Shift + Escape”
- “Ctrl + Shift + F9”
- “Ctrl+Shift++”
- “Ctrl+Shift+=”
- “Hide, quit, edit, and window menu actions stay with the desktop app”
- “Tabs, windows, address bar, printing, and browser zoom stay with the browser”
- “Hide”
- “Show which”
- “Every shortcut goes back to how it shipped”
- “Shortcuts, copy on select, and the Option keys go back to how they shipped”
- “Default shortcuts come back for this device and computer.”
- “Default shortcuts come back for this device and computer, copy on select turns off, and both Option keys go back to typing characters.”
