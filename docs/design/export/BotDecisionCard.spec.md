<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Component · BotDecisionCard bot decision card (BotDecisionCard)

- Source: [BotDecisionCard.dc.html](../BotDecisionCard.dc.html)
- Source hash: `sha256:8d89e5b7b9184900`
- Page title: Component · Bot decision card
- Group: Shared components
- Preview size: 680 × 1000
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `platform` | enum | desk / ios / android | "desk" |
| `kind` | enum | question / guardrail / delivery / failed / setting / reconnect / connect / turnOn | "delivery" |
| `state` | enum | open / longOptions / longText / outsideText / note / notSent / signingIn / notSignedIn / resolved / resolvedElsewhere / stale | "open" |
| `preview` | enum | ready / unavailable | "ready" |
| `cause` | enum | task / model / interrupted | "task" |
| `focused` | boolean | true / false | false |
| `item` | data | — | — |
| `when` | data | — | — |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| platform=desk, kind=guardrail / delivery, state=open, focused=true / false | desktop | partial | 0 |
| platform=desk, kind=question / guardrail / delivery / failed / setting, state=open, cause=task | desktop | partial | 0 |
| platform=desk, kind=guardrail / delivery, state=resolved / resolvedElsewhere / stale | desktop | partial | 0 |
| platform=desk, kind=delivery, state=open, preview=ready / unavailable | desktop | partial | 0 |
| platform=ios, kind=question / guardrail / delivery / failed / setting, state=open, cause=task | ios | partial | 0 |
| platform=ios, kind=guardrail / delivery, state=resolved / resolvedElsewhere / stale | ios | partial | 0 |
| platform=ios, kind=delivery, state=open, preview=ready / unavailable | ios | partial | 0 |
| platform=desk, kind=failed, state=open, cause=model / interrupted | desktop | partial | 1 |
| platform=ios, kind=failed, state=open, cause=model / interrupted | ios | partial | 1 |
| platform=desk, kind=guardrail, state=longText / outsideText | desktop | partial | 0 |
| platform=desk, kind=question, state=longOptions | desktop | not-started | 0 |
| platform=desk, kind=guardrail / delivery, state=note | desktop | not-started | 0 |
| platform=desk, kind=guardrail, state=notSent | desktop | not-started | 0 |
| platform=ios, kind=guardrail, state=longText / outsideText | ios | partial | 0 |
| platform=ios, kind=question, state=longOptions | ios | not-started | 0 |
| platform=ios, kind=guardrail / delivery, state=note | ios | not-started | 0 |
| platform=ios, kind=guardrail, state=notSent | ios | not-started | 0 |
| platform=android, kind=question / guardrail / delivery / failed, state=open, cause=task | android | not-started | 0 |
| platform=android, kind=guardrail, state=resolvedElsewhere / note / notSent | android | not-started | 0 |
| platform=desk, kind=reconnect / connect / turnOn, state=open / resolved / resolvedElsewhere / stale | desktop | not-started | 0 |
| platform=desk, kind=reconnect / connect, state=signingIn / notSignedIn | desktop | not-started | 0 |
| platform=ios, kind=reconnect / connect / turnOn, state=open / resolved / resolvedElsewhere / stale | ios | not-started | 0 |
| platform=ios, kind=reconnect, state=signingIn / notSignedIn | ios | not-started | 0 |
| platform=android, kind=reconnect / connect / turnOn, state=open / resolved / resolvedElsewhere / stale | android | not-started | 0 |
| platform=android, kind=reconnect, state=signingIn / notSignedIn | android | not-started | 0 |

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
| platform=desk, kind=guardrail, state=resolved | dark | `BotDecisionCard/platform-desk__kind-guardrail__state-resolved.dark.png` |
| platform=desk, kind=guardrail, state=resolved | light | `BotDecisionCard/platform-desk__kind-guardrail__state-resolved.light.png` |
| platform=desk, kind=guardrail, state=resolvedElsewhere | dark | `BotDecisionCard/platform-desk__kind-guardrail__state-resolvedElsewhere.dark.png` |
| platform=desk, kind=guardrail, state=resolvedElsewhere | light | `BotDecisionCard/platform-desk__kind-guardrail__state-resolvedElsewhere.light.png` |
| platform=desk, kind=guardrail, state=stale | dark | `BotDecisionCard/platform-desk__kind-guardrail__state-stale.dark.png` |
| platform=desk, kind=guardrail, state=stale | light | `BotDecisionCard/platform-desk__kind-guardrail__state-stale.light.png` |
| platform=desk, kind=delivery, state=resolved | dark | `BotDecisionCard/platform-desk__kind-delivery__state-resolved.dark.png` |
| platform=desk, kind=delivery, state=resolved | light | `BotDecisionCard/platform-desk__kind-delivery__state-resolved.light.png` |
| platform=desk, kind=delivery, state=resolvedElsewhere | dark | `BotDecisionCard/platform-desk__kind-delivery__state-resolvedElsewhere.dark.png` |
| platform=desk, kind=delivery, state=resolvedElsewhere | light | `BotDecisionCard/platform-desk__kind-delivery__state-resolvedElsewhere.light.png` |
| platform=desk, kind=delivery, state=stale | dark | `BotDecisionCard/platform-desk__kind-delivery__state-stale.dark.png` |
| platform=desk, kind=delivery, state=stale | light | `BotDecisionCard/platform-desk__kind-delivery__state-stale.light.png` |
| platform=desk, kind=delivery, state=open, preview=ready | dark | `BotDecisionCard/platform-desk__kind-delivery__state-open__preview-ready.dark.png` |
| platform=desk, kind=delivery, state=open, preview=ready | light | `BotDecisionCard/platform-desk__kind-delivery__state-open__preview-ready.light.png` |
| platform=desk, kind=delivery, state=open, preview=unavailable | dark | `BotDecisionCard/platform-desk__kind-delivery__state-open__preview-unavailable.dark.png` |
| platform=desk, kind=delivery, state=open, preview=unavailable | light | `BotDecisionCard/platform-desk__kind-delivery__state-open__preview-unavailable.light.png` |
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
| platform=ios, kind=guardrail, state=resolved | dark | `BotDecisionCard/platform-ios__kind-guardrail__state-resolved.dark.png` |
| platform=ios, kind=guardrail, state=resolved | light | `BotDecisionCard/platform-ios__kind-guardrail__state-resolved.light.png` |
| platform=ios, kind=guardrail, state=resolvedElsewhere | dark | `BotDecisionCard/platform-ios__kind-guardrail__state-resolvedElsewhere.dark.png` |
| platform=ios, kind=guardrail, state=resolvedElsewhere | light | `BotDecisionCard/platform-ios__kind-guardrail__state-resolvedElsewhere.light.png` |
| platform=ios, kind=guardrail, state=stale | dark | `BotDecisionCard/platform-ios__kind-guardrail__state-stale.dark.png` |
| platform=ios, kind=guardrail, state=stale | light | `BotDecisionCard/platform-ios__kind-guardrail__state-stale.light.png` |
| platform=ios, kind=delivery, state=resolved | dark | `BotDecisionCard/platform-ios__kind-delivery__state-resolved.dark.png` |
| platform=ios, kind=delivery, state=resolved | light | `BotDecisionCard/platform-ios__kind-delivery__state-resolved.light.png` |
| platform=ios, kind=delivery, state=resolvedElsewhere | dark | `BotDecisionCard/platform-ios__kind-delivery__state-resolvedElsewhere.dark.png` |
| platform=ios, kind=delivery, state=resolvedElsewhere | light | `BotDecisionCard/platform-ios__kind-delivery__state-resolvedElsewhere.light.png` |
| platform=ios, kind=delivery, state=stale | dark | `BotDecisionCard/platform-ios__kind-delivery__state-stale.dark.png` |
| platform=ios, kind=delivery, state=stale | light | `BotDecisionCard/platform-ios__kind-delivery__state-stale.light.png` |
| platform=ios, kind=delivery, state=open, preview=ready | dark | `BotDecisionCard/platform-ios__kind-delivery__state-open__preview-ready.dark.png` |
| platform=ios, kind=delivery, state=open, preview=ready | light | `BotDecisionCard/platform-ios__kind-delivery__state-open__preview-ready.light.png` |
| platform=ios, kind=delivery, state=open, preview=unavailable | dark | `BotDecisionCard/platform-ios__kind-delivery__state-open__preview-unavailable.dark.png` |
| platform=ios, kind=delivery, state=open, preview=unavailable | light | `BotDecisionCard/platform-ios__kind-delivery__state-open__preview-unavailable.light.png` |
| platform=desk, kind=failed, state=open, cause=model | dark | `BotDecisionCard/platform-desk__kind-failed__state-open__cause-model.dark.png` |
| platform=desk, kind=failed, state=open, cause=model | light | `BotDecisionCard/platform-desk__kind-failed__state-open__cause-model.light.png` |
| platform=desk, kind=failed, state=open, cause=interrupted | dark | `BotDecisionCard/platform-desk__kind-failed__state-open__cause-interrupted.dark.png` |
| platform=desk, kind=failed, state=open, cause=interrupted | light | `BotDecisionCard/platform-desk__kind-failed__state-open__cause-interrupted.light.png` |
| platform=ios, kind=failed, state=open, cause=model | dark | `BotDecisionCard/platform-ios__kind-failed__state-open__cause-model.dark.png` |
| platform=ios, kind=failed, state=open, cause=model | light | `BotDecisionCard/platform-ios__kind-failed__state-open__cause-model.light.png` |
| platform=ios, kind=failed, state=open, cause=interrupted | dark | `BotDecisionCard/platform-ios__kind-failed__state-open__cause-interrupted.dark.png` |
| platform=ios, kind=failed, state=open, cause=interrupted | light | `BotDecisionCard/platform-ios__kind-failed__state-open__cause-interrupted.light.png` |
| platform=desk, kind=guardrail, state=longText | dark | `BotDecisionCard/platform-desk__kind-guardrail__state-longText.dark.png` |
| platform=desk, kind=guardrail, state=longText | light | `BotDecisionCard/platform-desk__kind-guardrail__state-longText.light.png` |
| platform=desk, kind=guardrail, state=outsideText | dark | `BotDecisionCard/platform-desk__kind-guardrail__state-outsideText.dark.png` |
| platform=desk, kind=guardrail, state=outsideText | light | `BotDecisionCard/platform-desk__kind-guardrail__state-outsideText.light.png` |
| platform=desk, kind=question, state=longOptions | dark | `BotDecisionCard/platform-desk__kind-question__state-longOptions.dark.png` |
| platform=desk, kind=question, state=longOptions | light | `BotDecisionCard/platform-desk__kind-question__state-longOptions.light.png` |
| platform=desk, kind=guardrail, state=note | dark | `BotDecisionCard/platform-desk__kind-guardrail__state-note.dark.png` |
| platform=desk, kind=guardrail, state=note | light | `BotDecisionCard/platform-desk__kind-guardrail__state-note.light.png` |
| platform=desk, kind=delivery, state=note | dark | `BotDecisionCard/platform-desk__kind-delivery__state-note.dark.png` |
| platform=desk, kind=delivery, state=note | light | `BotDecisionCard/platform-desk__kind-delivery__state-note.light.png` |
| platform=desk, kind=guardrail, state=notSent | dark | `BotDecisionCard/platform-desk__kind-guardrail__state-notSent.dark.png` |
| platform=desk, kind=guardrail, state=notSent | light | `BotDecisionCard/platform-desk__kind-guardrail__state-notSent.light.png` |
| platform=ios, kind=guardrail, state=longText | dark | `BotDecisionCard/platform-ios__kind-guardrail__state-longText.dark.png` |
| platform=ios, kind=guardrail, state=longText | light | `BotDecisionCard/platform-ios__kind-guardrail__state-longText.light.png` |
| platform=ios, kind=guardrail, state=outsideText | dark | `BotDecisionCard/platform-ios__kind-guardrail__state-outsideText.dark.png` |
| platform=ios, kind=guardrail, state=outsideText | light | `BotDecisionCard/platform-ios__kind-guardrail__state-outsideText.light.png` |
| platform=ios, kind=question, state=longOptions | dark | `BotDecisionCard/platform-ios__kind-question__state-longOptions.dark.png` |
| platform=ios, kind=question, state=longOptions | light | `BotDecisionCard/platform-ios__kind-question__state-longOptions.light.png` |
| platform=ios, kind=guardrail, state=note | dark | `BotDecisionCard/platform-ios__kind-guardrail__state-note.dark.png` |
| platform=ios, kind=guardrail, state=note | light | `BotDecisionCard/platform-ios__kind-guardrail__state-note.light.png` |
| platform=ios, kind=delivery, state=note | dark | `BotDecisionCard/platform-ios__kind-delivery__state-note.dark.png` |
| platform=ios, kind=delivery, state=note | light | `BotDecisionCard/platform-ios__kind-delivery__state-note.light.png` |
| platform=ios, kind=guardrail, state=notSent | dark | `BotDecisionCard/platform-ios__kind-guardrail__state-notSent.dark.png` |
| platform=ios, kind=guardrail, state=notSent | light | `BotDecisionCard/platform-ios__kind-guardrail__state-notSent.light.png` |
| platform=android, kind=question, state=open, cause=task | dark | `BotDecisionCard/platform-android__kind-question__state-open__cause-task.dark.png` |
| platform=android, kind=question, state=open, cause=task | light | `BotDecisionCard/platform-android__kind-question__state-open__cause-task.light.png` |
| platform=android, kind=guardrail, state=open, cause=task | dark | `BotDecisionCard/platform-android__kind-guardrail__state-open__cause-task.dark.png` |
| platform=android, kind=guardrail, state=open, cause=task | light | `BotDecisionCard/platform-android__kind-guardrail__state-open__cause-task.light.png` |
| platform=android, kind=delivery, state=open, cause=task | dark | `BotDecisionCard/platform-android__kind-delivery__state-open__cause-task.dark.png` |
| platform=android, kind=delivery, state=open, cause=task | light | `BotDecisionCard/platform-android__kind-delivery__state-open__cause-task.light.png` |
| platform=android, kind=failed, state=open, cause=task | dark | `BotDecisionCard/platform-android__kind-failed__state-open__cause-task.dark.png` |
| platform=android, kind=failed, state=open, cause=task | light | `BotDecisionCard/platform-android__kind-failed__state-open__cause-task.light.png` |
| platform=android, kind=guardrail, state=resolvedElsewhere | dark | `BotDecisionCard/platform-android__kind-guardrail__state-resolvedElsewhere.dark.png` |
| platform=android, kind=guardrail, state=resolvedElsewhere | light | `BotDecisionCard/platform-android__kind-guardrail__state-resolvedElsewhere.light.png` |
| platform=android, kind=guardrail, state=note | dark | `BotDecisionCard/platform-android__kind-guardrail__state-note.dark.png` |
| platform=android, kind=guardrail, state=note | light | `BotDecisionCard/platform-android__kind-guardrail__state-note.light.png` |
| platform=android, kind=guardrail, state=notSent | dark | `BotDecisionCard/platform-android__kind-guardrail__state-notSent.dark.png` |
| platform=android, kind=guardrail, state=notSent | light | `BotDecisionCard/platform-android__kind-guardrail__state-notSent.light.png` |
| platform=desk, kind=reconnect, state=open | dark | `BotDecisionCard/platform-desk__kind-reconnect__state-open.dark.png` |
| platform=desk, kind=reconnect, state=open | light | `BotDecisionCard/platform-desk__kind-reconnect__state-open.light.png` |
| platform=desk, kind=reconnect, state=resolved | dark | `BotDecisionCard/platform-desk__kind-reconnect__state-resolved.dark.png` |
| platform=desk, kind=reconnect, state=resolved | light | `BotDecisionCard/platform-desk__kind-reconnect__state-resolved.light.png` |
| platform=desk, kind=reconnect, state=resolvedElsewhere | dark | `BotDecisionCard/platform-desk__kind-reconnect__state-resolvedElsewhere.dark.png` |
| platform=desk, kind=reconnect, state=resolvedElsewhere | light | `BotDecisionCard/platform-desk__kind-reconnect__state-resolvedElsewhere.light.png` |
| platform=desk, kind=reconnect, state=stale | dark | `BotDecisionCard/platform-desk__kind-reconnect__state-stale.dark.png` |
| platform=desk, kind=reconnect, state=stale | light | `BotDecisionCard/platform-desk__kind-reconnect__state-stale.light.png` |
| platform=desk, kind=connect, state=open | dark | `BotDecisionCard/platform-desk__kind-connect__state-open.dark.png` |
| platform=desk, kind=connect, state=open | light | `BotDecisionCard/platform-desk__kind-connect__state-open.light.png` |
| platform=desk, kind=connect, state=resolved | dark | `BotDecisionCard/platform-desk__kind-connect__state-resolved.dark.png` |
| platform=desk, kind=connect, state=resolved | light | `BotDecisionCard/platform-desk__kind-connect__state-resolved.light.png` |
| platform=desk, kind=connect, state=resolvedElsewhere | dark | `BotDecisionCard/platform-desk__kind-connect__state-resolvedElsewhere.dark.png` |
| platform=desk, kind=connect, state=resolvedElsewhere | light | `BotDecisionCard/platform-desk__kind-connect__state-resolvedElsewhere.light.png` |
| platform=desk, kind=connect, state=stale | dark | `BotDecisionCard/platform-desk__kind-connect__state-stale.dark.png` |
| platform=desk, kind=connect, state=stale | light | `BotDecisionCard/platform-desk__kind-connect__state-stale.light.png` |
| platform=desk, kind=turnOn, state=open | dark | `BotDecisionCard/platform-desk__kind-turnOn__state-open.dark.png` |
| platform=desk, kind=turnOn, state=open | light | `BotDecisionCard/platform-desk__kind-turnOn__state-open.light.png` |
| platform=desk, kind=turnOn, state=resolved | dark | `BotDecisionCard/platform-desk__kind-turnOn__state-resolved.dark.png` |
| platform=desk, kind=turnOn, state=resolved | light | `BotDecisionCard/platform-desk__kind-turnOn__state-resolved.light.png` |
| platform=desk, kind=turnOn, state=resolvedElsewhere | dark | `BotDecisionCard/platform-desk__kind-turnOn__state-resolvedElsewhere.dark.png` |
| platform=desk, kind=turnOn, state=resolvedElsewhere | light | `BotDecisionCard/platform-desk__kind-turnOn__state-resolvedElsewhere.light.png` |
| platform=desk, kind=turnOn, state=stale | dark | `BotDecisionCard/platform-desk__kind-turnOn__state-stale.dark.png` |
| platform=desk, kind=turnOn, state=stale | light | `BotDecisionCard/platform-desk__kind-turnOn__state-stale.light.png` |
| platform=desk, kind=reconnect, state=signingIn | dark | `BotDecisionCard/platform-desk__kind-reconnect__state-signingIn.dark.png` |
| platform=desk, kind=reconnect, state=signingIn | light | `BotDecisionCard/platform-desk__kind-reconnect__state-signingIn.light.png` |
| platform=desk, kind=reconnect, state=notSignedIn | dark | `BotDecisionCard/platform-desk__kind-reconnect__state-notSignedIn.dark.png` |
| platform=desk, kind=reconnect, state=notSignedIn | light | `BotDecisionCard/platform-desk__kind-reconnect__state-notSignedIn.light.png` |
| platform=desk, kind=connect, state=signingIn | dark | `BotDecisionCard/platform-desk__kind-connect__state-signingIn.dark.png` |
| platform=desk, kind=connect, state=signingIn | light | `BotDecisionCard/platform-desk__kind-connect__state-signingIn.light.png` |
| platform=desk, kind=connect, state=notSignedIn | dark | `BotDecisionCard/platform-desk__kind-connect__state-notSignedIn.dark.png` |
| platform=desk, kind=connect, state=notSignedIn | light | `BotDecisionCard/platform-desk__kind-connect__state-notSignedIn.light.png` |
| platform=ios, kind=reconnect, state=open | dark | `BotDecisionCard/platform-ios__kind-reconnect__state-open.dark.png` |
| platform=ios, kind=reconnect, state=open | light | `BotDecisionCard/platform-ios__kind-reconnect__state-open.light.png` |
| platform=ios, kind=reconnect, state=resolved | dark | `BotDecisionCard/platform-ios__kind-reconnect__state-resolved.dark.png` |
| platform=ios, kind=reconnect, state=resolved | light | `BotDecisionCard/platform-ios__kind-reconnect__state-resolved.light.png` |
| platform=ios, kind=reconnect, state=resolvedElsewhere | dark | `BotDecisionCard/platform-ios__kind-reconnect__state-resolvedElsewhere.dark.png` |
| platform=ios, kind=reconnect, state=resolvedElsewhere | light | `BotDecisionCard/platform-ios__kind-reconnect__state-resolvedElsewhere.light.png` |
| platform=ios, kind=reconnect, state=stale | dark | `BotDecisionCard/platform-ios__kind-reconnect__state-stale.dark.png` |
| platform=ios, kind=reconnect, state=stale | light | `BotDecisionCard/platform-ios__kind-reconnect__state-stale.light.png` |
| platform=ios, kind=connect, state=open | dark | `BotDecisionCard/platform-ios__kind-connect__state-open.dark.png` |
| platform=ios, kind=connect, state=open | light | `BotDecisionCard/platform-ios__kind-connect__state-open.light.png` |
| platform=ios, kind=connect, state=resolved | dark | `BotDecisionCard/platform-ios__kind-connect__state-resolved.dark.png` |
| platform=ios, kind=connect, state=resolved | light | `BotDecisionCard/platform-ios__kind-connect__state-resolved.light.png` |
| platform=ios, kind=connect, state=resolvedElsewhere | dark | `BotDecisionCard/platform-ios__kind-connect__state-resolvedElsewhere.dark.png` |
| platform=ios, kind=connect, state=resolvedElsewhere | light | `BotDecisionCard/platform-ios__kind-connect__state-resolvedElsewhere.light.png` |
| platform=ios, kind=connect, state=stale | dark | `BotDecisionCard/platform-ios__kind-connect__state-stale.dark.png` |
| platform=ios, kind=connect, state=stale | light | `BotDecisionCard/platform-ios__kind-connect__state-stale.light.png` |
| platform=ios, kind=turnOn, state=open | dark | `BotDecisionCard/platform-ios__kind-turnOn__state-open.dark.png` |
| platform=ios, kind=turnOn, state=open | light | `BotDecisionCard/platform-ios__kind-turnOn__state-open.light.png` |
| platform=ios, kind=turnOn, state=resolved | dark | `BotDecisionCard/platform-ios__kind-turnOn__state-resolved.dark.png` |
| platform=ios, kind=turnOn, state=resolved | light | `BotDecisionCard/platform-ios__kind-turnOn__state-resolved.light.png` |
| platform=ios, kind=turnOn, state=resolvedElsewhere | dark | `BotDecisionCard/platform-ios__kind-turnOn__state-resolvedElsewhere.dark.png` |
| platform=ios, kind=turnOn, state=resolvedElsewhere | light | `BotDecisionCard/platform-ios__kind-turnOn__state-resolvedElsewhere.light.png` |
| platform=ios, kind=turnOn, state=stale | dark | `BotDecisionCard/platform-ios__kind-turnOn__state-stale.dark.png` |
| platform=ios, kind=turnOn, state=stale | light | `BotDecisionCard/platform-ios__kind-turnOn__state-stale.light.png` |
| platform=ios, kind=reconnect, state=signingIn | dark | `BotDecisionCard/platform-ios__kind-reconnect__state-signingIn.dark.png` |
| platform=ios, kind=reconnect, state=signingIn | light | `BotDecisionCard/platform-ios__kind-reconnect__state-signingIn.light.png` |
| platform=ios, kind=reconnect, state=notSignedIn | dark | `BotDecisionCard/platform-ios__kind-reconnect__state-notSignedIn.dark.png` |
| platform=ios, kind=reconnect, state=notSignedIn | light | `BotDecisionCard/platform-ios__kind-reconnect__state-notSignedIn.light.png` |
| platform=android, kind=reconnect, state=open | dark | `BotDecisionCard/platform-android__kind-reconnect__state-open.dark.png` |
| platform=android, kind=reconnect, state=open | light | `BotDecisionCard/platform-android__kind-reconnect__state-open.light.png` |
| platform=android, kind=reconnect, state=resolved | dark | `BotDecisionCard/platform-android__kind-reconnect__state-resolved.dark.png` |
| platform=android, kind=reconnect, state=resolved | light | `BotDecisionCard/platform-android__kind-reconnect__state-resolved.light.png` |
| platform=android, kind=reconnect, state=resolvedElsewhere | dark | `BotDecisionCard/platform-android__kind-reconnect__state-resolvedElsewhere.dark.png` |
| platform=android, kind=reconnect, state=resolvedElsewhere | light | `BotDecisionCard/platform-android__kind-reconnect__state-resolvedElsewhere.light.png` |
| platform=android, kind=reconnect, state=stale | dark | `BotDecisionCard/platform-android__kind-reconnect__state-stale.dark.png` |
| platform=android, kind=reconnect, state=stale | light | `BotDecisionCard/platform-android__kind-reconnect__state-stale.light.png` |
| platform=android, kind=connect, state=open | dark | `BotDecisionCard/platform-android__kind-connect__state-open.dark.png` |
| platform=android, kind=connect, state=open | light | `BotDecisionCard/platform-android__kind-connect__state-open.light.png` |
| platform=android, kind=connect, state=resolved | dark | `BotDecisionCard/platform-android__kind-connect__state-resolved.dark.png` |
| platform=android, kind=connect, state=resolved | light | `BotDecisionCard/platform-android__kind-connect__state-resolved.light.png` |
| platform=android, kind=connect, state=resolvedElsewhere | dark | `BotDecisionCard/platform-android__kind-connect__state-resolvedElsewhere.dark.png` |
| platform=android, kind=connect, state=resolvedElsewhere | light | `BotDecisionCard/platform-android__kind-connect__state-resolvedElsewhere.light.png` |
| platform=android, kind=connect, state=stale | dark | `BotDecisionCard/platform-android__kind-connect__state-stale.dark.png` |
| platform=android, kind=connect, state=stale | light | `BotDecisionCard/platform-android__kind-connect__state-stale.light.png` |
| platform=android, kind=turnOn, state=open | dark | `BotDecisionCard/platform-android__kind-turnOn__state-open.dark.png` |
| platform=android, kind=turnOn, state=open | light | `BotDecisionCard/platform-android__kind-turnOn__state-open.light.png` |
| platform=android, kind=turnOn, state=resolved | dark | `BotDecisionCard/platform-android__kind-turnOn__state-resolved.dark.png` |
| platform=android, kind=turnOn, state=resolved | light | `BotDecisionCard/platform-android__kind-turnOn__state-resolved.light.png` |
| platform=android, kind=turnOn, state=resolvedElsewhere | dark | `BotDecisionCard/platform-android__kind-turnOn__state-resolvedElsewhere.dark.png` |
| platform=android, kind=turnOn, state=resolvedElsewhere | light | `BotDecisionCard/platform-android__kind-turnOn__state-resolvedElsewhere.light.png` |
| platform=android, kind=turnOn, state=stale | dark | `BotDecisionCard/platform-android__kind-turnOn__state-stale.dark.png` |
| platform=android, kind=turnOn, state=stale | light | `BotDecisionCard/platform-android__kind-turnOn__state-stale.light.png` |
| platform=android, kind=reconnect, state=signingIn | dark | `BotDecisionCard/platform-android__kind-reconnect__state-signingIn.dark.png` |
| platform=android, kind=reconnect, state=signingIn | light | `BotDecisionCard/platform-android__kind-reconnect__state-signingIn.light.png` |
| platform=android, kind=reconnect, state=notSignedIn | dark | `BotDecisionCard/platform-android__kind-reconnect__state-notSignedIn.dark.png` |
| platform=android, kind=reconnect, state=notSignedIn | light | `BotDecisionCard/platform-android__kind-reconnect__state-notSignedIn.light.png` |

