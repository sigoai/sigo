<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · All panes of a Space (DeskPaneOverview)

- Source: [DeskPaneOverview.dc.html](../DeskPaneOverview.dc.html)
- Source hash: `sha256:55141991f98bcd65`
- Page title: Desktop · All panes of a Space
- Group: Desktop / Web
- Preview size: 1440 × 900
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `view` | enum | few / many / search / nothing / loading / offline / narrow / pointer | "many" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| view=few / many / search / nothing / loading / offline / narrow / pointer | desktop | partial | 0 |

State screenshots (run `pnpm design:render DeskPaneOverview` into `docs/design/export/DeskPaneOverview/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| view=few | dark | `DeskPaneOverview/view-few.dark.png` |
| view=few | light | `DeskPaneOverview/view-few.light.png` |
| view=many | dark | `DeskPaneOverview/view-many.dark.png` |
| view=many | light | `DeskPaneOverview/view-many.light.png` |
| view=search | dark | `DeskPaneOverview/view-search.dark.png` |
| view=search | light | `DeskPaneOverview/view-search.light.png` |
| view=nothing | dark | `DeskPaneOverview/view-nothing.dark.png` |
| view=nothing | light | `DeskPaneOverview/view-nothing.light.png` |
| view=loading | dark | `DeskPaneOverview/view-loading.dark.png` |
| view=loading | light | `DeskPaneOverview/view-loading.light.png` |
| view=offline | dark | `DeskPaneOverview/view-offline.dark.png` |
| view=offline | light | `DeskPaneOverview/view-offline.light.png` |
| view=narrow | dark | `DeskPaneOverview/view-narrow.dark.png` |
| view=narrow | light | `DeskPaneOverview/view-narrow.light.png` |
| view=pointer | dark | `DeskPaneOverview/view-pointer.dark.png` |
| view=pointer | light | `DeskPaneOverview/view-pointer.light.png` |

## Shared components

- **DeskShell** (theme={{theme}}, tabs={{tabs}}, width={{width}})
- **MarkIcon** (theme={{theme}}, platform=desk, who={{p.who}}, size=16)
- **StateMark** (theme={{theme}}, state={{p.state}})

## Token

`--elevation-composer`, `--fg`, `--fg-muted`, `--fg-subtle`, `--fill-regular`, `--fill-scrim`, `--fill-strong`, `--font-mono`, `--font-sans`, `--line-focus`, `--radius-capsule`, `--radius-card`, `--radius-inner`, `--radius-row`, `--surface-float`, `--surface-ground`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- component **DeskShell**
- section role=“dialog” aria-label=“All panes in sigo” aria-modal=“true”
  - button aria-label=“Close” type=“button”
    - “esc”
    - svg
  - svg
  - input role=“combobox” aria-label=“Search panes in sigo” aria-expanded=“true” type=“text” placeholder=“Search panes in sigo”
  - “{{count}}”
  - if `{{keys}}` “/”
  - div role=“listbox” aria-label=“Panes”
    - each `{{groups}}` as `g`
      - div role=“group” aria-label=“{{g.label}}”
        - each `{{g.panes}}` as `p`
          - button role=“option” aria-selected=“{{p.selected}}” type=“button”
            - if `{{p.file}}`
              - svg
            - if `{{p.program}}`
              - component **MarkIcon**
            - “{{p.pre}}”
            - “{{p.hit}}”
            - “{{p.post}}”
            - if `{{p.key}}` “{{p.key}}”
            - if `{{p.shut}}`
              - span role=“img” aria-label=“Close pane”
                - svg
            - if `{{p.meta}}`
              - if `{{p.state}}`
                - component **StateMark**
              - “{{p.metaPre}}”
              - “{{p.metaHit}}”
              - “{{p.metaPost}}”
            - “{{p.lastPre}}”
            - “{{p.lastHit}}”
            - “{{p.lastPost}}”
  - if `{{nothing}}`
    - p role=“status”
      - “No pane in sigo matches “{{query}}”.”
      - button type=“button”
        - “Search everywhere”
        - “↵”

## Copy

### Template

- “All panes in sigo”
- “Close”
- “esc”
- “Search panes in sigo”
- “/”
- “Panes”
- “Close pane”
- “No pane in sigo matches “{{query}}”.”
- “Search everywhere”
- “↵”

### Script (default data and state-switched copy)

- “SIGO-13 wrap-up”
- “Mark the Android items as unverified and move on to done?”
- “9ff0c9f7 Merge SIGO-19 mobile forms”
- “pnpm dev:web”
- “Computer slowdown check”
- “Stop the three old dev servers that use 6 GB of memory?”
- “Audit terminal shortcuts”
- “All 64 shortcuts are checked. Two of them did nothing and are fixed.”
- “Tests 128 passed (128)”
- “Write the release notes for 0.42”
- “The notes are in docs/releases/0.42.md, with the three changes people will notice first.”
- “Fix the flaky relay reconnect test”
- “The test fails when the relay closes before the first ping. Running it 200 times now.”
- “relay logs”
- “reconnect attempt=3 wait=800ms”
- “Compare the retry rules of the phone and the desktop”
- “Both wait up to 30 seconds. Only the phone starts again at once when the network is back.”
- “整理设计评审里的待办事项”
- “还剩三项没有负责人，已经列在文档最后。”
- “Move the pairing page to the new dialog”
- “Keep the old page for phones that have not updated yet?”
- “Rendered 12 image(s) (2x)”
- “Update dependencies”
- “Check what is not pushed yet”
- “Looking at the last of four worktrees.”
- “Explain the layout machine”
- “A layout is one tree for each tab. Every change is an operation with a version.”
- “sigo git:(main)”
- “Trim the desktop bundle”
- “The app is 11 MB smaller. The rest is the terminal font.”
- “built in 8.41s”
- “Go through all 64 shortcuts and tell me which ones do nothing”
- “Shorter, and start with what people will notice”
- “It fails about one time in ten on CI, find out why”
- “Do they wait the same time before they try again?”
- “把没有负责人的也列出来”
- “Update everything except React”
- “Look in every worktree, not only this one”
- “How does a split get from the desktop to the phone?”
- “What else is big in there?”
- “Needs you”
- “Working”
- “Done”
- “Idle”
- “ASDFJKLGHQWERTYUIOPZXCVBNM”
- “Tab”
- “With”
- “Offline”
- “Open now”
