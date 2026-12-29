<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Component · BotAttachments the images and files of a message (BotAttachments)

- Source: [BotAttachments.dc.html](../BotAttachments.dc.html)
- Source hash: `sha256:43aeaa9ed003ae64`
- Page title: Component · Attachments of a message
- Group: Shared components
- Preview size: 680 × 640
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `platform` | enum | desk / ios / android | "desk" |
| `state` | enum | picture / pictures / picturesTen / file / skipped / viaLark / cannotSee / onItsWay / removedByYou / removedCopyLeft / removedForRoom / notMoved / away / outside / outsideFile / attached / uploading / uploadingSent / notAdded / tooBig / tooMany / noSpace / attachedCannotSee | "picture" |
| `bare` | data | — | — |
| `computer` | data | — | — |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| platform=desk, state=picture / pictures / file / skipped / viaLark / cannotSee | desktop | partial | 0 |
| platform=desk, state=picturesTen / outside / outsideFile | desktop | partial | 0 |
| platform=desk, state=onItsWay | desktop | not-started | 0 |
| platform=desk, state=removedByYou / removedCopyLeft / removedForRoom / notMoved / away | desktop | partial | 0 |
| platform=desk, state=attached / uploading / uploadingSent / notAdded / tooBig / tooMany / noSpace / attachedCannotSee | desktop | partial | 0 |
| platform=ios, state=picture / pictures / picturesTen / file / skipped / viaLark / cannotSee / outside / outsideFile | ios | partial | 0 |
| platform=ios, state=onItsWay | ios | not-started | 0 |
| platform=ios, state=attached / uploading / uploadingSent / notAdded / tooBig / tooMany / noSpace / attachedCannotSee | ios | partial | 0 |
| platform=ios, state=removedByYou / removedCopyLeft / removedForRoom / notMoved / away | ios | partial | 0 |
| platform=android, state=picture / pictures / picturesTen / file / skipped / viaLark / cannotSee / outside / outsideFile | android | partial | 0 |
| platform=android, state=onItsWay | android | not-started | 0 |
| platform=android, state=attached / uploading / uploadingSent / notAdded / tooBig / tooMany / noSpace / attachedCannotSee | android | partial | 0 |
| platform=android, state=removedByYou / removedCopyLeft / removedForRoom / notMoved / away | android | partial | 0 |