## Shared components

- **ConnectorMark** (theme={{theme}}, platform={{platform}}, of={{card.of}}, size={{s.icon}})

## Token

`--danger`, `--elevation-composer`, `--elevation-overlay`, `--fg`, `--fg-diff-added`, `--fg-diff-removed`, `--fg-muted`, `--fg-on-primary`, `--fg-subtle`, `--fg-terminal`, `--fill-faint`, `--fill-primary`, `--fill-regular`, `--fill-strong`, `--font-mono`, `--font-sans`, `--line-focus`, `--line-hair`, `--radius-capsule`, `--radius-inner`, `--radius-panel`, `--radius-row`, `--status-attention`, `--status-done`, `--surface-card`, `--surface-float`, `--surface-terminal`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- section aria-label=“{{ariaLabel}}”
  - if `{{line}}`
    - button aria-expanded=“false” type=“button”
      - “{{line.result}}”
      - “{{line.title}}”
      - “{{line.note}}”
      - svg
  - if `{{card}}`
    - header
      - if `{{card.guardrail}}`
        - svg
        - “Guardrail”
      - if `{{card.error}}` “Error”
      - if `{{card.of}}`
        - component **ConnectorMark**
      - “{{card.what}}”
      - “{{card.time}}”
    - h3 “{{card.title}}”
    - p “{{card.about}}”
    - if `{{card.code}}`
      - pre aria-label=“{{card.codeLabel}}”
        - “{{card.code}}”
        - if `{{cut}}` “{{cut}}”
    - if `{{cut}}`
      - button type=“button” “Show full text”
    - if `{{card.facts}}`
      - p “{{card.facts}}”
    - if `{{card.message}}`
      - p aria-label=“Your message” “{{card.message}}”
    - if `{{delivery}}`
      - h4 “What you asked for”
      - ul
        - each `{{delivery.checks}}` as `c`
          - li
            - if `{{c.proven}}`
              - svg role=“img” aria-label=“Checked”
            - if `{{c.open}}`
              - svg role=“img” aria-label=“Not checked”
            - “{{c.text}}”
            - if `{{c.how}}` “{{c.how}}”
            - if `{{c.below}}`
              - button type=“button” “{{c.below}}”
            - if `{{c.note}}` “{{c.note}}”
            - if `{{c.button}}`
              - button type=“button” “{{c.button}}”
      - div role=“group” aria-label=“Pictures”
        - each `{{delivery.shots}}` as `q`
          - button aria-label=“Open {{q.label}}” type=“button”
            - if `{{q.sheet}}`
            - if `{{q.video}}`
              - svg
            - “{{q.label}}”
      - button aria-label=“View changes” type=“button”
        - “6 files”
        - “+142”
        - “−38”
        - “pay-button.tsx, use-pay-click.ts, pay-safari.spec.ts and 3 more”
        - svg
    - if `{{services}}`
      - ul
        - each `{{services}}` as `v`
          - li
            - “{{v.name}}”
            - “{{v.note}}”
            - button aria-label=“Connect {{v.name}}” type=“button” “Connect”
    - if `{{rows}}`
      - div role=“group” aria-label=“Options”
        - each `{{rows}}` as `o`
          - button type=“button”
            - if `{{o.key}}` “{{o.key}}”
            - “{{o.text}}”
    - if `{{note}}`
      - label
        - “{{note.label}}”
        - textarea “{{note.text}}”
    - if `{{waits}}`
      - p role=“status” “{{waits}}”
    - if `{{problem}}`
      - p role=“status” “{{problem}}”
    - if `{{cut}}`
      - p “Show the full text to approve.”
    - if `{{effect}}`
      - p “{{effect}}”
    - if `{{hasFoot}}`
      - footer
        - if `{{buttons}}`
          - span role=“group” aria-label=“{{group}}”
            - each `{{buttons}}` as `b`
              - button type=“button”
                - “{{b.text}}”
                - if `{{b.key}}` “{{b.key}}”
        - if `{{quiet}}`
          - button type=“button” “{{quiet}}”

