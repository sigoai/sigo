<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Component · TaskChecklist what a result says about each item (TaskChecklist)

- Source: [TaskChecklist.dc.html](../TaskChecklist.dc.html)
- Source hash: `sha256:1dcca8f95c18daff`
- Page title: Component · Checklist of a Task that was answered
- Group: Shared components
- Preview size: 760 × 300
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "light" |
| `state` | enum | answered / opened / risks / ticked / changed / earlier | "answered" |
| `who` | data | — | — |
| `revision` | data | — | — |
| `guest` | data | — | — |
| `settled` | data | — | — |
| `placed` | data | — | — |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| state=answered / opened / risks / ticked / changed / earlier | desktop | not-started | 0 |
| state=answered / opened / risks / ticked / changed / earlier | web | not-started | 0 |

State screenshots (run `pnpm design:render TaskChecklist` into `docs/design/export/TaskChecklist/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| state=answered | dark | `TaskChecklist/state-answered.dark.png` |
| state=answered | light | `TaskChecklist/state-answered.light.png` |
| state=opened | dark | `TaskChecklist/state-opened.dark.png` |
| state=opened | light | `TaskChecklist/state-opened.light.png` |
| state=risks | dark | `TaskChecklist/state-risks.dark.png` |
| state=risks | light | `TaskChecklist/state-risks.light.png` |
| state=ticked | dark | `TaskChecklist/state-ticked.dark.png` |
| state=ticked | light | `TaskChecklist/state-ticked.light.png` |
| state=changed | dark | `TaskChecklist/state-changed.dark.png` |
| state=changed | light | `TaskChecklist/state-changed.light.png` |
| state=earlier | dark | `TaskChecklist/state-earlier.dark.png` |
| state=earlier | light | `TaskChecklist/state-earlier.light.png` |

## Shared components

- **MarkIcon** (theme={{theme}}, platform=desk, who={{who}}, letter=, size=16)

## Token

`--fg`, `--fg-muted`, `--fg-on-primary`, `--fg-subtle`, `--fill-hover`, `--fill-primary`, `--font-sans`, `--line-control`, `--radius-inner`, `--radius-row`, `--status-done`, `--surface-pane`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- ul aria-label=“Checklist”
  - each `{{items}}` as `c`
    - li
      - svg role=“img” aria-label=“{{c.word}}”
      - if `{{c.opens}}`
        - button aria-expanded=“{{c.open}}” type=“button” “{{c.text}}”
      - if `{{c.still}}` “{{c.text}}”
      - if `{{c.note}}` “{{c.note}}”
      - if `{{c.says}}` “{{c.word}}”
      - if `{{c.opens}}`
        - svg
      - if `{{c.ticks}}`
        - span role=“checkbox” aria-label=“Tick {{c.text}}” aria-checked=“{{c.ticked}}” title=“{{c.tip}}”
          - if `{{c.on}}`
            - svg
- if `{{by}}`
  - p
    - component **MarkIcon**
    - “{{by}}”

## Copy

### Template

- “Checklist”
- “Tick {{c.text}}”

### Script (default data and state-switched copy)

- “Met”
- “Not met”
- “Not verified”
- “M4 6l4 4 4-4”
- “M6 4l4 4-4 4”
- “M20 6 9 17l-5-5”
- “M8.5 8.5l7 7M15.5 8.5l-7 7”
- “Ticked”
- “Tick it yourself”
- “The pay window opens within 300 ms in Safari 17”
- “Chrome and Firefox behave as before”
- “VoiceOver reads the button label and the price”
- “Firefox opens the window twice when the button is pressed with Space.”
- “No device with VoiceOver was at hand.”
- “Claude Code”
- “Iris”
- “Checked by”
