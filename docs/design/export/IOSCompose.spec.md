<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# iOS · New (IOSCompose)

- Source: [IOSCompose.dc.html](../IOSCompose.dc.html)
- Source hash: `sha256:9fc2c57545c50e90`
- Page title: Phone · New
- Group: iOS
- Preview size: 390 × 844
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `platform` | enum | ios / android | "ios" |
| `state` | enum | empty / written / agents / models / effort / loadingModels / spaces / newSpace / browse / linux / windows / newFolder / path / folderRefused / hasSpace / opening / noAgent / dictating / starting / offline / noConnection / notSent | "empty" |
| `w` | data | — | — |
| `h` | data | — | — |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| platform=ios, state=empty / written / agents / models / effort / loadingModels / spaces / noAgent / dictating / starting / offline / noConnection / notSent | ios | partial | 1 |
| platform=android, state=empty / written / agents / models / effort / loadingModels / spaces / noAgent / dictating / starting / offline / noConnection / notSent | android | partial | 1 |
| platform=ios, state=newSpace / browse / linux / windows / newFolder / path / folderRefused / hasSpace / opening | ios | not-started | 1 |
| platform=android, state=newSpace / browse / linux / windows / newFolder / path / folderRefused / hasSpace / opening | android | not-started | 1 |

State screenshots (run `pnpm design:render IOSCompose` into `docs/design/export/IOSCompose/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| platform=ios, state=empty | dark | `IOSCompose/platform-ios__state-empty.dark.png` |
| platform=ios, state=empty | light | `IOSCompose/platform-ios__state-empty.light.png` |
| platform=ios, state=written | dark | `IOSCompose/platform-ios__state-written.dark.png` |
| platform=ios, state=written | light | `IOSCompose/platform-ios__state-written.light.png` |
| platform=ios, state=agents | dark | `IOSCompose/platform-ios__state-agents.dark.png` |
| platform=ios, state=agents | light | `IOSCompose/platform-ios__state-agents.light.png` |
| platform=ios, state=models | dark | `IOSCompose/platform-ios__state-models.dark.png` |
| platform=ios, state=models | light | `IOSCompose/platform-ios__state-models.light.png` |
| platform=ios, state=effort | dark | `IOSCompose/platform-ios__state-effort.dark.png` |
| platform=ios, state=effort | light | `IOSCompose/platform-ios__state-effort.light.png` |
| platform=ios, state=loadingModels | dark | `IOSCompose/platform-ios__state-loadingModels.dark.png` |
| platform=ios, state=loadingModels | light | `IOSCompose/platform-ios__state-loadingModels.light.png` |
| platform=ios, state=spaces | dark | `IOSCompose/platform-ios__state-spaces.dark.png` |
| platform=ios, state=spaces | light | `IOSCompose/platform-ios__state-spaces.light.png` |
| platform=ios, state=noAgent | dark | `IOSCompose/platform-ios__state-noAgent.dark.png` |
| platform=ios, state=noAgent | light | `IOSCompose/platform-ios__state-noAgent.light.png` |
| platform=ios, state=dictating | dark | `IOSCompose/platform-ios__state-dictating.dark.png` |
| platform=ios, state=dictating | light | `IOSCompose/platform-ios__state-dictating.light.png` |
| platform=ios, state=starting | dark | `IOSCompose/platform-ios__state-starting.dark.png` |
| platform=ios, state=starting | light | `IOSCompose/platform-ios__state-starting.light.png` |
| platform=ios, state=offline | dark | `IOSCompose/platform-ios__state-offline.dark.png` |
| platform=ios, state=offline | light | `IOSCompose/platform-ios__state-offline.light.png` |
| platform=ios, state=noConnection | dark | `IOSCompose/platform-ios__state-noConnection.dark.png` |
| platform=ios, state=noConnection | light | `IOSCompose/platform-ios__state-noConnection.light.png` |
| platform=ios, state=notSent | dark | `IOSCompose/platform-ios__state-notSent.dark.png` |
| platform=ios, state=notSent | light | `IOSCompose/platform-ios__state-notSent.light.png` |
| platform=android, state=empty | dark | `IOSCompose/platform-android__state-empty.dark.png` |
| platform=android, state=empty | light | `IOSCompose/platform-android__state-empty.light.png` |
| platform=android, state=written | dark | `IOSCompose/platform-android__state-written.dark.png` |
| platform=android, state=written | light | `IOSCompose/platform-android__state-written.light.png` |
| platform=android, state=agents | dark | `IOSCompose/platform-android__state-agents.dark.png` |
| platform=android, state=agents | light | `IOSCompose/platform-android__state-agents.light.png` |
| platform=android, state=models | dark | `IOSCompose/platform-android__state-models.dark.png` |
| platform=android, state=models | light | `IOSCompose/platform-android__state-models.light.png` |
| platform=android, state=effort | dark | `IOSCompose/platform-android__state-effort.dark.png` |
| platform=android, state=effort | light | `IOSCompose/platform-android__state-effort.light.png` |
| platform=android, state=loadingModels | dark | `IOSCompose/platform-android__state-loadingModels.dark.png` |
| platform=android, state=loadingModels | light | `IOSCompose/platform-android__state-loadingModels.light.png` |
| platform=android, state=spaces | dark | `IOSCompose/platform-android__state-spaces.dark.png` |
| platform=android, state=spaces | light | `IOSCompose/platform-android__state-spaces.light.png` |
| platform=android, state=noAgent | dark | `IOSCompose/platform-android__state-noAgent.dark.png` |
| platform=android, state=noAgent | light | `IOSCompose/platform-android__state-noAgent.light.png` |
| platform=android, state=dictating | dark | `IOSCompose/platform-android__state-dictating.dark.png` |
| platform=android, state=dictating | light | `IOSCompose/platform-android__state-dictating.light.png` |
| platform=android, state=starting | dark | `IOSCompose/platform-android__state-starting.dark.png` |
| platform=android, state=starting | light | `IOSCompose/platform-android__state-starting.light.png` |
| platform=android, state=offline | dark | `IOSCompose/platform-android__state-offline.dark.png` |
| platform=android, state=offline | light | `IOSCompose/platform-android__state-offline.light.png` |
| platform=android, state=noConnection | dark | `IOSCompose/platform-android__state-noConnection.dark.png` |
| platform=android, state=noConnection | light | `IOSCompose/platform-android__state-noConnection.light.png` |
| platform=android, state=notSent | dark | `IOSCompose/platform-android__state-notSent.dark.png` |
| platform=android, state=notSent | light | `IOSCompose/platform-android__state-notSent.light.png` |
| platform=ios, state=newSpace | dark | `IOSCompose/platform-ios__state-newSpace.dark.png` |
| platform=ios, state=newSpace | light | `IOSCompose/platform-ios__state-newSpace.light.png` |
| platform=ios, state=browse | dark | `IOSCompose/platform-ios__state-browse.dark.png` |
| platform=ios, state=browse | light | `IOSCompose/platform-ios__state-browse.light.png` |
| platform=ios, state=linux | dark | `IOSCompose/platform-ios__state-linux.dark.png` |
| platform=ios, state=linux | light | `IOSCompose/platform-ios__state-linux.light.png` |
| platform=ios, state=windows | dark | `IOSCompose/platform-ios__state-windows.dark.png` |
| platform=ios, state=windows | light | `IOSCompose/platform-ios__state-windows.light.png` |
| platform=ios, state=newFolder | dark | `IOSCompose/platform-ios__state-newFolder.dark.png` |
| platform=ios, state=newFolder | light | `IOSCompose/platform-ios__state-newFolder.light.png` |
| platform=ios, state=path | dark | `IOSCompose/platform-ios__state-path.dark.png` |
| platform=ios, state=path | light | `IOSCompose/platform-ios__state-path.light.png` |
| platform=ios, state=folderRefused | dark | `IOSCompose/platform-ios__state-folderRefused.dark.png` |
| platform=ios, state=folderRefused | light | `IOSCompose/platform-ios__state-folderRefused.light.png` |
| platform=ios, state=hasSpace | dark | `IOSCompose/platform-ios__state-hasSpace.dark.png` |
| platform=ios, state=hasSpace | light | `IOSCompose/platform-ios__state-hasSpace.light.png` |
| platform=ios, state=opening | dark | `IOSCompose/platform-ios__state-opening.dark.png` |
| platform=ios, state=opening | light | `IOSCompose/platform-ios__state-opening.light.png` |
| platform=android, state=newSpace | dark | `IOSCompose/platform-android__state-newSpace.dark.png` |
| platform=android, state=newSpace | light | `IOSCompose/platform-android__state-newSpace.light.png` |
| platform=android, state=browse | dark | `IOSCompose/platform-android__state-browse.dark.png` |
| platform=android, state=browse | light | `IOSCompose/platform-android__state-browse.light.png` |
| platform=android, state=linux | dark | `IOSCompose/platform-android__state-linux.dark.png` |
| platform=android, state=linux | light | `IOSCompose/platform-android__state-linux.light.png` |
| platform=android, state=windows | dark | `IOSCompose/platform-android__state-windows.dark.png` |
| platform=android, state=windows | light | `IOSCompose/platform-android__state-windows.light.png` |
| platform=android, state=newFolder | dark | `IOSCompose/platform-android__state-newFolder.dark.png` |
| platform=android, state=newFolder | light | `IOSCompose/platform-android__state-newFolder.light.png` |
| platform=android, state=path | dark | `IOSCompose/platform-android__state-path.dark.png` |
| platform=android, state=path | light | `IOSCompose/platform-android__state-path.light.png` |
| platform=android, state=folderRefused | dark | `IOSCompose/platform-android__state-folderRefused.dark.png` |
| platform=android, state=folderRefused | light | `IOSCompose/platform-android__state-folderRefused.light.png` |
| platform=android, state=hasSpace | dark | `IOSCompose/platform-android__state-hasSpace.dark.png` |
| platform=android, state=hasSpace | light | `IOSCompose/platform-android__state-hasSpace.light.png` |
| platform=android, state=opening | dark | `IOSCompose/platform-android__state-opening.dark.png` |
| platform=android, state=opening | light | `IOSCompose/platform-android__state-opening.light.png` |

## Shared components

- **PhoneTerminals** (h=844, theme={{theme}}, platform={{platform}}, state={{under}})
- **SpaceMark** (theme={{theme}}, platform={{platform}}, space={{f.space}}, size=20)
- **MarkIcon** (theme={{theme}}, platform={{platform}}, who={{agent.who}}, size=20)
- **MarkIcon** (theme={{theme}}, platform={{platform}}, who={{a.who}}, size=20)
- **MarkIcon** (theme={{theme}}, platform={{platform}}, who={{m.who}}, size=22)
- **SpaceMark** (theme={{theme}}, platform={{platform}}, space={{m.space}}, size=20)

## Token

`--accent`, `--accent-dim`, `--danger`, `--elevation-overlay`, `--fg`, `--fg-disabled`, `--fg-muted`, `--fg-on-accent-dim`, `--fg-on-primary`, `--fg-subtle`, `--fill-key-active`, `--fill-primary`, `--fill-regular`, `--fill-scrim`, `--fill-strong`, `--line`, `--line-hair`, `--surface-canvas`, `--surface-card`, `--surface-grouped`, `--surface-modal`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- if `{{phone}}`
  - component **PhoneTerminals**
- section role=“dialog” aria-label=“New” aria-modal=“true”
  - if `{{folders}}`
    - header
      - if `{{folders.back}}`
        - button aria-label=“{{folders.back}}” type=“button”
          - svg
      - h1 “{{folders.title}}”
      - if `{{folders.path}}` “{{folders.path}}”
      - if `{{folders.add}}`
        - button aria-label=“New folder” type=“button”
          - svg
    - if `{{folders.field}}`
      - div role=“searchbox” aria-label=“Find a folder or type a path”
        - svg
        - if `{{folders.typed}}` “{{folders.typed}}”
        - “{{folders.hint}}”
    - each `{{folders.rows}}` as `f`
      - if `{{f.head}}`
        - h2 “{{f.head}}”
      - if `{{f.name}}`
        - button type=“button”
          - if `{{f.icon}}`
            - svg
          - if `{{f.space}}`
            - component **SpaceMark**
          - “{{f.name}}”
          - “{{f.note}}”
          - if `{{f.into}}`
            - svg
    - if `{{folders.name}}`
      - div role=“textbox” aria-label=“Name of the new folder”
        - svg
        - “{{folders.name}}”
    - if `{{folders.said}}`
      - p role=“status” “{{folders.said}}”
    - if `{{folders.go}}`
      - button type=“button” “{{folders.go}}”
  - if `{{bare}}`
    - h1 “An empty terminal”
    - p “It opens in sigo on MacBook Pro.”
  - if `{{writes}}`
    - if `{{photo}}`
      - span role=“img” aria-label=“Screenshot”
        - button aria-label=“Remove screenshot” type=“button”
          - svg
    - label
      - “What to do”
      - “{{text}}”
      - “{{heard}}”
      - “{{placeholder}}”
    - if `{{problem}}`
      - div role=“status”
        - “{{problem.text}}”
        - if `{{problem.button}}`
          - button type=“button” “{{problem.button}}”
  - if `{{hears}}`
    - span role=“status” aria-label=“Listening, 14 seconds”
      - “0:14”
      - each `{{wave}}` as `w`
    - button type=“button” “Done”
  - if `{{tools}}`
    - button aria-label=“{{agent.name}}, choose who does it” aria-expanded=“{{agent.open}}” type=“button”
      - component **MarkIcon**
      - if `{{agent.shown}}` “{{agent.shown}}”
      - svg
    - button aria-label=“{{space}}, choose where” aria-expanded=“{{spacesOpen}}” type=“button”
      - “{{space}}”
      - svg
    - if `{{writes}}`
      - button aria-label=“Add photo or file” type=“button”
        - svg
      - button aria-label=“Dictate” type=“button”
        - svg
    - button aria-label=“{{send}}” type=“button”
      - if `{{busy}}` “⠹”
      - if `{{ready}}`
        - svg
  - if `{{agentPanel}}`
    - div role=“dialog” aria-label=“Who does it”
      - div role=“radiogroup” aria-label=“Agent”
        - each `{{agentPanel.agents}}` as `a`
          - button role=“radio” aria-checked=“{{a.checked}}” type=“button”
            - component **MarkIcon**
            - “{{a.name}}”
      - div role=“group” aria-label=“Model and effort”
        - each `{{agentPanel.rows}}` as `r`
          - button aria-expanded=“{{r.open}}” type=“button”
            - “{{r.name}}”
            - if `{{r.bone}}`
            - if `{{r.value}}`
              - “{{r.value}}”
              - svg
      - if `{{subMenu}}`
        - div role=“menu” aria-label=“{{subMenu.label}}”
          - each `{{subMenu.items}}` as `m`
            - button role=“menuitemradio” aria-checked=“{{m.checked}}” type=“button”
              - “{{m.name}}”
              - if `{{m.on}}`
                - svg
  - if `{{menu}}`
    - div role=“menu” aria-label=“{{menuLabel}}”
      - each `{{menu}}` as `m`
        - if `{{m.head}}`
          - h2 “{{m.head}}”
        - if `{{m.line}}`
          - div role=“separator”
        - if `{{m.name}}`
          - button role=“menuitemradio” aria-checked=“{{m.checked}}” type=“button”
            - if `{{m.who}}`
              - component **MarkIcon**
            - if `{{m.space}}`
              - component **SpaceMark**
            - if `{{m.icon}}`
              - svg
            - “{{m.name}}”
            - if `{{m.note}}` “{{m.note}}”
            - if `{{m.on}}`
              - svg
- if `{{keys}}`
  - each `{{kb.rows}}` as `r`
    - each `{{r.keys}}` as `k` “{{k.label}}”

## Copy

### Template

- “New”
- “New folder”
- “Find a folder or type a path”
- “Name of the new folder”
- “An empty terminal”
- “It opens in sigo on MacBook Pro.”
- “Screenshot”
- “Remove screenshot”
- “What to do”
- “Listening, 14 seconds”
- “0:14”
- “Done”
- “{{agent.name}}, choose who does it”
- “{{space}}, choose where”
- “Add photo or file”
- “Dictate”
- “⠹”
- “Who does it”
- “Agent”
- “Model and effort”

### Script (default data and state-switched copy)

- “Claude Code”
- “Codex”
- “OpenCode”
- “Antigravity”
- “Pi”
- “No agent”
- “Model”
- “Opus 5.6”
- “Default”
- “Effort”
- “Fable 5.2”
- “Sonnet 5.6”
- “Haiku 5.5”
- “Low”
- “Medium”
- “High”
- “Extra high”
- “Max”
- “M3.500 7.500a2 2 0 0 1 2-2h4l2 2.500h7a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2z”
- “M6.500 5.500h11a1.500 1.500 0 0 1 1.500 1.500v8.500H5V7a1.500 1.500 0 0 1 1.500-1.500zM3 18.500h18”
- “M5.500 4.500h13a1 1 0 0 1 1 1v5a1 1 0 0 1-1 1h-13a1 1 0 0 1-1-1v-5a1 1 0 0 1 1-1zM5.500 13h13a1 1 0 0 1 1 1v5a1 1 0 0 1-1 1h-13a1 1 0 0 1-1-1v-5a1 1 0 0 1 1-1zM8 8h0M8 16.500h0”
- “M6 6h12l3 7.500V17a1.500 1.500 0 0 1-1.500 1.500h-15A1.500 1.500 0 0 1 3 17v-3.500zM3 13.500h18M17 16h0”
- “M4 11.500 12 5l8 6.500M6 10v8.500a1 1 0 0 0 1 1h10a1 1 0 0 0 1-1V10”
- “MacBook Pro”
- “Choose a folder on”
- “Mac mini”
- “Recent”
- “Find or type a path”
- “Back”
- “New Space”
- “Opening…”
- “MacBook Pro · ~/work”
- “Open work”
- “vps-tokyo · /srv”
- “Open srv”
- “Office PC”
- “Home folder”
- “C:\Users\zio”
- “C:”
- “Windows”
- “D:”
- “Data”
- “Ubuntu”
- “WSL”
- “Cancel”
- “New folder”
- “Create and open”
- “~/work/pl”
- “MacBook Pro · ~/work/sigo”
- “This folder is already a Space.”
- “Go to sigo”
- “Documents”
- “MacBook Pro · ~/Documents”
- “macOS does not let Sigo look inside this folder. Allow it on MacBook Pro, or open it as it is.”
- “Open Documents”
- “The login button does nothing”
- “The login button does nothing in Safari. Find out why and fix it.”
- “in Safari”
- “What should Claude do?”
- “Claude”
- “vps-tokyo is offline.”
- “Use MacBook Pro”
- “No connection. What you wrote is saved.”
- “Not sent. MacBook Pro did not reply.”
- “Try again”
- “Open terminal”
- “Starting”
- “Start”
- “Where it runs”
- “New Space…”
- “M12 5v14M5 12h14”