## Copy

### Template

- “Guardrail”
- “Error”
- “Show full text”
- “Your message”
- “What you asked for”
- “Checked”
- “Not checked”
- “Pictures”
- “Open {{q.label}}”
- “View changes”
- “6 files”
- “+142”
- “−38”
- “pay-button.tsx, use-pay-click.ts, pay-safari.spec.ts and 3 more”
- “Connect {{v.name}}”
- “Connect”
- “Options”
- “Show the full text to approve.”

### Script (default data and state-switched copy)

- “Waiting for reply”
- “Fix only Safari this time, or both?”
- “Chrome fails now and then on the same page.”
- “Fix only Safari now, and make a separate task for Chrome with what was found so far”
- “Fix both together, even if it takes until tomorrow”
- “Only Safari”
- “Both”
- “Add an index to the orders table?”
- “Production writes need your approval.”
- “psql "$PROD_DATABASE_URL" -f migrations/0312_orders_idx.sql”
- “Will run”
- “Lock under 2 s expected · passed on staging”
- “Approve”
- “Decline with note…”
- “Open terminal”
- “Decline”
- “What should Iris do instead?”
- “Wait until the sale is over on Friday, then ask again.”
- “PAY-41 · Fix Safari pay click”
- “The Safari pay click is fixed”
- “Safari held the click back. The button now reacts to the press itself, and to the keyboard.”
- “Accept”
- “Request changes…”
- “Accept marks PAY-41 as done. It does not merge the pull request.”
- “Request changes”
- “What should change?”
- “Show the total on the button too, so VoiceOver reads it.”
- “DeepSeek did not answer”
- “Nothing was changed. Retry sends your message again.”
- “What DeepSeek said”
- “Retry”
- “Use another model”
- “Your message was not finished”
- “The Cloud computer restarted while Iris was working on it. Part of it may be done already.”
- “Checkout totals round wrong for JPY. Take a look.”
- “Dismiss”
- “SIDE-10 · Upgrade Vite to 7.2”
- “The Vite upgrade does not build”
- “One plugin does not work with it yet. Iris reinstalled everything and tried the plugin’s beta: the same error.”
- “vite-plugin-pwa 0.19 Error [ERR_REQUIRE_ESM]: require() of ES Module not supported”
- “Last output”
- “Try another way…”
- “Stop the task”
- “Set up Iris”
- “Where does Iris pick up work?”
- “Connect one now. You can add more later: just ask Iris.”
- “Later”
- “Let Iris work in zio-314/sigo?”
- “It is the repository open in sigo. Iris makes branches and pull requests there and nowhere else.”
- “Use this one”
- “Choose another…”
- “Linear”
- “Linear needs you to sign in again”
- “The sign-in for Payments expired. Iris goes on by itself once you are back.”
- “Reconnect”
- “Not now”
- “Notion”
- “Connect Notion for Iris?”
- “Iris needs it to read the page you linked.”
- “To connect a new service, open Sigo on your computer or on the web.”
- “Connect”
- “Turn on Notion for Iris?”
- “Iris needs it to read the page you linked. Cloud computer is already signed in as Payments wiki.”
- “Turn on”
- “Save a line in MEMORY.md?”
- “Iris received text from outside, such as from a connected service, so its changes need your approval. To end this, decide here, then start fresh in Bot settings.”
- “Use pnpm, never npm”
- “Bot settings”
- “Open”
- “Cancel”
- “Try again”
- “psql "$PROD_DATABASE_URL" <<'SQL'”
- “UPDATE orders SET region = 'eu-”
- “' WHERE shard =”
- “Approved”
- “Accepted”
- “Stopped”
- “Sent again”
- “GitHub Issues connected”
- “Signed in again”
- “Connected”
- “Turned on”
- “You cancelled PAY-41”
- “Someone else ran it”
- “A newer version is below”
- “Iris went on by itself”
- “A newer message went through”
- “Changed in settings”
- “Signed in again in settings”
- “Connected in settings”
- “Turned on in settings”
- “No longer needed”
- “Answered on”
- “MacBook Pro”
- “Meta+Enter”
- “VoiceOver reads the button label and the price”
- “Tested”
- “Options”
- “Actions”
- “Cut here. 1,083 more characters”
- “Not signed in. Nothing was changed.”
- “Not sent. The Cloud computer did not reply.”
- “Waiting for”
- “… Finish the sign-in in your browser.”
- “GitHub Issues”
- “Issues assigned to Iris”
- “Issues with the label bot”
- “Nobody has checked this. There is no preview for this change.”
- “Nobody has checked this. Turn on VoiceOver in the preview.”
- “Open preview”
- “The pay window opens within 300 ms in Safari 17”
- “Chrome and Firefox behave as before”
- “Safari”
- “Chrome”
- “Recording, 0:42”
