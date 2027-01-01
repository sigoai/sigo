<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Component · BotBlocks what only a Bot's conversation has (BotBlocks)

- Source: [BotBlocks.dc.html](../BotBlocks.dc.html)
- Source hash: `sha256:3ac0bc2402e61f1b`
- Page title: Component · Bot blocks
- Group: Shared components
- Preview size: 680 × 240
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `platform` | enum | desk / ios / android | "desk" |
| `block` | enum | tasks / tasksMixed / task / taskWaits / taskAgain / taskFromRoutine / tasksStuck / routineMade / botAsked / botAnswered / botOffline / fromBot / fromRoutine / fromRoutines / startedSchedule / startedLate / startedCondition / startedWebhook / startedUnsigned / startedByYou / waitsTurn | "tasksMixed" |
| `bare` | data | — | — |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| platform=desk, block=tasks / task / taskWaits / taskAgain / tasksStuck | desktop | partial | 1 |
| platform=desk, block=tasksMixed / taskFromRoutine / botAsked / botAnswered / botOffline / fromBot / fromRoutine / fromRoutines / startedSchedule / startedLate / startedCondition / startedWebhook / startedUnsigned / startedByYou / routineMade | desktop | not-started | 0 |
| platform=desk, block=waitsTurn | desktop | implemented | 0 |
| platform=desk, block=tasks / task / taskWaits / taskAgain / tasksStuck | web | partial | 1 |
| platform=desk, block=tasksMixed / taskFromRoutine / botAsked / botAnswered / botOffline / fromBot / fromRoutine / fromRoutines / startedSchedule / startedLate / startedCondition / startedWebhook / startedUnsigned / startedByYou / routineMade | web | not-started | 0 |
| platform=desk, block=waitsTurn | web | partial | 0 |
| platform=ios, block=tasks / task / taskWaits / taskAgain / tasksStuck | ios | partial | 1 |
| platform=ios, block=tasksMixed / taskFromRoutine / botAsked / botAnswered / botOffline / fromBot / fromRoutine / fromRoutines / startedSchedule / startedLate / startedCondition / startedWebhook / startedUnsigned / startedByYou / routineMade | ios | not-started | 0 |
| platform=ios, block=waitsTurn | ios | partial | 0 |
| platform=android, block=tasks / task / taskWaits / taskAgain / tasksStuck | android | partial | 1 |
| platform=android, block=tasksMixed / taskFromRoutine / botAsked / botAnswered / botOffline / fromBot / fromRoutine / fromRoutines / startedSchedule / startedLate / startedCondition / startedWebhook / startedUnsigned / startedByYou / routineMade | android | not-started | 0 |
| platform=android, block=waitsTurn | android | partial | 0 |

