<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Component · ChatThread desktop chat (ChatThread)

- Source: [ChatThread.dc.html](../ChatThread.dc.html)
- Source hash: `sha256:cbb64dab9359338f`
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
| `onTerminal` | data | — | — |
| `bare` | data | — | — |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Deviations |
| --- | --- | --- | --- |
| requestMode=options / terminal, status=open, activity=none | desktop | implemented | 0 |
| requestMode=options / terminal, status=open, activity=none | web | implemented | 0 |
| status=loading / notStarted / unavailable / error | desktop | not-started | 0 |
| loadingOlder=true / false, jumpToLatest=true / false | desktop | not-started | 0 |
| status=loading / notStarted / unavailable / error | web | not-started | 0 |
| loadingOlder=true / false, jumpToLatest=true / false | web | not-started | 0 |
| activity=agents / collapsed | desktop | not-started | 0 |
| activity=agents / collapsed | web | not-started | 0 |

State screenshots (run `pnpm design:render ChatThread` into `docs/design/export/ChatThread/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| requestMode=options, status=open, activity=none | dark | `ChatThread/requestMode-options__status-open__activity-none.dark.png` |
| requestMode=options, status=open, activity=none | light | `ChatThread/requestMode-options__status-open__activity-none.light.png` |
| requestMode=terminal, status=open, activity=none | dark | `ChatThread/requestMode-terminal__status-open__activity-none.dark.png` |
| requestMode=terminal, status=open, activity=none | light | `ChatThread/requestMode-terminal__status-open__activity-none.light.png` |
| status=loading | dark | `ChatThread/status-loading.dark.png` |
| status=loading | light | `ChatThread/status-loading.light.png` |
| status=notStarted | dark | `ChatThread/status-notStarted.dark.png` |
| status=notStarted | light | `ChatThread/status-notStarted.light.png` |
| status=unavailable | dark | `ChatThread/status-unavailable.dark.png` |
| status=unavailable | light | `ChatThread/status-unavailable.light.png` |
| status=error | dark | `ChatThread/status-error.dark.png` |
| status=error | light | `ChatThread/status-error.light.png` |
| loadingOlder=true, jumpToLatest=true | dark | `ChatThread/loadingOlder-true__jumpToLatest-true.dark.png` |
| loadingOlder=true, jumpToLatest=true | light | `ChatThread/loadingOlder-true__jumpToLatest-true.light.png` |
| loadingOlder=true, jumpToLatest=false | dark | `ChatThread/loadingOlder-true__jumpToLatest-false.dark.png` |
| loadingOlder=true, jumpToLatest=false | light | `ChatThread/loadingOlder-true__jumpToLatest-false.light.png` |
| loadingOlder=false, jumpToLatest=true | dark | `ChatThread/loadingOlder-false__jumpToLatest-true.dark.png` |
| loadingOlder=false, jumpToLatest=true | light | `ChatThread/loadingOlder-false__jumpToLatest-true.light.png` |
| loadingOlder=false, jumpToLatest=false | dark | `ChatThread/loadingOlder-false__jumpToLatest-false.dark.png` |
| loadingOlder=false, jumpToLatest=false | light | `ChatThread/loadingOlder-false__jumpToLatest-false.light.png` |
| activity=agents | dark | `ChatThread/activity-agents.dark.png` |
| activity=agents | light | `ChatThread/activity-agents.light.png` |
| activity=collapsed | dark | `ChatThread/activity-collapsed.dark.png` |
| activity=collapsed | light | `ChatThread/activity-collapsed.light.png` |

## Shared components

- **RequestCard** (platform=desk, theme={{theme}}, request-mode={{requestMode}}, on-terminal={{toTerminal}})

## Token

`--accent`, `--danger`, `--elevation-overlay`, `--elevation-rest`, `--fg`, `--fg-muted`, `--fg-on-primary`, `--fg-subtle`, `--fill-faint`, `--fill-primary`, `--fill-regular`, `--font-mono`, `--font-sans`, `--line`, `--line-hair`, `--radius-bubble`, `--radius-capsule`, `--radius-card`, `--radius-inner`, `--radius-row`, `--status-active`, `--status-done`, `--surface-card`, `--surface-float`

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
  - each `{{tools}}` as `t`
    - button aria-expanded=“false” type=“button”
      - svg
      - if `{{t.isCmd}}`
        - svg
      - if `{{t.isFile}}`
        - svg
      - if `{{t.isThink}}`
        - svg
      - “{{t.label}}”
      - “{{t.summary}}”
      - if `{{t.ok}}`
  - p “All four sub-tickets are done:”
  - ul
    - each `{{tickets}}` as `k`
      - li
        - “{{k.id}}”
        - “{{k.name}}”
  - p “Ready to tick SIGO-13 acceptance in the issue tracker. Android verified only up to the pairing page; observing, take control and input not yet tested on a real device.”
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
- if `{{hasActivity}}`
  - section aria-label=“Running”
    - button aria-expanded=“{{activityOpenAttr}}” type=“button”
      - “Working”
      - “1 m 02 s · 3.2k tokens”
      - “{{agentsLabel}}”
      - svg
    - if `{{activityOpen}}`
      - each `{{agents}}` as `a`
        - button aria-label=“{{a.label}}” type=“button”
          - svg
          - “{{a.type}}”
          - “{{a.task}}”
          - “{{a.meta}}”
- if `{{showRequest}}`
  - component **RequestCard**
- if `{{hasComposer}}`
  - label
    - “Message claude”
    - textarea placeholder=“Message claude; sending takes control”
  - button aria-label=“Send” type=“button”
    - svg
  - “⏎ Send · ⇧⏎ New line · Input goes to the same terminal”

## Copy

### Template

- “Loading earlier messages”
- “New conversation”
- “New conversation · 10:12”
- “Wrap up SIGO-13: merge the remaining sub-tickets, run check, then tick acceptance in the issue tracker.”
- “SIGO-22 merged into the integration branch”
- “5a993123”
- “. Standards and Spec reviews are running in parallel.”
- “All four sub-tickets are done:”
- “Ready to tick SIGO-13 acceptance in the issue tracker. Android verified only up to the pairing page; observing, take control and input not yet tested on a real device.”
- “3 new messages”
- “Loading conversation”
- “Try again”
- “Open in terminal”
- “Running”
- “Working”
- “1 m 02 s · 3.2k tokens”
- “Message claude”
- “Message claude; sending takes control”
- “Send”
- “⏎ Send · ⇧⏎ New line · Input goes to the same terminal”

### Script (default data and state-switched copy)

- “No conversation yet”
- “Messages you send here start one in this terminal.”
- “Chat isn't available for this terminal”
- “Claude Code 2.3.0 is newer than this version of Sigo supports. The terminal view still works.”
- “Couldn't load this conversation”
- “Reading the transcript failed. The terminal is unaffected.”
- “Explore”
- “Find every record kind Claude Code writes to transcripts”
- “Explore, running 2 minutes 14 seconds, 18.4k tokens, 9 tools”
- “Review”
- “Check ChatThread against its board”
- “Review, running 48 seconds, 6.1k tokens, 4 tools”
- “pnpm check”
- “lint ✓ · types ✓ · boundaries ✓ · 412 passed”
- “Read”
- “docs/agents/acceptance.md · 128 lines”
- “Thinking · 12 s”
- “SIGO-19”
- “mobile forms”
- “SIGO-20”
- “mobile overlays”
- “SIGO-21”
- “mobile display”
- “SIGO-22”
