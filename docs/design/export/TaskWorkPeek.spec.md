<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · Workbench · Task work peek (TaskWorkPeek)

- Source: [TaskWorkPeek.dc.html](../TaskWorkPeek.dc.html)
- Source hash: `sha256:a72bbd8a12390255`
- Page title: Desktop · Task work peek
- Group: Desktop / Web
- Preview size: 1440 × 900
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `peek` | enum | done / opened / loading / gone / offline / error | "done" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| peek=done / opened / loading / gone / offline / error | web | partial | 0 |

State screenshots (run `pnpm design:render TaskWorkPeek` into `docs/design/export/TaskWorkPeek/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| peek=done | dark | `TaskWorkPeek/peek-done.dark.png` |
| peek=done | light | `TaskWorkPeek/peek-done.light.png` |
| peek=opened | dark | `TaskWorkPeek/peek-opened.dark.png` |
| peek=opened | light | `TaskWorkPeek/peek-opened.light.png` |
| peek=loading | dark | `TaskWorkPeek/peek-loading.dark.png` |
| peek=loading | light | `TaskWorkPeek/peek-loading.light.png` |
| peek=gone | dark | `TaskWorkPeek/peek-gone.dark.png` |
| peek=gone | light | `TaskWorkPeek/peek-gone.light.png` |
| peek=offline | dark | `TaskWorkPeek/peek-offline.dark.png` |
| peek=offline | light | `TaskWorkPeek/peek-offline.light.png` |
| peek=error | dark | `TaskWorkPeek/peek-error.dark.png` |
| peek=error | light | `TaskWorkPeek/peek-error.light.png` |

## Shared components

- **DeskShell** (theme={{theme}}, bot-selected=Iris)
- **MarkIcon** (theme={{theme}}, platform=desk, who=claude, size=16)
- **ChatToolRow** (theme={{theme}}, kind=group, bare={{ true }}, words=Read 6 files, ran 2 commands)
- **ChatToolRow** (theme={{theme}}, kind=edit, bare={{ true }}, expanded={{open}})
- **ChatToolRow** (theme={{theme}}, kind=command, bare={{ true }}, expanded={{open}})

## Token

`--danger`, `--elevation-overlay`, `--fg`, `--fg-disabled`, `--fg-muted`, `--fg-on-danger`, `--fg-on-primary`, `--fg-subtle`, `--fill-faint`, `--fill-hover`, `--fill-primary`, `--fill-regular`, `--font-sans`, `--line-overlay`, `--radius-bubble`, `--radius-capsule`, `--radius-card`, `--radius-row`, `--surface-ground`, `--surface-pane`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- component **DeskShell**
- section role=“dialog” aria-label=“What Claude Code did: Fix Safari pay click” aria-modal=“false”
  - header
    - component **MarkIcon**
    - h2 “Fix Safari pay click”
    - “What Claude Code did”
    - span role=“status” “{{status}}”
    - button aria-label=“Close” type=“button” title=“Close Esc”
      - svg
  - if `{{work}}`
    - “Today, 14:02”
    - “Fix the pay button on the checkout page. It does not respond to clicks in Safari.”
    - p “I will reproduce the click in Safari 17 first, then look at how the pay window opens.”
    - component **ChatToolRow**
    - p “Safari blocks the window because it opens after a network request, not in the click itself. I open it in the click and load the page into it afterwards.”
    - component **ChatToolRow**
    - component **ChatToolRow**
    - p “The pay window now opens in the click in Safari 16 and 17, and only once. Chrome and Firefox behave as before.”
    - “Finished 14:31”
  - if `{{loading}}`
    - div role=“status” aria-label=“Loading what Claude Code did”
  - if `{{none}}`
    - div role=“status”
      - “{{none.title}}”
      - “{{none.text}}”
      - if `{{none.button}}`
        - button type=“button” “{{none.button}}”

## Copy

### Template

- “What Claude Code did: Fix Safari pay click”
- “Fix Safari pay click”
- “What Claude Code did”
- “Close”
- “Close Esc”
- “Today, 14:02”
- “Fix the pay button on the checkout page. It does not respond to clicks in Safari.”
- “I will reproduce the click in Safari 17 first, then look at how the pay window opens.”
- “Safari blocks the window because it opens after a network request, not in the click itself. I open it in the click and load the page into it afterwards.”
- “The pay window now opens in the click in Safari 16 and 17, and only once. Chrome and Firefox behave as before.”
- “Finished 14:31”
- “Loading what Claude Code did”

### Script (default data and state-switched copy)

- “Finished 12m ago”
- “The details are no longer on MacBook Pro”
- “Claude Code removes them after a while. The result is still on the Task.”
- “MacBook Pro is offline”
- “What Claude Code did is kept there. Wake or turn on the computer, and it shows here.”
- “MacBook Pro did not answer”
- “It may still have what you want to see.”
- “Try again”
