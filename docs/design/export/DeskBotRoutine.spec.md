<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · Bot Routine (DeskBotRoutine)

- Source: [DeskBotRoutine.dc.html](../DeskBotRoutine.dc.html)
- Source hash: `sha256:772e844ef30b932e`
- Page title: Desktop · Bot Routine
- Group: Desktop / Web
- Preview size: 348 × 900
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `view` | enum | reports / working / needsYou / failed / failedRestart / waitsModel / waitsComputer / waitsTurn / late / superseded / empty / condition / webhook / webhookUnsigned / webhookNew / off / offInterval / offFailures / offCondition / long / loading / loadingLong / editWebhook / editWebhookSigned / editSchedule | "reports" |
| `open` | data | — | — |
| `bare` | data | — | — |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| view=reports / working / needsYou / failed / failedRestart / waitsModel / waitsComputer / waitsTurn / late / superseded / empty / condition / webhook / webhookUnsigned / webhookNew / off / offInterval / offFailures / offCondition / long / loading / loadingLong | desktop | not-started | 0 |
| view=editWebhook / editWebhookSigned / editSchedule | desktop | not-started | 0 |
| view=reports / working / needsYou / failed / failedRestart / waitsModel / waitsComputer / waitsTurn / late / superseded / empty / condition / webhook / webhookUnsigned / webhookNew / off / offInterval / offFailures / offCondition / long / loading / loadingLong | web | not-started | 0 |
| view=editWebhook / editWebhookSigned / editSchedule | web | not-started | 0 |

