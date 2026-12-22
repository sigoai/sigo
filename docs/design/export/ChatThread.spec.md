<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Component · ChatThread desktop chat (ChatThread)

- Source: [ChatThread.dc.html](../ChatThread.dc.html)
- Source hash: `sha256:2837df0b6d4782fb`
- Page title: Component · Desk chat view
- Group: Shared components
- Preview size: 640 × 620
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `requestMode` | enum | options / question / terminal | "options" |
| `next` | enum | none / next / home | "none" |
| `status` | enum | open / sent / loading / notStarted / unavailable / error | "open" |
| `loadingOlder` | boolean | true / false | false |
| `jumpToLatest` | boolean | true / false | false |
| `activity` | enum | none / agents / collapsed | "none" |
| `plan` | enum | none / open / folded / done | "none" |
| `notice` | enum | none / stop / send / answer / setting | "none" |
| `onTerminal` | data | — | — |
| `bare` | data | — | — |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| requestMode=options / terminal, status=open, activity=none, plan=none | desktop | partial | 0 |
| status=loading / notStarted / unavailable / error | desktop | partial | 0 |
| status=sent | desktop | partial | 1 |
| jumpToLatest=true / false | desktop | partial | 0 |
| loadingOlder=true / false | desktop | partial | 0 |
| activity=agents | desktop | partial | 0 |
| activity=collapsed | desktop | partial | 0 |
| status=open, activity=collapsed, plan=open | desktop | partial | 0 |
| status=open, activity=none, requestMode=options, plan=folded | desktop | partial | 0 |
| status=open, activity=none, plan=done | desktop | implemented | 1 |
| status=open, activity=agents / collapsed, plan=none | desktop | partial | 0 |
| status=open, activity=agents, plan=done | desktop | partial | 0 |
| status=open, notice=none / stop / send / answer / setting | desktop | partial | 0 |
| next=none / next / home | desktop | not-started | 0 |
| requestMode=question | desktop | not-started | 0 |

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
| status=sent | dark | `ChatThread/status-sent.dark.png` |
| status=sent | light | `ChatThread/status-sent.light.png` |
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
| status=open, activity=agents, plan=none | dark | `ChatThread/status-open__activity-agents__plan-none.dark.png` |
| status=open, activity=agents, plan=none | light | `ChatThread/status-open__activity-agents__plan-none.light.png` |
| status=open, activity=collapsed, plan=none | dark | `ChatThread/status-open__activity-collapsed__plan-none.dark.png` |
| status=open, activity=collapsed, plan=none | light | `ChatThread/status-open__activity-collapsed__plan-none.light.png` |
| status=open, activity=agents, plan=done | dark | `ChatThread/status-open__activity-agents__plan-done.dark.png` |
| status=open, activity=agents, plan=done | light | `ChatThread/status-open__activity-agents__plan-done.light.png` |
| status=open, notice=none | dark | `ChatThread/status-open__notice-none.dark.png` |
| status=open, notice=none | light | `ChatThread/status-open__notice-none.light.png` |
| status=open, notice=stop | dark | `ChatThread/status-open__notice-stop.dark.png` |
| status=open, notice=stop | light | `ChatThread/status-open__notice-stop.light.png` |
| status=open, notice=send | dark | `ChatThread/status-open__notice-send.dark.png` |
| status=open, notice=send | light | `ChatThread/status-open__notice-send.light.png` |
| status=open, notice=answer | dark | `ChatThread/status-open__notice-answer.dark.png` |
| status=open, notice=answer | light | `ChatThread/status-open__notice-answer.light.png` |
| status=open, notice=setting | dark | `ChatThread/status-open__notice-setting.dark.png` |
| status=open, notice=setting | light | `ChatThread/status-open__notice-setting.light.png` |
| next=none | dark | `ChatThread/next-none.dark.png` |
| next=none | light | `ChatThread/next-none.light.png` |
| next=next | dark | `ChatThread/next-next.dark.png` |
| next=next | light | `ChatThread/next-next.light.png` |
| next=home | dark | `ChatThread/next-home.dark.png` |
| next=home | light | `ChatThread/next-home.light.png` |
| requestMode=question | dark | `ChatThread/requestMode-question.dark.png` |
| requestMode=question | light | `ChatThread/requestMode-question.light.png` |

