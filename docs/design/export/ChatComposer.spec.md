<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Component · ChatComposer chat composer (ChatComposer)

- Source: [ChatComposer.dc.html](../ChatComposer.dc.html)
- Source hash: `sha256:6d485ff483d04334`
- Page title: Component · Chat composer
- Group: Shared components
- Preview size: 640 × 300
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `state` | enum | idle / typing / mention / image | "idle" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Deviations |
| --- | --- | --- | --- |
| state=idle | desktop | implemented | 0 |
| state=mention | desktop | implemented | 1 |
| state=typing | desktop | implemented | 1 |
| state=image | desktop | implemented | 1 |
| state=idle | web | implemented | 0 |
| state=mention | web | implemented | 1 |
| state=typing | web | implemented | 1 |
| state=image | web | implemented | 1 |

State screenshots (run `pnpm design:render ChatComposer` into `docs/design/export/ChatComposer/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| state=idle | dark | `ChatComposer/state-idle.dark.png` |
| state=idle | light | `ChatComposer/state-idle.light.png` |
| state=mention | dark | `ChatComposer/state-mention.dark.png` |
| state=mention | light | `ChatComposer/state-mention.light.png` |
| state=typing | dark | `ChatComposer/state-typing.dark.png` |
| state=typing | light | `ChatComposer/state-typing.light.png` |
| state=image | dark | `ChatComposer/state-image.dark.png` |
| state=image | light | `ChatComposer/state-image.light.png` |

## Shared components

Does not reference shared components.

## Token

`--accent`, `--elevation-overlay`, `--elevation-rest`, `--fg`, `--fg-muted`, `--fg-on-primary`, `--fg-subtle`, `--fill-faint`, `--fill-primary`, `--fill-regular`, `--fill-selected`, `--fill-strong`, `--font-mono`, `--font-sans`, `--line`, `--line-hair`, `--radius-capsule`, `--radius-card`, `--radius-inner`, `--radius-row`, `--surface-card`, `--surface-float`, `--surface-ground`, `--surface-popover`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- if `{{isMention}}`
  - div role=“listbox” aria-label=“Files matching chat-”
    - each `{{files}}` as `f`
      - div role=“option” aria-selected=“{{f.selected}}”
        - svg
        - “chat-”
        - “{{f.rest}}”
        - “{{f.dir}}”
  - “↑↓ Select · ⏎ Insert · esc Close”
- if `{{isImage}}`
  - div role=“group” aria-label=“2 images attached”
    - svg role=“img” aria-label=“Pasted image 1, uploading”
    - svg
    - svg role=“img” aria-label=“Pasted image 2”
    - button aria-label=“Remove image 2” type=“button”
      - svg
- if `{{isIdle}}`
  - label
    - “Message claude”
    - textarea placeholder=“Message claude; sending takes control”
- if `{{isTyping}}`
  - div role=“textbox” aria-label=“Message claude”
    - “Keep the failed dot in danger.”
    - “Interrupted rows use the hollow idle ring, and both say why at the end of the summary.”
    - “Then run pnpm check and tell me what still fails.”
- if `{{isMention}}`
  - div role=“combobox” aria-label=“Message claude” aria-expanded=“true”
    - “Compare”
    - “@chat-”
- if `{{isImage}}`
  - div role=“textbox” aria-label=“Message claude”
    - “Fix the clipping in”
    - svg
    - “chat-thread.tsx”
    - “, see screenshots”
- button aria-label=“Add image or file” type=“button”
  - svg
- span role=“status” “{{status}}”
- button aria-label=“Send” type=“button” title=“Send (⏎) · New line (⇧⏎)”
  - svg

## Copy

### Template

- “Files matching chat-”
- “chat-”
- “↑↓ Select · ⏎ Insert · esc Close”
- “2 images attached”
- “Pasted image 1, uploading”
- “Pasted image 2”
- “Remove image 2”
- “Message claude”
- “Message claude; sending takes control”
- “Keep the failed dot in danger.”
- “Interrupted rows use the hollow idle ring, and both say why at the end of the summary.”
- “Then run pnpm check and tell me what still fails.”
- “Compare”
- “@chat-”
- “Fix the clipping in”
- “chat-thread.tsx”
- “, see screenshots”
- “Add image or file”
- “Send”
- “Send (⏎) · New line (⇧⏎)”

### Script (default data and state-switched copy)

- “Uploading 1 image · sends when it finishes”
