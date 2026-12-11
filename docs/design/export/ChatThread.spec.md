<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Component · ChatThread desktop chat (ChatThread)

- Source: [ChatThread.dc.html](../ChatThread.dc.html)
- Source hash: `sha256:8e5b75f574fed32e`
- Page title: Component · Desk chat view
- Group: Shared components
- Preview size: 640 × 620
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `requestMode` | enum | options / terminal | "options" |
| `status` | enum | open / loading / notStarted / unavailable / error | "open" |
| `loadingOlder` | boolean | true / false | false |
| `jumpToLatest` | boolean | true / false | false |
| `activity` | enum | none / agents / collapsed | "none" |
| `plan` | enum | none / open / folded / done | "none" |
| `onTerminal` | data | — | — |
| `bare` | data | — | — |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| requestMode=options / terminal, status=open, activity=none, plan=none | desktop | implemented | 0 |
| requestMode=options / terminal, status=open, activity=none, plan=none | web | implemented | 0 |
| status=loading / notStarted / unavailable / error | desktop | implemented | 0 |
| jumpToLatest=true / false | desktop | implemented | 0 |
| loadingOlder=true / false | desktop | implemented | 0 |
| status=loading / notStarted / unavailable / error | web | implemented | 0 |
| jumpToLatest=true / false | web | implemented | 0 |
| loadingOlder=true / false | web | implemented | 0 |
| activity=agents | desktop | implemented | 0 |
| activity=collapsed | desktop | implemented | 0 |
| activity=agents | web | implemented | 0 |
| activity=collapsed | web | implemented | 0 |
| status=open, activity=collapsed, plan=open | desktop | implemented | 0 |
| status=open, activity=collapsed, plan=open | web | implemented | 0 |
| status=open, activity=none, requestMode=options, plan=folded | desktop | implemented | 0 |
| status=open, activity=none, requestMode=options, plan=folded | web | implemented | 0 |
| status=open, activity=none, plan=done | desktop | implemented | 0 |
| status=open, activity=none, plan=done | web | implemented | 0 |

