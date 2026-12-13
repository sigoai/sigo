<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Web · My computers (WebEnvironments)

- Source: [WebEnvironments.dc.html](../WebEnvironments.dc.html)
- Source hash: `sha256:074311b0762ffb93`
- Page title: Sigo environments
- Group: Desktop / Web
- Preview size: 1440 × 900
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `removal` | enum | none / confirm | "none" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| removal=none / confirm | web | implemented | 0 |
| — | web | partial | 0 |

State screenshots (run `pnpm design:render WebEnvironments` into `docs/design/export/WebEnvironments/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| removal=none | dark | `WebEnvironments/removal-none.dark.png` |
| removal=none | light | `WebEnvironments/removal-none.light.png` |
| removal=confirm | dark | `WebEnvironments/removal-confirm.dark.png` |
| removal=confirm | light | `WebEnvironments/removal-confirm.light.png` |
| default | dark | `WebEnvironments/default.dark.png` |
| default | light | `WebEnvironments/default.light.png` |

## Shared components

Does not reference shared components.

## Token

`--danger`, `--elevation-modal`, `--elevation-rest`, `--fg`, `--fg-muted`, `--fg-on-danger`, `--fg-subtle`, `--fill-regular`, `--fill-scrim`, `--fill-strong`, `--font-mono`, `--font-sans`, `--line-hair`, `--radius-capsule`, `--radius-card`, `--radius-panel`, `--radius-tile`, `--status-attention`, `--status-attention-dim`, `--status-done`, `--surface-card`, `--surface-ground`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- header
  - svg
  - “Sigo”
  - “A”
  - “alex-chen”
  - button type=“button” “Sign out”
- main
  - h1 “My computers”
  - p “Connected through the Relay. Content is end-to-end encrypted; the Relay cannot see terminal text.”
  - a “Add computer”
  - each `{{envs}}` as `e`
    - if `{{e.canOpen}}`
      - a
        - svg
        - “{{e.name}}”
        - “{{e.status}}”
        - “{{e.meta}}”
        - if `{{e.hasNeeds}}` “{{e.needs}}”
        - “{{e.action}}”
    - if `{{e.canRemove}}`
      - svg
      - “{{e.name}}”
      - “{{e.status}}”
      - “{{e.meta}}”
      - button aria-label=“Remove {{e.name}}” type=“button” “Remove”
  - p
    - “Install Sigo on a computer and sign in as alex-chen; it will appear here automatically. On servers without a GUI, run”
    - code “sigo computer link --device-code”
    - “.”
- if `{{confirming}}`
  - div role=“alertdialog” aria-modal=“true”
    - h2 “Remove home-mini?”
    - p “It leaves My computers and frees a slot. To add it back, sign in on that computer again.”
    - button type=“button” “Cancel”
    - button type=“button” “Remove computer”

## Copy

### Template

- “Sigo”
- “A”
- “alex-chen”
- “Sign out”
- “My computers”
- “Connected through the Relay. Content is end-to-end encrypted; the Relay cannot see terminal text.”
- “Add computer”
- “Remove {{e.name}}”
- “Remove”
- “Install Sigo on a computer and sign in as alex-chen; it will appear here automatically. On servers without a GUI, run”
- “sigo computer link --device-code”
- “.”
- “Remove home-mini?”
- “It leaves My computers and frees a slot. To add it back, sign in on that computer again.”
- “Cancel”
- “Remove computer”

### Script (default data and state-switched copy)

- “MacBook Pro”
- “Online · 42 ms”
- “Open →”
- “Online · 118 ms”
- “Offline 3 days”
- “Computer off or Sigo not running · last online Nov 21”
- “Awaiting approval”
- “This computer has new-device approval on · check verification code K7QM-2XFD on the computer”
