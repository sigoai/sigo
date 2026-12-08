<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# iOS · Long-text editor (IOSCompose)

- Source: [IOSCompose.dc.html](../IOSCompose.dc.html)
- Source hash: `sha256:8538aa6679161582`
- Page title: Sigo iOS long-text editor
- Group: iOS
- Preview size: 390 × 844
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Deviations |
| --- | --- | --- | --- |
| — | ios | not-started | 0 |

State screenshots (run `pnpm design:render IOSCompose` into `docs/design/export/IOSCompose/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| default | dark | `IOSCompose/default.dark.png` |
| default | light | `IOSCompose/default.light.png` |

## Shared components

Does not reference shared components.

## Token

`--accent`, `--fg`, `--fg-muted`, `--fg-on-accent`, `--fg-subtle`, `--fill-grabber`, `--fill-key`, `--fill-scrim`, `--line-hair`, `--status-done`, `--surface-card`, `--surface-modal`, `--surface-terminal`

Variables defined in the board itself (should move into design-tokens): `--accent`, `--fg`, `--fg-muted`, `--fg-on-accent`, `--fg-subtle`, `--fill-grabber`, `--fill-key`, `--fill-scrim`, `--fill-switch-off`, `--line-hair`, `--status-done`, `--surface-card`, `--surface-modal`, `--surface-terminal`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- section aria-label=“Write to SIGO-13 wrap-up”
  - button aria-label=“Collapse, keep draft” type=“button”
    - svg
  - “Write to SIGO-13 wrap-up”
  - “Draft saved; not lost if disconnected”
  - button aria-label=“Send” type=“button”
    - svg
  - label “Reply content”
  - textarea “Don't move to done yet. I'll re-test these three tonight on Pixel: 1. PTY size stays the same in observing view 2. After taking control, confirm Chinese input candidates before sending 3. The system back key does not disconnect the terminal Once done I'll paste screenshots into SIGO-13, then you tick acceptance based on the results.”
  - “Screenshot 1”
  - “[pairing page]”
  - button aria-label=“Remove screenshot 1” type=“button”
    - svg
  - button aria-label=“Add image” type=“button”
    - svg
  - p “Images upload to the computer first, then attach as file paths after the body text.”
  - “Press Enter after sending”
  - “Sent as one paste, then press ⏎”
  - button role=“switch” aria-label=“Press Enter after sending” aria-checked=“true” type=“button”
  - button aria-label=“Paste” type=“button”
    - svg
  - button aria-label=“Photos” type=“button”
    - svg
  - button aria-label=“Insert snippet” type=“button”
    - svg
  - “108 chars”
  - button aria-label=“Dictate” type=“button”
    - svg
    - “Dictate”

## Copy

### Template

- “Write to SIGO-13 wrap-up”
- “Collapse, keep draft”
- “Draft saved; not lost if disconnected”
- “Send”
- “Reply content”
- “Don't move to done yet. I'll re-test these three tonight on Pixel: 1. PTY size stays the same in observing view 2. After taking control, confirm Chinese input candidates before sending 3. The system back key does not disconnect the terminal Once done I'll paste screenshots into SIGO-13, then you tick acceptance based on the results.”
- “Screenshot 1”
- “[pairing page]”
- “Remove screenshot 1”
- “Add image”
- “Images upload to the computer first, then attach as file paths after the body text.”
- “Press Enter after sending”
- “Sent as one paste, then press ⏎”
- “Paste”
- “Photos”
- “Insert snippet”
- “108 chars”
- “Dictate”

### Script (default data and state-switched copy)

The script has no copy.