State screenshots (run `pnpm design:render ChatThread` into `docs/design/export/ChatThread/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| requestMode=options, status=open, activity=none, plan=none | dark | `ChatThread/requestMode-options__status-open__activity-none__plan-none.dark.png` |
| requestMode=options, status=open, activity=none, plan=none | light | `ChatThread/requestMode-options__status-open__activity-none__plan-none.light.png` |
| requestMode=terminal, status=open, activity=none, plan=none | dark | `ChatThread/requestMode-terminal__status-open__activity-none__plan-none.dark.png` |
| requestMode=terminal, status=open, activity=none, plan=none | light | `ChatThread/requestMode-terminal__status-open__activity-none__plan-none.light.png` |
| status=loading | dark | `ChatThread/status-loading.dark.png` |
| status=loading | light | `ChatThread/status-loading.light.png` |
| status=notStarted | dark | `ChatThread/status-notStarted.dark.png` |
| status=notStarted | light | `ChatThread/status-notStarted.light.png` |
| status=unavailable | dark | `ChatThread/status-unavailable.dark.png` |
| status=unavailable | light | `ChatThread/status-unavailable.light.png` |
| status=error | dark | `ChatThread/status-error.dark.png` |
| status=error | light | `ChatThread/status-error.light.png` |
| jumpToLatest=true | dark | `ChatThread/jumpToLatest-true.dark.png` |
| jumpToLatest=true | light | `ChatThread/jumpToLatest-true.light.png` |
| jumpToLatest=false | dark | `ChatThread/jumpToLatest-false.dark.png` |
| jumpToLatest=false | light | `ChatThread/jumpToLatest-false.light.png` |
| loadingOlder=true | dark | `ChatThread/loadingOlder-true.dark.png` |
| loadingOlder=true | light | `ChatThread/loadingOlder-true.light.png` |
| loadingOlder=false | dark | `ChatThread/loadingOlder-false.dark.png` |
| loadingOlder=false | light | `ChatThread/loadingOlder-false.light.png` |
| activity=agents | dark | `ChatThread/activity-agents.dark.png` |
| activity=agents | light | `ChatThread/activity-agents.light.png` |
| activity=collapsed | dark | `ChatThread/activity-collapsed.dark.png` |
| activity=collapsed | light | `ChatThread/activity-collapsed.light.png` |
| status=open, activity=collapsed, plan=open | dark | `ChatThread/status-open__activity-collapsed__plan-open.dark.png` |
| status=open, activity=collapsed, plan=open | light | `ChatThread/status-open__activity-collapsed__plan-open.light.png` |
| requestMode=options, status=open, activity=none, plan=folded | dark | `ChatThread/requestMode-options__status-open__activity-none__plan-folded.dark.png` |
| requestMode=options, status=open, activity=none, plan=folded | light | `ChatThread/requestMode-options__status-open__activity-none__plan-folded.light.png` |
| status=open, activity=none, plan=done | dark | `ChatThread/status-open__activity-none__plan-done.dark.png` |
| status=open, activity=none, plan=done | light | `ChatThread/status-open__activity-none__plan-done.light.png` |

## Shared components

- **RequestCard** (platform=desk, theme={{theme}}, request-mode={{requestMode}}, on-terminal={{toTerminal}})

## Token

`--accent`, `--danger`, `--elevation-overlay`, `--elevation-rest`, `--fg`, `--fg-diff-added`, `--fg-diff-removed`, `--fg-muted`, `--fg-subtle`, `--fill-faint`, `--fill-regular`, `--font-mono`, `--font-sans`, `--line`, `--line-hair`, `--radius-bubble`, `--radius-capsule`, `--radius-card`, `--radius-inner`, `--radius-row`, `--status-done`, `--surface-card`, `--surface-float`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- if `{{isOpen}}`
  - if `{{loadingOlder}}`
    - div role=“status”
      - svg
      - “Loading earlier messages”
  - div role=“separator” aria-label=“New conversation” “New conversation · 10:12”
  - “Wrap up SIGO-13: merge the remaining sub-tickets, run check, then tick acceptance in the issue tracker.”
  - p
    - “SIGO-22 merged into the integration branch”
    - code “5a993123”
    - “. Standards and Spec reviews are running in parallel.”
  - button aria-expanded=“false” type=“button”
    - svg
    - svg
    - “Ran 1 command, read 1 file”
  - p “All four sub-tickets are done:”
  - ul
    - each `{{tickets}}` as `k`
      - li
        - “{{k.id}}”
        - “{{k.name}}”
  - if `{{planDone}}`
    - button aria-expanded=“false” type=“button”
      - svg
      - svg
      - “Completed 4 tasks”
  - p “Ready to tick SIGO-13 acceptance in the issue tracker. Android verified only up to the pairing page; observing, take control and input not yet tested on a real device.”
  - if `{{planDone}}`
    - button aria-expanded=“false” type=“button”
      - svg
      - svg
      - “2 files changed”
      - “+18”
      - “−4”
  - if `{{planOpen}}`
    - “Queued”
    - “Also add a CHANGELOG entry when you're done.”
  - if `{{jumpToLatest}}`
    - button type=“button”
      - svg
      - “3 new messages”
- if `{{isLoading}}`
  - div role=“status” aria-label=“Loading conversation”
- if `{{hasNotice}}`
  - div role=“status”
    - if `{{isNotStarted}}`
      - svg
    - if `{{isUnavailable}}`
      - svg
    - if `{{isError}}`
      - svg
    - “{{notice.title}}”
    - “{{notice.body}}”
    - if `{{notice.hasActions}}`
      - if `{{isError}}`
        - button type=“button” “Try again”
      - button type=“button” “Open in terminal”
- if `{{planOpen}}`
  - section aria-label=“Tasks”
    - button aria-expanded=“true” type=“button”
      - “Tasks”
      - “{{planCount}}”
      - svg
    - ul
      - each `{{tasks}}` as `t`
        - li aria-label=“{{t.label}}”
          - svg
          - svg
          - svg
          - “{{t.text}}”
- if `{{planFolded}}`
  - section aria-label=“Tasks”
    - button aria-expanded=“false” type=“button”
      - svg
      - “Tasks {{planCount}}”
      - “· {{curTask}}”
      - svg
- if `{{hasActivity}}`
  - section aria-label=“Running”
    - button aria-expanded=“{{activityOpenAttr}}” type=“button”
      - svg
      - “{{step}}”
      - “1m 02s · {{agentsLabel}}”
      - svg
    - if `{{activityOpen}}`
      - each `{{agents}}` as `a`
        - button aria-label=“{{a.label}}” type=“button”
          - svg
          - “{{a.type}}”
          - “{{a.task}}”
          - “{{a.meta}}”
- if `{{hasComposer}}`
  - if `{{showRequest}}`
    - component **RequestCard**
  - label
    - “Message Claude Code”
    - textarea placeholder=“{{placeholder}}”
  - button aria-label=“Add image or file” type=“button”
    - svg
  - button aria-label=“Send” type=“button” title=“Send (⏎) · New line (⇧⏎)”
    - svg

## Copy

### Template

- “Loading earlier messages”
- “New conversation”
- “New conversation · 10:12”
- “Wrap up SIGO-13: merge the remaining sub-tickets, run check, then tick acceptance in the issue tracker.”
- “SIGO-22 merged into the integration branch”
- “5a993123”
- “. Standards and Spec reviews are running in parallel.”
- “Ran 1 command, read 1 file”
- “All four sub-tickets are done:”
- “Completed 4 tasks”
- “Ready to tick SIGO-13 acceptance in the issue tracker. Android verified only up to the pairing page; observing, take control and input not yet tested on a real device.”
- “2 files changed”
- “+18”
- “−4”
- “Queued”
- “Also add a CHANGELOG entry when you're done.”
- “3 new messages”
- “Loading conversation”
- “Try again”
- “Open in terminal”
- “Tasks”
- “Tasks {{planCount}}”
- “· {{curTask}}”
- “Running”
- “1m 02s · {{agentsLabel}}”
- “Message Claude Code”
- “Add image or file”
- “Send”
- “Send (⏎) · New line (⇧⏎)”

### Script (default data and state-switched copy)

- “Merge SIGO-19 to SIGO-22 into the integration branch”
- “Run the Standards and Spec reviews”
- “Running the Standards and Spec reviews”
- “Run pnpm check”
- “Tick SIGO-13 acceptance in the issue tracker”
- “, done”
- “, in progress”
- “M”
- “No conversation yet”
- “Messages you send here start one in this terminal.”
- “Chat isn't available for this terminal”
- “Claude Code 2.3.0 is newer than this version of Sigo supports. The terminal view still works.”
- “Couldn't load this conversation”
- “Reading the transcript failed. The terminal is unaffected.”
- “Explore”
- “Find every record kind Claude Code writes to transcripts”
- “2m 14s · 18.4k tokens · 9 tools”
- “Explore, running 2 minutes 14 seconds, 18.4k tokens, 9 tools”
- “Review”
- “Check ChatThread against its board”
- “Review, running 48 seconds, 6.1k tokens, 4 tools”
- “Answer in the terminal to continue”
- “Pick an option to continue”
- “Message Claude Code”
- “Working”
- “SIGO-19”
- “mobile forms”
- “SIGO-20”
- “mobile overlays”
- “SIGO-21”
- “mobile display”
- “SIGO-22”