## Shared components

- **RequestCard** (platform=desk, theme={{theme}}, request-mode=options, on-terminal={{toTerminal}})
- **RequestCard** (platform=desk, theme={{theme}}, request-mode={{requestMode}}, on-terminal={{toTerminal}})

## Token

`--accent`, `--danger`, `--elevation-composer`, `--elevation-overlay`, `--fg`, `--fg-diff-added`, `--fg-diff-removed`, `--fg-muted`, `--fg-on-primary`, `--fg-subtle`, `--fill-faint`, `--fill-primary`, `--fill-regular`, `--font-mono`, `--font-sans`, `--line`, `--line-hair`, `--radius-bubble`, `--radius-capsule`, `--radius-card`, `--radius-inner`, `--radius-panel`, `--radius-row`, `--status-attention`, `--status-done`, `--surface-card`, `--surface-float`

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
    - “Ran 2 commands, read 3 files, edited 2 files”
    - svg
  - p “All four sub-tickets are done:”
  - ul
    - each `{{tickets}}` as `k`
      - li “{{k.id}}: {{k.name}}”
  - if `{{planDone}}`
    - button aria-expanded=“false” type=“button”
      - “Completed 4 tasks”
      - svg
  - p “Ready to tick SIGO-13 acceptance in the issue tracker. Android verified only up to the pairing page; observing, take control and input not yet tested on a real device.”
  - if `{{planDone}}`
    - section aria-label=“Files changed in this turn”
      - “Edited 2 files”
      - “+18”
      - “−4”
      - button type=“button” “Undo”
      - button type=“button” “View changes”
      - each `{{changedFiles}}` as `c`
        - button aria-label=“{{c.label}}” type=“button”
          - “{{c.name}}”
          - “{{c.dir}}”
          - “+{{c.add}}”
          - “−{{c.del}}”
  - if `{{planOpen}}`
    - “Queued”
    - “Also add a CHANGELOG entry when you're done.”
  - if `{{hasLive}}`
    - section aria-label=“Running”
      - button aria-expanded=“{{activityOpenAttr}}” type=“button”
        - svg
        - “{{step}}”
        - “{{liveFacts}}”
        - svg
      - if `{{activityOpen}}`
        - each `{{runCalls}}` as `c`
          - button aria-expanded=“false” type=“button”
            - “{{c.verb}}”
            - “{{c.what}}”
            - svg
        - each `{{bgStarted}}` as `a`
          - button aria-label=“{{a.label}}” aria-expanded=“false” type=“button”
            - “Started in background”
            - “{{a.type}} · {{a.task}}”
            - svg
  - if `{{jumpToLatest}}`
    - button type=“button”
      - svg
      - “3 new messages”
- if `{{isLoading}}`
  - div role=“status” aria-label=“Loading conversation”
- if `{{isSent}}`
  - “Why does a message I send here take a few seconds to show up?”
  - section aria-label=“Running”
    - svg
    - “Thinking”
    - “0s”
