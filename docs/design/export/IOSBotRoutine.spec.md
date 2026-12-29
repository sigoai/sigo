<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# iOS · Bot Routine (IOSBotRoutine)

- Source: [IOSBotRoutine.dc.html](../IOSBotRoutine.dc.html)
- Source hash: `sha256:baf5d9d97bf6a0d7`
- Page title: iOS · Bot Routine
- Group: iOS
- Preview size: 390 × 844
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `platform` | enum | ios / android | "ios" |
| `view` | enum | reports / working / needsYou / failed / failedRestart / waitsModel / waitsComputer / waitsTurn / late / superseded / empty / condition / webhook / webhookUnsigned / webhookNew / off / offInterval / offFailures / offCondition / long / loading / loadingLong | "reports" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| platform=ios, view=reports / working / needsYou / failed / failedRestart / waitsModel / waitsComputer / waitsTurn / late / superseded / empty / condition / webhook / webhookUnsigned / webhookNew / off / offInterval / offFailures / offCondition / long / loading / loadingLong | ios | not-started | 0 |
| platform=android, view=reports / working / needsYou / failed / failedRestart / waitsModel / waitsComputer / waitsTurn / late / superseded / empty / condition / webhook / webhookUnsigned / webhookNew / off / offInterval / offFailures / offCondition / long / loading / loadingLong | android | not-started | 0 |

