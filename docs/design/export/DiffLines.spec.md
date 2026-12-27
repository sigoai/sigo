<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Component · DiffLines lines of a file (DiffLines)

- Source: [DiffLines.dc.html](../DiffLines.dc.html)
- Source hash: `sha256:43465ccd3e81cef5`
- Page title: Component · Lines of a file
- Group: Shared components
- Preview size: 820 × 300
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `lines` | data | — | — |
| `marked` | data | — | — |
| `tone` | data | — | — |
| `quiet` | data | — | — |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| — | desktop | partial | 0 |
| — | web | partial | 0 |

State screenshots (run `pnpm design:render DiffLines` into `docs/design/export/DiffLines/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| default | dark | `DiffLines/default.dark.png` |
| default | light | `DiffLines/default.light.png` |

## Shared components

- **ChangeCounts** (theme={{theme}}, added={{r.add}}, removed={{r.del}})

## Token

`--danger`, `--fg`, `--fg-diff-added`, `--fg-diff-removed`, `--fg-muted`, `--fg-subtle`, `--fill-regular`, `--fill-selected`, `--font-mono`, `--font-sans`, `--line-hair`, `--radius-capsule`, `--status-done`, `--surface-float`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- each `{{rows}}` as `r`
  - if `{{r.isFile}}`
    - h3 “{{r.name}}”
    - component **ChangeCounts**
    - if `{{r.fact}}` “{{r.fact}}”
    - “{{r.dir}}”
  - if `{{r.isNote}}`
    - “{{r.note}}”
    - if `{{r.action}}`
      - button type=“button” “{{r.action}}”
  - if `{{r.isGap}}`
    - “{{r.gap}}”
    - if `{{r.action}}`
      - button type=“button” “{{r.action}}”
  - if `{{r.isLine}}`
    - “{{r.num}}”
    - “{{r.sign}}”
    - each `{{r.parts}}` as `p` “{{p.t}}”

## Copy

### Template

The template has no copy.

### Script (default data and state-switched copy)

- “// Grid tracks follow the layout tree.”
- “// Grid tracks follow the layout tree; a pane never resizes on focus.”
- “return {”