State screenshots (run `pnpm design:render BotBlocks` into `docs/design/export/BotBlocks/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| platform=desk, block=tasks | dark | `BotBlocks/platform-desk__block-tasks.dark.png` |
| platform=desk, block=tasks | light | `BotBlocks/platform-desk__block-tasks.light.png` |
| platform=desk, block=task | dark | `BotBlocks/platform-desk__block-task.dark.png` |
| platform=desk, block=task | light | `BotBlocks/platform-desk__block-task.light.png` |
| platform=desk, block=taskWaits | dark | `BotBlocks/platform-desk__block-taskWaits.dark.png` |
| platform=desk, block=taskWaits | light | `BotBlocks/platform-desk__block-taskWaits.light.png` |
| platform=desk, block=taskAgain | dark | `BotBlocks/platform-desk__block-taskAgain.dark.png` |
| platform=desk, block=taskAgain | light | `BotBlocks/platform-desk__block-taskAgain.light.png` |
| platform=desk, block=tasksStuck | dark | `BotBlocks/platform-desk__block-tasksStuck.dark.png` |
| platform=desk, block=tasksStuck | light | `BotBlocks/platform-desk__block-tasksStuck.light.png` |
| platform=desk, block=tasksMixed | dark | `BotBlocks/platform-desk__block-tasksMixed.dark.png` |
| platform=desk, block=tasksMixed | light | `BotBlocks/platform-desk__block-tasksMixed.light.png` |
| platform=desk, block=taskFromRoutine | dark | `BotBlocks/platform-desk__block-taskFromRoutine.dark.png` |
| platform=desk, block=taskFromRoutine | light | `BotBlocks/platform-desk__block-taskFromRoutine.light.png` |
| platform=desk, block=botAsked | dark | `BotBlocks/platform-desk__block-botAsked.dark.png` |
| platform=desk, block=botAsked | light | `BotBlocks/platform-desk__block-botAsked.light.png` |
| platform=desk, block=botAnswered | dark | `BotBlocks/platform-desk__block-botAnswered.dark.png` |
| platform=desk, block=botAnswered | light | `BotBlocks/platform-desk__block-botAnswered.light.png` |
| platform=desk, block=botOffline | dark | `BotBlocks/platform-desk__block-botOffline.dark.png` |
| platform=desk, block=botOffline | light | `BotBlocks/platform-desk__block-botOffline.light.png` |
| platform=desk, block=fromBot | dark | `BotBlocks/platform-desk__block-fromBot.dark.png` |
| platform=desk, block=fromBot | light | `BotBlocks/platform-desk__block-fromBot.light.png` |
| platform=desk, block=fromRoutine | dark | `BotBlocks/platform-desk__block-fromRoutine.dark.png` |
| platform=desk, block=fromRoutine | light | `BotBlocks/platform-desk__block-fromRoutine.light.png` |
| platform=desk, block=fromRoutines | dark | `BotBlocks/platform-desk__block-fromRoutines.dark.png` |
| platform=desk, block=fromRoutines | light | `BotBlocks/platform-desk__block-fromRoutines.light.png` |
| platform=desk, block=startedSchedule | dark | `BotBlocks/platform-desk__block-startedSchedule.dark.png` |
| platform=desk, block=startedSchedule | light | `BotBlocks/platform-desk__block-startedSchedule.light.png` |
| platform=desk, block=startedLate | dark | `BotBlocks/platform-desk__block-startedLate.dark.png` |
| platform=desk, block=startedLate | light | `BotBlocks/platform-desk__block-startedLate.light.png` |
| platform=desk, block=startedCondition | dark | `BotBlocks/platform-desk__block-startedCondition.dark.png` |
| platform=desk, block=startedCondition | light | `BotBlocks/platform-desk__block-startedCondition.light.png` |
| platform=desk, block=startedWebhook | dark | `BotBlocks/platform-desk__block-startedWebhook.dark.png` |
| platform=desk, block=startedWebhook | light | `BotBlocks/platform-desk__block-startedWebhook.light.png` |
| platform=desk, block=startedUnsigned | dark | `BotBlocks/platform-desk__block-startedUnsigned.dark.png` |
| platform=desk, block=startedUnsigned | light | `BotBlocks/platform-desk__block-startedUnsigned.light.png` |
| platform=desk, block=startedByYou | dark | `BotBlocks/platform-desk__block-startedByYou.dark.png` |
| platform=desk, block=startedByYou | light | `BotBlocks/platform-desk__block-startedByYou.light.png` |
| platform=desk, block=routineMade | dark | `BotBlocks/platform-desk__block-routineMade.dark.png` |
| platform=desk, block=routineMade | light | `BotBlocks/platform-desk__block-routineMade.light.png` |
| platform=desk, block=waitsTurn | dark | `BotBlocks/platform-desk__block-waitsTurn.dark.png` |
| platform=desk, block=waitsTurn | light | `BotBlocks/platform-desk__block-waitsTurn.light.png` |
| platform=ios, block=tasks | dark | `BotBlocks/platform-ios__block-tasks.dark.png` |
| platform=ios, block=tasks | light | `BotBlocks/platform-ios__block-tasks.light.png` |
| platform=ios, block=task | dark | `BotBlocks/platform-ios__block-task.dark.png` |
| platform=ios, block=task | light | `BotBlocks/platform-ios__block-task.light.png` |
| platform=ios, block=taskWaits | dark | `BotBlocks/platform-ios__block-taskWaits.dark.png` |
| platform=ios, block=taskWaits | light | `BotBlocks/platform-ios__block-taskWaits.light.png` |
| platform=ios, block=taskAgain | dark | `BotBlocks/platform-ios__block-taskAgain.dark.png` |
| platform=ios, block=taskAgain | light | `BotBlocks/platform-ios__block-taskAgain.light.png` |
| platform=ios, block=tasksStuck | dark | `BotBlocks/platform-ios__block-tasksStuck.dark.png` |
| platform=ios, block=tasksStuck | light | `BotBlocks/platform-ios__block-tasksStuck.light.png` |
| platform=ios, block=tasksMixed | dark | `BotBlocks/platform-ios__block-tasksMixed.dark.png` |
| platform=ios, block=tasksMixed | light | `BotBlocks/platform-ios__block-tasksMixed.light.png` |
| platform=ios, block=taskFromRoutine | dark | `BotBlocks/platform-ios__block-taskFromRoutine.dark.png` |
| platform=ios, block=taskFromRoutine | light | `BotBlocks/platform-ios__block-taskFromRoutine.light.png` |
| platform=ios, block=botAsked | dark | `BotBlocks/platform-ios__block-botAsked.dark.png` |
| platform=ios, block=botAsked | light | `BotBlocks/platform-ios__block-botAsked.light.png` |
| platform=ios, block=botAnswered | dark | `BotBlocks/platform-ios__block-botAnswered.dark.png` |
| platform=ios, block=botAnswered | light | `BotBlocks/platform-ios__block-botAnswered.light.png` |
| platform=ios, block=botOffline | dark | `BotBlocks/platform-ios__block-botOffline.dark.png` |
| platform=ios, block=botOffline | light | `BotBlocks/platform-ios__block-botOffline.light.png` |
| platform=ios, block=fromBot | dark | `BotBlocks/platform-ios__block-fromBot.dark.png` |
| platform=ios, block=fromBot | light | `BotBlocks/platform-ios__block-fromBot.light.png` |
| platform=ios, block=fromRoutine | dark | `BotBlocks/platform-ios__block-fromRoutine.dark.png` |
| platform=ios, block=fromRoutine | light | `BotBlocks/platform-ios__block-fromRoutine.light.png` |
| platform=ios, block=fromRoutines | dark | `BotBlocks/platform-ios__block-fromRoutines.dark.png` |
| platform=ios, block=fromRoutines | light | `BotBlocks/platform-ios__block-fromRoutines.light.png` |
| platform=ios, block=startedSchedule | dark | `BotBlocks/platform-ios__block-startedSchedule.dark.png` |
| platform=ios, block=startedSchedule | light | `BotBlocks/platform-ios__block-startedSchedule.light.png` |
| platform=ios, block=startedLate | dark | `BotBlocks/platform-ios__block-startedLate.dark.png` |
| platform=ios, block=startedLate | light | `BotBlocks/platform-ios__block-startedLate.light.png` |
| platform=ios, block=startedCondition | dark | `BotBlocks/platform-ios__block-startedCondition.dark.png` |
| platform=ios, block=startedCondition | light | `BotBlocks/platform-ios__block-startedCondition.light.png` |
| platform=ios, block=startedWebhook | dark | `BotBlocks/platform-ios__block-startedWebhook.dark.png` |
| platform=ios, block=startedWebhook | light | `BotBlocks/platform-ios__block-startedWebhook.light.png` |
| platform=ios, block=startedUnsigned | dark | `BotBlocks/platform-ios__block-startedUnsigned.dark.png` |
| platform=ios, block=startedUnsigned | light | `BotBlocks/platform-ios__block-startedUnsigned.light.png` |
| platform=ios, block=startedByYou | dark | `BotBlocks/platform-ios__block-startedByYou.dark.png` |
| platform=ios, block=startedByYou | light | `BotBlocks/platform-ios__block-startedByYou.light.png` |
| platform=ios, block=routineMade | dark | `BotBlocks/platform-ios__block-routineMade.dark.png` |
| platform=ios, block=routineMade | light | `BotBlocks/platform-ios__block-routineMade.light.png` |
| platform=ios, block=waitsTurn | dark | `BotBlocks/platform-ios__block-waitsTurn.dark.png` |
| platform=ios, block=waitsTurn | light | `BotBlocks/platform-ios__block-waitsTurn.light.png` |
| platform=android, block=tasks | dark | `BotBlocks/platform-android__block-tasks.dark.png` |
| platform=android, block=tasks | light | `BotBlocks/platform-android__block-tasks.light.png` |
| platform=android, block=task | dark | `BotBlocks/platform-android__block-task.dark.png` |
| platform=android, block=task | light | `BotBlocks/platform-android__block-task.light.png` |
| platform=android, block=taskWaits | dark | `BotBlocks/platform-android__block-taskWaits.dark.png` |
| platform=android, block=taskWaits | light | `BotBlocks/platform-android__block-taskWaits.light.png` |
| platform=android, block=taskAgain | dark | `BotBlocks/platform-android__block-taskAgain.dark.png` |
| platform=android, block=taskAgain | light | `BotBlocks/platform-android__block-taskAgain.light.png` |
| platform=android, block=tasksStuck | dark | `BotBlocks/platform-android__block-tasksStuck.dark.png` |
| platform=android, block=tasksStuck | light | `BotBlocks/platform-android__block-tasksStuck.light.png` |
| platform=android, block=tasksMixed | dark | `BotBlocks/platform-android__block-tasksMixed.dark.png` |
| platform=android, block=tasksMixed | light | `BotBlocks/platform-android__block-tasksMixed.light.png` |
| platform=android, block=taskFromRoutine | dark | `BotBlocks/platform-android__block-taskFromRoutine.dark.png` |
| platform=android, block=taskFromRoutine | light | `BotBlocks/platform-android__block-taskFromRoutine.light.png` |
| platform=android, block=botAsked | dark | `BotBlocks/platform-android__block-botAsked.dark.png` |
| platform=android, block=botAsked | light | `BotBlocks/platform-android__block-botAsked.light.png` |
| platform=android, block=botAnswered | dark | `BotBlocks/platform-android__block-botAnswered.dark.png` |
| platform=android, block=botAnswered | light | `BotBlocks/platform-android__block-botAnswered.light.png` |
| platform=android, block=botOffline | dark | `BotBlocks/platform-android__block-botOffline.dark.png` |
| platform=android, block=botOffline | light | `BotBlocks/platform-android__block-botOffline.light.png` |
| platform=android, block=fromBot | dark | `BotBlocks/platform-android__block-fromBot.dark.png` |
| platform=android, block=fromBot | light | `BotBlocks/platform-android__block-fromBot.light.png` |
| platform=android, block=fromRoutine | dark | `BotBlocks/platform-android__block-fromRoutine.dark.png` |
| platform=android, block=fromRoutine | light | `BotBlocks/platform-android__block-fromRoutine.light.png` |
| platform=android, block=fromRoutines | dark | `BotBlocks/platform-android__block-fromRoutines.dark.png` |
| platform=android, block=fromRoutines | light | `BotBlocks/platform-android__block-fromRoutines.light.png` |
| platform=android, block=startedSchedule | dark | `BotBlocks/platform-android__block-startedSchedule.dark.png` |
| platform=android, block=startedSchedule | light | `BotBlocks/platform-android__block-startedSchedule.light.png` |
| platform=android, block=startedLate | dark | `BotBlocks/platform-android__block-startedLate.dark.png` |
| platform=android, block=startedLate | light | `BotBlocks/platform-android__block-startedLate.light.png` |
| platform=android, block=startedCondition | dark | `BotBlocks/platform-android__block-startedCondition.dark.png` |
| platform=android, block=startedCondition | light | `BotBlocks/platform-android__block-startedCondition.light.png` |
| platform=android, block=startedWebhook | dark | `BotBlocks/platform-android__block-startedWebhook.dark.png` |
| platform=android, block=startedWebhook | light | `BotBlocks/platform-android__block-startedWebhook.light.png` |
| platform=android, block=startedUnsigned | dark | `BotBlocks/platform-android__block-startedUnsigned.dark.png` |
| platform=android, block=startedUnsigned | light | `BotBlocks/platform-android__block-startedUnsigned.light.png` |
| platform=android, block=startedByYou | dark | `BotBlocks/platform-android__block-startedByYou.dark.png` |
| platform=android, block=startedByYou | light | `BotBlocks/platform-android__block-startedByYou.light.png` |
| platform=android, block=routineMade | dark | `BotBlocks/platform-android__block-routineMade.dark.png` |
| platform=android, block=routineMade | light | `BotBlocks/platform-android__block-routineMade.light.png` |
| platform=android, block=waitsTurn | dark | `BotBlocks/platform-android__block-waitsTurn.dark.png` |
| platform=android, block=waitsTurn | light | `BotBlocks/platform-android__block-waitsTurn.light.png` |

## Shared components

- **MarkIcon** (theme={{theme}}, platform={{platform}}, who={{t.who}}, size={{markSize}}, quiet={{t.quiet}})
- **StateMark** (theme={{theme}}, platform={{platform}}, state={{t.sign}}, size={{signSize}})

## Token

`--elevation-overlay`, `--fg`, `--fg-muted`, `--fg-subtle`, `--fill-hover`, `--fill-primary`, `--fill-regular`, `--fill-strong`, `--font-sans`, `--line`, `--line-control`, `--line-hair`, `--radius-panel`, `--radius-row`, `--surface-card`, `--surface-card-plain`, `--surface-grouped`, `--surface-pane`, `--surface-popover`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- if `{{lines}}`
  - each `{{lines}}` as `l`
    - button aria-label=“{{l.label}}” type=“button”
      - “{{l.when}}”
      - “{{l.name}}”
      - “{{l.report}}”
      - svg
- if `{{began}}`
  - “{{began.when}}”
  - if `{{began.by}}`
    - button type=“button” “{{began.by}}”
  - if `{{began.how}}` “{{began.how}}”
- if `{{waiting}}`
  - p role=“status” “{{waiting}}”
- if `{{rows}}`
  - section aria-label=“{{label}}”
    - each `{{rows}}` as `t`
      - button aria-label=“{{t.label}}” type=“button”
        - if `{{t.who}}`
          - component **MarkIcon**
        - if `{{t.next}}`
        - if `{{t.clock}}`
          - svg
        - “{{t.name}}”
        - “{{t.line}}”
        - if `{{t.sign}}`
          - component **StateMark**
        - if `{{t.button}}` “{{t.button}}”
      - if `{{t.says}}`
        - p “{{t.says}}”
        - if `{{t.film}}`
          - button aria-label=“Play the recording, 12 seconds” type=“button”
            - svg
            - “0:12”

## Copy

### Template

- “Play the recording, 12 seconds”
- “0:12”

### Script (default data and state-switched copy)

- “Needs your answer”
- “Make the checkout page open faster”
- “Claude Code is finding what is slow”
- “Let two coupons work together”
- “Codex is writing the tests”
- “Fix Safari pay click”
- “Remove the old payment code”
- “Starts when Safari works”
- “Claude Code is testing it in Safari 17”
- “Fix error 7C04”
- “Codex is writing a test for it”
- “Claude Code is fixing Safari 16”
- “Finish what you typed in its terminal”
- “Release notes for 0.2.0”
- “Your plan is used up until 14:30”
- “Update Vite to 7.2”
- “Goes on when Mac mini is back”
- “Starts next”
- “Check Sentry for new errors”
- “Weekdays at 9:00”
- “Start now”
- “PR acceptance”
- “Trying it in Safari 16”
- “Tried it in Safari 16”
- “The pay window opens twice when you press fast. Safari 17 is fine.”
- “Sentry on-call”
- “Mac mini is offline”
- “Go on without it”
- “Iris”
- “Asks for help with Fix Safari pay click”
- “Does the pay button work in Safari 16 too?”
- “Look into failed payouts”
- “Today, 9:00”
- “One new error since yesterday: the page fails when a cart has no address.”
- “Today, 9:12”
- “Today, 9:38”
- “Was due at 9:00”
- “Today, 8:47”
- “Tell me when CI fails”
- “CI failed in acme-app”
- “Today, 8:52”
- “Called by another service”
- “Called without a signature”
- “Today, 9:39”
- “Started by you”
- “The payout to Nordwind failed because its bank account is closed. No fix is needed.”
- “Iris is busy in three other conversations. It answers here when one of them is done.”
- “Tasks”