- if `{{hasNotice}}`
  - section role=“status” aria-label=“{{notice.title}}”
    - if `{{isNotStarted}}`
      - img
      - “What should we work on?”
      - “Claude Code”
      - svg
      - “sigo”
      - svg
      - “feat/sigo-13”
      - button type=“button”
        - “/”
        - “Commands and skills”
      - button type=“button”
        - “@”
        - “Files and folders”
    - if `{{isProblem}}`
      - if `{{isUnavailable}}`
        - svg
      - if `{{isError}}`
        - svg
      - “{{notice.title}}”
      - “{{notice.body}}”
      - if `{{isError}}`
        - code “ENOENT: no such file or directory, open '~/.claude/projects/-Users-me-sigo/4f1c9e2a.jsonl'”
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
- if `{{bgOpen}}`
  - section aria-label=“Background work”
    - ul
      - each `{{bgItems}}` as `b`
        - li
          - button aria-label=“{{b.label}}” type=“button”
            - “{{b.name}}”
            - “{{b.desc}}”
            - “{{b.meta}}”
            - svg
            - svg
            - svg
            - “{{b.latest}}”
          - button aria-label=“Dismiss {{b.name}}” type=“button” title=“Dismiss”
            - svg
- if `{{bgFolded}}`
  - section aria-label=“Background work”
    - button aria-expanded=“false” type=“button”
      - “{{bgSummary}}”
      - svg
      - svg
- if `{{hasNext}}`
  - div role=“group” aria-label=“Next step”
    - if `{{askShort}}`
      - component **RequestCard**
    - each `{{nextSteps}}` as `n`
      - button type=“button”
        - if `{{n.dot}}`
          - span role=“img” aria-label=“Needs you”
        - “{{n.label}}”
        - “{{n.key}}”
- if `{{hasActionNotice}}`
  - div role=“alert”
    - svg
    - “{{actionNotice}}”
    - button type=“button” “Open in terminal”
    - button aria-label=“Dismiss” type=“button”
      - svg
