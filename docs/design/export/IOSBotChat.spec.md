<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# iOS · Bot session (IOSBotChat)

- Source: [IOSBotChat.dc.html](../IOSBotChat.dc.html)
- Source hash: `sha256:01137c7fd8c72b1c`
- Page title: iOS · Bot chat
- Group: iOS
- Preview size: 390 × 844
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `platform` | enum | ios / android | "ios" |
| `state` | enum | guardrail / note / notSent / question / review / reviewEnd / reviewNote / reviewOffline / superseded / leftover / waits / failure / answered / answeredElsewhere / working / typing / modelError / interrupted / noModel / signIn / limitReached / keyRejected / first / loading / loadingSlow / connecting / offline / failed / update / gone / menu / tasks / taskDetails / model / modelProblem / answers / fresh / freshStarting / freshAnswering / freshDeciding / freshOffline / freshOutdated / freshUnconfirmed / freshDone / reconnect / reconnectWaiting / reconnectNotSignedIn / reconnected / turnOn / turnedOn / connect / viaTelegram / proposal / outside / outsideEmpty / outsideOffline | "guardrail" |
| `bot` | data | — | — |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| platform=ios, state=guardrail / answered / answeredElsewhere / tasks / taskDetails | ios | partial | 0 |
| platform=ios, state=loading / loadingSlow / connecting / offline / failed / update / gone | ios | partial | 0 |
| platform=ios, state=noModel / signIn / limitReached / keyRejected | ios | partial | 0 |
| platform=ios, state=model / modelProblem | ios | partial | 0 |
| platform=ios, state=question / note / notSent / working / typing / modelError / interrupted / first / menu | ios | not-started | 0 |
| platform=ios, state=fresh / freshStarting / freshAnswering / freshDeciding / freshOffline / freshOutdated / freshUnconfirmed | ios | partial | 1 |
| platform=ios, state=freshDone | ios | partial | 0 |
| platform=ios, state=reconnect / reconnectWaiting / reconnectNotSignedIn / reconnected / turnOn / turnedOn / connect | ios | partial | 0 |
| platform=android, state=reconnect / turnOn / connect | android | partial | 0 |
| platform=android, state=guardrail / question | android | not-started | 0 |
| platform=ios, state=review / reviewEnd / reviewNote / reviewOffline / superseded / leftover / failure / answers | ios | not-started | 0 |
| platform=ios, state=waits | ios | partial | 0 |
| platform=android, state=waits | android | partial | 0 |
| platform=android, state=review / reviewEnd / reviewNote / reviewOffline / superseded / leftover / failure / answers | android | not-started | 0 |
| platform=ios, state=proposal / outside / outsideEmpty / outsideOffline | ios | not-started | 0 |
| platform=ios, state=viaTelegram | ios | partial | 0 |
| platform=android, state=proposal / outside / outsideEmpty / outsideOffline | android | not-started | 0 |
| platform=android, state=viaTelegram | android | partial | 0 |

