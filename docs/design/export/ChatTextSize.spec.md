<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Component · ChatTextSize chat text size (ChatTextSize)

- Source: [ChatTextSize.dc.html](../ChatTextSize.dc.html)
- Source hash: `sha256:2a6a7ad5f7cc70b3`
- Page title: Component · Chat text size
- Group: Shared components
- Preview size: 640 × 460
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `size` | enum | 12 / 14 / 18 | "14" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| size=12 / 14 / 18 | desktop | not-started | 0 |
| size=12 / 14 / 18 | web | not-started | 0 |

State screenshots (run `pnpm design:render ChatTextSize` into `docs/design/export/ChatTextSize/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| size=12 | dark | `ChatTextSize/size-12.dark.png` |
| size=12 | light | `ChatTextSize/size-12.light.png` |
| size=14 | dark | `ChatTextSize/size-14.dark.png` |
| size=14 | light | `ChatTextSize/size-14.light.png` |
| size=18 | dark | `ChatTextSize/size-18.dark.png` |
| size=18 | light | `ChatTextSize/size-18.light.png` |

## Shared components

Does not reference shared components.

## Token

`--accent`, `--elevation-rest`, `--fg`, `--fg-muted`, `--fg-on-primary`, `--fg-subtle`, `--fill-primary`, `--fill-regular`, `--font-mono`, `--font-sans`, `--line-hair`, `--radius-bubble`, `--radius-capsule`, `--radius-card`, `--radius-inner`, `--status-done`, `--surface-card`, `--surface-float`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- “Why is the light theme panel unreadable?”
- p
  - “The panel paints default text on its own dark background.”
  - code “color.rs”
  - “now raises that text to 4.5:1 contrast.”
- button aria-expanded=“false” type=“button”
  - svg
  - svg
  - “Ran 2 commands, read 1 file”
- ul
  - each `{{checks}}` as `k`
    - li
      - “{{k.name}}”
      - “{{k.result}}”
- “Worked for 2m 14s”
- div role=“textbox” aria-label=“Message Claude Code” “Check the dark theme too”
- button aria-label=“Add image or file” type=“button”
  - svg
- button aria-label=“Model: Opus 5.5” type=“button” title=“Model”
  - “Opus 5.5”
  - svg
- button aria-label=“Effort: High” type=“button” title=“Effort”
  - “High”
  - svg
- span role=“status” “Font size {{size}} px”
- button aria-label=“Send” type=“button” title=“Send (⏎) · New line (⇧⏎)”
  - svg

## Copy

### Template

- “Why is the light theme panel unreadable?”
- “The panel paints default text on its own dark background.”
- “color.rs”
- “now raises that text to 4.5:1 contrast.”
- “Ran 2 commands, read 1 file”
- “Worked for 2m 14s”
- “Message Claude Code”
- “Check the dark theme too”
- “Add image or file”
- “Model: Opus 5.5”
- “Model”
- “Opus 5.5”
- “Effort: High”
- “Effort”
- “High”
- “Font size {{size}} px”
- “Send”
- “Send (⏎) · New line (⇧⏎)”

### Script (default data and state-switched copy)

- “cargo test”
- “Chromium, WebKit”