- if `{{hasComposer}}`
  - if `{{showRequest}}`
    - component **RequestCard**
  - button aria-label=“Add image or file” type=“button”
    - svg
  - label
    - “Message Claude Code”
    - textarea placeholder=“{{placeholder}}”
  - button aria-label=“Send” type=“button” title=“Send (⏎) · New line (⇧⏎)”
    - svg
  - div role=“group” aria-label=“Claude Code settings”
    - each `{{controls}}` as `c`
      - button aria-label=“{{c.aria}}” aria-expanded=“false” type=“button” title=“{{c.title}}”
        - “{{c.label}}”
        - svg
  - button aria-label=“Usage: 5-hour 34%, weekly 12%” type=“button”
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
- “Ran 2 commands, read 3 files, edited 2 files”
- “All four sub-tickets are done:”
- “{{k.id}}: {{k.name}}”
- “Completed 4 tasks”
- “Ready to tick SIGO-13 acceptance in the issue tracker. Android verified only up to the pairing page; observing, take control and input not yet tested on a real device.”
- “Files changed in this turn”
- “Edited 2 files”
- “+18”
- “−4”
- “Undo”
- “View changes”
- “+{{c.add}}”
- “−{{c.del}}”
- “Queued”
- “Also add a CHANGELOG entry when you're done.”
- “Running”
- “Started in background”
- “{{a.type}} · {{a.task}}”
- “3 new messages”
- “Loading conversation”
- “Why does a message I send here take a few seconds to show up?”
- “Thinking”
- “0s”
- “What should we work on?”
- “Claude Code”
- “~/Documents/GitHub/sigo”
- “sigo”
- “feat/sigo-13”
- “/”
- “Commands and skills”
- “@”
- “Files and folders”
- “ENOENT: no such file or directory, open '~/.claude/projects/-Users-me-sigo/4f1c9e2a.jsonl'”
- “Try again”
- “Open in terminal”
- “Tasks”
- “Tasks {{planCount}}”
- “· {{curTask}}”
- “Background work”
- “Dismiss {{b.name}}”
- “Dismiss”
- “Next step”
- “Needs you”
- “Add image or file”
- “Message Claude Code”
- “Send”
- “Send (⏎) · New line (⇧⏎)”
- “Claude Code settings”
- “Usage: 5-hour 34%, weekly 12%”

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
- “Chat isn't available for this terminal”
- “Claude Code 2.3.0 is newer than this Sigo supports. The terminal still works.”
- “Couldn't load this conversation”
- “Reading the transcript failed. The terminal is unaffected.”
- “Stop didn't take effect: the agent is still working.”
- “Could not confirm the message reached the terminal. Check it before sending again.”
- “Could not confirm the answer reached the terminal. Check the terminal first.”
- “The agent didn't take that setting.”
- “M2 4a2 2 0 1 0 4 0a2 2 0 1 0-4 0M2 12a2 2 0 1 0 4 0a2 2 0 1 0-4 0M10 12a2 2 0 1 0 4 0a2 2 0 1 0-4 0M4 6v4M6 12h4M5.4 5.4L10.6 10.6”
- “M3.5 2.5h9a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2h-9a2 2 0 0 1-2-2v-7a2 2 0 0 1 2-2zM4.5 6l2 2-2 2M8.5 10h3”
- “M1.5 8h3l2-4.5 3 9 2-4.5h3”
- “Redesign Bot settings board”
- “running 6 minutes 34 seconds, 41 tools”
- “Bash sed -n 20,30p docs/design/DeskBotChat.dc.html”
- “Explore”
- “Find every record kind Claude Code writes to transcripts”
- “running 2 minutes 14 seconds, 9 tools”
- “Read contexts/conversations/src/claude-transcript.ts”
- “Command”
- “Run the full check”
- “Finished · 8m 12s”
- “finished after 8 minutes 12 seconds”
- “pnpm check”
- “Monitor”
- “Watch the gallery build for errors”
- “Failed”
- “error TS2322: Type 'string' is not assignable to type 'ChatToolStatus'.”
- “. Open transcript”
- “data:image/svg+xml;base64,PHN2ZyBoZWlnaHQ9IjFlbSIgc3R5bGU9ImZsZXg6bm9uZTtsaW5lLWhlaWdodDoxIiB2aWV3Qm94PSIwIDAgMjQgMjQiIHdpZHRoPSIxZW0iIHhtbG5zPSJodHRwOi8vd3d3LnczLm9yZy8yMDAwL3N2ZyI+PHRpdGxlPkNsYXVkZSBDb2RlPC90aXRsZT48cGF0aCBjbGlwLXJ1bGU9ImV2ZW5vZGQiIGQ9Ik0yMC45OTggMTAuOTQ5SDI0djMuMTAyaC0zdjMuMDI4aC0xLjQ4N1YyMEgxOHYtMi45MjFoLTEuNDg3VjIwSDE1di0yLjkyMUg5VjIwSDcuNDg4di0yLjkyMUg2VjIwSDQuNDg3di0yLjkyMUgzVjE0LjA1SDBWMTAuOTVoM1Y1aDE3Ljk5OHY1Ljk0OXpNNiAxMC45NDloMS40ODhWOC4xMDJINnYyLjg0N3ptMTAuNTEgMEgxOFY4LjEwMmgtMS40OXYyLjg0N3oiIGZpbGw9IiNEOTc3NTciIGZpbGwtcnVsZT0iZXZlbm9kZCI+PC9wYXRoPjwvc3ZnPg==”
- “Model”
- “Opus 5.5”
- “Effort”
- “High”
- “Read”
- “Searched”
- “1m 02s”
- “1m 02s · 4 agents”
- “8m 40s · 2 agents”
- “Started”
- “, running”
- “added,”
- “Next: Computer slowdown check”
- “⇧⌘J”
- “Back to Home”
- “⌘N”
- “Open a pull request”
- “Explain it to me”
- “Answer in the terminal to continue”
- “Pick an option to continue”
- “Message Claude Code”
- “Reading chat-thread.tsx”
- “Thinking”
- “Check ChatThread against its board”
- “SIGO-19”
- “mobile forms”
- “SIGO-20”
- “mobile overlays”
- “SIGO-21”
- “mobile display”
- “SIGO-22”
