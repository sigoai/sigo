<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Component · TaskResult what came of a Task (TaskResult)

- Source: [TaskResult.dc.html](../TaskResult.dc.html)
- Source hash: `sha256:9bd6d9121c6652a9`
- Page title: Component · Result of a Task
- Group: Shared components
- Preview size: 760 × 820
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "light" |
| `state` | enum | waiting / checks / files / earlier / changes / accepted / risks / long / bare / list-changed / not-recorded | "waiting" |
| `who` | data | — | — |
| `revision` | data | — | — |
| `placed` | data | — | — |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| state=waiting / files / earlier / changes / accepted / long / bare / list-changed / not-recorded | desktop | implemented | 0 |
| state=waiting / files / earlier / changes / accepted / long / bare / list-changed / not-recorded | web | implemented | 0 |
| state=checks / risks | desktop | implemented | 0 |
| state=checks / risks | web | implemented | 0 |

State screenshots (run `pnpm design:render TaskResult` into `docs/design/export/TaskResult/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| state=waiting | dark | `TaskResult/state-waiting.dark.png` |
| state=waiting | light | `TaskResult/state-waiting.light.png` |
| state=files | dark | `TaskResult/state-files.dark.png` |
| state=files | light | `TaskResult/state-files.light.png` |
| state=earlier | dark | `TaskResult/state-earlier.dark.png` |
| state=earlier | light | `TaskResult/state-earlier.light.png` |
| state=changes | dark | `TaskResult/state-changes.dark.png` |
| state=changes | light | `TaskResult/state-changes.light.png` |
| state=accepted | dark | `TaskResult/state-accepted.dark.png` |
| state=accepted | light | `TaskResult/state-accepted.light.png` |
| state=long | dark | `TaskResult/state-long.dark.png` |
| state=long | light | `TaskResult/state-long.light.png` |
| state=bare | dark | `TaskResult/state-bare.dark.png` |
| state=bare | light | `TaskResult/state-bare.light.png` |
| state=list-changed | dark | `TaskResult/state-list-changed.dark.png` |
| state=list-changed | light | `TaskResult/state-list-changed.light.png` |
| state=not-recorded | dark | `TaskResult/state-not-recorded.dark.png` |
| state=not-recorded | light | `TaskResult/state-not-recorded.light.png` |
| state=checks | dark | `TaskResult/state-checks.dark.png` |
| state=checks | light | `TaskResult/state-checks.light.png` |
| state=risks | dark | `TaskResult/state-risks.dark.png` |
| state=risks | light | `TaskResult/state-risks.light.png` |

## Shared components

- **MarkIcon** (theme={{theme}}, platform=desk, who={{who}}, letter=, size=16)
- **TaskChecklist** (theme={{theme}}, state=changed, placed=true)
- **TaskChecklist** (theme={{theme}}, state=earlier, placed=true)

## Token

`--elevation-lift`, `--fg`, `--fg-diff-added`, `--fg-diff-removed`, `--fg-muted`, `--fg-subtle`, `--fill-faint`, `--fill-hover`, `--fill-regular`, `--fill-strong`, `--font-mono`, `--font-sans`, `--line`, `--line-hair`, `--radius-capsule`, `--radius-card`, `--radius-row`, `--status-done`, `--surface-float`, `--surface-pane`, `--surface-pane-dim`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- section aria-label=“Result”
  - h2
    - “Result”
    - component **MarkIcon**
    - “{{head}}”
    - “{{time}}”
  - if `{{feedback}}`
    - p “You asked for changes”
    - p “{{feedback}}”
  - each `{{summary}}` as `p`
    - p “{{p}}”
  - if `{{listChanged}}`
    - p role=“note” “{{listChanged}}”
    - component **TaskChecklist**
  - if `{{shots}}`
    - div role=“group” aria-label=“Files”
      - each `{{shots}}` as `i`
        - button aria-label=“Open {{i.name}}” type=“button”
          - if `{{i.plays}}`
            - svg
          - “{{i.name}}”
  - if `{{failed}}`
    - ul aria-label=“Checks that did not pass”
      - each `{{failed}}` as `c`
        - li
          - svg
          - “{{c.name}}”
          - “{{c.word}}”
          - if `{{c.link}}`
            - a aria-label=“Open {{c.name}}”
              - svg
  - if `{{passed}}`
    - button aria-expanded=“{{passedOpen}}” type=“button”
      - svg
      - “{{passed}}”
      - svg
  - if `{{passedList}}`
    - ul aria-label=“Checks that passed”
      - each `{{passedList}}` as `c`
        - li “{{c}}”
  - if `{{pull}}`
    - a
      - svg
      - “Pull request”
      - “{{pull}}”
  - h3 “Recorded by Sigo”
  - if `{{source}}`
    - button aria-expanded=“{{filesOpen}}” type=“button”
      - svg
      - “6 changed files”
      - “+142”
      - “−38”
      - “fix/safari-pay”
      - “at”
      - “3f9c2ab”
      - “{{uncommitted}}”
      - svg
    - if `{{files}}`
      - ul aria-label=“Changed files”
        - each `{{files}}` as `f`
          - li
            - “{{f.path}}”
            - “{{f.what}}”
            - “{{f.add}}”
            - “{{f.del}}”
      - p “The changes themselves stay on MacBook Pro.”
  - if `{{noSource}}`
    - p “{{noSource}}”
  - if `{{earlier}}`
    - button aria-expanded=“{{earlierOpen}}” type=“button”
      - “r1”
      - “by Claude Code”
      - “You asked for changes”
      - “1d”
      - svg
    - if `{{was}}`
      - p “{{was.feedback}}”
      - p “{{was.summary}}”
      - component **TaskChecklist**

## Copy

### Template

- “Result”
- “You asked for changes”
- “Files”
- “Open {{i.name}}”
- “Checks that did not pass”
- “Open {{c.name}}”
- “Checks that passed”
- “Pull request”
- “Recorded by Sigo”
- “6 changed files”
- “+142”
- “−38”
- “fix/safari-pay”
- “at”
- “3f9c2ab”
- “Changed files”
- “The changes themselves stay on MacBook Pro.”
- “r1”
- “by Claude Code”
- “1d”

### Script (default data and state-switched copy)

- “Claude Code”
- “Iris”
- “Failed”
- “M8.5 8.5l7 7M15.5 8.5l-7 7”
- “M8 12h8”
- “pnpm test --project web”
- “M4 6l4 4 4-4”
- “M6 4l4 4-4 4”
- “, accepted by you”
- “Keep the word Pay on the button. VoiceOver should read the price after it.”
- “Refunds of partial captures work from the payment page and from the API.”
- “The rounding of other currencies needs a decision: our bank rounds up, our ledger rounds to the nearest cent.”
- “Updated the four links in the footer. I opened each of them.”
- “The pay window opens as soon as the button is pressed. The click was lost while the address form closed, so the button now listens to pointerup.”
- “The checklist was changed after this. These are the items that the agent was given.”
- “pnpm test:firefox”
- “pnpm check:ledger”
- “pnpm test:sandbox-bank”
- “Skipped”
- “Nothing: the agent did not work in a Git repository.”
- “, and changes that are not committed”
- “New”
- “The button jumps on a slow connection. Keep its width.”
- “The button now listens to pointerup, and shows a spinner while the window loads.”