State screenshots (run `pnpm design:render BotAttachments` into `docs/design/export/BotAttachments/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| platform=desk, state=picture | dark | `BotAttachments/platform-desk__state-picture.dark.png` |
| platform=desk, state=picture | light | `BotAttachments/platform-desk__state-picture.light.png` |
| platform=desk, state=pictures | dark | `BotAttachments/platform-desk__state-pictures.dark.png` |
| platform=desk, state=pictures | light | `BotAttachments/platform-desk__state-pictures.light.png` |
| platform=desk, state=file | dark | `BotAttachments/platform-desk__state-file.dark.png` |
| platform=desk, state=file | light | `BotAttachments/platform-desk__state-file.light.png` |
| platform=desk, state=skipped | dark | `BotAttachments/platform-desk__state-skipped.dark.png` |
| platform=desk, state=skipped | light | `BotAttachments/platform-desk__state-skipped.light.png` |
| platform=desk, state=viaLark | dark | `BotAttachments/platform-desk__state-viaLark.dark.png` |
| platform=desk, state=viaLark | light | `BotAttachments/platform-desk__state-viaLark.light.png` |
| platform=desk, state=cannotSee | dark | `BotAttachments/platform-desk__state-cannotSee.dark.png` |
| platform=desk, state=cannotSee | light | `BotAttachments/platform-desk__state-cannotSee.light.png` |
| platform=desk, state=picturesTen | dark | `BotAttachments/platform-desk__state-picturesTen.dark.png` |
| platform=desk, state=picturesTen | light | `BotAttachments/platform-desk__state-picturesTen.light.png` |
| platform=desk, state=outside | dark | `BotAttachments/platform-desk__state-outside.dark.png` |
| platform=desk, state=outside | light | `BotAttachments/platform-desk__state-outside.light.png` |
| platform=desk, state=outsideFile | dark | `BotAttachments/platform-desk__state-outsideFile.dark.png` |
| platform=desk, state=outsideFile | light | `BotAttachments/platform-desk__state-outsideFile.light.png` |
| platform=desk, state=onItsWay | dark | `BotAttachments/platform-desk__state-onItsWay.dark.png` |
| platform=desk, state=onItsWay | light | `BotAttachments/platform-desk__state-onItsWay.light.png` |
| platform=desk, state=removedByYou | dark | `BotAttachments/platform-desk__state-removedByYou.dark.png` |
| platform=desk, state=removedByYou | light | `BotAttachments/platform-desk__state-removedByYou.light.png` |
| platform=desk, state=removedCopyLeft | dark | `BotAttachments/platform-desk__state-removedCopyLeft.dark.png` |
| platform=desk, state=removedCopyLeft | light | `BotAttachments/platform-desk__state-removedCopyLeft.light.png` |
| platform=desk, state=removedForRoom | dark | `BotAttachments/platform-desk__state-removedForRoom.dark.png` |
| platform=desk, state=removedForRoom | light | `BotAttachments/platform-desk__state-removedForRoom.light.png` |
| platform=desk, state=notMoved | dark | `BotAttachments/platform-desk__state-notMoved.dark.png` |
| platform=desk, state=notMoved | light | `BotAttachments/platform-desk__state-notMoved.light.png` |
| platform=desk, state=away | dark | `BotAttachments/platform-desk__state-away.dark.png` |
| platform=desk, state=away | light | `BotAttachments/platform-desk__state-away.light.png` |
| platform=desk, state=attached | dark | `BotAttachments/platform-desk__state-attached.dark.png` |
| platform=desk, state=attached | light | `BotAttachments/platform-desk__state-attached.light.png` |
| platform=desk, state=uploading | dark | `BotAttachments/platform-desk__state-uploading.dark.png` |
| platform=desk, state=uploading | light | `BotAttachments/platform-desk__state-uploading.light.png` |
| platform=desk, state=uploadingSent | dark | `BotAttachments/platform-desk__state-uploadingSent.dark.png` |
| platform=desk, state=uploadingSent | light | `BotAttachments/platform-desk__state-uploadingSent.light.png` |
| platform=desk, state=notAdded | dark | `BotAttachments/platform-desk__state-notAdded.dark.png` |
| platform=desk, state=notAdded | light | `BotAttachments/platform-desk__state-notAdded.light.png` |
| platform=desk, state=tooBig | dark | `BotAttachments/platform-desk__state-tooBig.dark.png` |
| platform=desk, state=tooBig | light | `BotAttachments/platform-desk__state-tooBig.light.png` |
| platform=desk, state=tooMany | dark | `BotAttachments/platform-desk__state-tooMany.dark.png` |
| platform=desk, state=tooMany | light | `BotAttachments/platform-desk__state-tooMany.light.png` |
| platform=desk, state=noSpace | dark | `BotAttachments/platform-desk__state-noSpace.dark.png` |
| platform=desk, state=noSpace | light | `BotAttachments/platform-desk__state-noSpace.light.png` |
| platform=desk, state=attachedCannotSee | dark | `BotAttachments/platform-desk__state-attachedCannotSee.dark.png` |
| platform=desk, state=attachedCannotSee | light | `BotAttachments/platform-desk__state-attachedCannotSee.light.png` |
| platform=ios, state=picture | dark | `BotAttachments/platform-ios__state-picture.dark.png` |
| platform=ios, state=picture | light | `BotAttachments/platform-ios__state-picture.light.png` |
| platform=ios, state=pictures | dark | `BotAttachments/platform-ios__state-pictures.dark.png` |
| platform=ios, state=pictures | light | `BotAttachments/platform-ios__state-pictures.light.png` |
| platform=ios, state=picturesTen | dark | `BotAttachments/platform-ios__state-picturesTen.dark.png` |
| platform=ios, state=picturesTen | light | `BotAttachments/platform-ios__state-picturesTen.light.png` |
| platform=ios, state=file | dark | `BotAttachments/platform-ios__state-file.dark.png` |
| platform=ios, state=file | light | `BotAttachments/platform-ios__state-file.light.png` |
| platform=ios, state=skipped | dark | `BotAttachments/platform-ios__state-skipped.dark.png` |
| platform=ios, state=skipped | light | `BotAttachments/platform-ios__state-skipped.light.png` |
| platform=ios, state=viaLark | dark | `BotAttachments/platform-ios__state-viaLark.dark.png` |
| platform=ios, state=viaLark | light | `BotAttachments/platform-ios__state-viaLark.light.png` |
| platform=ios, state=cannotSee | dark | `BotAttachments/platform-ios__state-cannotSee.dark.png` |
| platform=ios, state=cannotSee | light | `BotAttachments/platform-ios__state-cannotSee.light.png` |
| platform=ios, state=outside | dark | `BotAttachments/platform-ios__state-outside.dark.png` |
| platform=ios, state=outside | light | `BotAttachments/platform-ios__state-outside.light.png` |
| platform=ios, state=outsideFile | dark | `BotAttachments/platform-ios__state-outsideFile.dark.png` |
| platform=ios, state=outsideFile | light | `BotAttachments/platform-ios__state-outsideFile.light.png` |
| platform=ios, state=onItsWay | dark | `BotAttachments/platform-ios__state-onItsWay.dark.png` |
| platform=ios, state=onItsWay | light | `BotAttachments/platform-ios__state-onItsWay.light.png` |
| platform=ios, state=attached | dark | `BotAttachments/platform-ios__state-attached.dark.png` |
| platform=ios, state=attached | light | `BotAttachments/platform-ios__state-attached.light.png` |
| platform=ios, state=uploading | dark | `BotAttachments/platform-ios__state-uploading.dark.png` |
| platform=ios, state=uploading | light | `BotAttachments/platform-ios__state-uploading.light.png` |
| platform=ios, state=uploadingSent | dark | `BotAttachments/platform-ios__state-uploadingSent.dark.png` |
| platform=ios, state=uploadingSent | light | `BotAttachments/platform-ios__state-uploadingSent.light.png` |
| platform=ios, state=notAdded | dark | `BotAttachments/platform-ios__state-notAdded.dark.png` |
| platform=ios, state=notAdded | light | `BotAttachments/platform-ios__state-notAdded.light.png` |
| platform=ios, state=tooBig | dark | `BotAttachments/platform-ios__state-tooBig.dark.png` |
| platform=ios, state=tooBig | light | `BotAttachments/platform-ios__state-tooBig.light.png` |
| platform=ios, state=tooMany | dark | `BotAttachments/platform-ios__state-tooMany.dark.png` |
| platform=ios, state=tooMany | light | `BotAttachments/platform-ios__state-tooMany.light.png` |
| platform=ios, state=noSpace | dark | `BotAttachments/platform-ios__state-noSpace.dark.png` |
| platform=ios, state=noSpace | light | `BotAttachments/platform-ios__state-noSpace.light.png` |
| platform=ios, state=attachedCannotSee | dark | `BotAttachments/platform-ios__state-attachedCannotSee.dark.png` |
| platform=ios, state=attachedCannotSee | light | `BotAttachments/platform-ios__state-attachedCannotSee.light.png` |
| platform=ios, state=removedByYou | dark | `BotAttachments/platform-ios__state-removedByYou.dark.png` |
| platform=ios, state=removedByYou | light | `BotAttachments/platform-ios__state-removedByYou.light.png` |
| platform=ios, state=removedCopyLeft | dark | `BotAttachments/platform-ios__state-removedCopyLeft.dark.png` |
| platform=ios, state=removedCopyLeft | light | `BotAttachments/platform-ios__state-removedCopyLeft.light.png` |
| platform=ios, state=removedForRoom | dark | `BotAttachments/platform-ios__state-removedForRoom.dark.png` |
| platform=ios, state=removedForRoom | light | `BotAttachments/platform-ios__state-removedForRoom.light.png` |
| platform=ios, state=notMoved | dark | `BotAttachments/platform-ios__state-notMoved.dark.png` |
| platform=ios, state=notMoved | light | `BotAttachments/platform-ios__state-notMoved.light.png` |
| platform=ios, state=away | dark | `BotAttachments/platform-ios__state-away.dark.png` |
| platform=ios, state=away | light | `BotAttachments/platform-ios__state-away.light.png` |
| platform=android, state=picture | dark | `BotAttachments/platform-android__state-picture.dark.png` |
| platform=android, state=picture | light | `BotAttachments/platform-android__state-picture.light.png` |
| platform=android, state=pictures | dark | `BotAttachments/platform-android__state-pictures.dark.png` |
| platform=android, state=pictures | light | `BotAttachments/platform-android__state-pictures.light.png` |
| platform=android, state=picturesTen | dark | `BotAttachments/platform-android__state-picturesTen.dark.png` |
| platform=android, state=picturesTen | light | `BotAttachments/platform-android__state-picturesTen.light.png` |
| platform=android, state=file | dark | `BotAttachments/platform-android__state-file.dark.png` |
| platform=android, state=file | light | `BotAttachments/platform-android__state-file.light.png` |
| platform=android, state=skipped | dark | `BotAttachments/platform-android__state-skipped.dark.png` |
| platform=android, state=skipped | light | `BotAttachments/platform-android__state-skipped.light.png` |
| platform=android, state=viaLark | dark | `BotAttachments/platform-android__state-viaLark.dark.png` |
| platform=android, state=viaLark | light | `BotAttachments/platform-android__state-viaLark.light.png` |
| platform=android, state=cannotSee | dark | `BotAttachments/platform-android__state-cannotSee.dark.png` |
| platform=android, state=cannotSee | light | `BotAttachments/platform-android__state-cannotSee.light.png` |
| platform=android, state=outside | dark | `BotAttachments/platform-android__state-outside.dark.png` |
| platform=android, state=outside | light | `BotAttachments/platform-android__state-outside.light.png` |
| platform=android, state=outsideFile | dark | `BotAttachments/platform-android__state-outsideFile.dark.png` |
| platform=android, state=outsideFile | light | `BotAttachments/platform-android__state-outsideFile.light.png` |
| platform=android, state=onItsWay | dark | `BotAttachments/platform-android__state-onItsWay.dark.png` |
| platform=android, state=onItsWay | light | `BotAttachments/platform-android__state-onItsWay.light.png` |
| platform=android, state=attached | dark | `BotAttachments/platform-android__state-attached.dark.png` |
| platform=android, state=attached | light | `BotAttachments/platform-android__state-attached.light.png` |
| platform=android, state=uploading | dark | `BotAttachments/platform-android__state-uploading.dark.png` |
| platform=android, state=uploading | light | `BotAttachments/platform-android__state-uploading.light.png` |
| platform=android, state=uploadingSent | dark | `BotAttachments/platform-android__state-uploadingSent.dark.png` |
| platform=android, state=uploadingSent | light | `BotAttachments/platform-android__state-uploadingSent.light.png` |
| platform=android, state=notAdded | dark | `BotAttachments/platform-android__state-notAdded.dark.png` |
| platform=android, state=notAdded | light | `BotAttachments/platform-android__state-notAdded.light.png` |
| platform=android, state=tooBig | dark | `BotAttachments/platform-android__state-tooBig.dark.png` |
| platform=android, state=tooBig | light | `BotAttachments/platform-android__state-tooBig.light.png` |
| platform=android, state=tooMany | dark | `BotAttachments/platform-android__state-tooMany.dark.png` |
| platform=android, state=tooMany | light | `BotAttachments/platform-android__state-tooMany.light.png` |
| platform=android, state=noSpace | dark | `BotAttachments/platform-android__state-noSpace.dark.png` |
| platform=android, state=noSpace | light | `BotAttachments/platform-android__state-noSpace.light.png` |
| platform=android, state=attachedCannotSee | dark | `BotAttachments/platform-android__state-attachedCannotSee.dark.png` |
| platform=android, state=attachedCannotSee | light | `BotAttachments/platform-android__state-attachedCannotSee.light.png` |
| platform=android, state=removedByYou | dark | `BotAttachments/platform-android__state-removedByYou.dark.png` |
| platform=android, state=removedByYou | light | `BotAttachments/platform-android__state-removedByYou.light.png` |
| platform=android, state=removedCopyLeft | dark | `BotAttachments/platform-android__state-removedCopyLeft.dark.png` |
| platform=android, state=removedCopyLeft | light | `BotAttachments/platform-android__state-removedCopyLeft.light.png` |
| platform=android, state=removedForRoom | dark | `BotAttachments/platform-android__state-removedForRoom.dark.png` |
| platform=android, state=removedForRoom | light | `BotAttachments/platform-android__state-removedForRoom.light.png` |
| platform=android, state=notMoved | dark | `BotAttachments/platform-android__state-notMoved.dark.png` |
| platform=android, state=notMoved | light | `BotAttachments/platform-android__state-notMoved.light.png` |
| platform=android, state=away | dark | `BotAttachments/platform-android__state-away.dark.png` |
| platform=android, state=away | light | `BotAttachments/platform-android__state-away.light.png` |

## Shared components

Does not reference shared components.

## Token

`--elevation-overlay`, `--elevation-rest`, `--fg`, `--fg-muted`, `--fg-subtle`, `--fill-hover`, `--fill-regular`, `--fill-strong`, `--font-sans`, `--line`, `--radius-bubble`, `--radius-capsule`, `--radius-card`, `--radius-row`, `--surface-ground`, `--surface-modal`, `--surface-popover`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- if `{{sent}}`
  - if `{{pictures}}`
    - div role=“group” aria-label=“{{picturesLabel}}”
      - each `{{pictures}}` as `p`
        - if `{{p.shown}}`
          - button aria-label=“Open {{p.name}}” type=“button”
            - svg
        - if `{{p.why}}`
          - div role=“img” aria-label=“{{p.name}}. {{p.why}}”
            - “{{p.name}}”
            - “{{p.why}}”
  - each `{{files}}` as `f`
    - button aria-label=“{{f.label}}” type=“button”
      - svg
      - “{{f.name}}”
      - “{{f.fact}}”
      - if `{{f.saves}}`
        - svg
    - if `{{f.removes}}`
      - button aria-label=“Remove {{f.full}}” type=“button”
        - svg
  - if `{{copy}}`
    - p role=“status” “{{copy}}”
  - if `{{words}}`
    - p “{{words}}”
  - if `{{via}}`
    - p “{{via}}”
  - each `{{skipped}}` as `k`
    - p “{{k}}”
  - if `{{cannotSee}}`
    - p
      - “{{bot}}’s model cannot see images.”
      - button type=“button” “Change model”
- if `{{tray}}`
  - div role=“group” aria-label=“{{trayLabel}}”
    - each `{{tray}}` as `t`
      - if `{{t.art}}`
        - span role=“img” aria-label=“{{t.name}}”
          - svg
      - if `{{t.file}}`
        - svg
      - if `{{t.busy}}`
        - span role=“status” aria-label=“Uploading {{t.name}}”
          - svg
      - if `{{t.text}}`
        - if `{{t.title}}` “{{t.title}}”
        - “{{t.text}}”
        - if `{{t.again}}`
          - button aria-label=“Try again with {{t.name}}” type=“button” “Try again”
      - button aria-label=“Remove {{t.name}}” type=“button”
        - svg
  - if `{{note}}`
    - p role=“status” “{{note}}”
  - if `{{trayBlind}}`
    - p role=“status”
      - “{{bot}}’s model cannot see images.”
      - button type=“button” “Change model”

## Copy

### Template

- “Open {{p.name}}”
- “{{p.name}}. {{p.why}}”
- “Remove {{f.full}}”
- “{{bot}}’s model cannot see images.”
- “Change model”
- “Uploading {{t.name}}”
- “Try again with {{t.name}}”
- “Try again”
- “Remove {{t.name}}”

### Script (default data and state-switched copy)

- “MacBook Pro”
- “Iris”
- “Save”
- “On its way from”
- “Shows when”
- “is online”
- “People can’t pay in Safari. Can you look?”
- “Nothing happens in Safari. In Chrome it works.”
- “Every step from the cart to the receipt.”
- “Which of these arrived twice?”
- “via Lark”
- “pay-click.mov was not added. Iris does not take videos.”
- “safari-trace.zip was not added. It is over 20 MB.”
- “Removed by you”
- “Claude Code may keep a copy in its history.”
- “Removed to make room”
- “Not moved”
- “Not added.”
- “This is over 20 MB. Choose a smaller one.”
- “is out of space.”
- “A message takes up to 10 attachments.”
- “Uploading 1 image”
- “Uploading 1 image. It is sent when that is done.”
- “px 0”
