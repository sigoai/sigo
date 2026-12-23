<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Component · BotDecisionCard bot decision card (BotDecisionCard)

- Source: [BotDecisionCard.dc.html](../BotDecisionCard.dc.html)
- Source hash: `sha256:cf9dcd9870371208`
- Page title: Component · Bot decision card
- Group: Shared components
- Preview size: 640 × 1000
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `platform` | enum | desk / ios | "desk" |
| `kind` | enum | question / guardrail / delivery / failed / setting | "delivery" |
| `state` | enum | open / resolved / resolvedElsewhere / stale | "open" |
| `preview` | enum | ready / unavailable / asleep | "ready" |
| `viewer` | enum | owner / reviewer / teammate | "owner" |
| `cause` | enum | task / model / interrupted | "task" |
| `focused` | boolean | true / false | false |
| `item` | data | — | — |
| `taskId` | data | — | — |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| platform=desk, kind=guardrail / delivery, state=open, focused=true / false | desktop | partial | 0 |
| platform=desk, kind=question / guardrail / delivery / failed / setting, state=open, cause=task | desktop | partial | 0 |
| platform=desk, kind=guardrail / delivery, state=resolved / resolvedElsewhere / stale, viewer=owner | desktop | partial | 0 |
| platform=desk, kind=delivery, state=open, preview=ready / unavailable / asleep, viewer=owner | desktop | partial | 0 |
| platform=desk, kind=delivery, state=open, preview=ready, viewer=reviewer / teammate | desktop | not-started | 0 |
| platform=ios, kind=question / guardrail / delivery / failed / setting, state=open, cause=task | ios | partial | 0 |
| platform=ios, kind=guardrail / delivery, state=resolved / resolvedElsewhere / stale, viewer=owner | ios | partial | 0 |
| platform=ios, kind=delivery, state=open, preview=ready / unavailable / asleep, viewer=owner | ios | partial | 0 |
| platform=ios, kind=delivery, state=open, preview=ready, viewer=reviewer / teammate | ios | not-started | 0 |
| platform=desk, kind=failed, state=open, cause=model / interrupted | desktop | partial | 1 |
| platform=ios, kind=failed, state=open, cause=model / interrupted | ios | partial | 1 |