State screenshots (run `pnpm design:render DeskBotRoutine` into `docs/design/export/DeskBotRoutine/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| view=reports | dark | `DeskBotRoutine/view-reports.dark.png` |
| view=reports | light | `DeskBotRoutine/view-reports.light.png` |
| view=working | dark | `DeskBotRoutine/view-working.dark.png` |
| view=working | light | `DeskBotRoutine/view-working.light.png` |
| view=needsYou | dark | `DeskBotRoutine/view-needsYou.dark.png` |
| view=needsYou | light | `DeskBotRoutine/view-needsYou.light.png` |
| view=failed | dark | `DeskBotRoutine/view-failed.dark.png` |
| view=failed | light | `DeskBotRoutine/view-failed.light.png` |
| view=failedRestart | dark | `DeskBotRoutine/view-failedRestart.dark.png` |
| view=failedRestart | light | `DeskBotRoutine/view-failedRestart.light.png` |
| view=waitsModel | dark | `DeskBotRoutine/view-waitsModel.dark.png` |
| view=waitsModel | light | `DeskBotRoutine/view-waitsModel.light.png` |
| view=waitsComputer | dark | `DeskBotRoutine/view-waitsComputer.dark.png` |
| view=waitsComputer | light | `DeskBotRoutine/view-waitsComputer.light.png` |
| view=waitsTurn | dark | `DeskBotRoutine/view-waitsTurn.dark.png` |
| view=waitsTurn | light | `DeskBotRoutine/view-waitsTurn.light.png` |
| view=late | dark | `DeskBotRoutine/view-late.dark.png` |
| view=late | light | `DeskBotRoutine/view-late.light.png` |
| view=superseded | dark | `DeskBotRoutine/view-superseded.dark.png` |
| view=superseded | light | `DeskBotRoutine/view-superseded.light.png` |
| view=empty | dark | `DeskBotRoutine/view-empty.dark.png` |
| view=empty | light | `DeskBotRoutine/view-empty.light.png` |
| view=condition | dark | `DeskBotRoutine/view-condition.dark.png` |
| view=condition | light | `DeskBotRoutine/view-condition.light.png` |
| view=webhook | dark | `DeskBotRoutine/view-webhook.dark.png` |
| view=webhook | light | `DeskBotRoutine/view-webhook.light.png` |
| view=webhookUnsigned | dark | `DeskBotRoutine/view-webhookUnsigned.dark.png` |
| view=webhookUnsigned | light | `DeskBotRoutine/view-webhookUnsigned.light.png` |
| view=webhookNew | dark | `DeskBotRoutine/view-webhookNew.dark.png` |
| view=webhookNew | light | `DeskBotRoutine/view-webhookNew.light.png` |
| view=off | dark | `DeskBotRoutine/view-off.dark.png` |
| view=off | light | `DeskBotRoutine/view-off.light.png` |
| view=offInterval | dark | `DeskBotRoutine/view-offInterval.dark.png` |
| view=offInterval | light | `DeskBotRoutine/view-offInterval.light.png` |
| view=offFailures | dark | `DeskBotRoutine/view-offFailures.dark.png` |
| view=offFailures | light | `DeskBotRoutine/view-offFailures.light.png` |
| view=offCondition | dark | `DeskBotRoutine/view-offCondition.dark.png` |
| view=offCondition | light | `DeskBotRoutine/view-offCondition.light.png` |
| view=long | dark | `DeskBotRoutine/view-long.dark.png` |
| view=long | light | `DeskBotRoutine/view-long.light.png` |
| view=loading | dark | `DeskBotRoutine/view-loading.dark.png` |
| view=loading | light | `DeskBotRoutine/view-loading.light.png` |
| view=loadingLong | dark | `DeskBotRoutine/view-loadingLong.dark.png` |
| view=loadingLong | light | `DeskBotRoutine/view-loadingLong.light.png` |
| view=editWebhook | dark | `DeskBotRoutine/view-editWebhook.dark.png` |
| view=editWebhook | light | `DeskBotRoutine/view-editWebhook.light.png` |
| view=editWebhookSigned | dark | `DeskBotRoutine/view-editWebhookSigned.dark.png` |
| view=editWebhookSigned | light | `DeskBotRoutine/view-editWebhookSigned.light.png` |
| view=editSchedule | dark | `DeskBotRoutine/view-editSchedule.dark.png` |
| view=editSchedule | light | `DeskBotRoutine/view-editSchedule.light.png` |

## Shared components

- **StateMark** (theme={{theme}}, platform=desk, state={{t.sign}}, size=14)

## Token

`--danger`, `--elevation-rest`, `--fg`, `--fg-disabled`, `--fg-muted`, `--fg-on-primary`, `--fg-subtle`, `--fill-faint`, `--fill-hover`, `--fill-primary`, `--fill-regular`, `--fill-selected`, `--fill-switch-`, `--fill-switch-thumb`, `--font-mono`, `--font-sans`, `--line`, `--line-hair`, `--line-well`, `--radius-capsule`, `--radius-card`, `--radius-row`, `--surface-ground`, `--surface-pane`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- aside aria-label=“{{label}}”
  - header
    - button aria-label=“{{back}}” type=“button”
      - svg
    - h2 “{{title}}”
    - if `{{page}}`
      - button aria-label=“More for {{name}}” type=“button”
        - svg
    - button aria-label=“Close” type=“button”
      - svg
  - if `{{page}}`
    - h3 “{{name}}”
    - button role=“switch” aria-label=“{{name}}” aria-checked=“{{toggle.on}}” type=“button”
    - p “{{page.trigger}}”
    - if `{{page.off}}`
      - div role=“status”
        - p “{{page.off.text}}”
        - button type=“button” “{{page.off.button}}”
    - section aria-label=“Instructions”
      - h4 “Instructions”
      - p “{{page.instructions}}”
      - if `{{page.long}}`
        - button aria-expanded=“false” type=“button” “Show all”
    - button type=“button” “{{page.start.text}}”
    - button type=“button” “Edit…”
    - if `{{page.start.note}}`
      - p “{{page.start.note}}”
    - section aria-label=“What happened”
      - h4 “What happened”
      - if `{{page.bars}}`
        - each `{{page.bars}}` as `b`
      - if `{{page.empty}}`
        - p “{{page.empty}}”
      - each `{{page.times}}` as `t`
        - button aria-label=“{{t.label}}” aria-current=“{{t.current}}” type=“button”
          - “{{t.text}}”
          - if `{{t.word}}`
            - “{{t.word}}”
            - “·”
          - “{{t.when}}”
          - if `{{t.sign}}`
            - component **StateMark**
        - if `{{t.why}}`
          - p “{{t.why}}”
          - if `{{t.button}}`
            - button type=“button” “{{t.button}}”
  - if `{{form}}`
    - label
      - “Name”
      - span role=“textbox” “{{name}}”
    - div role=“group” aria-label=“Starts”
      - “Starts”
      - div role=“radiogroup” aria-label=“What starts it”
        - each `{{form.kinds}}` as `k`
          - button role=“radio” aria-checked=“{{k.on}}” type=“button” “{{k.name}}”
    - if `{{form.schedule}}`
      - div role=“group” aria-label=“How often”
        - “How often”
        - span role=“combobox” aria-label=“Repeat” aria-expanded=“false”
          - “Every few minutes”
          - svg
        - span role=“textbox” aria-label=“Minutes” “1”
        - span role=“alert” “Five minutes is the shortest. Write 5 or more.”
    - if `{{form.webhook}}`
      - div role=“group” aria-label=“Signature”
        - label
          - “Signature header, optional”
          - span role=“textbox” “{{form.webhook.header}}”
        - label
          - “Signing secret, optional”
          - span role=“textbox” “{{form.webhook.secret}}”
        - p “{{form.webhook.note}}”
    - label
      - “Instructions”
      - span role=“textbox” “{{form.instructions}}”
    - div role=“group” aria-label=“Notices”
      - “Notices”
      - “At most every”
      - span role=“textbox” aria-label=“Minutes between notices” “60”
      - “minutes”
    - button type=“button” “Cancel”
    - button type=“button” “Save”

## Copy

### Template

- “More for {{name}}”
- “Close”
- “Instructions”
- “Show all”
- “Edit…”
- “What happened”
- “·”
- “Name”
- “Starts”
- “What starts it”
- “How often”
- “Repeat”
- “Every few minutes”
- “Minutes”
- “1”
- “Five minutes is the shortest. Write 5 or more.”
- “Signature”
- “Signature header, optional”
- “Signing secret, optional”
- “Notices”
- “At most every”
- “Minutes between notices”
- “60”
- “minutes”
- “Cancel”
- “Save”

### Script (default data and state-switched copy)

- “Compare the new errors in Sentry with the open Tasks of Payments and say what is missing”
- “Look into failed payouts”
- “Tell me when CI fails”
- “Check Sentry for new errors”
- “Look at what is new in Sentry since the last time, for acme-app only. Leave out errors that come from old browsers. If one is small and clear, start a Task for it and give it to an agent. If it is large, tell me what you would do first and wait. Group what belongs together, and say how many customers it hit. If it has to do with payments, tell me before anything else.”
- “Find out why the payout failed. If it is our fault, start a Task for the fix.”
- “Read the log and tell me which change broke it.”
- “Look at what is new in Sentry since the last time. If an error is small and clear, start a Task for it.”
- “Nothing to report”
- “Failed”
- “The sign-in to Sentry has expired”
- “One new error since yesterday: the page fails when a cart has no address.”
- “Today, 9:00”
- “Yesterday, 9:00”
- “Two new errors, both from the coupon field.”
- “Dec 21, 9:00”
- “Dec 18, 9:00”
- “One new error: the receipt page is empty in German.”
- “Dec 17, 9:00”
- “The payout to Nordwind failed because its bank account is closed. No fix is needed.”
- “Today, 8:52”
- “Two payouts failed at the same second. I started a Task for it.”
- “Dec 21, 16:20”
- “Still waiting for MacBook Pro”
- “What happened is kept there”
- “Check that it is awake and online.”
- “Try again”
- “Iris is working on it”
- “Today, 9:39”
- “Save a line in MEMORY.md?”
- “Needs you”
- “Sign in again, then press Start now or wait for tomorrow.”
- “Reconnect”
- “MacBook Pro restarted three times while Iris worked on it”
- “Nothing was reported. What Iris had already done stays.”
- “Waits for a model”
- “Since today, 9:00”
- “DeepSeek rejected the key. This starts by itself as soon as the model works.”
- “Open Models”
- “Waits for MacBook Pro”
- “The computer is offline. Wake it or turn it on, and this starts by itself, once.”
- “Waits for its turn”
- “Iris is busy in three other conversations. This starts by itself when one of them is done.”
- “Today, 9:38 instead of 9:00”
- “A newer one took its place”
- “Its question no longer needs your answer.”
- “It was still waiting to start.”
- “The test for the coupon field broke it, in the change that Mei merged at 8:30.”
- “Today, 8:47”
- “Dec 18, 15:12”
- “Start a Task for the two payouts that failed?”
- “Today, 9:12”
- “Dec 21, 8:47”
- “Three new errors, all about payments: the page fails when a cart has no address, and twice when a coupon is removed.”
- “Iris is on it now.”
- “Iris needs a model first.”
- “MacBook Pro does not answer yet.”
- “MacBook Pro is offline.”
- “It starts by itself in a moment.”
- “It uses the last call, and there has not been one yet. Send one from the other service first.”
- “Choose what to watch first.”
- “When CI fails in acme-app”
- “When CI fails”
- “When another service calls it, with a signature”
- “When another service calls it, without a signature. Iris only proposes a Task then, and you start it.”
- “Every minute”
- “Weekdays at 9:00”
- “Weekdays at 9:00. Next: tomorrow”
- “Turned off because it was set to every minute. Five minutes is the shortest.”
- “Change the time…”
- “Turned off because it failed five times in a row. Sign in to Sentry again, then turn it on.”
- “Turned off because there is nothing to watch: acme-app is no longer on MacBook Pro.”
- “Choose repository…”
- “Start now”
- “Uses the last call, from today,”
- “Nothing yet.”
- “Nothing yet. It starts tomorrow at 9:00, or now if you press Start now.”
- “Nothing yet. It starts with the first call.”
- “Edit Routine”
- “Routines”
- “Back to”
- “Back to Routines”
- “Schedule”
- “Condition”
- “Webhook”
- “For example x-hub-signature-256”
- “The secret the other service signs with”
- “Only calls with the right signature count, and Iris may start Tasks for them by itself. The secret stays on MacBook Pro.”
- “Without a signature, Iris only proposes a Task and you start it, because anyone who has the address can call it.”
