<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# iOS · Workspace Task (IOSTaskDetail)

- Source: [IOSTaskDetail.dc.html](../IOSTaskDetail.dc.html)
- Source hash: `sha256:2f05cfe20843ad0c`
- Page title: iOS · Workspace Task
- Group: iOS
- Preview size: 390 × 844
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `state` | enum | mention / loading / sending / refused / unavailable / update | "mention" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| state=mention / loading / sending / refused / unavailable / update | ios | partial | 0 |
| state=mention / loading / sending / refused / unavailable / update | android | not-started | 0 |

State screenshots (run `pnpm design:render IOSTaskDetail` into `docs/design/export/IOSTaskDetail/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| state=mention | dark | `IOSTaskDetail/state-mention.dark.png` |
| state=mention | light | `IOSTaskDetail/state-mention.light.png` |
| state=loading | dark | `IOSTaskDetail/state-loading.dark.png` |
| state=loading | light | `IOSTaskDetail/state-loading.light.png` |
| state=sending | dark | `IOSTaskDetail/state-sending.dark.png` |
| state=sending | light | `IOSTaskDetail/state-sending.light.png` |
| state=refused | dark | `IOSTaskDetail/state-refused.dark.png` |
| state=refused | light | `IOSTaskDetail/state-refused.light.png` |
| state=unavailable | dark | `IOSTaskDetail/state-unavailable.dark.png` |
| state=unavailable | light | `IOSTaskDetail/state-unavailable.light.png` |
| state=update | dark | `IOSTaskDetail/state-update.dark.png` |
| state=update | light | `IOSTaskDetail/state-update.light.png` |

## Shared components

Does not reference shared components.

## Token

`--accent`, `--fg`, `--fg-muted`, `--fill-strong`, `--line`, `--surface-ground`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- header
  - button aria-label=“Close”
    - svg
  - “PAY-41”
- main
  - if `{{ready}}`
    - h1 “Fix Safari pay click”
    - “In review · Iris”
    - p “As support reported it”
    - section
      - “Leen”
      - “The button works again in Safari 17.”
  - section
    - “Mei”
    - “@Leen can you check this in Safari 17.2?”
  - if `{{sending}}`
    - section
      - “Leen”
      - “Sending”
      - “It works there too.”
  - if `{{loading}}`
    - p “Loading Task...”
  - if `{{update}}`
    - p “Update Sigo to open this Task”
    - button “Update Sigo”
  - if `{{unavailable}}`
    - p “Could not open this Task. Check your connection and try again.”
    - button “Try again”
- if `{{ready}}`
  - footer
    - “{{draft}}”
    - button “Reply”
    - if `{{refused}}` “Could not send. Check your connection and try again.”

## Copy

### Template

- “Close”
- “PAY-41”
- “Fix Safari pay click”
- “In review · Iris”
- “As support reported it”
- “Leen”
- “The button works again in Safari 17.”
- “Mei”
- “@Leen can you check this in Safari 17.2?”
- “Sending”
- “It works there too.”
- “Loading Task...”
- “Update Sigo to open this Task”
- “Update Sigo”
- “Could not open this Task. Check your connection and try again.”
- “Try again”
- “Reply”
- “Could not send. Check your connection and try again.”

### Script (default data and state-switched copy)

- “It works there too.”
- “Leave a reply...”
