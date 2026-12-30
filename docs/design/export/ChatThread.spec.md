<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Component · ChatThread desktop chat (ChatThread)

- Source: [ChatThread.dc.html](../ChatThread.dc.html)
- Source hash: `sha256:b5c2c5e4ec03e513`
- Page title: Component · Desk chat view
- Group: Shared components
- Preview size: 720 × 720
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `state` | enum | question / described / longOptions / many / several / longList / permission / panel / page / password / signIn / unsent / notSent / answeredElsewhere / next / last / working / plan / agents / queued / result / older / newMessages / sent / loading / loadingLong / notStarted / unavailable / error / stopFailed / sendFailed / answerFailed / settingFailed | "question" |
| `textSize` | enum | 12 / 14 / 18 | "14" |
| `requestMode` | data | — | — |
| `plan` | data | — | — |
| `next` | data | — | — |
| `bare` | data | — | — |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| state=question / described / longOptions / many / several / longList / permission | desktop | partial | 0 |
| state=page / password / signIn | desktop | partial | 0 |
| state=answeredElsewhere | desktop | partial | 0 |
| state=panel | desktop | partial | 0 |
| state=next / last | desktop | partial | 0 |
| state=working / sent | desktop | partial | 0 |
| state=agents / queued | desktop | partial | 1 |
| state=result, textSize=14 | desktop | partial | 1 |
| state=loading / notStarted / unavailable / error | desktop | partial | 1 |
| state=plan / loadingLong / newMessages / older / unsent | desktop | partial | 0 |
| state=stopFailed / sendFailed / answerFailed / notSent | desktop | partial | 0 |
| state=settingFailed | desktop | partial | 0 |
| state=result, textSize=12 / 18 | desktop | not-started | 0 |
| state=result, textSize=12 / 14 / 18 | web | partial | 2 |
| state=question | web | partial | 0 |
| state=password / several / permission / panel | web | partial | 0 |
| state=working / notStarted / unavailable | web | partial | 0 |
| state=sendFailed | web | partial | 0 |
| state=newMessages / older | web | partial | 0 |

