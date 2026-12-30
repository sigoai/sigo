<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# iOS · Workspace Task (IOSTaskDetail)

- Source: [IOSTaskDetail.dc.html](../IOSTaskDetail.dc.html)
- Source hash: `sha256:10c1fab21dd8f6c8`
- Page title: iOS · Workspace Task
- Group: iOS
- Preview size: 390 × 844
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `platform` | enum | ios / android | "ios" |
| `state` | enum | mention / assignment / loading / sending / offline / refused / unavailable / commentDeleted / taskDeleted / memberRemoved / update / document / textRemoved / detached / documentOffline / documentDeleted / documentForbidden | "mention" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| platform=ios, state=mention / assignment / loading / sending / offline / refused / unavailable / commentDeleted / taskDeleted / memberRemoved / update / document / textRemoved / detached / documentOffline / documentDeleted / documentForbidden | ios | partial | 0 |
| platform=android, state=mention / assignment / loading / sending / offline / refused / unavailable / commentDeleted / taskDeleted / memberRemoved / update / document / textRemoved / detached / documentOffline / documentDeleted / documentForbidden | android | partial | 0 |

State screenshots (run `pnpm design:render IOSTaskDetail` into `docs/design/export/IOSTaskDetail/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| platform=ios, state=mention | dark | `IOSTaskDetail/platform-ios__state-mention.dark.png` |
| platform=ios, state=mention | light | `IOSTaskDetail/platform-ios__state-mention.light.png` |
| platform=ios, state=assignment | dark | `IOSTaskDetail/platform-ios__state-assignment.dark.png` |
| platform=ios, state=assignment | light | `IOSTaskDetail/platform-ios__state-assignment.light.png` |
| platform=ios, state=loading | dark | `IOSTaskDetail/platform-ios__state-loading.dark.png` |
| platform=ios, state=loading | light | `IOSTaskDetail/platform-ios__state-loading.light.png` |
| platform=ios, state=sending | dark | `IOSTaskDetail/platform-ios__state-sending.dark.png` |
| platform=ios, state=sending | light | `IOSTaskDetail/platform-ios__state-sending.light.png` |
| platform=ios, state=offline | dark | `IOSTaskDetail/platform-ios__state-offline.dark.png` |
| platform=ios, state=offline | light | `IOSTaskDetail/platform-ios__state-offline.light.png` |
| platform=ios, state=refused | dark | `IOSTaskDetail/platform-ios__state-refused.dark.png` |
| platform=ios, state=refused | light | `IOSTaskDetail/platform-ios__state-refused.light.png` |
| platform=ios, state=unavailable | dark | `IOSTaskDetail/platform-ios__state-unavailable.dark.png` |
| platform=ios, state=unavailable | light | `IOSTaskDetail/platform-ios__state-unavailable.light.png` |
| platform=ios, state=commentDeleted | dark | `IOSTaskDetail/platform-ios__state-commentDeleted.dark.png` |
| platform=ios, state=commentDeleted | light | `IOSTaskDetail/platform-ios__state-commentDeleted.light.png` |
| platform=ios, state=taskDeleted | dark | `IOSTaskDetail/platform-ios__state-taskDeleted.dark.png` |
| platform=ios, state=taskDeleted | light | `IOSTaskDetail/platform-ios__state-taskDeleted.light.png` |
| platform=ios, state=memberRemoved | dark | `IOSTaskDetail/platform-ios__state-memberRemoved.dark.png` |
| platform=ios, state=memberRemoved | light | `IOSTaskDetail/platform-ios__state-memberRemoved.light.png` |
| platform=ios, state=update | dark | `IOSTaskDetail/platform-ios__state-update.dark.png` |
| platform=ios, state=update | light | `IOSTaskDetail/platform-ios__state-update.light.png` |
| platform=ios, state=document | dark | `IOSTaskDetail/platform-ios__state-document.dark.png` |
| platform=ios, state=document | light | `IOSTaskDetail/platform-ios__state-document.light.png` |
| platform=ios, state=textRemoved | dark | `IOSTaskDetail/platform-ios__state-textRemoved.dark.png` |
| platform=ios, state=textRemoved | light | `IOSTaskDetail/platform-ios__state-textRemoved.light.png` |
| platform=ios, state=detached | dark | `IOSTaskDetail/platform-ios__state-detached.dark.png` |
| platform=ios, state=detached | light | `IOSTaskDetail/platform-ios__state-detached.light.png` |
| platform=ios, state=documentOffline | dark | `IOSTaskDetail/platform-ios__state-documentOffline.dark.png` |
| platform=ios, state=documentOffline | light | `IOSTaskDetail/platform-ios__state-documentOffline.light.png` |
| platform=ios, state=documentDeleted | dark | `IOSTaskDetail/platform-ios__state-documentDeleted.dark.png` |
| platform=ios, state=documentDeleted | light | `IOSTaskDetail/platform-ios__state-documentDeleted.light.png` |
| platform=ios, state=documentForbidden | dark | `IOSTaskDetail/platform-ios__state-documentForbidden.dark.png` |
| platform=ios, state=documentForbidden | light | `IOSTaskDetail/platform-ios__state-documentForbidden.light.png` |
| platform=android, state=mention | dark | `IOSTaskDetail/platform-android__state-mention.dark.png` |
| platform=android, state=mention | light | `IOSTaskDetail/platform-android__state-mention.light.png` |
| platform=android, state=assignment | dark | `IOSTaskDetail/platform-android__state-assignment.dark.png` |
| platform=android, state=assignment | light | `IOSTaskDetail/platform-android__state-assignment.light.png` |
| platform=android, state=loading | dark | `IOSTaskDetail/platform-android__state-loading.dark.png` |
| platform=android, state=loading | light | `IOSTaskDetail/platform-android__state-loading.light.png` |
| platform=android, state=sending | dark | `IOSTaskDetail/platform-android__state-sending.dark.png` |
| platform=android, state=sending | light | `IOSTaskDetail/platform-android__state-sending.light.png` |
| platform=android, state=offline | dark | `IOSTaskDetail/platform-android__state-offline.dark.png` |
| platform=android, state=offline | light | `IOSTaskDetail/platform-android__state-offline.light.png` |
| platform=android, state=refused | dark | `IOSTaskDetail/platform-android__state-refused.dark.png` |
| platform=android, state=refused | light | `IOSTaskDetail/platform-android__state-refused.light.png` |
| platform=android, state=unavailable | dark | `IOSTaskDetail/platform-android__state-unavailable.dark.png` |
| platform=android, state=unavailable | light | `IOSTaskDetail/platform-android__state-unavailable.light.png` |
| platform=android, state=commentDeleted | dark | `IOSTaskDetail/platform-android__state-commentDeleted.dark.png` |
| platform=android, state=commentDeleted | light | `IOSTaskDetail/platform-android__state-commentDeleted.light.png` |
| platform=android, state=taskDeleted | dark | `IOSTaskDetail/platform-android__state-taskDeleted.dark.png` |
| platform=android, state=taskDeleted | light | `IOSTaskDetail/platform-android__state-taskDeleted.light.png` |
| platform=android, state=memberRemoved | dark | `IOSTaskDetail/platform-android__state-memberRemoved.dark.png` |
| platform=android, state=memberRemoved | light | `IOSTaskDetail/platform-android__state-memberRemoved.light.png` |
| platform=android, state=update | dark | `IOSTaskDetail/platform-android__state-update.dark.png` |
| platform=android, state=update | light | `IOSTaskDetail/platform-android__state-update.light.png` |
| platform=android, state=document | dark | `IOSTaskDetail/platform-android__state-document.dark.png` |
| platform=android, state=document | light | `IOSTaskDetail/platform-android__state-document.light.png` |
| platform=android, state=textRemoved | dark | `IOSTaskDetail/platform-android__state-textRemoved.dark.png` |
| platform=android, state=textRemoved | light | `IOSTaskDetail/platform-android__state-textRemoved.light.png` |
| platform=android, state=detached | dark | `IOSTaskDetail/platform-android__state-detached.dark.png` |
| platform=android, state=detached | light | `IOSTaskDetail/platform-android__state-detached.light.png` |
| platform=android, state=documentOffline | dark | `IOSTaskDetail/platform-android__state-documentOffline.dark.png` |
| platform=android, state=documentOffline | light | `IOSTaskDetail/platform-android__state-documentOffline.light.png` |
| platform=android, state=documentDeleted | dark | `IOSTaskDetail/platform-android__state-documentDeleted.dark.png` |
| platform=android, state=documentDeleted | light | `IOSTaskDetail/platform-android__state-documentDeleted.light.png` |
| platform=android, state=documentForbidden | dark | `IOSTaskDetail/platform-android__state-documentForbidden.dark.png` |
| platform=android, state=documentForbidden | light | `IOSTaskDetail/platform-android__state-documentForbidden.light.png` |

## Shared components

Does not reference shared components.

## Token

`--accent`, `--fg`, `--fg-muted`, `--fill-regular`, `--fill-strong`, `--line`, `--surface-ground`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- header
  - if `{{ios}}`
    - button aria-label=“Close”
      - svg
  - if `{{android}}`
    - button aria-label=“Back”
      - svg
  - “{{key}}”
- main
  - if `{{offline}}` “Offline · Last read Dec 30, 10:42”
  - if `{{ready}}`
    - h1 “{{title}}”
    - if `{{document}}`
      - “Open the full Document on your computer.”
      - if `{{anchorNotice}}` “{{anchorNotice}}”
      - “Payment is due within 30 days.”
    - if `{{task}}`
      - “{{status}}”
      - p “{{description}}”
    - section
      - “Leen”
      - “{{first}}”
  - if `{{hasMention}}`
    - section
      - “Mei”
      - “{{sentence}}”
  - if `{{sending}}`
    - section
      - “Leen”
      - “{{delivery}}”
      - “It works there too.”
  - if `{{removed}}`
    - if `{{notice}}`
      - p “{{notice}}”
    - p “It works there too.”
    - button “Copy text”
  - if `{{loading}}`
    - div role=“status” aria-label=“Loading Task”
      - each `{{bones}}` as `b`
  - if `{{update}}`
    - p “Update Sigo to open this Task”
    - button “Update Sigo”
  - if `{{unavailable}}`
    - p “Could not open this Task. Check your connection and try again.”
    - button “Try again”
- if `{{ready}}`
  - footer
    - “{{draft}}”
    - button “{{action}}”
    - if `{{refused}}` “This reply is too long.”

## Copy

### Template

- “Close”
- “Back”
- “Offline · Last read Dec 30, 10:42”
- “Open the full Document on your computer.”
- “Payment is due within 30 days.”
- “Leen”
- “Mei”
- “It works there too.”
- “Copy text”
- “Loading Task”
- “Update Sigo to open this Task”
- “Update Sigo”
- “Could not open this Task. Check your connection and try again.”
- “Try again”
- “This reply is too long.”

### Script (default data and state-switched copy)

- “This Document was deleted.”
- “You no longer have access to this Document.”
- “This Task was deleted.”
- “You are no longer a member of this Workspace.”
- “Original location unavailable”
- “Document”
- “PAY-46”
- “PAY-41”
- “Payment terms”
- “Apple Pay on web checkout”
- “Fix Safari pay click”
- “Next up · zio-314”
- “In review · Iris”
- “Add Apple Pay to the web checkout.”
- “As support reported it”
- “We agreed on 14 days.”
- “Does this cover Safari too?”
- “The button works again in Safari 17.”
- “Send”
- “Reply”
- “Sends when you are online”
- “Sending”
- “@Leen can you confirm the due date?”
- “This comment was deleted.”
- “@Leen can you check this in Safari 17.2?”
- “Start a discussion...”
- “It works there too.”
- “Leave a reply...”