State screenshots (run `pnpm design:render IOSBotChat` into `docs/design/export/IOSBotChat/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| platform=ios, state=guardrail | dark | `IOSBotChat/platform-ios__state-guardrail.dark.png` |
| platform=ios, state=guardrail | light | `IOSBotChat/platform-ios__state-guardrail.light.png` |
| platform=ios, state=answered | dark | `IOSBotChat/platform-ios__state-answered.dark.png` |
| platform=ios, state=answered | light | `IOSBotChat/platform-ios__state-answered.light.png` |
| platform=ios, state=answeredElsewhere | dark | `IOSBotChat/platform-ios__state-answeredElsewhere.dark.png` |
| platform=ios, state=answeredElsewhere | light | `IOSBotChat/platform-ios__state-answeredElsewhere.light.png` |
| platform=ios, state=tasks | dark | `IOSBotChat/platform-ios__state-tasks.dark.png` |
| platform=ios, state=tasks | light | `IOSBotChat/platform-ios__state-tasks.light.png` |
| platform=ios, state=taskDetails | dark | `IOSBotChat/platform-ios__state-taskDetails.dark.png` |
| platform=ios, state=taskDetails | light | `IOSBotChat/platform-ios__state-taskDetails.light.png` |
| platform=ios, state=loading | dark | `IOSBotChat/platform-ios__state-loading.dark.png` |
| platform=ios, state=loading | light | `IOSBotChat/platform-ios__state-loading.light.png` |
| platform=ios, state=loadingSlow | dark | `IOSBotChat/platform-ios__state-loadingSlow.dark.png` |
| platform=ios, state=loadingSlow | light | `IOSBotChat/platform-ios__state-loadingSlow.light.png` |
| platform=ios, state=connecting | dark | `IOSBotChat/platform-ios__state-connecting.dark.png` |
| platform=ios, state=connecting | light | `IOSBotChat/platform-ios__state-connecting.light.png` |
| platform=ios, state=offline | dark | `IOSBotChat/platform-ios__state-offline.dark.png` |
| platform=ios, state=offline | light | `IOSBotChat/platform-ios__state-offline.light.png` |
| platform=ios, state=failed | dark | `IOSBotChat/platform-ios__state-failed.dark.png` |
| platform=ios, state=failed | light | `IOSBotChat/platform-ios__state-failed.light.png` |
| platform=ios, state=update | dark | `IOSBotChat/platform-ios__state-update.dark.png` |
| platform=ios, state=update | light | `IOSBotChat/platform-ios__state-update.light.png` |
| platform=ios, state=gone | dark | `IOSBotChat/platform-ios__state-gone.dark.png` |
| platform=ios, state=gone | light | `IOSBotChat/platform-ios__state-gone.light.png` |
| platform=ios, state=noModel | dark | `IOSBotChat/platform-ios__state-noModel.dark.png` |
| platform=ios, state=noModel | light | `IOSBotChat/platform-ios__state-noModel.light.png` |
| platform=ios, state=signIn | dark | `IOSBotChat/platform-ios__state-signIn.dark.png` |
| platform=ios, state=signIn | light | `IOSBotChat/platform-ios__state-signIn.light.png` |
| platform=ios, state=limitReached | dark | `IOSBotChat/platform-ios__state-limitReached.dark.png` |
| platform=ios, state=limitReached | light | `IOSBotChat/platform-ios__state-limitReached.light.png` |
| platform=ios, state=keyRejected | dark | `IOSBotChat/platform-ios__state-keyRejected.dark.png` |
| platform=ios, state=keyRejected | light | `IOSBotChat/platform-ios__state-keyRejected.light.png` |
| platform=ios, state=model | dark | `IOSBotChat/platform-ios__state-model.dark.png` |
| platform=ios, state=model | light | `IOSBotChat/platform-ios__state-model.light.png` |
| platform=ios, state=modelProblem | dark | `IOSBotChat/platform-ios__state-modelProblem.dark.png` |
| platform=ios, state=modelProblem | light | `IOSBotChat/platform-ios__state-modelProblem.light.png` |
| platform=ios, state=question | dark | `IOSBotChat/platform-ios__state-question.dark.png` |
| platform=ios, state=question | light | `IOSBotChat/platform-ios__state-question.light.png` |
| platform=ios, state=note | dark | `IOSBotChat/platform-ios__state-note.dark.png` |
| platform=ios, state=note | light | `IOSBotChat/platform-ios__state-note.light.png` |
| platform=ios, state=notSent | dark | `IOSBotChat/platform-ios__state-notSent.dark.png` |
| platform=ios, state=notSent | light | `IOSBotChat/platform-ios__state-notSent.light.png` |
| platform=ios, state=working | dark | `IOSBotChat/platform-ios__state-working.dark.png` |
| platform=ios, state=working | light | `IOSBotChat/platform-ios__state-working.light.png` |
| platform=ios, state=typing | dark | `IOSBotChat/platform-ios__state-typing.dark.png` |
| platform=ios, state=typing | light | `IOSBotChat/platform-ios__state-typing.light.png` |
| platform=ios, state=modelError | dark | `IOSBotChat/platform-ios__state-modelError.dark.png` |
| platform=ios, state=modelError | light | `IOSBotChat/platform-ios__state-modelError.light.png` |
| platform=ios, state=interrupted | dark | `IOSBotChat/platform-ios__state-interrupted.dark.png` |
| platform=ios, state=interrupted | light | `IOSBotChat/platform-ios__state-interrupted.light.png` |
| platform=ios, state=first | dark | `IOSBotChat/platform-ios__state-first.dark.png` |
| platform=ios, state=first | light | `IOSBotChat/platform-ios__state-first.light.png` |
| platform=ios, state=menu | dark | `IOSBotChat/platform-ios__state-menu.dark.png` |
| platform=ios, state=menu | light | `IOSBotChat/platform-ios__state-menu.light.png` |
| platform=ios, state=fresh | dark | `IOSBotChat/platform-ios__state-fresh.dark.png` |
| platform=ios, state=fresh | light | `IOSBotChat/platform-ios__state-fresh.light.png` |
| platform=ios, state=freshStarting | dark | `IOSBotChat/platform-ios__state-freshStarting.dark.png` |
| platform=ios, state=freshStarting | light | `IOSBotChat/platform-ios__state-freshStarting.light.png` |
| platform=ios, state=freshAnswering | dark | `IOSBotChat/platform-ios__state-freshAnswering.dark.png` |
| platform=ios, state=freshAnswering | light | `IOSBotChat/platform-ios__state-freshAnswering.light.png` |
| platform=ios, state=freshDeciding | dark | `IOSBotChat/platform-ios__state-freshDeciding.dark.png` |
| platform=ios, state=freshDeciding | light | `IOSBotChat/platform-ios__state-freshDeciding.light.png` |
| platform=ios, state=freshOffline | dark | `IOSBotChat/platform-ios__state-freshOffline.dark.png` |
| platform=ios, state=freshOffline | light | `IOSBotChat/platform-ios__state-freshOffline.light.png` |
| platform=ios, state=freshOutdated | dark | `IOSBotChat/platform-ios__state-freshOutdated.dark.png` |
| platform=ios, state=freshOutdated | light | `IOSBotChat/platform-ios__state-freshOutdated.light.png` |
| platform=ios, state=freshUnconfirmed | dark | `IOSBotChat/platform-ios__state-freshUnconfirmed.dark.png` |
| platform=ios, state=freshUnconfirmed | light | `IOSBotChat/platform-ios__state-freshUnconfirmed.light.png` |
| platform=ios, state=freshDone | dark | `IOSBotChat/platform-ios__state-freshDone.dark.png` |
| platform=ios, state=freshDone | light | `IOSBotChat/platform-ios__state-freshDone.light.png` |
| platform=ios, state=reconnect | dark | `IOSBotChat/platform-ios__state-reconnect.dark.png` |
| platform=ios, state=reconnect | light | `IOSBotChat/platform-ios__state-reconnect.light.png` |
| platform=ios, state=reconnectWaiting | dark | `IOSBotChat/platform-ios__state-reconnectWaiting.dark.png` |
| platform=ios, state=reconnectWaiting | light | `IOSBotChat/platform-ios__state-reconnectWaiting.light.png` |
| platform=ios, state=reconnectNotSignedIn | dark | `IOSBotChat/platform-ios__state-reconnectNotSignedIn.dark.png` |
| platform=ios, state=reconnectNotSignedIn | light | `IOSBotChat/platform-ios__state-reconnectNotSignedIn.light.png` |
| platform=ios, state=reconnected | dark | `IOSBotChat/platform-ios__state-reconnected.dark.png` |
| platform=ios, state=reconnected | light | `IOSBotChat/platform-ios__state-reconnected.light.png` |
| platform=ios, state=turnOn | dark | `IOSBotChat/platform-ios__state-turnOn.dark.png` |
| platform=ios, state=turnOn | light | `IOSBotChat/platform-ios__state-turnOn.light.png` |
| platform=ios, state=turnedOn | dark | `IOSBotChat/platform-ios__state-turnedOn.dark.png` |
| platform=ios, state=turnedOn | light | `IOSBotChat/platform-ios__state-turnedOn.light.png` |
| platform=ios, state=connect | dark | `IOSBotChat/platform-ios__state-connect.dark.png` |
| platform=ios, state=connect | light | `IOSBotChat/platform-ios__state-connect.light.png` |
| platform=android, state=reconnect | dark | `IOSBotChat/platform-android__state-reconnect.dark.png` |
| platform=android, state=reconnect | light | `IOSBotChat/platform-android__state-reconnect.light.png` |
| platform=android, state=turnOn | dark | `IOSBotChat/platform-android__state-turnOn.dark.png` |
| platform=android, state=turnOn | light | `IOSBotChat/platform-android__state-turnOn.light.png` |
| platform=android, state=connect | dark | `IOSBotChat/platform-android__state-connect.dark.png` |
| platform=android, state=connect | light | `IOSBotChat/platform-android__state-connect.light.png` |
| platform=android, state=guardrail | dark | `IOSBotChat/platform-android__state-guardrail.dark.png` |
| platform=android, state=guardrail | light | `IOSBotChat/platform-android__state-guardrail.light.png` |
| platform=android, state=question | dark | `IOSBotChat/platform-android__state-question.dark.png` |
| platform=android, state=question | light | `IOSBotChat/platform-android__state-question.light.png` |
| platform=ios, state=review | dark | `IOSBotChat/platform-ios__state-review.dark.png` |
| platform=ios, state=review | light | `IOSBotChat/platform-ios__state-review.light.png` |
| platform=ios, state=reviewEnd | dark | `IOSBotChat/platform-ios__state-reviewEnd.dark.png` |
| platform=ios, state=reviewEnd | light | `IOSBotChat/platform-ios__state-reviewEnd.light.png` |
| platform=ios, state=reviewNote | dark | `IOSBotChat/platform-ios__state-reviewNote.dark.png` |
| platform=ios, state=reviewNote | light | `IOSBotChat/platform-ios__state-reviewNote.light.png` |
| platform=ios, state=reviewOffline | dark | `IOSBotChat/platform-ios__state-reviewOffline.dark.png` |
| platform=ios, state=reviewOffline | light | `IOSBotChat/platform-ios__state-reviewOffline.light.png` |
| platform=ios, state=superseded | dark | `IOSBotChat/platform-ios__state-superseded.dark.png` |
| platform=ios, state=superseded | light | `IOSBotChat/platform-ios__state-superseded.light.png` |
| platform=ios, state=leftover | dark | `IOSBotChat/platform-ios__state-leftover.dark.png` |
| platform=ios, state=leftover | light | `IOSBotChat/platform-ios__state-leftover.light.png` |
| platform=ios, state=failure | dark | `IOSBotChat/platform-ios__state-failure.dark.png` |
| platform=ios, state=failure | light | `IOSBotChat/platform-ios__state-failure.light.png` |
| platform=ios, state=answers | dark | `IOSBotChat/platform-ios__state-answers.dark.png` |
| platform=ios, state=answers | light | `IOSBotChat/platform-ios__state-answers.light.png` |
| platform=ios, state=waits | dark | `IOSBotChat/platform-ios__state-waits.dark.png` |
| platform=ios, state=waits | light | `IOSBotChat/platform-ios__state-waits.light.png` |
| platform=android, state=waits | dark | `IOSBotChat/platform-android__state-waits.dark.png` |
| platform=android, state=waits | light | `IOSBotChat/platform-android__state-waits.light.png` |
| platform=android, state=review | dark | `IOSBotChat/platform-android__state-review.dark.png` |
| platform=android, state=review | light | `IOSBotChat/platform-android__state-review.light.png` |
| platform=android, state=reviewEnd | dark | `IOSBotChat/platform-android__state-reviewEnd.dark.png` |
| platform=android, state=reviewEnd | light | `IOSBotChat/platform-android__state-reviewEnd.light.png` |
| platform=android, state=reviewNote | dark | `IOSBotChat/platform-android__state-reviewNote.dark.png` |
| platform=android, state=reviewNote | light | `IOSBotChat/platform-android__state-reviewNote.light.png` |
| platform=android, state=reviewOffline | dark | `IOSBotChat/platform-android__state-reviewOffline.dark.png` |
| platform=android, state=reviewOffline | light | `IOSBotChat/platform-android__state-reviewOffline.light.png` |
| platform=android, state=superseded | dark | `IOSBotChat/platform-android__state-superseded.dark.png` |
| platform=android, state=superseded | light | `IOSBotChat/platform-android__state-superseded.light.png` |
| platform=android, state=leftover | dark | `IOSBotChat/platform-android__state-leftover.dark.png` |
| platform=android, state=leftover | light | `IOSBotChat/platform-android__state-leftover.light.png` |
| platform=android, state=failure | dark | `IOSBotChat/platform-android__state-failure.dark.png` |
| platform=android, state=failure | light | `IOSBotChat/platform-android__state-failure.light.png` |
| platform=android, state=answers | dark | `IOSBotChat/platform-android__state-answers.dark.png` |
| platform=android, state=answers | light | `IOSBotChat/platform-android__state-answers.light.png` |
| platform=ios, state=proposal | dark | `IOSBotChat/platform-ios__state-proposal.dark.png` |
| platform=ios, state=proposal | light | `IOSBotChat/platform-ios__state-proposal.light.png` |
| platform=ios, state=outside | dark | `IOSBotChat/platform-ios__state-outside.dark.png` |
| platform=ios, state=outside | light | `IOSBotChat/platform-ios__state-outside.light.png` |
| platform=ios, state=outsideEmpty | dark | `IOSBotChat/platform-ios__state-outsideEmpty.dark.png` |
| platform=ios, state=outsideEmpty | light | `IOSBotChat/platform-ios__state-outsideEmpty.light.png` |
| platform=ios, state=outsideOffline | dark | `IOSBotChat/platform-ios__state-outsideOffline.dark.png` |
| platform=ios, state=outsideOffline | light | `IOSBotChat/platform-ios__state-outsideOffline.light.png` |
| platform=ios, state=viaTelegram | dark | `IOSBotChat/platform-ios__state-viaTelegram.dark.png` |
| platform=ios, state=viaTelegram | light | `IOSBotChat/platform-ios__state-viaTelegram.light.png` |
| platform=android, state=proposal | dark | `IOSBotChat/platform-android__state-proposal.dark.png` |
| platform=android, state=proposal | light | `IOSBotChat/platform-android__state-proposal.light.png` |
| platform=android, state=outside | dark | `IOSBotChat/platform-android__state-outside.dark.png` |
| platform=android, state=outside | light | `IOSBotChat/platform-android__state-outside.light.png` |
| platform=android, state=outsideEmpty | dark | `IOSBotChat/platform-android__state-outsideEmpty.dark.png` |
| platform=android, state=outsideEmpty | light | `IOSBotChat/platform-android__state-outsideEmpty.light.png` |
| platform=android, state=outsideOffline | dark | `IOSBotChat/platform-android__state-outsideOffline.dark.png` |
| platform=android, state=outsideOffline | light | `IOSBotChat/platform-android__state-outsideOffline.light.png` |
| platform=android, state=viaTelegram | dark | `IOSBotChat/platform-android__state-viaTelegram.dark.png` |
| platform=android, state=viaTelegram | light | `IOSBotChat/platform-android__state-viaTelegram.light.png` |

## Shared components

- **BotDecisionCard** (theme={{theme}}, platform={{platform}}, kind={{m.card}}, state={{m.state}}, cause={{m.cause}})
- **ReviewCard** (theme={{theme}}, platform={{platform}}, state={{m.review}}, checks={{m.checks}}, when={{m.when}}, revision={{m.revision}})
- **MarkIcon** (theme={{theme}}, platform={{platform}}, who={{who.mark}}, size=24)
- **BotLendCard** (theme={{theme}}, platform={{platform}}, state=nobody)
- **MarkIcon** (theme={{theme}}, platform={{platform}}, who={{r.who}}, size=24)
- **StateMark** (theme={{theme}}, platform={{platform}}, state=working, size=18)

## Token

`--accent`, `--danger`, `--elevation-overlay`, `--fg`, `--fg-disabled`, `--fg-muted`, `--fg-on-primary`, `--fg-subtle`, `--fill-faint`, `--fill-primary`, `--fill-regular`, `--fill-scrim`, `--fill-strong`, `--line-glass`, `--line-glass-highlight`, `--line-hair`, `--status-attention`, `--surface-card`, `--surface-glass`, `--surface-grouped`, `--surface-modal`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- main aria-label=“Chat with {{who.name}}”
  - if `{{thread}}`
    - each `{{thread}}` as `m`
      - if `{{m.mine}}`
        - p “{{m.mine}}”
      - if `{{m.via}}`
        - p “{{m.via}}”
      - if `{{m.iris}}`
        - p “{{m.iris}}”
      - if `{{m.card}}`
        - component **BotDecisionCard**
      - if `{{m.review}}`
        - component **ReviewCard**
      - if `{{m.waits}}`
        - ul aria-label=“Waiting to go on”
          - each `{{m.waits}}` as `w`
            - li
              - “{{w.title}}”
              - “{{w.text}}”
              - if `{{w.button}}`
                - button type=“button” “{{w.button}}”
      - if `{{m.working}}`
        - p role=“status” “{{m.working}}”
    - if `{{said}}`
      - p role=“status” “{{said}}”
  - if `{{loading}}`
    - div role=“status” aria-label=“Loading”
      - each `{{bars}}` as `b`
  - if `{{composer}}`
    - if `{{connecting}}`
      - p role=“status” “{{connecting}}”
    - if `{{fix}}`
      - section role=“status” aria-label=“{{fix.title}}”
        - h2 “{{fix.title}}”
        - p “{{fix.text}}”
        - each `{{fix.buttons}}` as `b`
          - button type=“button” “{{b.text}}”
    - button aria-label=“Add a picture” type=“button”
      - svg
    - span role=“textbox” aria-label=“Message {{who.name}}” “{{draft}}”
    - button aria-label=“Send” type=“button”
      - svg
  - header aria-label=“Navigation bar”
    - a aria-label=“Back” → IOSInbox
      - if `{{ios}}`
        - svg
      - if `{{android}}`
        - svg
    - component **MarkIcon**
    - h1 “{{who.name}}”
    - span role=“status” “{{place}}”
    - button aria-label=“More” aria-expanded=“{{menu}}” type=“button”
      - if `{{ios}}`
        - svg
      - if `{{android}}`
        - svg
  - if `{{message}}`
    - h2 “{{message.title}}”
    - p “{{message.text}}”
    - if `{{message.action}}`
      - button type=“button” “{{message.action}}”
  - if `{{menu}}`
    - div role=“menu” aria-label=“More”
      - each `{{menuItems}}` as `i`
        - button role=“menuitem” type=“button”
          - svg
          - “{{i.name}}”
          - “{{i.value}}”
  - if `{{sheet}}`
    - section role=“dialog” aria-label=“{{sheet.title}}” aria-modal=“true”
      - header
        - h2 “{{sheet.title}}”
        - button aria-label=“Close” type=“button”
          - svg
      - if `{{sheet.text}}`
        - p “{{sheet.text}}”
      - if `{{sheet.notice}}`
        - p role=“status” “{{sheet.notice}}”
      - if `{{sheet.main}}`
        - button type=“button” “{{sheet.main}}”
      - if `{{sheet.details}}`
        - component **BotLendCard**
      - each `{{sheet.groups}}` as `g`
        - if `{{g.label}}`
          - h3 “{{g.label}}”
        - each `{{g.rows}}` as `r`
          - button type=“button”
            - if `{{r.who}}`
              - component **MarkIcon**
            - if `{{r.d}}`
              - svg
            - “{{r.name}}”
            - if `{{r.line}}` “{{r.line}}”
            - if `{{r.needs}}`
              - span role=“img” aria-label=“Needs you”
              - span role=“button” aria-label=“Details of {{r.name}}”
                - svg
            - if `{{r.works}}`
              - component **StateMark**
            - if `{{r.runs}}`
              - svg
            - if `{{r.time}}` “{{r.time}}”
            - if `{{r.on}}`
              - svg
      - if `{{sheet.action}}`
        - button type=“button” “{{sheet.action}}”

## Copy

### Template

- “Chat with {{who.name}}”
- “Waiting to go on”
- “Loading”
- “Add a picture”
- “Message {{who.name}}”
- “Send”
- “Navigation bar”
- “Back”
- “More”
- “Close”
- “Needs you”
- “Details of {{r.name}}”

### Script (default data and state-switched copy)

- “Sentry on-call”
- “Mac mini”
- “Nova”
- “MacBook Pro”
- “Iris”
- “Cloud computer”
- “M62.4575 3.89441C61.7888 3.56726 61.501 4.1908 61.1101 4.50769C60.9763 4.60999 60.863 4.7428 60.75 4.86548C59.7727 5.9082 58.6311 6.59302 57.1394 6.51123C54.9587 6.38855 53.0969 7.07349 51.4512 8.73975C51.1013 6.68506 49.939 5.45837 48.1699 4.67126C47.2441 4.26233 46.3081 3.85352 45.6599 2.96411C45.2073 2.33032 45.084 1.625 44.8577 0.929932C44.7136 0.510864 44.5696 0.081543 44.0862 0.0098877C43.5615 -0.0718994 43.3557 0.367676 43.1501 0.735718C42.3271 2.2384 42.0083 3.89441 42.0391 5.5708C42.1111 9.34277 43.7056 12.3481 46.8738 14.4846C47.2336 14.73 47.3264 14.9753 47.2131 15.333C46.9971 16.0691 46.74 16.7847 46.5137 17.5206C46.3696 17.9908 46.1538 18.093 45.6497 17.8887C43.9114 17.1628 42.4094 16.0895 41.0825 14.7913C38.8298 12.6139 36.7932 10.2117 34.2524 8.33081C33.6558 7.89124 33.0593 7.48242 32.4421 7.09399C29.8499 4.57922 32.7815 2.5144 33.4604 2.26904C34.1702 2.01343 33.7073 1.1344 31.4133 1.14465C29.1196 1.15479 27.0212 1.92151 24.3467 2.94373C23.9558 3.09705 23.5444 3.20947 23.1226 3.30151C20.6951 2.84143 18.1748 2.73926 15.5415 3.03577C10.5835 3.58777 6.62329 5.92859 3.7124 9.92554C0.215088 14.73 -0.60791 20.1886 0.400146 25.8824C1.45972 31.8828 4.5249 36.8508 9.23608 40.7354C14.1221 44.7629 19.7488 46.7357 26.1675 46.3575C30.0659 46.1327 34.4067 45.6113 39.303 41.4713C40.5374 42.0847 41.8335 42.33 43.9834 42.514C45.6394 42.6674 47.2336 42.4323 48.468 42.1766C50.4019 41.7678 50.2683 39.9789 49.5688 39.6517C43.9009 37.0144 45.1455 38.0878 44.0142 37.2189C46.8943 33.8148 51.2351 30.278 52.9324 18.8188C53.0662 17.9091 52.9529 17.3367 52.9324 16.6006C52.9221 16.1509 53.0249 15.9771 53.5393 15.9259C54.9587 15.7625 56.3372 15.3739 57.6023 14.6788C61.2747 12.6753 62.7559 9.38367 63.1055 5.43799C63.157 4.83484 63.0952 4.2113 62.4575 3.89441ZM30.4568 39.4065C24.9639 35.0927 22.2998 33.6718 21.199 33.7332C20.1704 33.7944 20.3557 34.97 20.5818 35.7367C20.8186 36.493 21.1272 37.0144 21.5591 37.6788C21.8574 38.1184 22.0632 38.7727 21.2607 39.2633C19.4915 40.3571 16.416 38.8953 16.272 38.8237C12.6924 36.718 9.69897 33.9375 7.59033 30.1349C5.55347 26.4753 4.37061 22.5499 4.17529 18.3589C4.12378 17.3468 4.42212 16.989 5.43018 16.8051C6.75708 16.5597 8.12524 16.5087 9.45215 16.7029C15.0581 17.5206 19.8311 20.025 23.8323 23.9913C26.116 26.2504 27.844 28.9491 29.6235 31.5864C31.5164 34.3873 33.553 37.0553 36.145 39.2429C37.0605 40.0095 37.791 40.5922 38.4905 41.0215C36.3816 41.2567 32.8638 41.3077 30.4568 39.4065ZM33.0901 22.4886C33.0901 22.0388 33.4502 21.681 33.9026 21.681C34.0056 21.681 34.0981 21.7015 34.1804 21.7322C34.2935 21.7731 34.3965 21.8344 34.4788 21.9264C34.6228 22.0695 34.7051 22.2739 34.7051 22.4886C34.7051 22.9384 34.345 23.2961 33.8923 23.2961C33.4397 23.2961 33.0901 22.9384 33.0901 22.4886ZM41.2676 26.6798C40.7432 26.8944 40.2185 27.0784 39.7144 27.0989C38.9326 27.1398 38.0789 26.8229 37.616 26.4344C36.896 25.8313 36.3816 25.494 36.1658 24.441C36.073 23.9913 36.1245 23.2961 36.2068 22.8975C36.3921 22.0388 36.1863 21.4868 35.5793 20.986C35.0857 20.577 34.4583 20.4646 33.769 20.4646C33.5117 20.4646 33.2751 20.3522 33.1003 20.2601C32.8123 20.1171 32.5757 19.7593 32.802 19.3197C32.874 19.1766 33.2239 18.8291 33.3062 18.7677C34.2422 18.2362 35.3223 18.4099 36.3201 18.8086C37.2458 19.1869 37.9453 19.882 38.9534 20.8633C39.9819 22.0491 40.167 22.3762 40.7534 23.2655C41.2163 23.9607 41.6379 24.6761 41.926 25.494C42.1008 26.0051 41.8745 26.4242 41.2676 26.6798Z”
- “Iris is still answering. Wait until it is done, or stop it.”
- “Iris is waiting for your decision. Approve or decline its request first.”
- “The computer that runs Iris is not connected. Start fresh when it is back.”
- “Update Sigo on the computer that runs Iris first, then try again.”
- “The computer that runs Iris did not confirm it. Check the connection and try again.”
- “The orders page takes a second to open. Can you find out why?”
- “It reads the whole orders table every time. An index fixes that: on staging it went from 1.2 s to 90 ms.”
- “Write the release notes for 0.2.0 from what was merged.”
- “People can’t pay in Safari. Can you look?”
- “I found it. Safari holds the click back until the payment window is ready.”
- “Now make the checkout page open faster.”
- “I started an agent on it in its own Worktree. I will write to you there and here when it is done.”
- “via Telegram”
- “Show the total on the button too.”
- “Done. I had it checked again, with VoiceOver this time.”
- “I asked the agent for your changes.”
- “Let two coupons work together”
- “Queued · Starts when another agent is finished”
- “Release notes for 0.2.0”
- “Waiting for agent limit · Goes on at 14:30”
- “Update Vite to 7.2”
- “Its terminal cannot be reached · Goes on by itself when it can”
- “Fix Safari pay click”
- “Your text is in the agent’s message field · Send or clear it, and the agent goes on”
- “Open terminal”
- “Tidy the settings page”
- “Sigo cannot read the agent’s message field · Open the terminal to see what it waits for”
- “Update Vite to 7.2, please.”
- “Adding the index”
- “Reading 14 merged pull requests”
- “Checkout totals round wrong for JPY. Take a look.”
- “Close the Linear issues that shipped in 0.2.0.”
- “Seven issues shipped. I could not close them: Linear signed me out.”
- “Does the refund flow match the page “Refund rules” in Notion?”
- “Closing 7 issues in Linear”
- “Reading Refund rules in Notion”
- “Any new errors since the release?”
- “Two, both from the same timeout in the payment window. I wrote them down in PAY-39.”
- “Iris has nothing to think with yet”
- “Use a plan you already pay for, or paste a key.”
- “Choose a model”
- “Codex signed you out”
- “Iris goes on as soon as you sign in again.”
- “Sign in”
- “Use another model”
- “Your ChatGPT plan is used up until 14:30”
- “Iris goes on then, or now with another model.”
- “DeepSeek rejected the key”
- “Iris goes on as soon as it has a new one.”
- “Replace key”
- “The payout export times out”
- “#eng (Telegram)”
- “Which test covers the Safari button?”
- “Payments (Telegram)”
- “Who looks at the checkout changes this week?”
- “Why did some receipts arrive twice after the webhook retry on Friday?”
- “Dec 18”
- “Can we still support Safari 15?”
- “Ended · Checkout beta (Telegram)”
- “Dec 9”
- “Tasks”
- “Needs you”
- “Orders page is slow”
- “Add an index to the orders table?”
- “Working”
- “Done”
- “Fix the Safari pay click”
- “You accepted it”
- “Retire the old payment SDK”
- “Outside conversations”
- “Computer offline. These are the conversations this phone has.”
- “What people ask Iris in a chat app shows up here.”
- “Model”
- “What Iris thinks with, also in its routines.”
- “Add provider”
- “DeepSeek”
- “Key rejected. Replace it, or pick another.”
- “API key”
- “Codex”
- “Your ChatGPT plan”
- “Claude Code”
- “Sign in to use your Claude plan”
- “When an agent asks”
- “Iris answers your agents for you. The agent keeps your access; Sigo does not sandbox it.”
- “Answer for me”
- “Iris answers what it can judge and brings you the rest.”
- “Ask me everything”
- “Every question of an agent comes to you.”
- “Sigo makes sure”
- “Iris runs no command and writes no file itself”
- “Only you answer a guardrail”
- “Iris never allows something from now on”
- “Iris never stops a terminal you lent”
- “Every answer is listed in the chat”
- “Sigo cannot make sure”
- “What an agent does with access it already has”
- “Start fresh with Iris?”
- “Iris forgets this conversation for good, but you still see the messages, and its SOUL.md, MEMORY.md, skills and tasks stay as they are.”
- “Starting…”
- “Try again”
- “Start fresh”
- “What should Iris do?”
- “It works on its own, on the Cloud computer, and asks you here when it needs a decision.”
- “This is taking longer than usual”
- “Waiting for Cloud computer to answer.”
- “The chat could not be loaded”
- “The Cloud computer did not answer. Iris is not affected.”
- “Update Sigo to read this chat”
- “Iris already uses a newer version than this phone.”
- “Open App Store”
- “Open Google Play”
- “Iris was deleted”
- “That happened on another of your devices.”
- “See your Bots”
- “Iris starts fresh with your next message.”
- “Cloud computer · offline”
- “No connection”
- “Connecting to Cloud computer…”
- “Leave out the test changes”
- “Kept until you are back”
- “Message”
- “M9 6h11M9 12h11M9 18h11M4 6h.010M4 12h.010M4 18h.010”
- “M3 5h12v8H8l-4 3v-3H3zM18 9h3v8h-1v3l-4-3h-5v-1”
- “M12 3v3M12 18v3M3 12h3M18 12h3M8 8h8v8H8z”
- “Connectors”
- “M9 3v5M15 3v5M6 8h12v3a6 6 0 0 1-12 0zM12 17v4”
- “Answers”
- “For me”
- “M4 5h16v11H9l-5 4z”
- “m5 7 5 5-5 5M12.500 18H19”
- “Start fresh…”
- “M4 12a8 8 0 1 0 2.500-5.800M4 4v4.500h4.500”
- “Pause Iris”
- “M8 5v14M16 5v14”