State screenshots (run `pnpm design:render ChatThread` into `docs/design/export/ChatThread/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| state=question | dark | `ChatThread/state-question.dark.png` |
| state=question | light | `ChatThread/state-question.light.png` |
| state=described | dark | `ChatThread/state-described.dark.png` |
| state=described | light | `ChatThread/state-described.light.png` |
| state=longOptions | dark | `ChatThread/state-longOptions.dark.png` |
| state=longOptions | light | `ChatThread/state-longOptions.light.png` |
| state=many | dark | `ChatThread/state-many.dark.png` |
| state=many | light | `ChatThread/state-many.light.png` |
| state=several | dark | `ChatThread/state-several.dark.png` |
| state=several | light | `ChatThread/state-several.light.png` |
| state=longList | dark | `ChatThread/state-longList.dark.png` |
| state=longList | light | `ChatThread/state-longList.light.png` |
| state=permission | dark | `ChatThread/state-permission.dark.png` |
| state=permission | light | `ChatThread/state-permission.light.png` |
| state=page | dark | `ChatThread/state-page.dark.png` |
| state=page | light | `ChatThread/state-page.light.png` |
| state=password | dark | `ChatThread/state-password.dark.png` |
| state=password | light | `ChatThread/state-password.light.png` |
| state=signIn | dark | `ChatThread/state-signIn.dark.png` |
| state=signIn | light | `ChatThread/state-signIn.light.png` |
| state=answeredElsewhere | dark | `ChatThread/state-answeredElsewhere.dark.png` |
| state=answeredElsewhere | light | `ChatThread/state-answeredElsewhere.light.png` |
| state=panel | dark | `ChatThread/state-panel.dark.png` |
| state=panel | light | `ChatThread/state-panel.light.png` |
| state=next | dark | `ChatThread/state-next.dark.png` |
| state=next | light | `ChatThread/state-next.light.png` |
| state=last | dark | `ChatThread/state-last.dark.png` |
| state=last | light | `ChatThread/state-last.light.png` |
| state=working | dark | `ChatThread/state-working.dark.png` |
| state=working | light | `ChatThread/state-working.light.png` |
| state=sent | dark | `ChatThread/state-sent.dark.png` |
| state=sent | light | `ChatThread/state-sent.light.png` |
| state=agents | dark | `ChatThread/state-agents.dark.png` |
| state=agents | light | `ChatThread/state-agents.light.png` |
| state=queued | dark | `ChatThread/state-queued.dark.png` |
| state=queued | light | `ChatThread/state-queued.light.png` |
| state=result, textSize=14 | dark | `ChatThread/state-result__textSize-14.dark.png` |
| state=result, textSize=14 | light | `ChatThread/state-result__textSize-14.light.png` |
| state=loading | dark | `ChatThread/state-loading.dark.png` |
| state=loading | light | `ChatThread/state-loading.light.png` |
| state=notStarted | dark | `ChatThread/state-notStarted.dark.png` |
| state=notStarted | light | `ChatThread/state-notStarted.light.png` |
| state=unavailable | dark | `ChatThread/state-unavailable.dark.png` |
| state=unavailable | light | `ChatThread/state-unavailable.light.png` |
| state=error | dark | `ChatThread/state-error.dark.png` |
| state=error | light | `ChatThread/state-error.light.png` |
| state=plan | dark | `ChatThread/state-plan.dark.png` |
| state=plan | light | `ChatThread/state-plan.light.png` |
| state=loadingLong | dark | `ChatThread/state-loadingLong.dark.png` |
| state=loadingLong | light | `ChatThread/state-loadingLong.light.png` |
| state=newMessages | dark | `ChatThread/state-newMessages.dark.png` |
| state=newMessages | light | `ChatThread/state-newMessages.light.png` |
| state=older | dark | `ChatThread/state-older.dark.png` |
| state=older | light | `ChatThread/state-older.light.png` |
| state=unsent | dark | `ChatThread/state-unsent.dark.png` |
| state=unsent | light | `ChatThread/state-unsent.light.png` |
| state=stopFailed | dark | `ChatThread/state-stopFailed.dark.png` |
| state=stopFailed | light | `ChatThread/state-stopFailed.light.png` |
| state=sendFailed | dark | `ChatThread/state-sendFailed.dark.png` |
| state=sendFailed | light | `ChatThread/state-sendFailed.light.png` |
| state=answerFailed | dark | `ChatThread/state-answerFailed.dark.png` |
| state=answerFailed | light | `ChatThread/state-answerFailed.light.png` |
| state=notSent | dark | `ChatThread/state-notSent.dark.png` |
| state=notSent | light | `ChatThread/state-notSent.light.png` |
| state=settingFailed | dark | `ChatThread/state-settingFailed.dark.png` |
| state=settingFailed | light | `ChatThread/state-settingFailed.light.png` |
| state=result, textSize=12 | dark | `ChatThread/state-result__textSize-12.dark.png` |
| state=result, textSize=12 | light | `ChatThread/state-result__textSize-12.light.png` |
| state=result, textSize=18 | dark | `ChatThread/state-result__textSize-18.dark.png` |
| state=result, textSize=18 | light | `ChatThread/state-result__textSize-18.light.png` |

## Shared components

- **ChatToolRow** (theme={{theme}}, kind=group, bare={{ true }}, words={{talk.work}}, text-size={{textSize}})
- **ChatPanel** (platform=desk, theme={{theme}}, panel=whole, title={{whole.title}})
- **MarkIcon** (theme={{theme}}, platform=desk, who=claude, size=32)
- **RequestCard** (platform=desk, theme={{theme}}, request-mode={{request.mode}}, settled={{request.settled}})
- **ChatPanel** (platform=desk, theme={{theme}}, panel={{panel}})
- **ChatComposer** (theme={{theme}}, bare={{ true }}, part=field, state={{field.state}}, agent={{field.agent}}, text={{field.text}}, placeholder={{field.placeholder}}, ticked={{field.ticked}}, text-size={{textSize}})
- **ChatComposer** (theme={{theme}}, bare={{ true }}, part=row, state={{row.state}}, agent={{row.agent}})

## Token

`--danger`, `--elevation-composer`, `--elevation-overlay`, `--fg`, `--fg-diff-added`, `--fg-diff-removed`, `--fg-muted`, `--fg-on-primary`, `--fg-subtle`, `--fill-faint`, `--fill-hover`, `--fill-primary`, `--fill-regular`, `--font-mono`, `--font-sans`, `--line`, `--line-control`, `--line-hair`, `--radius-bubble`, `--radius-capsule`, `--radius-card`, `--radius-inner`, `--radius-panel`, `--radius-row`, `--status-attention`, `--surface-float`, `--surface-pane`, `--surface-popover`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- if `{{talk}}`
  - if `{{older}}`
    - div role=“status” “Loading earlier messages”
  - “{{talk.when}}”
  - “{{talk.ask}}”
  - if `{{talk.work}}`
    - p
      - each `{{talk.first}}` as `g` “{{g.t}}”
    - component **ChatToolRow**
    - p “{{talk.says}}”
  - if `{{talk.list}}`
    - p “{{talk.listTitle}}”
    - ul
      - each `{{talk.list}}` as `t`
        - li “{{t}}”
  - if `{{answered}}`
    - p “Mark the Android items as unverified and move on to done?”
    - “Mark as unverified”
  - if `{{changes}}`
    - section aria-label=“Files changed”
      - “{{changes.title}}”
      - “+{{changes.add}}”
      - “−{{changes.del}}”
      - button type=“button” “Undo”
      - button type=“button” “View changes”
      - each `{{changes.files}}` as `f`
        - button type=“button”
          - “{{f.name}}”
          - “{{f.dir}}”
          - “+{{f.add}}”
          - “−{{f.del}}”
  - if `{{now}}`
    - button aria-label=“Working: {{now.step}}, {{now.time}}” aria-expanded=“false” type=“button”
      - “{{now.step}}”
      - “{{now.time}}”
  - if `{{queued}}`
    - “Also add it to the changelog when you are done.”
    - “Waits for this turn to end ·”
    - button type=“button” “Take back”
  - if `{{newMessages}}`
    - button type=“button”
      - svg
      - “3 new messages”
- if `{{sent}}`
  - “Check every terminal shortcut against the keymap and fix what is wrong.”
  - div role=“status” “Starting”
- if `{{whole}}`
  - component **ChatPanel**
- if `{{loading}}`
  - div aria-label=“Loading the conversation”
- if `{{fresh}}`
  - component **MarkIcon**
  - h2 “What should we work on?”
  - p “Claude Code is ready in sigo, on the branch feat/sigo-13.”
  - each `{{ideas}}` as `i`
    - button type=“button” “{{i}}”
- if `{{steps}}`
  - div role=“group” aria-label=“Next step”
    - each `{{steps}}` as `n`
      - button type=“button”
        - if `{{n.dot}}`
          - span role=“img” aria-label=“Needs you”
        - “{{n.text}}”
        - “{{n.key}}”
- if `{{side}}`
  - section aria-label=“Working”
    - each `{{side}}` as `b`
      - button aria-expanded=“{{b.open}}” type=“button”
        - if `{{b.runs}}`
        - “{{b.name}}”
        - if `{{b.count}}` “{{b.count}}”
        - svg
      - each `{{b.items}}` as `i`
        - if `{{i.done}}`
          - svg role=“img” aria-label=“Done”
        - if `{{i.runs}}`
          - span role=“img” aria-label=“Working”
        - if `{{i.waits}}`
        - “{{i.text}}”
        - “{{i.note}}”
- if `{{problem}}`
  - section role=“{{problem.role}}”
    - p “{{problem.title}}”
    - p “{{problem.body}}”
    - each `{{problem.buttons}}` as `b`
      - button type=“button” “{{b.text}}”
- if `{{request}}`
  - component **RequestCard**
- if `{{panel}}`
  - component **ChatPanel**
- if `{{line}}`
- component **ChatComposer**
- component **ChatComposer**

## Copy

### Template

- “Loading earlier messages”
- “Mark the Android items as unverified and move on to done?”
- “Mark as unverified”
- “Files changed”
- “+{{changes.add}}”
- “−{{changes.del}}”
- “Undo”
- “View changes”
- “+{{f.add}}”
- “−{{f.del}}”
- “Working: {{now.step}}, {{now.time}}”
- “Also add it to the changelog when you are done.”
- “Waits for this turn to end ·”
- “Take back”
- “3 new messages”
- “Check every terminal shortcut against the keymap and fix what is wrong.”
- “Starting”
- “Loading the conversation”
- “What should we work on?”
- “Claude Code is ready in sigo, on the branch feat/sigo-13.”
- “Next step”
- “Needs you”
- “Working”
- “Done”

### Script (default data and state-switched copy)

- “Today, 8:52”
- “Wrap up SIGO-13: merge what is left, run check, then tick acceptance.”
- “SIGO-22 is merged into”
- “. Now the reviews and the full check.”
- “Read 7 files, ran 6 commands”
- “All four sub-tickets are merged and check passes. Android was only tested up to the pairing page.”
- “Watching a terminal”
- “Taking control of it”
- “Typing with the keyboard on the screen”
- “Today, 8:29”
- “Check every terminal shortcut against the keymap and fix what is wrong.”
- “I am comparing the menu, the settings page and the docs with”
- “Read 9 files, ran 3 commands”
- “Read 9 files, edited 2 files, ran 4 commands”
- “Two wrong shortcuts are fixed: split left, and reopen closed tab. The other 44 already matched the keymap. Check passes.”
- “Today, 9:31”
- “Why is this Mac so slow today?”
- “The processor is busy, but no app says why. I am looking one level deeper.”
- “Ran 5 commands”
- “The next command measures power per process. macOS asks for your password before it runs.”
- “All four sub-tickets are merged and check passes.”
- “Today, 7:40”
- “Translate every checkout error and check that no language wraps badly.”
- “All 14 languages are translated. Now I open the checkout in each of them.”
- “Edited 14 files, ran 3 commands”
- “Each language takes about two minutes.”
- “Both reviews found nothing that blocks the merge. I am running the full check now.”
- “Next: Iris”
- “⇧⌘J”
- “Open a pull request”
- “Explain it to me”
- “Still waiting for MacBook Pro”
- “It may be asleep or have a weak connection. The chat opens as soon as it replies.”
- “Try again”
- “This conversation did not load”
- “Until it does, you see what the terminal shows.”
- “The terminal has text that was not sent”
- ““also run the tests on Android””
- “Send mine instead”
- “Edit that text”
- “Plan”
- “Running the full check”
- “Merge SIGO-19 to SIGO-22”
- “Review the code and the spec”
- “Run the full check”
- “Tick acceptance in SIGO-13”
- “Explore: which screens have no Android test”
- “Review: read the pairing page again”
- “Failed”
- “Fix the failing check”
- “Explain this repo to me”
- “Write a test for my last change”
- “Running pnpm check”
- “Updating the ticket”
- “Also add it to the changelog when you are done.”
- “Type into this screen”
- “Or answer in your own words”
- “Try "fix lint errors"”
