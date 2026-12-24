<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Component · ChatToolRow chat tool row (ChatToolRow)

- Source: [ChatToolRow.dc.html](../ChatToolRow.dc.html)
- Source hash: `sha256:16bf3aae660fb37d`
- Page title: Component · Chat work line
- Group: Shared components
- Preview size: 640 × 360
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `kind` | enum | group / command / file / edit / search / thinking / other | "command" |
| `status` | enum | running / done / failed / interrupted | "done" |
| `expanded` | boolean | true / false | false |
| `words` | data | — | — |
| `bare` | data | — | — |
| `textSize` | data | — | — |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| kind=command, status=done, expanded=true / false | web | partial | 0 |
| kind=command / file / edit / search / thinking / other, status=done, expanded=false | desktop | partial | 0 |
| kind=command, status=running / failed / interrupted, expanded=false | desktop | partial | 0 |
| kind=command / file / edit / search / thinking / other, status=done, expanded=true | desktop | partial | 0 |
| kind=command, status=failed, expanded=true | desktop | partial | 0 |
| kind=group, status=done / running / failed, expanded=true / false | desktop | partial | 0 |

State screenshots (run `pnpm design:render ChatToolRow` into `docs/design/export/ChatToolRow/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| kind=command, status=done, expanded=true | dark | `ChatToolRow/kind-command__status-done__expanded-true.dark.png` |
| kind=command, status=done, expanded=true | light | `ChatToolRow/kind-command__status-done__expanded-true.light.png` |
| kind=command, status=done, expanded=false | dark | `ChatToolRow/kind-command__status-done__expanded-false.dark.png` |
| kind=command, status=done, expanded=false | light | `ChatToolRow/kind-command__status-done__expanded-false.light.png` |
| kind=file, status=done, expanded=false | dark | `ChatToolRow/kind-file__status-done__expanded-false.dark.png` |
| kind=file, status=done, expanded=false | light | `ChatToolRow/kind-file__status-done__expanded-false.light.png` |
| kind=edit, status=done, expanded=false | dark | `ChatToolRow/kind-edit__status-done__expanded-false.dark.png` |
| kind=edit, status=done, expanded=false | light | `ChatToolRow/kind-edit__status-done__expanded-false.light.png` |
| kind=search, status=done, expanded=false | dark | `ChatToolRow/kind-search__status-done__expanded-false.dark.png` |
| kind=search, status=done, expanded=false | light | `ChatToolRow/kind-search__status-done__expanded-false.light.png` |
| kind=thinking, status=done, expanded=false | dark | `ChatToolRow/kind-thinking__status-done__expanded-false.dark.png` |
| kind=thinking, status=done, expanded=false | light | `ChatToolRow/kind-thinking__status-done__expanded-false.light.png` |
| kind=other, status=done, expanded=false | dark | `ChatToolRow/kind-other__status-done__expanded-false.dark.png` |
| kind=other, status=done, expanded=false | light | `ChatToolRow/kind-other__status-done__expanded-false.light.png` |
| kind=command, status=running, expanded=false | dark | `ChatToolRow/kind-command__status-running__expanded-false.dark.png` |
| kind=command, status=running, expanded=false | light | `ChatToolRow/kind-command__status-running__expanded-false.light.png` |
| kind=command, status=failed, expanded=false | dark | `ChatToolRow/kind-command__status-failed__expanded-false.dark.png` |
| kind=command, status=failed, expanded=false | light | `ChatToolRow/kind-command__status-failed__expanded-false.light.png` |
| kind=command, status=interrupted, expanded=false | dark | `ChatToolRow/kind-command__status-interrupted__expanded-false.dark.png` |
| kind=command, status=interrupted, expanded=false | light | `ChatToolRow/kind-command__status-interrupted__expanded-false.light.png` |
| kind=file, status=done, expanded=true | dark | `ChatToolRow/kind-file__status-done__expanded-true.dark.png` |
| kind=file, status=done, expanded=true | light | `ChatToolRow/kind-file__status-done__expanded-true.light.png` |
| kind=edit, status=done, expanded=true | dark | `ChatToolRow/kind-edit__status-done__expanded-true.dark.png` |
| kind=edit, status=done, expanded=true | light | `ChatToolRow/kind-edit__status-done__expanded-true.light.png` |
| kind=search, status=done, expanded=true | dark | `ChatToolRow/kind-search__status-done__expanded-true.dark.png` |
| kind=search, status=done, expanded=true | light | `ChatToolRow/kind-search__status-done__expanded-true.light.png` |
| kind=thinking, status=done, expanded=true | dark | `ChatToolRow/kind-thinking__status-done__expanded-true.dark.png` |
| kind=thinking, status=done, expanded=true | light | `ChatToolRow/kind-thinking__status-done__expanded-true.light.png` |
| kind=other, status=done, expanded=true | dark | `ChatToolRow/kind-other__status-done__expanded-true.dark.png` |
| kind=other, status=done, expanded=true | light | `ChatToolRow/kind-other__status-done__expanded-true.light.png` |
| kind=command, status=failed, expanded=true | dark | `ChatToolRow/kind-command__status-failed__expanded-true.dark.png` |
| kind=command, status=failed, expanded=true | light | `ChatToolRow/kind-command__status-failed__expanded-true.light.png` |
| kind=group, status=done, expanded=true | dark | `ChatToolRow/kind-group__status-done__expanded-true.dark.png` |
| kind=group, status=done, expanded=true | light | `ChatToolRow/kind-group__status-done__expanded-true.light.png` |
| kind=group, status=done, expanded=false | dark | `ChatToolRow/kind-group__status-done__expanded-false.dark.png` |
| kind=group, status=done, expanded=false | light | `ChatToolRow/kind-group__status-done__expanded-false.light.png` |
| kind=group, status=running, expanded=true | dark | `ChatToolRow/kind-group__status-running__expanded-true.dark.png` |
| kind=group, status=running, expanded=true | light | `ChatToolRow/kind-group__status-running__expanded-true.light.png` |
| kind=group, status=running, expanded=false | dark | `ChatToolRow/kind-group__status-running__expanded-false.dark.png` |
| kind=group, status=running, expanded=false | light | `ChatToolRow/kind-group__status-running__expanded-false.light.png` |
| kind=group, status=failed, expanded=true | dark | `ChatToolRow/kind-group__status-failed__expanded-true.dark.png` |
| kind=group, status=failed, expanded=true | light | `ChatToolRow/kind-group__status-failed__expanded-true.light.png` |
| kind=group, status=failed, expanded=false | dark | `ChatToolRow/kind-group__status-failed__expanded-false.dark.png` |
| kind=group, status=failed, expanded=false | light | `ChatToolRow/kind-group__status-failed__expanded-false.light.png` |

## Shared components

Does not reference shared components.

## Token

`--danger`, `--fg`, `--fg-diff-added`, `--fg-diff-removed`, `--fg-muted`, `--fg-subtle`, `--fill-diff-added`, `--fill-diff-removed`, `--fill-faint`, `--fill-strong`, `--font-mono`, `--font-sans`, `--radius-inner`, `--radius-row`, `--surface-pane`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- button aria-label=“{{line.label}}” aria-expanded=“{{expandedAttr}}” type=“button”
  - “{{line.verb}}”
  - if `{{line.what}}` “{{line.what}}”
  - if `{{line.diff}}`
    - “+4”
    - “−2”
  - if `{{line.after}}` “{{line.after}}”
  - if `{{line.running}}` “⠹”
  - svg
- if `{{calls}}`
  - div role=“group” aria-label=“{{line.label}}”
    - each `{{calls}}` as `c`
      - button aria-expanded=“false” type=“button”
        - “{{c.verb}}”
        - “{{c.what}}”
        - if `{{c.after}}` “{{c.after}}”
        - if `{{c.running}}` “⠹”
- if `{{thought}}`
  - each `{{thought}}` as `t`
    - p “{{t}}”
- if `{{body}}`
  - div role=“region” aria-label=“{{body.label}}”
    - each `{{body.lines}}` as `l`
      - if `{{l.no}}` “{{l.no}}”
      - if `{{body.signs}}` “{{l.mark}}”
      - each `{{l.segs}}` as `g` “{{g.t}}”
  - “{{body.foot}}”
  - if `{{body.more}}`
    - button type=“button” “{{body.more}}”

## Copy

### Template

- “+4”
- “−2”
- “⠹”

### Script (default data and state-switched copy)

- “, running”
- “· stopped”
- “Read 2 files, edited 2 files. Now running”
- “pnpm check”
- “Read 2 files, edited 2 files, ran 1 command”
- “Running”
- “Ran”
- “Read”
- “File not found”
- “Reading”
- “Editing”
- “Edited”
- “Not changed”
- “Searching for”
- “Searched for”
- ““closeTab””
- “· 4 places in 2 files”
- “Thinking”
- “Thought for 12s”
- “Opening”
- “Opened”
- “No reply”
- “Output”
- “Show all 64 lines”
- “› splits left with ⌘D”
- “› opens the closed tab again with ⇧⌘T”
- “› lists every shortcut once”
- “Tests 3 failed \| 409 passed (412)”
- “Nothing printed yet”
- “Show all 412 lines”
- “lint 0 problems”
- “types 0 errors”
- “boundaries 0 violations”
- “Test files 96 passed (96)”
- “Tests 412 passed (412)”
- “Part of the file”
- “Lines 12 to 17 of 212”
- “Open file”
- “export const”
- “keymap = {”
- “"cmd+d"”
- “"cmd+shift+d"”
- “"cmd+w"”
- “"cmd+shift+t"”
- “as const”
- “Changes”
- “Open changes”
- “export const keymap = {”
- “splitLeft: "cmd+shift+left",”
- “splitLeft: "cmd+d",”
- “splitDown: "cmd+shift+d",”
- “reopenTab: "cmd+z",”
- “closeTab: "cmd+w",”
- “// Undo belongs to the text field”
- “reopenTab: "cmd+shift+t",”
- “Places found”
- “: "cmd+w",”
- “label(”
- “): "Close tab",”
- “item(keymap.”
- “, actions.close),”
- “enabled(”
- “, tabs.length > 1),”
- “What it found”
- “Open page”
- “Undo and redo keep ⌘Z and ⇧⌘Z in every app. Do not use them for anything else.”
- “The app and the keymap disagree in two places. The docs describe the keymap, and people learned the shortcuts from the docs, so the app should follow.”
- “Undo must stay with the text field. That rules out ⌘Z for opening a closed tab.”