State screenshots (run `pnpm design:render BotDecisionCard` into `docs/design/export/BotDecisionCard/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| platform=desk, kind=guardrail, state=open, focused=true | dark | `BotDecisionCard/platform-desk__kind-guardrail__state-open__focused-true.dark.png` |
| platform=desk, kind=guardrail, state=open, focused=true | light | `BotDecisionCard/platform-desk__kind-guardrail__state-open__focused-true.light.png` |
| platform=desk, kind=guardrail, state=open, focused=false | dark | `BotDecisionCard/platform-desk__kind-guardrail__state-open__focused-false.dark.png` |
| platform=desk, kind=guardrail, state=open, focused=false | light | `BotDecisionCard/platform-desk__kind-guardrail__state-open__focused-false.light.png` |
| platform=desk, kind=delivery, state=open, focused=true | dark | `BotDecisionCard/platform-desk__kind-delivery__state-open__focused-true.dark.png` |
| platform=desk, kind=delivery, state=open, focused=true | light | `BotDecisionCard/platform-desk__kind-delivery__state-open__focused-true.light.png` |
| platform=desk, kind=delivery, state=open, focused=false | dark | `BotDecisionCard/platform-desk__kind-delivery__state-open__focused-false.dark.png` |
| platform=desk, kind=delivery, state=open, focused=false | light | `BotDecisionCard/platform-desk__kind-delivery__state-open__focused-false.light.png` |
| platform=desk, kind=question, state=open, cause=task | dark | `BotDecisionCard/platform-desk__kind-question__state-open__cause-task.dark.png` |
| platform=desk, kind=question, state=open, cause=task | light | `BotDecisionCard/platform-desk__kind-question__state-open__cause-task.light.png` |
| platform=desk, kind=guardrail, state=open, cause=task | dark | `BotDecisionCard/platform-desk__kind-guardrail__state-open__cause-task.dark.png` |
| platform=desk, kind=guardrail, state=open, cause=task | light | `BotDecisionCard/platform-desk__kind-guardrail__state-open__cause-task.light.png` |
| platform=desk, kind=delivery, state=open, cause=task | dark | `BotDecisionCard/platform-desk__kind-delivery__state-open__cause-task.dark.png` |
| platform=desk, kind=delivery, state=open, cause=task | light | `BotDecisionCard/platform-desk__kind-delivery__state-open__cause-task.light.png` |
| platform=desk, kind=failed, state=open, cause=task | dark | `BotDecisionCard/platform-desk__kind-failed__state-open__cause-task.dark.png` |
| platform=desk, kind=failed, state=open, cause=task | light | `BotDecisionCard/platform-desk__kind-failed__state-open__cause-task.light.png` |
| platform=desk, kind=setting, state=open, cause=task | dark | `BotDecisionCard/platform-desk__kind-setting__state-open__cause-task.dark.png` |
| platform=desk, kind=setting, state=open, cause=task | light | `BotDecisionCard/platform-desk__kind-setting__state-open__cause-task.light.png` |
| platform=desk, kind=guardrail, state=resolved, viewer=owner | dark | `BotDecisionCard/platform-desk__kind-guardrail__state-resolved__viewer-owner.dark.png` |
| platform=desk, kind=guardrail, state=resolved, viewer=owner | light | `BotDecisionCard/platform-desk__kind-guardrail__state-resolved__viewer-owner.light.png` |
| platform=desk, kind=guardrail, state=resolvedElsewhere, viewer=owner | dark | `BotDecisionCard/platform-desk__kind-guardrail__state-resolvedElsewhere__viewer-owner.dark.png` |
| platform=desk, kind=guardrail, state=resolvedElsewhere, viewer=owner | light | `BotDecisionCard/platform-desk__kind-guardrail__state-resolvedElsewhere__viewer-owner.light.png` |
| platform=desk, kind=guardrail, state=stale, viewer=owner | dark | `BotDecisionCard/platform-desk__kind-guardrail__state-stale__viewer-owner.dark.png` |
| platform=desk, kind=guardrail, state=stale, viewer=owner | light | `BotDecisionCard/platform-desk__kind-guardrail__state-stale__viewer-owner.light.png` |
| platform=desk, kind=delivery, state=resolved, viewer=owner | dark | `BotDecisionCard/platform-desk__kind-delivery__state-resolved__viewer-owner.dark.png` |
| platform=desk, kind=delivery, state=resolved, viewer=owner | light | `BotDecisionCard/platform-desk__kind-delivery__state-resolved__viewer-owner.light.png` |
| platform=desk, kind=delivery, state=resolvedElsewhere, viewer=owner | dark | `BotDecisionCard/platform-desk__kind-delivery__state-resolvedElsewhere__viewer-owner.dark.png` |
| platform=desk, kind=delivery, state=resolvedElsewhere, viewer=owner | light | `BotDecisionCard/platform-desk__kind-delivery__state-resolvedElsewhere__viewer-owner.light.png` |
| platform=desk, kind=delivery, state=stale, viewer=owner | dark | `BotDecisionCard/platform-desk__kind-delivery__state-stale__viewer-owner.dark.png` |
| platform=desk, kind=delivery, state=stale, viewer=owner | light | `BotDecisionCard/platform-desk__kind-delivery__state-stale__viewer-owner.light.png` |
| platform=desk, kind=delivery, state=open, preview=ready, viewer=owner | dark | `BotDecisionCard/platform-desk__kind-delivery__state-open__preview-ready__viewer-owner.dark.png` |
| platform=desk, kind=delivery, state=open, preview=ready, viewer=owner | light | `BotDecisionCard/platform-desk__kind-delivery__state-open__preview-ready__viewer-owner.light.png` |
| platform=desk, kind=delivery, state=open, preview=unavailable, viewer=owner | dark | `BotDecisionCard/platform-desk__kind-delivery__state-open__preview-unavailable__viewer-owner.dark.png` |
| platform=desk, kind=delivery, state=open, preview=unavailable, viewer=owner | light | `BotDecisionCard/platform-desk__kind-delivery__state-open__preview-unavailable__viewer-owner.light.png` |
| platform=desk, kind=delivery, state=open, preview=asleep, viewer=owner | dark | `BotDecisionCard/platform-desk__kind-delivery__state-open__preview-asleep__viewer-owner.dark.png` |
| platform=desk, kind=delivery, state=open, preview=asleep, viewer=owner | light | `BotDecisionCard/platform-desk__kind-delivery__state-open__preview-asleep__viewer-owner.light.png` |
| platform=desk, kind=delivery, state=open, preview=ready, viewer=reviewer | dark | `BotDecisionCard/platform-desk__kind-delivery__state-open__preview-ready__viewer-reviewer.dark.png` |
| platform=desk, kind=delivery, state=open, preview=ready, viewer=reviewer | light | `BotDecisionCard/platform-desk__kind-delivery__state-open__preview-ready__viewer-reviewer.light.png` |
| platform=desk, kind=delivery, state=open, preview=ready, viewer=teammate | dark | `BotDecisionCard/platform-desk__kind-delivery__state-open__preview-ready__viewer-teammate.dark.png` |
| platform=desk, kind=delivery, state=open, preview=ready, viewer=teammate | light | `BotDecisionCard/platform-desk__kind-delivery__state-open__preview-ready__viewer-teammate.light.png` |
| platform=ios, kind=question, state=open, cause=task | dark | `BotDecisionCard/platform-ios__kind-question__state-open__cause-task.dark.png` |
| platform=ios, kind=question, state=open, cause=task | light | `BotDecisionCard/platform-ios__kind-question__state-open__cause-task.light.png` |
| platform=ios, kind=guardrail, state=open, cause=task | dark | `BotDecisionCard/platform-ios__kind-guardrail__state-open__cause-task.dark.png` |
| platform=ios, kind=guardrail, state=open, cause=task | light | `BotDecisionCard/platform-ios__kind-guardrail__state-open__cause-task.light.png` |
| platform=ios, kind=delivery, state=open, cause=task | dark | `BotDecisionCard/platform-ios__kind-delivery__state-open__cause-task.dark.png` |
| platform=ios, kind=delivery, state=open, cause=task | light | `BotDecisionCard/platform-ios__kind-delivery__state-open__cause-task.light.png` |
| platform=ios, kind=failed, state=open, cause=task | dark | `BotDecisionCard/platform-ios__kind-failed__state-open__cause-task.dark.png` |
| platform=ios, kind=failed, state=open, cause=task | light | `BotDecisionCard/platform-ios__kind-failed__state-open__cause-task.light.png` |
| platform=ios, kind=setting, state=open, cause=task | dark | `BotDecisionCard/platform-ios__kind-setting__state-open__cause-task.dark.png` |
| platform=ios, kind=setting, state=open, cause=task | light | `BotDecisionCard/platform-ios__kind-setting__state-open__cause-task.light.png` |
| platform=ios, kind=guardrail, state=resolved, viewer=owner | dark | `BotDecisionCard/platform-ios__kind-guardrail__state-resolved__viewer-owner.dark.png` |
| platform=ios, kind=guardrail, state=resolved, viewer=owner | light | `BotDecisionCard/platform-ios__kind-guardrail__state-resolved__viewer-owner.light.png` |
| platform=ios, kind=guardrail, state=resolvedElsewhere, viewer=owner | dark | `BotDecisionCard/platform-ios__kind-guardrail__state-resolvedElsewhere__viewer-owner.dark.png` |
| platform=ios, kind=guardrail, state=resolvedElsewhere, viewer=owner | light | `BotDecisionCard/platform-ios__kind-guardrail__state-resolvedElsewhere__viewer-owner.light.png` |
| platform=ios, kind=guardrail, state=stale, viewer=owner | dark | `BotDecisionCard/platform-ios__kind-guardrail__state-stale__viewer-owner.dark.png` |
| platform=ios, kind=guardrail, state=stale, viewer=owner | light | `BotDecisionCard/platform-ios__kind-guardrail__state-stale__viewer-owner.light.png` |
| platform=ios, kind=delivery, state=resolved, viewer=owner | dark | `BotDecisionCard/platform-ios__kind-delivery__state-resolved__viewer-owner.dark.png` |
| platform=ios, kind=delivery, state=resolved, viewer=owner | light | `BotDecisionCard/platform-ios__kind-delivery__state-resolved__viewer-owner.light.png` |
| platform=ios, kind=delivery, state=resolvedElsewhere, viewer=owner | dark | `BotDecisionCard/platform-ios__kind-delivery__state-resolvedElsewhere__viewer-owner.dark.png` |
| platform=ios, kind=delivery, state=resolvedElsewhere, viewer=owner | light | `BotDecisionCard/platform-ios__kind-delivery__state-resolvedElsewhere__viewer-owner.light.png` |
| platform=ios, kind=delivery, state=stale, viewer=owner | dark | `BotDecisionCard/platform-ios__kind-delivery__state-stale__viewer-owner.dark.png` |
| platform=ios, kind=delivery, state=stale, viewer=owner | light | `BotDecisionCard/platform-ios__kind-delivery__state-stale__viewer-owner.light.png` |
| platform=ios, kind=delivery, state=open, preview=ready, viewer=owner | dark | `BotDecisionCard/platform-ios__kind-delivery__state-open__preview-ready__viewer-owner.dark.png` |
| platform=ios, kind=delivery, state=open, preview=ready, viewer=owner | light | `BotDecisionCard/platform-ios__kind-delivery__state-open__preview-ready__viewer-owner.light.png` |
| platform=ios, kind=delivery, state=open, preview=unavailable, viewer=owner | dark | `BotDecisionCard/platform-ios__kind-delivery__state-open__preview-unavailable__viewer-owner.dark.png` |
| platform=ios, kind=delivery, state=open, preview=unavailable, viewer=owner | light | `BotDecisionCard/platform-ios__kind-delivery__state-open__preview-unavailable__viewer-owner.light.png` |
| platform=ios, kind=delivery, state=open, preview=asleep, viewer=owner | dark | `BotDecisionCard/platform-ios__kind-delivery__state-open__preview-asleep__viewer-owner.dark.png` |
| platform=ios, kind=delivery, state=open, preview=asleep, viewer=owner | light | `BotDecisionCard/platform-ios__kind-delivery__state-open__preview-asleep__viewer-owner.light.png` |
| platform=ios, kind=delivery, state=open, preview=ready, viewer=reviewer | dark | `BotDecisionCard/platform-ios__kind-delivery__state-open__preview-ready__viewer-reviewer.dark.png` |
| platform=ios, kind=delivery, state=open, preview=ready, viewer=reviewer | light | `BotDecisionCard/platform-ios__kind-delivery__state-open__preview-ready__viewer-reviewer.light.png` |
| platform=ios, kind=delivery, state=open, preview=ready, viewer=teammate | dark | `BotDecisionCard/platform-ios__kind-delivery__state-open__preview-ready__viewer-teammate.dark.png` |
| platform=ios, kind=delivery, state=open, preview=ready, viewer=teammate | light | `BotDecisionCard/platform-ios__kind-delivery__state-open__preview-ready__viewer-teammate.light.png` |
| platform=desk, kind=failed, state=open, cause=model | dark | `BotDecisionCard/platform-desk__kind-failed__state-open__cause-model.dark.png` |
| platform=desk, kind=failed, state=open, cause=model | light | `BotDecisionCard/platform-desk__kind-failed__state-open__cause-model.light.png` |
| platform=desk, kind=failed, state=open, cause=interrupted | dark | `BotDecisionCard/platform-desk__kind-failed__state-open__cause-interrupted.dark.png` |
| platform=desk, kind=failed, state=open, cause=interrupted | light | `BotDecisionCard/platform-desk__kind-failed__state-open__cause-interrupted.light.png` |
| platform=ios, kind=failed, state=open, cause=model | dark | `BotDecisionCard/platform-ios__kind-failed__state-open__cause-model.dark.png` |
| platform=ios, kind=failed, state=open, cause=model | light | `BotDecisionCard/platform-ios__kind-failed__state-open__cause-model.light.png` |
| platform=ios, kind=failed, state=open, cause=interrupted | dark | `BotDecisionCard/platform-ios__kind-failed__state-open__cause-interrupted.dark.png` |
| platform=ios, kind=failed, state=open, cause=interrupted | light | `BotDecisionCard/platform-ios__kind-failed__state-open__cause-interrupted.light.png` |

## Shared components

Does not reference shared components.

## Token

`--accent`, `--accent-dim`, `--danger`, `--fg`, `--fg-diff-added`, `--fg-diff-removed`, `--fg-disabled`, `--fg-muted`, `--fg-on-primary`, `--fg-subtle`, `--fg-terminal`, `--fg-terminal-dim`, `--fill-chip`, `--fill-faint`, `--fill-key`, `--fill-primary`, `--fill-regular`, `--fill-segment`, `--fill-strong`, `--font-mono`, `--font-sans`, `--line-control`, `--line-focus`, `--line-hair`, `--radius-capsule`, `--radius-card`, `--radius-inner`, `--radius-row`, `--radius-tile`, `--status-attention`, `--status-attention-dim`, `--status-attention-ring`, `--status-done`, `--surface-card`, `--surface-card-dim`, `--surface-ground`, `--surface-terminal`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- section aria-label=“{{ariaLabel}}”
  - if `{{isLine}}`
    - if `{{isElsewhere}}`
      - svg
    - if `{{isResolved}}`
      - svg
    - “{{lineText}}”
    - “{{task}}”
    - “{{lineTime}}”
  - if `{{isFull}}`
    - header
      - if `{{isQuestion}}`
        - svg
      - if `{{isGuardrail}}`
        - svg
      - if `{{isDelivery}}`
        - svg
      - if `{{isFailed}}`
        - svg
      - if `{{isSetting}}`
        - svg
      - “{{kindLabel}}”
      - “{{task}}”
      - h3 “{{title}}”
      - if `{{hasDiff}}`
        - “+142”
        - “−38”
      - “{{meta}}”
      - if `{{hasTerminal}}`
        - button type=“button”
          - svg
          - “Open terminal”
    - if `{{isStale}}`
      - p
        - svg
        - “{{staleNote}}”
    - if `{{isQuestion}}`
      - p “Chrome also fails intermittently on repro. Fix only Safari this time, or both?”
      - div role=“group” aria-label=“Quick options”
        - each `{{options}}` as `o`
          - button type=“button”
            - “{{o.key}}”
            - “{{o.text}}”
    - if `{{isGuardrail}}`
      - “Trigger rule”
      - “Production writes need your approval”
      - “Will run”
      - pre “psql "$PROD_DATABASE_URL" -f migrations/0312_orders_idx.sql”
      - “On cloud-1 · lock under 2 s expected · passed on staging”
    - if `{{isDelivery}}`
      - ul
        - each `{{summary}}` as `m`
          - li “{{m}}”
      - section aria-label=“Acceptance criteria”
        - h4
          - “Acceptance criteria”
          - “2 / 3 verified”
        - each `{{criteria}}` as `c`
          - if `{{c.pass}}`
            - svg role=“img” aria-label=“Met”
          - if `{{c.open}}`
            - svg role=“img” aria-label=“Unverified”
          - “{{c.text}}”
          - “{{c.note}}”
      - section aria-label=“Checks”
        - each `{{checks}}` as `k` “{{k}}”
      - section aria-label=“QA screenshots and recordings”
        - each `{{shots}}` as `q`
          - button aria-label=“{{q.label}}” type=“button”
            - if `{{q.video}}`
              - svg
            - “{{q.label}}”
      - section aria-label=“Live preview”
        - if `{{previewReady}}`
          - svg
          - “Live preview · pay-41”
          - “End-to-end encrypted, opens only on your trusted devices”
          - button type=“button” “Open preview”
        - if `{{previewPrivate}}`
          - svg
          - “Live preview private to Leen's MacBook”
          - “Review the published screenshots, recording, and PR instead”
        - if `{{previewUnavailable}}`
          - svg
          - “Not previewable”
          - “This change only touches build scripts; no runnable web service”
        - if `{{previewAsleep}}`
          - svg
          - “Preview asleep”
          - “Cloud computer idle for 30 min; wakes in about 5 s”
          - button type=“button” “Wake and preview”
      - section aria-label=“Changes”
        - h4
          - “Changes”
          - “6 files”
        - each `{{changes}}` as `f`
          - a → MainChanges
            - “{{f.path}}”
            - “+{{f.add}}”
            - “−{{f.del}}”
        - a → MainChanges “3 more files”
    - if `{{isModelFailure}}`
      - p “Codex exited with code 1 before its first reply. Nothing was changed.”
      - section aria-label=“Last output”
        - h4 “Last output from codex”
        - pre “{{causeOutput}}”
      - p “Retry sends your last message again. If it keeps failing, switch Iris to another model.”
    - if `{{isInterrupted}}`
      - p “Sigo restarted on MacBook Pro while Iris was answering, so this message was not finished.”
      - “Linear ENG-215: checkout total rounds wrong for JPY; take a look”
      - p “Iris does not rerun it on its own, because it may have already run tools. Retry sends it again.”
    - if `{{isTaskFailed}}`
      - p
        - “Build fails in SSR with”
        - code “ERR_REQUIRE_ESM”
        - “, from vite-plugin-pwa 0.19.”
      - section aria-label=“Tried so far”
        - h4 “Tried so far”
        - each `{{tried}}` as `t` “{{t}}”
      - a
        - svg
        - “runs/44/build.log · line 218”
    - if `{{isSetting}}`
      - if `{{isRepo}}`
        - p “Bind a repo first; branches and PRs are opened only here. Recommended: the repo of the current Space.”
        - svg
        - “zio-314/sigo”
        - “Current Space · MacBook Pro”
        - button type=“button” “Change…”
      - if `{{isConnect}}`
        - p “Issues → PRs need to know where to pick up work. Connect one now; add more in chat anytime.”
        - each `{{services}}` as `v`
          - “{{v.letter}}”
          - “{{v.name}}”
          - “{{v.note}}”
          - if `{{v.connected}}`
            - svg
            - “Connected”
          - if `{{v.canConnect}}`
            - button type=“button” “Connect”
    - footer
      - button type=“button”
        - svg
        - “Reply”
      - if `{{isTeammate}}` “{{waitingNote}}”
      - each `{{actions}}` as `b`
        - button type=“button”
          - “{{b.label}}”
          - if `{{b.hasKbd}}`
            - kbd “⌘⏎”

## Copy

### Template

- “+142”
- “−38”
- “Open terminal”
- “Chrome also fails intermittently on repro. Fix only Safari this time, or both?”
- “Quick options”
- “Trigger rule”
- “Production writes need your approval”
- “Will run”
- “psql "$PROD_DATABASE_URL" -f migrations/0312_orders_idx.sql”
- “On cloud-1 · lock under 2 s expected · passed on staging”
- “Acceptance criteria”
- “2 / 3 verified”
- “Met”
- “Unverified”
- “Checks”
- “QA screenshots and recordings”
- “Live preview”
- “Live preview · pay-41”
- “End-to-end encrypted, opens only on your trusted devices”
- “Open preview”
- “Live preview private to Leen's MacBook”
- “Review the published screenshots, recording, and PR instead”
- “Not previewable”
- “This change only touches build scripts; no runnable web service”
- “Preview asleep”
- “Cloud computer idle for 30 min; wakes in about 5 s”
- “Wake and preview”
- “Changes”
- “6 files”
- “+{{f.add}}”
- “−{{f.del}}”
- “3 more files”
- “Codex exited with code 1 before its first reply. Nothing was changed.”
- “Last output”
- “Last output from codex”
- “Retry sends your last message again. If it keeps failing, switch Iris to another model.”
- “Sigo restarted on MacBook Pro while Iris was answering, so this message was not finished.”
- “Linear ENG-215: checkout total rounds wrong for JPY; take a look”
- “Iris does not rerun it on its own, because it may have already run tools. Retry sends it again.”
- “Build fails in SSR with”
- “ERR_REQUIRE_ESM”
- “, from vite-plugin-pwa 0.19.”
- “Tried so far”
- “runs/44/build.log · line 218”
- “Bind a repo first; branches and PRs are opened only here. Recommended: the repo of the current Space.”
- “zio-314/sigo”
- “Current Space · MacBook Pro”
- “Change…”
- “Issues → PRs need to know where to pick up work. Connect one now; add more in chat anytime.”
- “Connected”
- “Connect”
- “Reply”
- “⌘⏎”

### Script (default data and state-switched copy)

- “Meta+Enter”
- “Open terminal”
- “Decline with note…”
- “Approve”
- “Request changes…”
- “Accept”
- “Open model settings”
- “Retry”
- “Dismiss”
- “Cancel task”
- “Try another approach…”
- “Later”
- “Done”
- “Bind”
- “Question”
- “PAY-41”
- “Fix Safari pay click”
- “waiting 3 min”
- “Guardrail · needs approval”
- “ZIO-43”
- “Add index to orders table”
- “waiting 1 min”
- “To review”
- “Revision r2 · 18m elapsed”
- “Error”
- “Codex stopped before answering”
- “Turn ended”
- “Your message was interrupted”
- “Not answered”
- “Failed”
- “ZIO-44”
- “Upgrade vite to 7.2”
- “Stopped after 2 retries”
- “Setting”
- “Connect services”
- “Bind repo”
- “You replied: fix Safari only, Chrome in a separate task”
- “You approved migration 0312”
- “You accepted revision r2 · merge PR #10812 on GitHub”
- “You retried the message”
- “You cancelled the task”
- “Connected GitHub Issues”
- “Bound zio-314/sigo”
- “Replied on iPhone: fix Safari only”
- “Approved migration 0312 on iPhone”
- “Accepted revision r2 on iPhone”
- “Retried on iPhone”
- “Cancelled the task in Inbox”
- “Connected GitHub Issues on iPhone”
- “Bound zio-314/sigo on iPhone”
- “Stale request · task PAY-41 was cancelled by you”
- “Stale request · migration 0312 was run manually by someone else”
- “Superseded by r3 · review the new revision”
- “Stale request · a newer message already went through”
- “Stale request · Iris changed dependency versions; task resumed”
- “Stale request · already changed in Bot settings”
- “G”
- “GitHub Issues”
- “Issues assigned to this Bot are picked up automatically”
- “L”
- “Linear”
- “Tasks with the bot label are picked up automatically”
- “Superseded”
- “Stale request”
- “Waiting for Mei's review”
- “Fix Safari only, Chrome in a separate task”
- “Fix both together”
- “Hold off until I check the logs”
- “Trigger on pointerup instead of click, bypassing the Safari click delay”
- “Make the pay button keyboard-reachable (Enter / Space)”
- “Add two e2e tests: one for Safari, one for Chrome”
- “Safari 17: the pay window opens within 300 ms of a click”
- “Chrome and Firefox behavior unchanged”
- “VoiceOver reads the button label and price”
- “needs your check”
- “Unit tests 412 passed”
- “e2e 18 passed”
- “CI passed”
- “Safari · pay page”
- “Chrome · pay page”
- “Recording 0:42”
- “Retried 2 times, same error”
- “Cleared node_modules and reinstalled, same error”
- “Pinned the plugin to 0.20-beta; type check fails”
