<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Component · TaskResult what came of a Task (TaskResult)

- Source: [TaskResult.dc.html](../TaskResult.dc.html)
- Source hash: `sha256:e21153dffd2dbe70`
- Page title: Component · Result of a Task
- Group: Shared components
- Preview size: 760 × 820
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "light" |
| `state` | enum | waiting / files / earlier / changes / accepted / long / bare / list-changed / not-recorded | "waiting" |
| `revision` | data | — | — |
| `placed` | data | — | — |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| state=waiting / files / earlier / changes / accepted / long / bare / list-changed / not-recorded | desktop | not-started | 0 |
| state=waiting / files / earlier / changes / accepted / long / bare / list-changed / not-recorded | web | not-started | 0 |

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

## Shared components

- **MarkIcon** (theme={{theme}}, platform=desk, who=claude, letter=, size=16)

## Token

`--elevation-lift`, `--fg`, `--fg-diff-added`, `--fg-diff-removed`, `--fg-muted`, `--fg-subtle`, `--fill-faint`, `--fill-hover`, `--fill-regular`, `--fill-strong`, `--font-mono`, `--font-sans`, `--line`, `--line-hair`, `--radius-capsule`, `--radius-card`, `--radius-row`, `--status-done`, `--surface-float`, `--surface-pane`, `--surface-pane-dim`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- section aria-label=“Result”
  - h2
    - “Result”
    - “{{head}}”
    - “{{time}}”
  - if `{{feedback}}`
    - p “You asked for changes”
    - p “{{feedback}}”
  - h3
    - component **MarkIcon**
    - “What Claude Code says”
  - each `{{summary}}` as `p`
    - p “{{p}}”
  - if `{{items}}`
    - ul aria-label=“Checklist”
      - each `{{items}}` as `c`
        - li
          - svg
          - “{{c.text}}”
          - if `{{c.note}}` “{{c.note}}”
          - “{{c.word}}”
  - if `{{listChanged}}`
    - p role=“note” “{{listChanged}}”
  - if `{{checks}}`
    - ul aria-label=“Checks”
      - each `{{checks}}` as `c`
        - li
          - “{{c.name}}”
          - “{{c.word}}”
          - if `{{c.link}}`
            - a aria-label=“Open {{c.name}}”
              - svg
  - if `{{pull}}`
    - a
      - “Pull request”
      - “{{pull}}”
  - if `{{shots}}`
    - div role=“group” aria-label=“Files”
      - each `{{shots}}` as `i`
        - button aria-label=“Open {{i.name}}” type=“button”
          - if `{{i.plays}}`
            - svg
          - “{{i.name}}”
  - h3 “What Sigo recorded”
  - if `{{source}}`
    - p
      - “Branch”
      - “fix/safari-pay”
      - “at”
      - “3f9c2ab”
      - “{{uncommitted}}”
    - button aria-expanded=“{{filesOpen}}” type=“button”
      - “6 changed files”
      - “+142”
      - “−38”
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
      - “You asked for changes”
      - “1d”
      - svg
    - if `{{was}}`
      - p “{{was.feedback}}”
      - h4 “What Claude Code said”
      - p “{{was.summary}}”
      - p “{{was.count}}”

## Copy

### Template

- “Result”
- “You asked for changes”
- “What Claude Code says”
- “Checklist”
- “Checks”
- “Open {{c.name}}”
- “Pull request”
- “Files”
- “Open {{i.name}}”
- “What Sigo recorded”
- “Branch”
- “fix/safari-pay”
- “at”
- “3f9c2ab”
- “6 changed files”
- “+142”
- “−38”
- “Changed files”
- “The changes themselves stay on MacBook Pro.”
- “r1”
- “1d”
- “What Claude Code said”

### Script (default data and state-switched copy)

- “Met”
- “Not met”
- “Not verified”
- “M20 6 9 17l-5-5”
- “M8.5 8.5l7 7M15.5 8.5l-7 7”
- “Passed”
- “Failed”
- “VoiceOver reads the button label and the price”
- “No device with VoiceOver was at hand.”
- “The pay window opens within 300 ms in Safari 17”
- “Chrome and Firefox behave as before”
- “A refund is never larger than what was captured”
- “It is for a capture in another currency, which is rounded up.”
- “Support can read who started a refund”
- “Needs a support account.”
- “A partial capture is refunded in one step”
- “The ledger has one line for each refund”
- “A refund that was sent twice is made once”
- “Tried with the same key ten times at once.”
- “The merchant gets one email”
- “M4 6l4 4 4-4”
- “M6 4l4 4-4 4”
- “r2, accepted by you”
- “Keep the word Pay on the button. VoiceOver should read the price after it.”
- “Refunds of partial captures work from the payment page and from the API.”
- “The rounding of other currencies needs a decision: our bank rounds up, our ledger rounds to the nearest cent.”
- “Updated the four links in the footer. I opened each of them.”
- “The pay window opens as soon as the button is pressed. The click was lost while the address form closed, so the button now listens to pointerup.”
- “The checklist was changed after this. These are the items that the agent was given.”
- “pnpm test”
- “pnpm check:ledger”
- “pnpm test --project web”
- “Nothing: the agent did not work in a Git repository.”
- “, and changes that are not committed”
- “New”
- “The button jumps on a slow connection. Keep its width.”
- “The button now listens to pointerup, and shows a spinner while the window loads.”
