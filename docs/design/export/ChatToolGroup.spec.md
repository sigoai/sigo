<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Component · ChatToolGroup chat tool group (ChatToolGroup)

- Source: [ChatToolGroup.dc.html](../ChatToolGroup.dc.html)
- Source hash: `sha256:f8dc30f5af800aee`
- Page title: Component · Chat tool group
- Group: Shared components
- Preview size: 640 × 360
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `state` | enum | done / running / failed | "done" |
| `expanded` | boolean | true / false | false |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Deviations |
| --- | --- | --- | --- |
| state=done / running / failed, expanded=true / false | desktop | implemented | 0 |
| state=done / running / failed, expanded=true / false | web | implemented | 0 |

State screenshots (run `pnpm design:render ChatToolGroup` into `docs/design/export/ChatToolGroup/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| state=done, expanded=true | dark | `ChatToolGroup/state-done__expanded-true.dark.png` |
| state=done, expanded=true | light | `ChatToolGroup/state-done__expanded-true.light.png` |
| state=done, expanded=false | dark | `ChatToolGroup/state-done__expanded-false.dark.png` |
| state=done, expanded=false | light | `ChatToolGroup/state-done__expanded-false.light.png` |
| state=running, expanded=true | dark | `ChatToolGroup/state-running__expanded-true.dark.png` |
| state=running, expanded=true | light | `ChatToolGroup/state-running__expanded-true.light.png` |
| state=running, expanded=false | dark | `ChatToolGroup/state-running__expanded-false.dark.png` |
| state=running, expanded=false | light | `ChatToolGroup/state-running__expanded-false.light.png` |
| state=failed, expanded=true | dark | `ChatToolGroup/state-failed__expanded-true.dark.png` |
| state=failed, expanded=true | light | `ChatToolGroup/state-failed__expanded-true.light.png` |
| state=failed, expanded=false | dark | `ChatToolGroup/state-failed__expanded-false.dark.png` |
| state=failed, expanded=false | light | `ChatToolGroup/state-failed__expanded-false.light.png` |

## Shared components

Does not reference shared components.

## Token

`--danger`, `--fg`, `--fg-muted`, `--fg-subtle`, `--fill-hover`, `--font-mono`, `--font-sans`, `--line`, `--radius-row`, `--status-active`, `--surface-card`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- button aria-expanded=“{{expandedAttr}}” type=“button”
  - svg
  - if `{{isRunning}}`
    - svg
  - if `{{isSettled}}`
    - svg
  - “{{label}}”
  - if `{{isRunning}}` “{{current}}”
  - if `{{isFailed}}` “· 1 failed”
  - “{{statusText}}”
- if `{{expanded}}`
  - div role=“group” aria-label=“{{label}}”
    - each `{{rows}}` as `r`
      - svg
      - if `{{r.isCmd}}`
        - svg
      - if `{{r.isFile}}`
        - svg
      - if `{{r.isThink}}`
        - svg
      - if `{{r.isSpin}}`
        - svg
      - “{{r.label}}”
      - “{{r.summary}}”

## Copy

### Template

- “· 1 failed”

### Script (default data and state-switched copy)

- “Ran 2 commands, read 1 file”
- “Ran 3 commands, read 1 file”
- “python3 - <<'PY'”
- “Exit 1 · KeyError: data-grid”
- “<main><header><nav>…”
- “ls -la docs/design/”
- “Thinking”
- “Read”
- “docs/design/admin-sync.dc.html · 412 lines”
- “grep -l "owner" *.dc.html”
- “, running”
- “, 1 failed”
- “, done”