State screenshots (run `pnpm design:render IOSBotRoutine` into `docs/design/export/IOSBotRoutine/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| platform=ios, view=reports | dark | `IOSBotRoutine/platform-ios__view-reports.dark.png` |
| platform=ios, view=reports | light | `IOSBotRoutine/platform-ios__view-reports.light.png` |
| platform=ios, view=working | dark | `IOSBotRoutine/platform-ios__view-working.dark.png` |
| platform=ios, view=working | light | `IOSBotRoutine/platform-ios__view-working.light.png` |
| platform=ios, view=needsYou | dark | `IOSBotRoutine/platform-ios__view-needsYou.dark.png` |
| platform=ios, view=needsYou | light | `IOSBotRoutine/platform-ios__view-needsYou.light.png` |
| platform=ios, view=failed | dark | `IOSBotRoutine/platform-ios__view-failed.dark.png` |
| platform=ios, view=failed | light | `IOSBotRoutine/platform-ios__view-failed.light.png` |
| platform=ios, view=failedRestart | dark | `IOSBotRoutine/platform-ios__view-failedRestart.dark.png` |
| platform=ios, view=failedRestart | light | `IOSBotRoutine/platform-ios__view-failedRestart.light.png` |
| platform=ios, view=waitsModel | dark | `IOSBotRoutine/platform-ios__view-waitsModel.dark.png` |
| platform=ios, view=waitsModel | light | `IOSBotRoutine/platform-ios__view-waitsModel.light.png` |
| platform=ios, view=waitsComputer | dark | `IOSBotRoutine/platform-ios__view-waitsComputer.dark.png` |
| platform=ios, view=waitsComputer | light | `IOSBotRoutine/platform-ios__view-waitsComputer.light.png` |
| platform=ios, view=waitsTurn | dark | `IOSBotRoutine/platform-ios__view-waitsTurn.dark.png` |
| platform=ios, view=waitsTurn | light | `IOSBotRoutine/platform-ios__view-waitsTurn.light.png` |
| platform=ios, view=late | dark | `IOSBotRoutine/platform-ios__view-late.dark.png` |
| platform=ios, view=late | light | `IOSBotRoutine/platform-ios__view-late.light.png` |
| platform=ios, view=superseded | dark | `IOSBotRoutine/platform-ios__view-superseded.dark.png` |
| platform=ios, view=superseded | light | `IOSBotRoutine/platform-ios__view-superseded.light.png` |
| platform=ios, view=empty | dark | `IOSBotRoutine/platform-ios__view-empty.dark.png` |
| platform=ios, view=empty | light | `IOSBotRoutine/platform-ios__view-empty.light.png` |
| platform=ios, view=condition | dark | `IOSBotRoutine/platform-ios__view-condition.dark.png` |
| platform=ios, view=condition | light | `IOSBotRoutine/platform-ios__view-condition.light.png` |
| platform=ios, view=webhook | dark | `IOSBotRoutine/platform-ios__view-webhook.dark.png` |
| platform=ios, view=webhook | light | `IOSBotRoutine/platform-ios__view-webhook.light.png` |
| platform=ios, view=webhookUnsigned | dark | `IOSBotRoutine/platform-ios__view-webhookUnsigned.dark.png` |
| platform=ios, view=webhookUnsigned | light | `IOSBotRoutine/platform-ios__view-webhookUnsigned.light.png` |
| platform=ios, view=webhookNew | dark | `IOSBotRoutine/platform-ios__view-webhookNew.dark.png` |
| platform=ios, view=webhookNew | light | `IOSBotRoutine/platform-ios__view-webhookNew.light.png` |
| platform=ios, view=off | dark | `IOSBotRoutine/platform-ios__view-off.dark.png` |
| platform=ios, view=off | light | `IOSBotRoutine/platform-ios__view-off.light.png` |
| platform=ios, view=offInterval | dark | `IOSBotRoutine/platform-ios__view-offInterval.dark.png` |
| platform=ios, view=offInterval | light | `IOSBotRoutine/platform-ios__view-offInterval.light.png` |
| platform=ios, view=offFailures | dark | `IOSBotRoutine/platform-ios__view-offFailures.dark.png` |
| platform=ios, view=offFailures | light | `IOSBotRoutine/platform-ios__view-offFailures.light.png` |
| platform=ios, view=offCondition | dark | `IOSBotRoutine/platform-ios__view-offCondition.dark.png` |
| platform=ios, view=offCondition | light | `IOSBotRoutine/platform-ios__view-offCondition.light.png` |
| platform=ios, view=long | dark | `IOSBotRoutine/platform-ios__view-long.dark.png` |
| platform=ios, view=long | light | `IOSBotRoutine/platform-ios__view-long.light.png` |
| platform=ios, view=loading | dark | `IOSBotRoutine/platform-ios__view-loading.dark.png` |
| platform=ios, view=loading | light | `IOSBotRoutine/platform-ios__view-loading.light.png` |
| platform=ios, view=loadingLong | dark | `IOSBotRoutine/platform-ios__view-loadingLong.dark.png` |
| platform=ios, view=loadingLong | light | `IOSBotRoutine/platform-ios__view-loadingLong.light.png` |
| platform=android, view=reports | dark | `IOSBotRoutine/platform-android__view-reports.dark.png` |
| platform=android, view=reports | light | `IOSBotRoutine/platform-android__view-reports.light.png` |
| platform=android, view=working | dark | `IOSBotRoutine/platform-android__view-working.dark.png` |
| platform=android, view=working | light | `IOSBotRoutine/platform-android__view-working.light.png` |
| platform=android, view=needsYou | dark | `IOSBotRoutine/platform-android__view-needsYou.dark.png` |
| platform=android, view=needsYou | light | `IOSBotRoutine/platform-android__view-needsYou.light.png` |
| platform=android, view=failed | dark | `IOSBotRoutine/platform-android__view-failed.dark.png` |
| platform=android, view=failed | light | `IOSBotRoutine/platform-android__view-failed.light.png` |
| platform=android, view=failedRestart | dark | `IOSBotRoutine/platform-android__view-failedRestart.dark.png` |
| platform=android, view=failedRestart | light | `IOSBotRoutine/platform-android__view-failedRestart.light.png` |
| platform=android, view=waitsModel | dark | `IOSBotRoutine/platform-android__view-waitsModel.dark.png` |
| platform=android, view=waitsModel | light | `IOSBotRoutine/platform-android__view-waitsModel.light.png` |
| platform=android, view=waitsComputer | dark | `IOSBotRoutine/platform-android__view-waitsComputer.dark.png` |
| platform=android, view=waitsComputer | light | `IOSBotRoutine/platform-android__view-waitsComputer.light.png` |
| platform=android, view=waitsTurn | dark | `IOSBotRoutine/platform-android__view-waitsTurn.dark.png` |
| platform=android, view=waitsTurn | light | `IOSBotRoutine/platform-android__view-waitsTurn.light.png` |
| platform=android, view=late | dark | `IOSBotRoutine/platform-android__view-late.dark.png` |
| platform=android, view=late | light | `IOSBotRoutine/platform-android__view-late.light.png` |
| platform=android, view=superseded | dark | `IOSBotRoutine/platform-android__view-superseded.dark.png` |
| platform=android, view=superseded | light | `IOSBotRoutine/platform-android__view-superseded.light.png` |
| platform=android, view=empty | dark | `IOSBotRoutine/platform-android__view-empty.dark.png` |
| platform=android, view=empty | light | `IOSBotRoutine/platform-android__view-empty.light.png` |
| platform=android, view=condition | dark | `IOSBotRoutine/platform-android__view-condition.dark.png` |
| platform=android, view=condition | light | `IOSBotRoutine/platform-android__view-condition.light.png` |
| platform=android, view=webhook | dark | `IOSBotRoutine/platform-android__view-webhook.dark.png` |
| platform=android, view=webhook | light | `IOSBotRoutine/platform-android__view-webhook.light.png` |
| platform=android, view=webhookUnsigned | dark | `IOSBotRoutine/platform-android__view-webhookUnsigned.dark.png` |
| platform=android, view=webhookUnsigned | light | `IOSBotRoutine/platform-android__view-webhookUnsigned.light.png` |
| platform=android, view=webhookNew | dark | `IOSBotRoutine/platform-android__view-webhookNew.dark.png` |
| platform=android, view=webhookNew | light | `IOSBotRoutine/platform-android__view-webhookNew.light.png` |
| platform=android, view=off | dark | `IOSBotRoutine/platform-android__view-off.dark.png` |
| platform=android, view=off | light | `IOSBotRoutine/platform-android__view-off.light.png` |
| platform=android, view=offInterval | dark | `IOSBotRoutine/platform-android__view-offInterval.dark.png` |
| platform=android, view=offInterval | light | `IOSBotRoutine/platform-android__view-offInterval.light.png` |
| platform=android, view=offFailures | dark | `IOSBotRoutine/platform-android__view-offFailures.dark.png` |
| platform=android, view=offFailures | light | `IOSBotRoutine/platform-android__view-offFailures.light.png` |
| platform=android, view=offCondition | dark | `IOSBotRoutine/platform-android__view-offCondition.dark.png` |
| platform=android, view=offCondition | light | `IOSBotRoutine/platform-android__view-offCondition.light.png` |
| platform=android, view=long | dark | `IOSBotRoutine/platform-android__view-long.dark.png` |
| platform=android, view=long | light | `IOSBotRoutine/platform-android__view-long.light.png` |
| platform=android, view=loading | dark | `IOSBotRoutine/platform-android__view-loading.dark.png` |
| platform=android, view=loading | light | `IOSBotRoutine/platform-android__view-loading.light.png` |
| platform=android, view=loadingLong | dark | `IOSBotRoutine/platform-android__view-loadingLong.dark.png` |
| platform=android, view=loadingLong | light | `IOSBotRoutine/platform-android__view-loadingLong.light.png` |

## Shared components

- **StateMark** (theme={{theme}}, platform={{platform}}, state={{t.sign}}, size=18)

## Token

`--danger`, `--fg`, `--fg-muted`, `--fill-regular`, `--fill-strong`, `--fill-switch-`, `--fill-switch-thumb`, `--line-glass`, `--line-glass-highlight`, `--line-hair`, `--surface-card`, `--surface-glass`, `--surface-grouped`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- main aria-label=“{{name}}”
  - if `{{whole}}`
    - p “{{whole}}”
  - “{{trigger}}”
  - button role=“switch” aria-label=“{{name}}” aria-checked=“{{toggle.on}}” type=“button”
  - if `{{off}}`
    - div role=“status”
      - p “{{off.text}}”
      - if `{{off.button}}`
        - button type=“button” “{{off.button}}”
  - section aria-label=“Instructions”
    - h2 “Instructions”
    - p “{{instructions}}”
    - p “To change it, tell Iris.”
  - section aria-label=“What happened”
    - h2 “What happened”
    - if `{{empty}}`
      - p “{{empty}}”
    - if `{{bars}}`
      - each `{{bars}}` as `b`
    - if `{{times}}`
      - each `{{times}}` as `t`
        - button aria-label=“{{t.label}}” type=“button”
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
  - if `{{start.note}}`
    - p “{{start.note}}”
  - button type=“button” “Start now”
  - header aria-label=“Navigation bar”
    - a aria-label=“Back” → IOSBotChat
      - if `{{ios}}`
        - svg
      - if `{{android}}`
        - svg
    - h1 “{{name}}”
    - “{{place}}”

## Copy

### Template

- “Instructions”
- “To change it, tell Iris.”
- “What happened”
- “·”
- “Start now”
- “Navigation bar”
- “Back”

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
- “It needs something to watch first.”
- “Iris on MacBook Pro”
- “· offline”
- “When CI fails in acme-app”
- “When CI fails”
- “When another service calls it, with a signature”
- “When another service calls it, without a signature. Iris only proposes a Task then, and you start it.”
- “Every minute”
- “Weekdays at 9:00”
- “Weekdays at 9:00. Next: tomorrow”
- “Turned off because it was set to every minute. Five minutes is the shortest.”
- “Write to Iris”
- “Turned off because it failed five times in a row. Sign in to Sentry again, then turn it on.”
- “Turned off because there is nothing to watch: acme-app is no longer on MacBook Pro.”
- “Nothing yet.”
- “Nothing yet. It starts tomorrow at 9:00, or now if you press Start now.”
- “Nothing yet. It starts with the first call.”
- “Uses the last call, from today,”
