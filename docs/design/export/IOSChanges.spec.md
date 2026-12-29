<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# iOS · Changes view (IOSChanges)

- Source: [IOSChanges.dc.html](../IOSChanges.dc.html)
- Source hash: `sha256:7141d2cf5c218bee`
- Page title: Sigo iOS changes view
- Group: iOS
- Preview size: 390 × 844
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `platform` | enum | ios / android | "ios" |
| `state` | enum | ready / many / loading / empty / noHistory / failed | "ready" |
| `w` | data | — | — |
| `h` | data | — | — |
| `top` | data | — | — |
| `pane` | data | — | — |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| platform=ios, state=ready / many | ios | partial | 0 |
| platform=ios, state=empty / noHistory / failed | ios | partial | 0 |
| platform=ios, state=loading | ios | not-started | 0 |
| platform=android, state=ready | android | not-started | 0 |
| platform=android, state=many / empty / noHistory / failed | android | not-started | 0 |
| platform=android, state=loading | android | not-started | 0 |

State screenshots (run `pnpm design:render IOSChanges` into `docs/design/export/IOSChanges/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| platform=ios, state=ready | dark | `IOSChanges/platform-ios__state-ready.dark.png` |
| platform=ios, state=ready | light | `IOSChanges/platform-ios__state-ready.light.png` |
| platform=ios, state=many | dark | `IOSChanges/platform-ios__state-many.dark.png` |
| platform=ios, state=many | light | `IOSChanges/platform-ios__state-many.light.png` |
| platform=ios, state=empty | dark | `IOSChanges/platform-ios__state-empty.dark.png` |
| platform=ios, state=empty | light | `IOSChanges/platform-ios__state-empty.light.png` |
| platform=ios, state=noHistory | dark | `IOSChanges/platform-ios__state-noHistory.dark.png` |
| platform=ios, state=noHistory | light | `IOSChanges/platform-ios__state-noHistory.light.png` |
| platform=ios, state=failed | dark | `IOSChanges/platform-ios__state-failed.dark.png` |
| platform=ios, state=failed | light | `IOSChanges/platform-ios__state-failed.light.png` |
| platform=ios, state=loading | dark | `IOSChanges/platform-ios__state-loading.dark.png` |
| platform=ios, state=loading | light | `IOSChanges/platform-ios__state-loading.light.png` |
| platform=android, state=ready | dark | `IOSChanges/platform-android__state-ready.dark.png` |
| platform=android, state=ready | light | `IOSChanges/platform-android__state-ready.light.png` |
| platform=android, state=many | dark | `IOSChanges/platform-android__state-many.dark.png` |
| platform=android, state=many | light | `IOSChanges/platform-android__state-many.light.png` |
| platform=android, state=empty | dark | `IOSChanges/platform-android__state-empty.dark.png` |
| platform=android, state=empty | light | `IOSChanges/platform-android__state-empty.light.png` |
| platform=android, state=noHistory | dark | `IOSChanges/platform-android__state-noHistory.dark.png` |
| platform=android, state=noHistory | light | `IOSChanges/platform-android__state-noHistory.light.png` |
| platform=android, state=failed | dark | `IOSChanges/platform-android__state-failed.dark.png` |
| platform=android, state=failed | light | `IOSChanges/platform-android__state-failed.light.png` |
| platform=android, state=loading | dark | `IOSChanges/platform-android__state-loading.dark.png` |
| platform=android, state=loading | light | `IOSChanges/platform-android__state-loading.light.png` |

## Shared components

- **MarkIcon** (theme={{theme}}, platform={{platform}}, who={{who}}, size=24)

## Token

`--elevation-overlay`, `--fg`, `--fg-diff-added`, `--fg-diff-removed`, `--fg-muted`, `--fg-on-primary`, `--fg-subtle`, `--fill-diff-added`, `--fill-diff-removed`, `--fill-primary`, `--fill-regular`, `--fill-strong`, `--status-attention`, `--surface-card`, `--surface-grouped`, `--surface-modal`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- header aria-label=“Navigation bar”
  - if `{{back}}`
    - a aria-label=“Back to the chat” → IOSChat
      - if `{{ios}}`
        - svg
      - if `{{android}}`
        - svg
  - if `{{listButton}}`
    - button aria-label=“{{listButton}}” type=“button”
      - svg
      - if `{{listWaits}}`
  - component **MarkIcon**
  - “{{name}}”
  - “{{place}}”
- if `{{files}}`
  - main aria-label=“Changed files”
    - h1 “{{title}}”
    - “+{{added}}”
    - “−{{removed}}”
    - each `{{files}}` as `f`
      - section aria-label=“{{f.name}}”
        - button aria-expanded=“{{f.expanded}}” type=“button”
          - “{{f.name}}”
          - “{{f.folder}}”
          - if `{{f.kind}}` “{{f.kind}}”
          - if `{{f.counted}}`
            - “+{{f.add}}”
            - “−{{f.del}}”
          - svg
        - if `{{f.lines}}`
          - div role=“table” aria-label=“Changed lines”
            - each `{{f.lines}}` as `l`
              - div role=“row”
                - “{{l.no}}”
                - “{{l.sign}}”
                - “{{l.text}}”
        - if `{{f.note}}`
          - p “{{f.note}}”
- if `{{skeleton}}`
  - div role=“status” aria-label=“Loading the changes”
    - each `{{skeleton}}` as `b`
- if `{{page}}`
  - main
    - h1 “{{page.title}}”
    - p role=“status” “{{page.text}}”
- if `{{buttons}}`
  - div role=“group” aria-label=“Next step”
    - each `{{buttons}}` as `b`
      - button type=“button” “{{b.text}}”

## Copy

### Template

- “Navigation bar”
- “Back to the chat”
- “Changed files”
- “+{{added}}”
- “−{{removed}}”
- “+{{f.add}}”
- “−{{f.del}}”
- “Changed lines”
- “Loading the changes”
- “Next step”

### Script (default data and state-switched copy)

- “Audit terminal shortcuts”
- “Iris”
- “Cloud computer”
- “Computer slowdown check”
- “SIGO-13 wrap-up”
- “export const keymap = {”
- “splitLeft: "Cmd+Shift+D",”
- “splitLeft: "Cmd+D",”
- “splitDown: "Cmd+Shift+D",”
- “reopenTab: "Cmd+Shift+R",”
- “// The browser reloads with R,”
- “// so this one is T”
- “reopenTab: "Cmd+Shift+T",”
- “closeTab: "Cmd+W",”
- “test("has 44 shortcuts", () => {”
- “test("has 46 shortcuts", () => {”
- “test("split left", () => {”
- “test("reopen closed tab", () => {”
- “Picture”
- “Pictures are not shown here. Open this one on a computer.”
- “CHANGELOG.md”
- “Nothing has changed”
- “What the agent changes in sigo shows up here.”
- “No changes to compare”
- “This terminal is in Downloads, which is not a Git repository.”
- “The changes did not load”
- “MacBook Pro took too long to read them. The files are not affected.”
- “Looks good”
- “Change something…”
- “Accept”
- “Request changes…”
- “Try again”
- “Hide the list”
- “Show the list, 2 more need you”
- “files changed”
