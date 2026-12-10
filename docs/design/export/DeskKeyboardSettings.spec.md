<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · Shortcut editor (DeskKeyboardSettings)

- Source: [DeskKeyboardSettings.dc.html](../DeskKeyboardSettings.dc.html)
- Source hash: `sha256:635270e24affd8a9`
- Page title: Shortcut editor
- Group: Desktop / Web
- Preview size: 720 × 680
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `platform` | enum | desktop / web | "desktop" |
| `state` | enum | list / recording / position / conflict / terminalConflict / protected / unavailable / disabled / terminal / layoutConflict | "list" |
| `exitUnbound` | data | — | — |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| platform=desktop, state=list / recording / position / conflict / terminalConflict / protected / unavailable / disabled / terminal / layoutConflict | desktop | partial | 4 |
| platform=web, state=list / recording / position / conflict / protected / unavailable / disabled / terminal / layoutConflict | web | partial | 2 |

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

## Shared components

Does not reference shared components.

## Token

`--accent`, `--fg`, `--fg-muted`, `--fg-on-accent`, `--fg-subtle`, `--fill-faint`, `--fill-regular`, `--fill-strong`, `--font-sans`, `--line-focus`, `--line-hair`, `--radius-capsule`, `--radius-card`, `--surface-card`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- section aria-label=“Shortcuts overview”
  - label “Search actions, keys or scope”
  - input type=“search”
  - ul aria-label=“App actions”
    - li
      - “Collapse sidebar”
      - p “{{scopeLabel}} · current workbench”
      - p “Requires sidebar”
      - if `{{hasExample}}`
        - kbd “{{exampleKey}}”
      - if `{{isDisabled}}` “Disabled · no key”
      - if `{{isTerminal}}` “Passed to terminal · no app key”
      - if `{{layoutConflict}}` “Overlapping binding in the current layout; disabled.”
      - button aria-label=“Edit the Collapse sidebar shortcut” aria-expanded=“{{expanded}}” type=“button” “Edit”
    - if `{{showEditor}}`
      - li
        - section aria-label=“Edit the Collapse sidebar shortcut”
          - if `{{isDesktop}}`
            - label “Recording use”
            - select
              - option “Replace primary binding”
              - option “Add alias”
          - “Recording mode”
          - label
            - input type=“radio”
            - “Character”
          - label
            - input type=“radio”
            - “Physical position”
          - label “Scope”
          - select
            - option “Terminal input”
            - option “Workbench”
          - p “Record a combination. Tab moves out of the recorder; Escape cancels recording.”
          - button type=“button” “Record combination”
          - p role=“status” “{{captureStatus}}”
          - if `{{showConflict}}`
            - p “{{conflictDetail}}”
            - label
              - input type=“checkbox”
              - “Unbind the conflicting action”
          - if `{{showProtected}}`
            - p “This key would otherwise go to the terminal program. After saving, app actions available in this scope take priority.”
            - label
              - input type=“checkbox”
              - “I confirm overriding program input”
          - button type=“button” “Remove binding”
          - button type=“button” “Disable shortcut”
          - button type=“button” “Pass to terminal”
          - button type=“button” “Cancel”
          - button type=“button” “{{saveLabel}}”
    - li
      - “Back to output area”
      - p “Terminal input · current terminal”
      - p “The current exit key is replaced only after you test and save a new combination.”
      - if `{{hasExitKey}}`
        - kbd “{{exitKey}}”
      - if `{{exitUnbound}}` “Unbound”
      - button type=“button” “Recalibrate exit key”
    - if `{{isDesktop}}`
      - li
        - “Increase terminal font size”
        - p “Terminal input · current pane”
        - kbd “{{zoomKey}}”
        - “alias”
        - kbd “{{zoomAlias}}”

## Copy

### Template

- “Shortcuts overview”
- “Search actions, keys or scope”
- “App actions”
- “Collapse sidebar”
- “{{scopeLabel}} · current workbench”
- “Requires sidebar”
- “Disabled · no key”
- “Passed to terminal · no app key”
- “Overlapping binding in the current layout; disabled.”
- “Edit the Collapse sidebar shortcut”
- “Edit”
- “Recording use”
- “Replace primary binding”
- “Add alias”
- “Recording mode”
- “Character”
- “Physical position”
- “Scope”
- “Terminal input”
- “Workbench”
- “Record a combination. Tab moves out of the recorder; Escape cancels recording.”
- “Record combination”
- “Unbind the conflicting action”
- “This key would otherwise go to the terminal program. After saving, app actions available in this scope take priority.”
- “I confirm overriding program input”
- “Remove binding”
- “Disable shortcut”
- “Pass to terminal”
- “Cancel”
- “Back to output area”
- “Terminal input · current terminal”
- “The current exit key is replaced only after you test and save a new combination.”
- “Unbound”
- “Recalibrate exit key”
- “Increase terminal font size”
- “Terminal input · current pane”
- “alias”

### Script (default data and state-switched copy)

- “Waiting for a combination in the recorder.”
- “Recorded physical position Ctrl+Shift+KeyM.”
- “Recorded character ⌘J; resolve the conflict before saving.”
- “Recorded character Ctrl+C; confirm overriding program input.”
- “This key is reserved by the host. Choose another combination.”
- “⌘B”
- “Workbench”
- “Terminal input”
- “Passing to terminal leaves Command palette without a key. Confirm unbinding the conflicting action.”
- “This key overlaps with ‘Next needs you’ in terminal input. After replacing, that action has no key.”
- “Confirm pass to terminal”
- “Save binding”
- “Shift + Escape”
- “Ctrl + Shift + F9”
- “Ctrl+Shift++”
- “Ctrl+Shift+=”
