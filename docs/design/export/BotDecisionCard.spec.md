<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Component · BotDecisionCard bot decision card (BotDecisionCard)

- Source: [BotDecisionCard.dc.html](../BotDecisionCard.dc.html)
- Source hash: `sha256:e7efa72f5d8874d2`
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
| `kind` | enum | question / guardrail / setting / reconnect / connect / turnOn / agentQuestion / agentSeveral / agentPermission / agentGuardrail / agentTerminal / agentAnswers / proposal | "question" |
| `state` | enum | open / longOptions / longText / outsideText / note / confirm / notSent / signingIn / notSignedIn / offline / resolved / resolvedElsewhere / declined / stale | "open" |
| `cause` | enum | none / worktree / gaveUp / lost / model / interrupted | "none" |
| `asked` | boolean | true / false | false |
| `focused` | boolean | true / false | false |
| `bare` | boolean | true / false | false |
| `place` | data | — | — |
| `item` | data | — | — |
| `when` | data | — | — |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| platform=desk, kind=guardrail, state=open, focused=true / false | desktop | partial | 0 |
| platform=desk, kind=question / guardrail / setting, state=open, cause=none | desktop | partial | 0 |
| platform=desk, kind=guardrail, state=resolved / resolvedElsewhere / stale | desktop | partial | 0 |
| platform=ios, kind=question / guardrail / setting, state=open, cause=none | ios | partial | 0 |
| platform=ios, kind=guardrail, state=resolved / resolvedElsewhere / stale | ios | partial | 0 |
| platform=desk, kind=question, state=open, cause=model / interrupted | desktop | partial | 1 |
| platform=ios, kind=question, state=open, cause=model / interrupted | ios | partial | 1 |
| platform=desk, kind=guardrail, state=longText / outsideText | desktop | partial | 0 |
| platform=desk, kind=question, state=longOptions | desktop | partial | 0 |
| platform=desk, kind=guardrail, state=note | desktop | partial | 0 |
| platform=desk, kind=guardrail, state=notSent | desktop | partial | 0 |
| platform=ios, kind=guardrail, state=longText / outsideText | ios | partial | 0 |
| platform=ios, kind=question, state=longOptions | ios | partial | 0 |
| platform=ios, kind=guardrail, state=note | ios | partial | 0 |
| platform=ios, kind=guardrail, state=notSent | ios | partial | 0 |
| platform=android, kind=question / guardrail, state=open, cause=none | android | partial | 0 |
| platform=android, kind=guardrail, state=resolvedElsewhere / note / notSent | android | partial | 0 |
| platform=ios, kind=reconnect / connect / turnOn, state=open | ios | partial | 0 |
| platform=ios, kind=reconnect / connect / turnOn, state=resolved / resolvedElsewhere / stale | ios | partial | 1 |
| platform=ios, kind=reconnect, state=signingIn / notSignedIn | ios | partial | 0 |
| platform=android, kind=reconnect / connect / turnOn, state=open | android | partial | 0 |
| platform=android, kind=reconnect / connect / turnOn, state=resolved / resolvedElsewhere / stale | android | partial | 1 |
| platform=android, kind=reconnect, state=signingIn / notSignedIn | android | partial | 0 |
| platform=desk, kind=question, cause=worktree / gaveUp / lost, state=open | desktop | partial | 0 |
| platform=desk, kind=question, cause=worktree / gaveUp / lost, state=note / confirm / offline / notSent / resolved / resolvedElsewhere | desktop | partial | 0 |
| platform=ios, kind=question, cause=worktree / gaveUp / lost, state=open / note / confirm / offline / notSent / resolved / resolvedElsewhere | ios | partial | 0 |
| platform=android, kind=question, cause=worktree / gaveUp / lost, state=open / note / confirm / offline / notSent / resolved / resolvedElsewhere | android | partial | 0 |
| platform=desk, kind=reconnect / connect / turnOn, state=open, cause=none | desktop | partial | 0 |
| platform=desk, kind=reconnect / connect, state=signingIn / notSignedIn, cause=none | desktop | partial | 0 |
| platform=desk, kind=reconnect / connect / turnOn, state=resolved / resolvedElsewhere / stale, cause=none | desktop | partial | 2 |
| platform=desk, kind=agentQuestion / agentSeveral / agentPermission / agentGuardrail / agentTerminal, state=open, cause=none | desktop | partial | 0 |
| platform=desk, kind=agentQuestion / agentPermission / agentGuardrail, state=notSent / offline / resolved / resolvedElsewhere / stale, cause=none | desktop | partial | 0 |
| platform=desk, kind=agentQuestion / agentPermission, state=note, cause=none | desktop | partial | 0 |
| platform=desk, kind=agentGuardrail, state=longText, cause=none | desktop | partial | 0 |
| platform=desk, kind=agentAnswers, state=open / note, cause=none | desktop | partial | 0 |
| platform=ios, kind=agentQuestion / agentSeveral / agentPermission / agentGuardrail / agentTerminal, state=open, cause=none | ios | partial | 0 |
| platform=ios, kind=agentQuestion / agentPermission / agentGuardrail, state=notSent / offline / resolved / resolvedElsewhere / stale, cause=none | ios | partial | 0 |
| platform=ios, kind=agentQuestion / agentPermission, state=note, cause=none | ios | partial | 0 |
| platform=ios, kind=agentGuardrail, state=longText, cause=none | ios | partial | 0 |
| platform=ios, kind=agentAnswers, state=open / note, cause=none | ios | partial | 0 |
| platform=desk, kind=proposal, state=open / longText / notSent / offline / resolved / resolvedElsewhere / declined, cause=none | desktop | not-started | 0 |
| platform=desk, kind=guardrail / agentPermission, state=open, cause=none, asked=true / false | desktop | not-started | 0 |
| platform=ios, kind=proposal, state=open / longText / notSent / offline / resolved / resolvedElsewhere / declined, cause=none | ios | not-started | 0 |
| platform=ios, kind=guardrail / agentPermission, state=open, cause=none, asked=true / false | ios | not-started | 0 |
| platform=android, kind=proposal, state=open / longText / notSent / offline / resolved / resolvedElsewhere / declined, cause=none | android | not-started | 0 |
| platform=android, kind=guardrail / agentPermission, state=open, cause=none, asked=true / false | android | not-started | 0 |
| platform=desk, bare=true / false, kind=question / guardrail, state=open, cause=none | desktop | partial | 0 |
| platform=desk, bare=true / false, kind=reconnect / connect / turnOn, state=open, cause=none | desktop | partial | 0 |
| platform=desk, bare=true / false, kind=agentQuestion / agentSeveral / agentPermission / agentGuardrail / agentTerminal, state=open, cause=none | desktop | partial | 0 |
| platform=desk, bare=true / false, kind=proposal, state=open, cause=none | desktop | not-started | 0 |
| platform=ios, bare=true / false, kind=question / guardrail, state=open, cause=none | ios | partial | 0 |
| platform=ios, bare=true / false, kind=reconnect / connect / turnOn, state=open, cause=none | ios | partial | 0 |
| platform=ios, bare=true / false, kind=agentQuestion / agentSeveral / agentPermission / agentGuardrail / agentTerminal, state=open, cause=none | ios | partial | 0 |
| platform=ios, bare=true / false, kind=proposal, state=open, cause=none | ios | not-started | 0 |
| platform=android, bare=true / false, kind=question / guardrail, state=open, cause=none | android | partial | 0 |
| platform=android, bare=true / false, kind=reconnect / connect / turnOn, state=open, cause=none | android | partial | 0 |
| platform=android, bare=true / false, kind=agentQuestion / agentSeveral / agentPermission / agentGuardrail / agentTerminal, state=open, cause=none | android | partial | 0 |
| platform=android, bare=true / false, kind=proposal, state=open, cause=none | android | not-started | 0 |

State screenshots (run `pnpm design:render BotDecisionCard` into `docs/design/export/BotDecisionCard/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| platform=desk, kind=guardrail, state=open, focused=true | dark | `BotDecisionCard/platform-desk__kind-guardrail__state-open__focused-true.dark.png` |
| platform=desk, kind=guardrail, state=open, focused=true | light | `BotDecisionCard/platform-desk__kind-guardrail__state-open__focused-true.light.png` |
| platform=desk, kind=guardrail, state=open, focused=false | dark | `BotDecisionCard/platform-desk__kind-guardrail__state-open__focused-false.dark.png` |
| platform=desk, kind=guardrail, state=open, focused=false | light | `BotDecisionCard/platform-desk__kind-guardrail__state-open__focused-false.light.png` |
| platform=desk, kind=question, state=open, cause=none | dark | `BotDecisionCard/platform-desk__kind-question__state-open__cause-none.dark.png` |
| platform=desk, kind=question, state=open, cause=none | light | `BotDecisionCard/platform-desk__kind-question__state-open__cause-none.light.png` |
| platform=desk, kind=guardrail, state=open, cause=none | dark | `BotDecisionCard/platform-desk__kind-guardrail__state-open__cause-none.dark.png` |
| platform=desk, kind=guardrail, state=open, cause=none | light | `BotDecisionCard/platform-desk__kind-guardrail__state-open__cause-none.light.png` |
| platform=desk, kind=setting, state=open, cause=none | dark | `BotDecisionCard/platform-desk__kind-setting__state-open__cause-none.dark.png` |
| platform=desk, kind=setting, state=open, cause=none | light | `BotDecisionCard/platform-desk__kind-setting__state-open__cause-none.light.png` |
| platform=desk, kind=guardrail, state=resolved | dark | `BotDecisionCard/platform-desk__kind-guardrail__state-resolved.dark.png` |
| platform=desk, kind=guardrail, state=resolved | light | `BotDecisionCard/platform-desk__kind-guardrail__state-resolved.light.png` |
| platform=desk, kind=guardrail, state=resolvedElsewhere | dark | `BotDecisionCard/platform-desk__kind-guardrail__state-resolvedElsewhere.dark.png` |
| platform=desk, kind=guardrail, state=resolvedElsewhere | light | `BotDecisionCard/platform-desk__kind-guardrail__state-resolvedElsewhere.light.png` |
| platform=desk, kind=guardrail, state=stale | dark | `BotDecisionCard/platform-desk__kind-guardrail__state-stale.dark.png` |
| platform=desk, kind=guardrail, state=stale | light | `BotDecisionCard/platform-desk__kind-guardrail__state-stale.light.png` |
| platform=ios, kind=question, state=open, cause=none | dark | `BotDecisionCard/platform-ios__kind-question__state-open__cause-none.dark.png` |
| platform=ios, kind=question, state=open, cause=none | light | `BotDecisionCard/platform-ios__kind-question__state-open__cause-none.light.png` |
| platform=ios, kind=guardrail, state=open, cause=none | dark | `BotDecisionCard/platform-ios__kind-guardrail__state-open__cause-none.dark.png` |
| platform=ios, kind=guardrail, state=open, cause=none | light | `BotDecisionCard/platform-ios__kind-guardrail__state-open__cause-none.light.png` |
| platform=ios, kind=setting, state=open, cause=none | dark | `BotDecisionCard/platform-ios__kind-setting__state-open__cause-none.dark.png` |
| platform=ios, kind=setting, state=open, cause=none | light | `BotDecisionCard/platform-ios__kind-setting__state-open__cause-none.light.png` |
| platform=ios, kind=guardrail, state=resolved | dark | `BotDecisionCard/platform-ios__kind-guardrail__state-resolved.dark.png` |
| platform=ios, kind=guardrail, state=resolved | light | `BotDecisionCard/platform-ios__kind-guardrail__state-resolved.light.png` |
| platform=ios, kind=guardrail, state=resolvedElsewhere | dark | `BotDecisionCard/platform-ios__kind-guardrail__state-resolvedElsewhere.dark.png` |
| platform=ios, kind=guardrail, state=resolvedElsewhere | light | `BotDecisionCard/platform-ios__kind-guardrail__state-resolvedElsewhere.light.png` |
| platform=ios, kind=guardrail, state=stale | dark | `BotDecisionCard/platform-ios__kind-guardrail__state-stale.dark.png` |
| platform=ios, kind=guardrail, state=stale | light | `BotDecisionCard/platform-ios__kind-guardrail__state-stale.light.png` |
| platform=desk, kind=question, state=open, cause=model | dark | `BotDecisionCard/platform-desk__kind-question__state-open__cause-model.dark.png` |
| platform=desk, kind=question, state=open, cause=model | light | `BotDecisionCard/platform-desk__kind-question__state-open__cause-model.light.png` |
| platform=desk, kind=question, state=open, cause=interrupted | dark | `BotDecisionCard/platform-desk__kind-question__state-open__cause-interrupted.dark.png` |
| platform=desk, kind=question, state=open, cause=interrupted | light | `BotDecisionCard/platform-desk__kind-question__state-open__cause-interrupted.light.png` |
| platform=ios, kind=question, state=open, cause=model | dark | `BotDecisionCard/platform-ios__kind-question__state-open__cause-model.dark.png` |
| platform=ios, kind=question, state=open, cause=model | light | `BotDecisionCard/platform-ios__kind-question__state-open__cause-model.light.png` |
| platform=ios, kind=question, state=open, cause=interrupted | dark | `BotDecisionCard/platform-ios__kind-question__state-open__cause-interrupted.dark.png` |
| platform=ios, kind=question, state=open, cause=interrupted | light | `BotDecisionCard/platform-ios__kind-question__state-open__cause-interrupted.light.png` |
| platform=desk, kind=guardrail, state=longText | dark | `BotDecisionCard/platform-desk__kind-guardrail__state-longText.dark.png` |
| platform=desk, kind=guardrail, state=longText | light | `BotDecisionCard/platform-desk__kind-guardrail__state-longText.light.png` |
| platform=desk, kind=guardrail, state=outsideText | dark | `BotDecisionCard/platform-desk__kind-guardrail__state-outsideText.dark.png` |
| platform=desk, kind=guardrail, state=outsideText | light | `BotDecisionCard/platform-desk__kind-guardrail__state-outsideText.light.png` |
| platform=desk, kind=question, state=longOptions | dark | `BotDecisionCard/platform-desk__kind-question__state-longOptions.dark.png` |
| platform=desk, kind=question, state=longOptions | light | `BotDecisionCard/platform-desk__kind-question__state-longOptions.light.png` |
| platform=desk, kind=guardrail, state=note | dark | `BotDecisionCard/platform-desk__kind-guardrail__state-note.dark.png` |
| platform=desk, kind=guardrail, state=note | light | `BotDecisionCard/platform-desk__kind-guardrail__state-note.light.png` |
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
| platform=ios, kind=guardrail, state=notSent | dark | `BotDecisionCard/platform-ios__kind-guardrail__state-notSent.dark.png` |
| platform=ios, kind=guardrail, state=notSent | light | `BotDecisionCard/platform-ios__kind-guardrail__state-notSent.light.png` |
| platform=android, kind=question, state=open, cause=none | dark | `BotDecisionCard/platform-android__kind-question__state-open__cause-none.dark.png` |
| platform=android, kind=question, state=open, cause=none | light | `BotDecisionCard/platform-android__kind-question__state-open__cause-none.light.png` |
| platform=android, kind=guardrail, state=open, cause=none | dark | `BotDecisionCard/platform-android__kind-guardrail__state-open__cause-none.dark.png` |
| platform=android, kind=guardrail, state=open, cause=none | light | `BotDecisionCard/platform-android__kind-guardrail__state-open__cause-none.light.png` |
| platform=android, kind=guardrail, state=resolvedElsewhere | dark | `BotDecisionCard/platform-android__kind-guardrail__state-resolvedElsewhere.dark.png` |
| platform=android, kind=guardrail, state=resolvedElsewhere | light | `BotDecisionCard/platform-android__kind-guardrail__state-resolvedElsewhere.light.png` |
| platform=android, kind=guardrail, state=note | dark | `BotDecisionCard/platform-android__kind-guardrail__state-note.dark.png` |
| platform=android, kind=guardrail, state=note | light | `BotDecisionCard/platform-android__kind-guardrail__state-note.light.png` |
| platform=android, kind=guardrail, state=notSent | dark | `BotDecisionCard/platform-android__kind-guardrail__state-notSent.dark.png` |
| platform=android, kind=guardrail, state=notSent | light | `BotDecisionCard/platform-android__kind-guardrail__state-notSent.light.png` |
| platform=ios, kind=reconnect, state=open | dark | `BotDecisionCard/platform-ios__kind-reconnect__state-open.dark.png` |
| platform=ios, kind=reconnect, state=open | light | `BotDecisionCard/platform-ios__kind-reconnect__state-open.light.png` |
| platform=ios, kind=connect, state=open | dark | `BotDecisionCard/platform-ios__kind-connect__state-open.dark.png` |
| platform=ios, kind=connect, state=open | light | `BotDecisionCard/platform-ios__kind-connect__state-open.light.png` |
| platform=ios, kind=turnOn, state=open | dark | `BotDecisionCard/platform-ios__kind-turnOn__state-open.dark.png` |
| platform=ios, kind=turnOn, state=open | light | `BotDecisionCard/platform-ios__kind-turnOn__state-open.light.png` |
| platform=ios, kind=reconnect, state=resolved | dark | `BotDecisionCard/platform-ios__kind-reconnect__state-resolved.dark.png` |
| platform=ios, kind=reconnect, state=resolved | light | `BotDecisionCard/platform-ios__kind-reconnect__state-resolved.light.png` |
| platform=ios, kind=reconnect, state=resolvedElsewhere | dark | `BotDecisionCard/platform-ios__kind-reconnect__state-resolvedElsewhere.dark.png` |
| platform=ios, kind=reconnect, state=resolvedElsewhere | light | `BotDecisionCard/platform-ios__kind-reconnect__state-resolvedElsewhere.light.png` |
| platform=ios, kind=reconnect, state=stale | dark | `BotDecisionCard/platform-ios__kind-reconnect__state-stale.dark.png` |
| platform=ios, kind=reconnect, state=stale | light | `BotDecisionCard/platform-ios__kind-reconnect__state-stale.light.png` |
| platform=ios, kind=connect, state=resolved | dark | `BotDecisionCard/platform-ios__kind-connect__state-resolved.dark.png` |
| platform=ios, kind=connect, state=resolved | light | `BotDecisionCard/platform-ios__kind-connect__state-resolved.light.png` |
| platform=ios, kind=connect, state=resolvedElsewhere | dark | `BotDecisionCard/platform-ios__kind-connect__state-resolvedElsewhere.dark.png` |
| platform=ios, kind=connect, state=resolvedElsewhere | light | `BotDecisionCard/platform-ios__kind-connect__state-resolvedElsewhere.light.png` |
| platform=ios, kind=connect, state=stale | dark | `BotDecisionCard/platform-ios__kind-connect__state-stale.dark.png` |
| platform=ios, kind=connect, state=stale | light | `BotDecisionCard/platform-ios__kind-connect__state-stale.light.png` |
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
| platform=android, kind=connect, state=open | dark | `BotDecisionCard/platform-android__kind-connect__state-open.dark.png` |
| platform=android, kind=connect, state=open | light | `BotDecisionCard/platform-android__kind-connect__state-open.light.png` |
| platform=android, kind=turnOn, state=open | dark | `BotDecisionCard/platform-android__kind-turnOn__state-open.dark.png` |
| platform=android, kind=turnOn, state=open | light | `BotDecisionCard/platform-android__kind-turnOn__state-open.light.png` |
| platform=android, kind=reconnect, state=resolved | dark | `BotDecisionCard/platform-android__kind-reconnect__state-resolved.dark.png` |
| platform=android, kind=reconnect, state=resolved | light | `BotDecisionCard/platform-android__kind-reconnect__state-resolved.light.png` |
| platform=android, kind=reconnect, state=resolvedElsewhere | dark | `BotDecisionCard/platform-android__kind-reconnect__state-resolvedElsewhere.dark.png` |
| platform=android, kind=reconnect, state=resolvedElsewhere | light | `BotDecisionCard/platform-android__kind-reconnect__state-resolvedElsewhere.light.png` |
| platform=android, kind=reconnect, state=stale | dark | `BotDecisionCard/platform-android__kind-reconnect__state-stale.dark.png` |
| platform=android, kind=reconnect, state=stale | light | `BotDecisionCard/platform-android__kind-reconnect__state-stale.light.png` |
| platform=android, kind=connect, state=resolved | dark | `BotDecisionCard/platform-android__kind-connect__state-resolved.dark.png` |
| platform=android, kind=connect, state=resolved | light | `BotDecisionCard/platform-android__kind-connect__state-resolved.light.png` |
| platform=android, kind=connect, state=resolvedElsewhere | dark | `BotDecisionCard/platform-android__kind-connect__state-resolvedElsewhere.dark.png` |
| platform=android, kind=connect, state=resolvedElsewhere | light | `BotDecisionCard/platform-android__kind-connect__state-resolvedElsewhere.light.png` |
| platform=android, kind=connect, state=stale | dark | `BotDecisionCard/platform-android__kind-connect__state-stale.dark.png` |
| platform=android, kind=connect, state=stale | light | `BotDecisionCard/platform-android__kind-connect__state-stale.light.png` |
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
| platform=desk, kind=question, state=open, cause=worktree | dark | `BotDecisionCard/platform-desk__kind-question__state-open__cause-worktree.dark.png` |
| platform=desk, kind=question, state=open, cause=worktree | light | `BotDecisionCard/platform-desk__kind-question__state-open__cause-worktree.light.png` |
| platform=desk, kind=question, state=open, cause=gaveUp | dark | `BotDecisionCard/platform-desk__kind-question__state-open__cause-gaveUp.dark.png` |
| platform=desk, kind=question, state=open, cause=gaveUp | light | `BotDecisionCard/platform-desk__kind-question__state-open__cause-gaveUp.light.png` |
| platform=desk, kind=question, state=open, cause=lost | dark | `BotDecisionCard/platform-desk__kind-question__state-open__cause-lost.dark.png` |
| platform=desk, kind=question, state=open, cause=lost | light | `BotDecisionCard/platform-desk__kind-question__state-open__cause-lost.light.png` |
| platform=desk, kind=question, state=note, cause=worktree | dark | `BotDecisionCard/platform-desk__kind-question__state-note__cause-worktree.dark.png` |
| platform=desk, kind=question, state=note, cause=worktree | light | `BotDecisionCard/platform-desk__kind-question__state-note__cause-worktree.light.png` |
| platform=desk, kind=question, state=note, cause=gaveUp | dark | `BotDecisionCard/platform-desk__kind-question__state-note__cause-gaveUp.dark.png` |
| platform=desk, kind=question, state=note, cause=gaveUp | light | `BotDecisionCard/platform-desk__kind-question__state-note__cause-gaveUp.light.png` |
| platform=desk, kind=question, state=note, cause=lost | dark | `BotDecisionCard/platform-desk__kind-question__state-note__cause-lost.dark.png` |
| platform=desk, kind=question, state=note, cause=lost | light | `BotDecisionCard/platform-desk__kind-question__state-note__cause-lost.light.png` |
| platform=desk, kind=question, state=confirm, cause=worktree | dark | `BotDecisionCard/platform-desk__kind-question__state-confirm__cause-worktree.dark.png` |
| platform=desk, kind=question, state=confirm, cause=worktree | light | `BotDecisionCard/platform-desk__kind-question__state-confirm__cause-worktree.light.png` |
| platform=desk, kind=question, state=confirm, cause=gaveUp | dark | `BotDecisionCard/platform-desk__kind-question__state-confirm__cause-gaveUp.dark.png` |
| platform=desk, kind=question, state=confirm, cause=gaveUp | light | `BotDecisionCard/platform-desk__kind-question__state-confirm__cause-gaveUp.light.png` |
| platform=desk, kind=question, state=confirm, cause=lost | dark | `BotDecisionCard/platform-desk__kind-question__state-confirm__cause-lost.dark.png` |
| platform=desk, kind=question, state=confirm, cause=lost | light | `BotDecisionCard/platform-desk__kind-question__state-confirm__cause-lost.light.png` |
| platform=desk, kind=question, state=offline, cause=worktree | dark | `BotDecisionCard/platform-desk__kind-question__state-offline__cause-worktree.dark.png` |
| platform=desk, kind=question, state=offline, cause=worktree | light | `BotDecisionCard/platform-desk__kind-question__state-offline__cause-worktree.light.png` |
| platform=desk, kind=question, state=offline, cause=gaveUp | dark | `BotDecisionCard/platform-desk__kind-question__state-offline__cause-gaveUp.dark.png` |
| platform=desk, kind=question, state=offline, cause=gaveUp | light | `BotDecisionCard/platform-desk__kind-question__state-offline__cause-gaveUp.light.png` |
| platform=desk, kind=question, state=offline, cause=lost | dark | `BotDecisionCard/platform-desk__kind-question__state-offline__cause-lost.dark.png` |
| platform=desk, kind=question, state=offline, cause=lost | light | `BotDecisionCard/platform-desk__kind-question__state-offline__cause-lost.light.png` |
| platform=desk, kind=question, state=notSent, cause=worktree | dark | `BotDecisionCard/platform-desk__kind-question__state-notSent__cause-worktree.dark.png` |
| platform=desk, kind=question, state=notSent, cause=worktree | light | `BotDecisionCard/platform-desk__kind-question__state-notSent__cause-worktree.light.png` |
| platform=desk, kind=question, state=notSent, cause=gaveUp | dark | `BotDecisionCard/platform-desk__kind-question__state-notSent__cause-gaveUp.dark.png` |
| platform=desk, kind=question, state=notSent, cause=gaveUp | light | `BotDecisionCard/platform-desk__kind-question__state-notSent__cause-gaveUp.light.png` |
| platform=desk, kind=question, state=notSent, cause=lost | dark | `BotDecisionCard/platform-desk__kind-question__state-notSent__cause-lost.dark.png` |
| platform=desk, kind=question, state=notSent, cause=lost | light | `BotDecisionCard/platform-desk__kind-question__state-notSent__cause-lost.light.png` |
| platform=desk, kind=question, state=resolved, cause=worktree | dark | `BotDecisionCard/platform-desk__kind-question__state-resolved__cause-worktree.dark.png` |
| platform=desk, kind=question, state=resolved, cause=worktree | light | `BotDecisionCard/platform-desk__kind-question__state-resolved__cause-worktree.light.png` |
| platform=desk, kind=question, state=resolved, cause=gaveUp | dark | `BotDecisionCard/platform-desk__kind-question__state-resolved__cause-gaveUp.dark.png` |
| platform=desk, kind=question, state=resolved, cause=gaveUp | light | `BotDecisionCard/platform-desk__kind-question__state-resolved__cause-gaveUp.light.png` |
| platform=desk, kind=question, state=resolved, cause=lost | dark | `BotDecisionCard/platform-desk__kind-question__state-resolved__cause-lost.dark.png` |
| platform=desk, kind=question, state=resolved, cause=lost | light | `BotDecisionCard/platform-desk__kind-question__state-resolved__cause-lost.light.png` |
| platform=desk, kind=question, state=resolvedElsewhere, cause=worktree | dark | `BotDecisionCard/platform-desk__kind-question__state-resolvedElsewhere__cause-worktree.dark.png` |
| platform=desk, kind=question, state=resolvedElsewhere, cause=worktree | light | `BotDecisionCard/platform-desk__kind-question__state-resolvedElsewhere__cause-worktree.light.png` |
| platform=desk, kind=question, state=resolvedElsewhere, cause=gaveUp | dark | `BotDecisionCard/platform-desk__kind-question__state-resolvedElsewhere__cause-gaveUp.dark.png` |
| platform=desk, kind=question, state=resolvedElsewhere, cause=gaveUp | light | `BotDecisionCard/platform-desk__kind-question__state-resolvedElsewhere__cause-gaveUp.light.png` |
| platform=desk, kind=question, state=resolvedElsewhere, cause=lost | dark | `BotDecisionCard/platform-desk__kind-question__state-resolvedElsewhere__cause-lost.dark.png` |
| platform=desk, kind=question, state=resolvedElsewhere, cause=lost | light | `BotDecisionCard/platform-desk__kind-question__state-resolvedElsewhere__cause-lost.light.png` |
| platform=ios, kind=question, state=open, cause=worktree | dark | `BotDecisionCard/platform-ios__kind-question__state-open__cause-worktree.dark.png` |
| platform=ios, kind=question, state=open, cause=worktree | light | `BotDecisionCard/platform-ios__kind-question__state-open__cause-worktree.light.png` |
| platform=ios, kind=question, state=open, cause=gaveUp | dark | `BotDecisionCard/platform-ios__kind-question__state-open__cause-gaveUp.dark.png` |
| platform=ios, kind=question, state=open, cause=gaveUp | light | `BotDecisionCard/platform-ios__kind-question__state-open__cause-gaveUp.light.png` |
| platform=ios, kind=question, state=open, cause=lost | dark | `BotDecisionCard/platform-ios__kind-question__state-open__cause-lost.dark.png` |
| platform=ios, kind=question, state=open, cause=lost | light | `BotDecisionCard/platform-ios__kind-question__state-open__cause-lost.light.png` |
| platform=ios, kind=question, state=note, cause=worktree | dark | `BotDecisionCard/platform-ios__kind-question__state-note__cause-worktree.dark.png` |
| platform=ios, kind=question, state=note, cause=worktree | light | `BotDecisionCard/platform-ios__kind-question__state-note__cause-worktree.light.png` |
| platform=ios, kind=question, state=note, cause=gaveUp | dark | `BotDecisionCard/platform-ios__kind-question__state-note__cause-gaveUp.dark.png` |
| platform=ios, kind=question, state=note, cause=gaveUp | light | `BotDecisionCard/platform-ios__kind-question__state-note__cause-gaveUp.light.png` |
| platform=ios, kind=question, state=note, cause=lost | dark | `BotDecisionCard/platform-ios__kind-question__state-note__cause-lost.dark.png` |
| platform=ios, kind=question, state=note, cause=lost | light | `BotDecisionCard/platform-ios__kind-question__state-note__cause-lost.light.png` |
| platform=ios, kind=question, state=confirm, cause=worktree | dark | `BotDecisionCard/platform-ios__kind-question__state-confirm__cause-worktree.dark.png` |
| platform=ios, kind=question, state=confirm, cause=worktree | light | `BotDecisionCard/platform-ios__kind-question__state-confirm__cause-worktree.light.png` |
| platform=ios, kind=question, state=confirm, cause=gaveUp | dark | `BotDecisionCard/platform-ios__kind-question__state-confirm__cause-gaveUp.dark.png` |
| platform=ios, kind=question, state=confirm, cause=gaveUp | light | `BotDecisionCard/platform-ios__kind-question__state-confirm__cause-gaveUp.light.png` |
| platform=ios, kind=question, state=confirm, cause=lost | dark | `BotDecisionCard/platform-ios__kind-question__state-confirm__cause-lost.dark.png` |
| platform=ios, kind=question, state=confirm, cause=lost | light | `BotDecisionCard/platform-ios__kind-question__state-confirm__cause-lost.light.png` |
| platform=ios, kind=question, state=offline, cause=worktree | dark | `BotDecisionCard/platform-ios__kind-question__state-offline__cause-worktree.dark.png` |
| platform=ios, kind=question, state=offline, cause=worktree | light | `BotDecisionCard/platform-ios__kind-question__state-offline__cause-worktree.light.png` |
| platform=ios, kind=question, state=offline, cause=gaveUp | dark | `BotDecisionCard/platform-ios__kind-question__state-offline__cause-gaveUp.dark.png` |
| platform=ios, kind=question, state=offline, cause=gaveUp | light | `BotDecisionCard/platform-ios__kind-question__state-offline__cause-gaveUp.light.png` |
| platform=ios, kind=question, state=offline, cause=lost | dark | `BotDecisionCard/platform-ios__kind-question__state-offline__cause-lost.dark.png` |
| platform=ios, kind=question, state=offline, cause=lost | light | `BotDecisionCard/platform-ios__kind-question__state-offline__cause-lost.light.png` |
| platform=ios, kind=question, state=notSent, cause=worktree | dark | `BotDecisionCard/platform-ios__kind-question__state-notSent__cause-worktree.dark.png` |
| platform=ios, kind=question, state=notSent, cause=worktree | light | `BotDecisionCard/platform-ios__kind-question__state-notSent__cause-worktree.light.png` |
| platform=ios, kind=question, state=notSent, cause=gaveUp | dark | `BotDecisionCard/platform-ios__kind-question__state-notSent__cause-gaveUp.dark.png` |
| platform=ios, kind=question, state=notSent, cause=gaveUp | light | `BotDecisionCard/platform-ios__kind-question__state-notSent__cause-gaveUp.light.png` |
| platform=ios, kind=question, state=notSent, cause=lost | dark | `BotDecisionCard/platform-ios__kind-question__state-notSent__cause-lost.dark.png` |
| platform=ios, kind=question, state=notSent, cause=lost | light | `BotDecisionCard/platform-ios__kind-question__state-notSent__cause-lost.light.png` |
| platform=ios, kind=question, state=resolved, cause=worktree | dark | `BotDecisionCard/platform-ios__kind-question__state-resolved__cause-worktree.dark.png` |
| platform=ios, kind=question, state=resolved, cause=worktree | light | `BotDecisionCard/platform-ios__kind-question__state-resolved__cause-worktree.light.png` |
| platform=ios, kind=question, state=resolved, cause=gaveUp | dark | `BotDecisionCard/platform-ios__kind-question__state-resolved__cause-gaveUp.dark.png` |
| platform=ios, kind=question, state=resolved, cause=gaveUp | light | `BotDecisionCard/platform-ios__kind-question__state-resolved__cause-gaveUp.light.png` |
| platform=ios, kind=question, state=resolved, cause=lost | dark | `BotDecisionCard/platform-ios__kind-question__state-resolved__cause-lost.dark.png` |
| platform=ios, kind=question, state=resolved, cause=lost | light | `BotDecisionCard/platform-ios__kind-question__state-resolved__cause-lost.light.png` |
| platform=ios, kind=question, state=resolvedElsewhere, cause=worktree | dark | `BotDecisionCard/platform-ios__kind-question__state-resolvedElsewhere__cause-worktree.dark.png` |
| platform=ios, kind=question, state=resolvedElsewhere, cause=worktree | light | `BotDecisionCard/platform-ios__kind-question__state-resolvedElsewhere__cause-worktree.light.png` |
| platform=ios, kind=question, state=resolvedElsewhere, cause=gaveUp | dark | `BotDecisionCard/platform-ios__kind-question__state-resolvedElsewhere__cause-gaveUp.dark.png` |
| platform=ios, kind=question, state=resolvedElsewhere, cause=gaveUp | light | `BotDecisionCard/platform-ios__kind-question__state-resolvedElsewhere__cause-gaveUp.light.png` |
| platform=ios, kind=question, state=resolvedElsewhere, cause=lost | dark | `BotDecisionCard/platform-ios__kind-question__state-resolvedElsewhere__cause-lost.dark.png` |
| platform=ios, kind=question, state=resolvedElsewhere, cause=lost | light | `BotDecisionCard/platform-ios__kind-question__state-resolvedElsewhere__cause-lost.light.png` |
| platform=android, kind=question, state=open, cause=worktree | dark | `BotDecisionCard/platform-android__kind-question__state-open__cause-worktree.dark.png` |
| platform=android, kind=question, state=open, cause=worktree | light | `BotDecisionCard/platform-android__kind-question__state-open__cause-worktree.light.png` |
| platform=android, kind=question, state=open, cause=gaveUp | dark | `BotDecisionCard/platform-android__kind-question__state-open__cause-gaveUp.dark.png` |
| platform=android, kind=question, state=open, cause=gaveUp | light | `BotDecisionCard/platform-android__kind-question__state-open__cause-gaveUp.light.png` |
| platform=android, kind=question, state=open, cause=lost | dark | `BotDecisionCard/platform-android__kind-question__state-open__cause-lost.dark.png` |
| platform=android, kind=question, state=open, cause=lost | light | `BotDecisionCard/platform-android__kind-question__state-open__cause-lost.light.png` |
| platform=android, kind=question, state=note, cause=worktree | dark | `BotDecisionCard/platform-android__kind-question__state-note__cause-worktree.dark.png` |
| platform=android, kind=question, state=note, cause=worktree | light | `BotDecisionCard/platform-android__kind-question__state-note__cause-worktree.light.png` |
| platform=android, kind=question, state=note, cause=gaveUp | dark | `BotDecisionCard/platform-android__kind-question__state-note__cause-gaveUp.dark.png` |
| platform=android, kind=question, state=note, cause=gaveUp | light | `BotDecisionCard/platform-android__kind-question__state-note__cause-gaveUp.light.png` |
| platform=android, kind=question, state=note, cause=lost | dark | `BotDecisionCard/platform-android__kind-question__state-note__cause-lost.dark.png` |
| platform=android, kind=question, state=note, cause=lost | light | `BotDecisionCard/platform-android__kind-question__state-note__cause-lost.light.png` |
| platform=android, kind=question, state=confirm, cause=worktree | dark | `BotDecisionCard/platform-android__kind-question__state-confirm__cause-worktree.dark.png` |
| platform=android, kind=question, state=confirm, cause=worktree | light | `BotDecisionCard/platform-android__kind-question__state-confirm__cause-worktree.light.png` |
| platform=android, kind=question, state=confirm, cause=gaveUp | dark | `BotDecisionCard/platform-android__kind-question__state-confirm__cause-gaveUp.dark.png` |
| platform=android, kind=question, state=confirm, cause=gaveUp | light | `BotDecisionCard/platform-android__kind-question__state-confirm__cause-gaveUp.light.png` |
| platform=android, kind=question, state=confirm, cause=lost | dark | `BotDecisionCard/platform-android__kind-question__state-confirm__cause-lost.dark.png` |
| platform=android, kind=question, state=confirm, cause=lost | light | `BotDecisionCard/platform-android__kind-question__state-confirm__cause-lost.light.png` |
| platform=android, kind=question, state=offline, cause=worktree | dark | `BotDecisionCard/platform-android__kind-question__state-offline__cause-worktree.dark.png` |
| platform=android, kind=question, state=offline, cause=worktree | light | `BotDecisionCard/platform-android__kind-question__state-offline__cause-worktree.light.png` |
| platform=android, kind=question, state=offline, cause=gaveUp | dark | `BotDecisionCard/platform-android__kind-question__state-offline__cause-gaveUp.dark.png` |
| platform=android, kind=question, state=offline, cause=gaveUp | light | `BotDecisionCard/platform-android__kind-question__state-offline__cause-gaveUp.light.png` |
| platform=android, kind=question, state=offline, cause=lost | dark | `BotDecisionCard/platform-android__kind-question__state-offline__cause-lost.dark.png` |
| platform=android, kind=question, state=offline, cause=lost | light | `BotDecisionCard/platform-android__kind-question__state-offline__cause-lost.light.png` |
| platform=android, kind=question, state=notSent, cause=worktree | dark | `BotDecisionCard/platform-android__kind-question__state-notSent__cause-worktree.dark.png` |
| platform=android, kind=question, state=notSent, cause=worktree | light | `BotDecisionCard/platform-android__kind-question__state-notSent__cause-worktree.light.png` |
| platform=android, kind=question, state=notSent, cause=gaveUp | dark | `BotDecisionCard/platform-android__kind-question__state-notSent__cause-gaveUp.dark.png` |
| platform=android, kind=question, state=notSent, cause=gaveUp | light | `BotDecisionCard/platform-android__kind-question__state-notSent__cause-gaveUp.light.png` |
| platform=android, kind=question, state=notSent, cause=lost | dark | `BotDecisionCard/platform-android__kind-question__state-notSent__cause-lost.dark.png` |
| platform=android, kind=question, state=notSent, cause=lost | light | `BotDecisionCard/platform-android__kind-question__state-notSent__cause-lost.light.png` |
| platform=android, kind=question, state=resolved, cause=worktree | dark | `BotDecisionCard/platform-android__kind-question__state-resolved__cause-worktree.dark.png` |
| platform=android, kind=question, state=resolved, cause=worktree | light | `BotDecisionCard/platform-android__kind-question__state-resolved__cause-worktree.light.png` |
| platform=android, kind=question, state=resolved, cause=gaveUp | dark | `BotDecisionCard/platform-android__kind-question__state-resolved__cause-gaveUp.dark.png` |
| platform=android, kind=question, state=resolved, cause=gaveUp | light | `BotDecisionCard/platform-android__kind-question__state-resolved__cause-gaveUp.light.png` |
| platform=android, kind=question, state=resolved, cause=lost | dark | `BotDecisionCard/platform-android__kind-question__state-resolved__cause-lost.dark.png` |
| platform=android, kind=question, state=resolved, cause=lost | light | `BotDecisionCard/platform-android__kind-question__state-resolved__cause-lost.light.png` |
| platform=android, kind=question, state=resolvedElsewhere, cause=worktree | dark | `BotDecisionCard/platform-android__kind-question__state-resolvedElsewhere__cause-worktree.dark.png` |
| platform=android, kind=question, state=resolvedElsewhere, cause=worktree | light | `BotDecisionCard/platform-android__kind-question__state-resolvedElsewhere__cause-worktree.light.png` |
| platform=android, kind=question, state=resolvedElsewhere, cause=gaveUp | dark | `BotDecisionCard/platform-android__kind-question__state-resolvedElsewhere__cause-gaveUp.dark.png` |
| platform=android, kind=question, state=resolvedElsewhere, cause=gaveUp | light | `BotDecisionCard/platform-android__kind-question__state-resolvedElsewhere__cause-gaveUp.light.png` |
| platform=android, kind=question, state=resolvedElsewhere, cause=lost | dark | `BotDecisionCard/platform-android__kind-question__state-resolvedElsewhere__cause-lost.dark.png` |
| platform=android, kind=question, state=resolvedElsewhere, cause=lost | light | `BotDecisionCard/platform-android__kind-question__state-resolvedElsewhere__cause-lost.light.png` |
| platform=desk, kind=reconnect, state=open, cause=none | dark | `BotDecisionCard/platform-desk__kind-reconnect__state-open__cause-none.dark.png` |
| platform=desk, kind=reconnect, state=open, cause=none | light | `BotDecisionCard/platform-desk__kind-reconnect__state-open__cause-none.light.png` |
| platform=desk, kind=connect, state=open, cause=none | dark | `BotDecisionCard/platform-desk__kind-connect__state-open__cause-none.dark.png` |
| platform=desk, kind=connect, state=open, cause=none | light | `BotDecisionCard/platform-desk__kind-connect__state-open__cause-none.light.png` |
| platform=desk, kind=turnOn, state=open, cause=none | dark | `BotDecisionCard/platform-desk__kind-turnOn__state-open__cause-none.dark.png` |
| platform=desk, kind=turnOn, state=open, cause=none | light | `BotDecisionCard/platform-desk__kind-turnOn__state-open__cause-none.light.png` |
| platform=desk, kind=reconnect, state=signingIn, cause=none | dark | `BotDecisionCard/platform-desk__kind-reconnect__state-signingIn__cause-none.dark.png` |
| platform=desk, kind=reconnect, state=signingIn, cause=none | light | `BotDecisionCard/platform-desk__kind-reconnect__state-signingIn__cause-none.light.png` |
| platform=desk, kind=reconnect, state=notSignedIn, cause=none | dark | `BotDecisionCard/platform-desk__kind-reconnect__state-notSignedIn__cause-none.dark.png` |
| platform=desk, kind=reconnect, state=notSignedIn, cause=none | light | `BotDecisionCard/platform-desk__kind-reconnect__state-notSignedIn__cause-none.light.png` |
| platform=desk, kind=connect, state=signingIn, cause=none | dark | `BotDecisionCard/platform-desk__kind-connect__state-signingIn__cause-none.dark.png` |
| platform=desk, kind=connect, state=signingIn, cause=none | light | `BotDecisionCard/platform-desk__kind-connect__state-signingIn__cause-none.light.png` |
| platform=desk, kind=connect, state=notSignedIn, cause=none | dark | `BotDecisionCard/platform-desk__kind-connect__state-notSignedIn__cause-none.dark.png` |
| platform=desk, kind=connect, state=notSignedIn, cause=none | light | `BotDecisionCard/platform-desk__kind-connect__state-notSignedIn__cause-none.light.png` |
| platform=desk, kind=reconnect, state=resolved, cause=none | dark | `BotDecisionCard/platform-desk__kind-reconnect__state-resolved__cause-none.dark.png` |
| platform=desk, kind=reconnect, state=resolved, cause=none | light | `BotDecisionCard/platform-desk__kind-reconnect__state-resolved__cause-none.light.png` |
| platform=desk, kind=reconnect, state=resolvedElsewhere, cause=none | dark | `BotDecisionCard/platform-desk__kind-reconnect__state-resolvedElsewhere__cause-none.dark.png` |
| platform=desk, kind=reconnect, state=resolvedElsewhere, cause=none | light | `BotDecisionCard/platform-desk__kind-reconnect__state-resolvedElsewhere__cause-none.light.png` |
| platform=desk, kind=reconnect, state=stale, cause=none | dark | `BotDecisionCard/platform-desk__kind-reconnect__state-stale__cause-none.dark.png` |
| platform=desk, kind=reconnect, state=stale, cause=none | light | `BotDecisionCard/platform-desk__kind-reconnect__state-stale__cause-none.light.png` |
| platform=desk, kind=connect, state=resolved, cause=none | dark | `BotDecisionCard/platform-desk__kind-connect__state-resolved__cause-none.dark.png` |
| platform=desk, kind=connect, state=resolved, cause=none | light | `BotDecisionCard/platform-desk__kind-connect__state-resolved__cause-none.light.png` |
| platform=desk, kind=connect, state=resolvedElsewhere, cause=none | dark | `BotDecisionCard/platform-desk__kind-connect__state-resolvedElsewhere__cause-none.dark.png` |
| platform=desk, kind=connect, state=resolvedElsewhere, cause=none | light | `BotDecisionCard/platform-desk__kind-connect__state-resolvedElsewhere__cause-none.light.png` |
| platform=desk, kind=connect, state=stale, cause=none | dark | `BotDecisionCard/platform-desk__kind-connect__state-stale__cause-none.dark.png` |
| platform=desk, kind=connect, state=stale, cause=none | light | `BotDecisionCard/platform-desk__kind-connect__state-stale__cause-none.light.png` |
| platform=desk, kind=turnOn, state=resolved, cause=none | dark | `BotDecisionCard/platform-desk__kind-turnOn__state-resolved__cause-none.dark.png` |
| platform=desk, kind=turnOn, state=resolved, cause=none | light | `BotDecisionCard/platform-desk__kind-turnOn__state-resolved__cause-none.light.png` |
| platform=desk, kind=turnOn, state=resolvedElsewhere, cause=none | dark | `BotDecisionCard/platform-desk__kind-turnOn__state-resolvedElsewhere__cause-none.dark.png` |
| platform=desk, kind=turnOn, state=resolvedElsewhere, cause=none | light | `BotDecisionCard/platform-desk__kind-turnOn__state-resolvedElsewhere__cause-none.light.png` |
| platform=desk, kind=turnOn, state=stale, cause=none | dark | `BotDecisionCard/platform-desk__kind-turnOn__state-stale__cause-none.dark.png` |
| platform=desk, kind=turnOn, state=stale, cause=none | light | `BotDecisionCard/platform-desk__kind-turnOn__state-stale__cause-none.light.png` |
| platform=desk, kind=agentQuestion, state=open, cause=none | dark | `BotDecisionCard/platform-desk__kind-agentQuestion__state-open__cause-none.dark.png` |
| platform=desk, kind=agentQuestion, state=open, cause=none | light | `BotDecisionCard/platform-desk__kind-agentQuestion__state-open__cause-none.light.png` |
| platform=desk, kind=agentSeveral, state=open, cause=none | dark | `BotDecisionCard/platform-desk__kind-agentSeveral__state-open__cause-none.dark.png` |
| platform=desk, kind=agentSeveral, state=open, cause=none | light | `BotDecisionCard/platform-desk__kind-agentSeveral__state-open__cause-none.light.png` |
| platform=desk, kind=agentPermission, state=open, cause=none | dark | `BotDecisionCard/platform-desk__kind-agentPermission__state-open__cause-none.dark.png` |
| platform=desk, kind=agentPermission, state=open, cause=none | light | `BotDecisionCard/platform-desk__kind-agentPermission__state-open__cause-none.light.png` |
| platform=desk, kind=agentGuardrail, state=open, cause=none | dark | `BotDecisionCard/platform-desk__kind-agentGuardrail__state-open__cause-none.dark.png` |
| platform=desk, kind=agentGuardrail, state=open, cause=none | light | `BotDecisionCard/platform-desk__kind-agentGuardrail__state-open__cause-none.light.png` |
| platform=desk, kind=agentTerminal, state=open, cause=none | dark | `BotDecisionCard/platform-desk__kind-agentTerminal__state-open__cause-none.dark.png` |
| platform=desk, kind=agentTerminal, state=open, cause=none | light | `BotDecisionCard/platform-desk__kind-agentTerminal__state-open__cause-none.light.png` |
| platform=desk, kind=agentQuestion, state=notSent, cause=none | dark | `BotDecisionCard/platform-desk__kind-agentQuestion__state-notSent__cause-none.dark.png` |
| platform=desk, kind=agentQuestion, state=notSent, cause=none | light | `BotDecisionCard/platform-desk__kind-agentQuestion__state-notSent__cause-none.light.png` |
| platform=desk, kind=agentQuestion, state=offline, cause=none | dark | `BotDecisionCard/platform-desk__kind-agentQuestion__state-offline__cause-none.dark.png` |
| platform=desk, kind=agentQuestion, state=offline, cause=none | light | `BotDecisionCard/platform-desk__kind-agentQuestion__state-offline__cause-none.light.png` |
| platform=desk, kind=agentQuestion, state=resolved, cause=none | dark | `BotDecisionCard/platform-desk__kind-agentQuestion__state-resolved__cause-none.dark.png` |
| platform=desk, kind=agentQuestion, state=resolved, cause=none | light | `BotDecisionCard/platform-desk__kind-agentQuestion__state-resolved__cause-none.light.png` |
| platform=desk, kind=agentQuestion, state=resolvedElsewhere, cause=none | dark | `BotDecisionCard/platform-desk__kind-agentQuestion__state-resolvedElsewhere__cause-none.dark.png` |
| platform=desk, kind=agentQuestion, state=resolvedElsewhere, cause=none | light | `BotDecisionCard/platform-desk__kind-agentQuestion__state-resolvedElsewhere__cause-none.light.png` |
| platform=desk, kind=agentQuestion, state=stale, cause=none | dark | `BotDecisionCard/platform-desk__kind-agentQuestion__state-stale__cause-none.dark.png` |
| platform=desk, kind=agentQuestion, state=stale, cause=none | light | `BotDecisionCard/platform-desk__kind-agentQuestion__state-stale__cause-none.light.png` |
| platform=desk, kind=agentPermission, state=notSent, cause=none | dark | `BotDecisionCard/platform-desk__kind-agentPermission__state-notSent__cause-none.dark.png` |
| platform=desk, kind=agentPermission, state=notSent, cause=none | light | `BotDecisionCard/platform-desk__kind-agentPermission__state-notSent__cause-none.light.png` |
| platform=desk, kind=agentPermission, state=offline, cause=none | dark | `BotDecisionCard/platform-desk__kind-agentPermission__state-offline__cause-none.dark.png` |
| platform=desk, kind=agentPermission, state=offline, cause=none | light | `BotDecisionCard/platform-desk__kind-agentPermission__state-offline__cause-none.light.png` |
| platform=desk, kind=agentPermission, state=resolved, cause=none | dark | `BotDecisionCard/platform-desk__kind-agentPermission__state-resolved__cause-none.dark.png` |
| platform=desk, kind=agentPermission, state=resolved, cause=none | light | `BotDecisionCard/platform-desk__kind-agentPermission__state-resolved__cause-none.light.png` |
| platform=desk, kind=agentPermission, state=resolvedElsewhere, cause=none | dark | `BotDecisionCard/platform-desk__kind-agentPermission__state-resolvedElsewhere__cause-none.dark.png` |
| platform=desk, kind=agentPermission, state=resolvedElsewhere, cause=none | light | `BotDecisionCard/platform-desk__kind-agentPermission__state-resolvedElsewhere__cause-none.light.png` |
| platform=desk, kind=agentPermission, state=stale, cause=none | dark | `BotDecisionCard/platform-desk__kind-agentPermission__state-stale__cause-none.dark.png` |
| platform=desk, kind=agentPermission, state=stale, cause=none | light | `BotDecisionCard/platform-desk__kind-agentPermission__state-stale__cause-none.light.png` |
| platform=desk, kind=agentGuardrail, state=notSent, cause=none | dark | `BotDecisionCard/platform-desk__kind-agentGuardrail__state-notSent__cause-none.dark.png` |
| platform=desk, kind=agentGuardrail, state=notSent, cause=none | light | `BotDecisionCard/platform-desk__kind-agentGuardrail__state-notSent__cause-none.light.png` |
| platform=desk, kind=agentGuardrail, state=offline, cause=none | dark | `BotDecisionCard/platform-desk__kind-agentGuardrail__state-offline__cause-none.dark.png` |
| platform=desk, kind=agentGuardrail, state=offline, cause=none | light | `BotDecisionCard/platform-desk__kind-agentGuardrail__state-offline__cause-none.light.png` |
| platform=desk, kind=agentGuardrail, state=resolved, cause=none | dark | `BotDecisionCard/platform-desk__kind-agentGuardrail__state-resolved__cause-none.dark.png` |
| platform=desk, kind=agentGuardrail, state=resolved, cause=none | light | `BotDecisionCard/platform-desk__kind-agentGuardrail__state-resolved__cause-none.light.png` |
| platform=desk, kind=agentGuardrail, state=resolvedElsewhere, cause=none | dark | `BotDecisionCard/platform-desk__kind-agentGuardrail__state-resolvedElsewhere__cause-none.dark.png` |
| platform=desk, kind=agentGuardrail, state=resolvedElsewhere, cause=none | light | `BotDecisionCard/platform-desk__kind-agentGuardrail__state-resolvedElsewhere__cause-none.light.png` |
| platform=desk, kind=agentGuardrail, state=stale, cause=none | dark | `BotDecisionCard/platform-desk__kind-agentGuardrail__state-stale__cause-none.dark.png` |
| platform=desk, kind=agentGuardrail, state=stale, cause=none | light | `BotDecisionCard/platform-desk__kind-agentGuardrail__state-stale__cause-none.light.png` |
| platform=desk, kind=agentQuestion, state=note, cause=none | dark | `BotDecisionCard/platform-desk__kind-agentQuestion__state-note__cause-none.dark.png` |
| platform=desk, kind=agentQuestion, state=note, cause=none | light | `BotDecisionCard/platform-desk__kind-agentQuestion__state-note__cause-none.light.png` |
| platform=desk, kind=agentPermission, state=note, cause=none | dark | `BotDecisionCard/platform-desk__kind-agentPermission__state-note__cause-none.dark.png` |
| platform=desk, kind=agentPermission, state=note, cause=none | light | `BotDecisionCard/platform-desk__kind-agentPermission__state-note__cause-none.light.png` |
| platform=desk, kind=agentGuardrail, state=longText, cause=none | dark | `BotDecisionCard/platform-desk__kind-agentGuardrail__state-longText__cause-none.dark.png` |
| platform=desk, kind=agentGuardrail, state=longText, cause=none | light | `BotDecisionCard/platform-desk__kind-agentGuardrail__state-longText__cause-none.light.png` |
| platform=desk, kind=agentAnswers, state=open, cause=none | dark | `BotDecisionCard/platform-desk__kind-agentAnswers__state-open__cause-none.dark.png` |
| platform=desk, kind=agentAnswers, state=open, cause=none | light | `BotDecisionCard/platform-desk__kind-agentAnswers__state-open__cause-none.light.png` |
| platform=desk, kind=agentAnswers, state=note, cause=none | dark | `BotDecisionCard/platform-desk__kind-agentAnswers__state-note__cause-none.dark.png` |
| platform=desk, kind=agentAnswers, state=note, cause=none | light | `BotDecisionCard/platform-desk__kind-agentAnswers__state-note__cause-none.light.png` |
| platform=ios, kind=agentQuestion, state=open, cause=none | dark | `BotDecisionCard/platform-ios__kind-agentQuestion__state-open__cause-none.dark.png` |
| platform=ios, kind=agentQuestion, state=open, cause=none | light | `BotDecisionCard/platform-ios__kind-agentQuestion__state-open__cause-none.light.png` |
| platform=ios, kind=agentSeveral, state=open, cause=none | dark | `BotDecisionCard/platform-ios__kind-agentSeveral__state-open__cause-none.dark.png` |
| platform=ios, kind=agentSeveral, state=open, cause=none | light | `BotDecisionCard/platform-ios__kind-agentSeveral__state-open__cause-none.light.png` |
| platform=ios, kind=agentPermission, state=open, cause=none | dark | `BotDecisionCard/platform-ios__kind-agentPermission__state-open__cause-none.dark.png` |
| platform=ios, kind=agentPermission, state=open, cause=none | light | `BotDecisionCard/platform-ios__kind-agentPermission__state-open__cause-none.light.png` |
| platform=ios, kind=agentGuardrail, state=open, cause=none | dark | `BotDecisionCard/platform-ios__kind-agentGuardrail__state-open__cause-none.dark.png` |
| platform=ios, kind=agentGuardrail, state=open, cause=none | light | `BotDecisionCard/platform-ios__kind-agentGuardrail__state-open__cause-none.light.png` |
| platform=ios, kind=agentTerminal, state=open, cause=none | dark | `BotDecisionCard/platform-ios__kind-agentTerminal__state-open__cause-none.dark.png` |
| platform=ios, kind=agentTerminal, state=open, cause=none | light | `BotDecisionCard/platform-ios__kind-agentTerminal__state-open__cause-none.light.png` |
| platform=ios, kind=agentQuestion, state=notSent, cause=none | dark | `BotDecisionCard/platform-ios__kind-agentQuestion__state-notSent__cause-none.dark.png` |
| platform=ios, kind=agentQuestion, state=notSent, cause=none | light | `BotDecisionCard/platform-ios__kind-agentQuestion__state-notSent__cause-none.light.png` |
| platform=ios, kind=agentQuestion, state=offline, cause=none | dark | `BotDecisionCard/platform-ios__kind-agentQuestion__state-offline__cause-none.dark.png` |
| platform=ios, kind=agentQuestion, state=offline, cause=none | light | `BotDecisionCard/platform-ios__kind-agentQuestion__state-offline__cause-none.light.png` |
| platform=ios, kind=agentQuestion, state=resolved, cause=none | dark | `BotDecisionCard/platform-ios__kind-agentQuestion__state-resolved__cause-none.dark.png` |
| platform=ios, kind=agentQuestion, state=resolved, cause=none | light | `BotDecisionCard/platform-ios__kind-agentQuestion__state-resolved__cause-none.light.png` |
| platform=ios, kind=agentQuestion, state=resolvedElsewhere, cause=none | dark | `BotDecisionCard/platform-ios__kind-agentQuestion__state-resolvedElsewhere__cause-none.dark.png` |
| platform=ios, kind=agentQuestion, state=resolvedElsewhere, cause=none | light | `BotDecisionCard/platform-ios__kind-agentQuestion__state-resolvedElsewhere__cause-none.light.png` |
| platform=ios, kind=agentQuestion, state=stale, cause=none | dark | `BotDecisionCard/platform-ios__kind-agentQuestion__state-stale__cause-none.dark.png` |
| platform=ios, kind=agentQuestion, state=stale, cause=none | light | `BotDecisionCard/platform-ios__kind-agentQuestion__state-stale__cause-none.light.png` |
| platform=ios, kind=agentPermission, state=notSent, cause=none | dark | `BotDecisionCard/platform-ios__kind-agentPermission__state-notSent__cause-none.dark.png` |
| platform=ios, kind=agentPermission, state=notSent, cause=none | light | `BotDecisionCard/platform-ios__kind-agentPermission__state-notSent__cause-none.light.png` |
| platform=ios, kind=agentPermission, state=offline, cause=none | dark | `BotDecisionCard/platform-ios__kind-agentPermission__state-offline__cause-none.dark.png` |
| platform=ios, kind=agentPermission, state=offline, cause=none | light | `BotDecisionCard/platform-ios__kind-agentPermission__state-offline__cause-none.light.png` |
| platform=ios, kind=agentPermission, state=resolved, cause=none | dark | `BotDecisionCard/platform-ios__kind-agentPermission__state-resolved__cause-none.dark.png` |
| platform=ios, kind=agentPermission, state=resolved, cause=none | light | `BotDecisionCard/platform-ios__kind-agentPermission__state-resolved__cause-none.light.png` |
| platform=ios, kind=agentPermission, state=resolvedElsewhere, cause=none | dark | `BotDecisionCard/platform-ios__kind-agentPermission__state-resolvedElsewhere__cause-none.dark.png` |
| platform=ios, kind=agentPermission, state=resolvedElsewhere, cause=none | light | `BotDecisionCard/platform-ios__kind-agentPermission__state-resolvedElsewhere__cause-none.light.png` |
| platform=ios, kind=agentPermission, state=stale, cause=none | dark | `BotDecisionCard/platform-ios__kind-agentPermission__state-stale__cause-none.dark.png` |
| platform=ios, kind=agentPermission, state=stale, cause=none | light | `BotDecisionCard/platform-ios__kind-agentPermission__state-stale__cause-none.light.png` |
| platform=ios, kind=agentGuardrail, state=notSent, cause=none | dark | `BotDecisionCard/platform-ios__kind-agentGuardrail__state-notSent__cause-none.dark.png` |
| platform=ios, kind=agentGuardrail, state=notSent, cause=none | light | `BotDecisionCard/platform-ios__kind-agentGuardrail__state-notSent__cause-none.light.png` |
| platform=ios, kind=agentGuardrail, state=offline, cause=none | dark | `BotDecisionCard/platform-ios__kind-agentGuardrail__state-offline__cause-none.dark.png` |
| platform=ios, kind=agentGuardrail, state=offline, cause=none | light | `BotDecisionCard/platform-ios__kind-agentGuardrail__state-offline__cause-none.light.png` |
| platform=ios, kind=agentGuardrail, state=resolved, cause=none | dark | `BotDecisionCard/platform-ios__kind-agentGuardrail__state-resolved__cause-none.dark.png` |
| platform=ios, kind=agentGuardrail, state=resolved, cause=none | light | `BotDecisionCard/platform-ios__kind-agentGuardrail__state-resolved__cause-none.light.png` |
| platform=ios, kind=agentGuardrail, state=resolvedElsewhere, cause=none | dark | `BotDecisionCard/platform-ios__kind-agentGuardrail__state-resolvedElsewhere__cause-none.dark.png` |
| platform=ios, kind=agentGuardrail, state=resolvedElsewhere, cause=none | light | `BotDecisionCard/platform-ios__kind-agentGuardrail__state-resolvedElsewhere__cause-none.light.png` |
| platform=ios, kind=agentGuardrail, state=stale, cause=none | dark | `BotDecisionCard/platform-ios__kind-agentGuardrail__state-stale__cause-none.dark.png` |
| platform=ios, kind=agentGuardrail, state=stale, cause=none | light | `BotDecisionCard/platform-ios__kind-agentGuardrail__state-stale__cause-none.light.png` |
| platform=ios, kind=agentQuestion, state=note, cause=none | dark | `BotDecisionCard/platform-ios__kind-agentQuestion__state-note__cause-none.dark.png` |
| platform=ios, kind=agentQuestion, state=note, cause=none | light | `BotDecisionCard/platform-ios__kind-agentQuestion__state-note__cause-none.light.png` |
| platform=ios, kind=agentPermission, state=note, cause=none | dark | `BotDecisionCard/platform-ios__kind-agentPermission__state-note__cause-none.dark.png` |
| platform=ios, kind=agentPermission, state=note, cause=none | light | `BotDecisionCard/platform-ios__kind-agentPermission__state-note__cause-none.light.png` |
| platform=ios, kind=agentGuardrail, state=longText, cause=none | dark | `BotDecisionCard/platform-ios__kind-agentGuardrail__state-longText__cause-none.dark.png` |
| platform=ios, kind=agentGuardrail, state=longText, cause=none | light | `BotDecisionCard/platform-ios__kind-agentGuardrail__state-longText__cause-none.light.png` |
| platform=ios, kind=agentAnswers, state=open, cause=none | dark | `BotDecisionCard/platform-ios__kind-agentAnswers__state-open__cause-none.dark.png` |
| platform=ios, kind=agentAnswers, state=open, cause=none | light | `BotDecisionCard/platform-ios__kind-agentAnswers__state-open__cause-none.light.png` |
| platform=ios, kind=agentAnswers, state=note, cause=none | dark | `BotDecisionCard/platform-ios__kind-agentAnswers__state-note__cause-none.dark.png` |
| platform=ios, kind=agentAnswers, state=note, cause=none | light | `BotDecisionCard/platform-ios__kind-agentAnswers__state-note__cause-none.light.png` |
| platform=desk, kind=proposal, state=open, cause=none | dark | `BotDecisionCard/platform-desk__kind-proposal__state-open__cause-none.dark.png` |
| platform=desk, kind=proposal, state=open, cause=none | light | `BotDecisionCard/platform-desk__kind-proposal__state-open__cause-none.light.png` |
| platform=desk, kind=proposal, state=longText, cause=none | dark | `BotDecisionCard/platform-desk__kind-proposal__state-longText__cause-none.dark.png` |
| platform=desk, kind=proposal, state=longText, cause=none | light | `BotDecisionCard/platform-desk__kind-proposal__state-longText__cause-none.light.png` |
| platform=desk, kind=proposal, state=notSent, cause=none | dark | `BotDecisionCard/platform-desk__kind-proposal__state-notSent__cause-none.dark.png` |
| platform=desk, kind=proposal, state=notSent, cause=none | light | `BotDecisionCard/platform-desk__kind-proposal__state-notSent__cause-none.light.png` |
| platform=desk, kind=proposal, state=offline, cause=none | dark | `BotDecisionCard/platform-desk__kind-proposal__state-offline__cause-none.dark.png` |
| platform=desk, kind=proposal, state=offline, cause=none | light | `BotDecisionCard/platform-desk__kind-proposal__state-offline__cause-none.light.png` |
| platform=desk, kind=proposal, state=resolved, cause=none | dark | `BotDecisionCard/platform-desk__kind-proposal__state-resolved__cause-none.dark.png` |
| platform=desk, kind=proposal, state=resolved, cause=none | light | `BotDecisionCard/platform-desk__kind-proposal__state-resolved__cause-none.light.png` |
| platform=desk, kind=proposal, state=resolvedElsewhere, cause=none | dark | `BotDecisionCard/platform-desk__kind-proposal__state-resolvedElsewhere__cause-none.dark.png` |
| platform=desk, kind=proposal, state=resolvedElsewhere, cause=none | light | `BotDecisionCard/platform-desk__kind-proposal__state-resolvedElsewhere__cause-none.light.png` |
| platform=desk, kind=proposal, state=declined, cause=none | dark | `BotDecisionCard/platform-desk__kind-proposal__state-declined__cause-none.dark.png` |
| platform=desk, kind=proposal, state=declined, cause=none | light | `BotDecisionCard/platform-desk__kind-proposal__state-declined__cause-none.light.png` |
| platform=desk, kind=guardrail, state=open, cause=none, asked=true | dark | `BotDecisionCard/platform-desk__kind-guardrail__state-open__cause-none__asked-true.dark.png` |
| platform=desk, kind=guardrail, state=open, cause=none, asked=true | light | `BotDecisionCard/platform-desk__kind-guardrail__state-open__cause-none__asked-true.light.png` |
| platform=desk, kind=guardrail, state=open, cause=none, asked=false | dark | `BotDecisionCard/platform-desk__kind-guardrail__state-open__cause-none__asked-false.dark.png` |
| platform=desk, kind=guardrail, state=open, cause=none, asked=false | light | `BotDecisionCard/platform-desk__kind-guardrail__state-open__cause-none__asked-false.light.png` |
| platform=desk, kind=agentPermission, state=open, cause=none, asked=true | dark | `BotDecisionCard/platform-desk__kind-agentPermission__state-open__cause-none__asked-true.dark.png` |
| platform=desk, kind=agentPermission, state=open, cause=none, asked=true | light | `BotDecisionCard/platform-desk__kind-agentPermission__state-open__cause-none__asked-true.light.png` |
| platform=desk, kind=agentPermission, state=open, cause=none, asked=false | dark | `BotDecisionCard/platform-desk__kind-agentPermission__state-open__cause-none__asked-false.dark.png` |
| platform=desk, kind=agentPermission, state=open, cause=none, asked=false | light | `BotDecisionCard/platform-desk__kind-agentPermission__state-open__cause-none__asked-false.light.png` |
| platform=ios, kind=proposal, state=open, cause=none | dark | `BotDecisionCard/platform-ios__kind-proposal__state-open__cause-none.dark.png` |
| platform=ios, kind=proposal, state=open, cause=none | light | `BotDecisionCard/platform-ios__kind-proposal__state-open__cause-none.light.png` |
| platform=ios, kind=proposal, state=longText, cause=none | dark | `BotDecisionCard/platform-ios__kind-proposal__state-longText__cause-none.dark.png` |
| platform=ios, kind=proposal, state=longText, cause=none | light | `BotDecisionCard/platform-ios__kind-proposal__state-longText__cause-none.light.png` |
| platform=ios, kind=proposal, state=notSent, cause=none | dark | `BotDecisionCard/platform-ios__kind-proposal__state-notSent__cause-none.dark.png` |
| platform=ios, kind=proposal, state=notSent, cause=none | light | `BotDecisionCard/platform-ios__kind-proposal__state-notSent__cause-none.light.png` |
| platform=ios, kind=proposal, state=offline, cause=none | dark | `BotDecisionCard/platform-ios__kind-proposal__state-offline__cause-none.dark.png` |
| platform=ios, kind=proposal, state=offline, cause=none | light | `BotDecisionCard/platform-ios__kind-proposal__state-offline__cause-none.light.png` |
| platform=ios, kind=proposal, state=resolved, cause=none | dark | `BotDecisionCard/platform-ios__kind-proposal__state-resolved__cause-none.dark.png` |
| platform=ios, kind=proposal, state=resolved, cause=none | light | `BotDecisionCard/platform-ios__kind-proposal__state-resolved__cause-none.light.png` |
| platform=ios, kind=proposal, state=resolvedElsewhere, cause=none | dark | `BotDecisionCard/platform-ios__kind-proposal__state-resolvedElsewhere__cause-none.dark.png` |
| platform=ios, kind=proposal, state=resolvedElsewhere, cause=none | light | `BotDecisionCard/platform-ios__kind-proposal__state-resolvedElsewhere__cause-none.light.png` |
| platform=ios, kind=proposal, state=declined, cause=none | dark | `BotDecisionCard/platform-ios__kind-proposal__state-declined__cause-none.dark.png` |
| platform=ios, kind=proposal, state=declined, cause=none | light | `BotDecisionCard/platform-ios__kind-proposal__state-declined__cause-none.light.png` |
| platform=ios, kind=guardrail, state=open, cause=none, asked=true | dark | `BotDecisionCard/platform-ios__kind-guardrail__state-open__cause-none__asked-true.dark.png` |
| platform=ios, kind=guardrail, state=open, cause=none, asked=true | light | `BotDecisionCard/platform-ios__kind-guardrail__state-open__cause-none__asked-true.light.png` |
| platform=ios, kind=guardrail, state=open, cause=none, asked=false | dark | `BotDecisionCard/platform-ios__kind-guardrail__state-open__cause-none__asked-false.dark.png` |
| platform=ios, kind=guardrail, state=open, cause=none, asked=false | light | `BotDecisionCard/platform-ios__kind-guardrail__state-open__cause-none__asked-false.light.png` |
| platform=ios, kind=agentPermission, state=open, cause=none, asked=true | dark | `BotDecisionCard/platform-ios__kind-agentPermission__state-open__cause-none__asked-true.dark.png` |
| platform=ios, kind=agentPermission, state=open, cause=none, asked=true | light | `BotDecisionCard/platform-ios__kind-agentPermission__state-open__cause-none__asked-true.light.png` |
| platform=ios, kind=agentPermission, state=open, cause=none, asked=false | dark | `BotDecisionCard/platform-ios__kind-agentPermission__state-open__cause-none__asked-false.dark.png` |
| platform=ios, kind=agentPermission, state=open, cause=none, asked=false | light | `BotDecisionCard/platform-ios__kind-agentPermission__state-open__cause-none__asked-false.light.png` |
| platform=android, kind=proposal, state=open, cause=none | dark | `BotDecisionCard/platform-android__kind-proposal__state-open__cause-none.dark.png` |
| platform=android, kind=proposal, state=open, cause=none | light | `BotDecisionCard/platform-android__kind-proposal__state-open__cause-none.light.png` |
| platform=android, kind=proposal, state=longText, cause=none | dark | `BotDecisionCard/platform-android__kind-proposal__state-longText__cause-none.dark.png` |
| platform=android, kind=proposal, state=longText, cause=none | light | `BotDecisionCard/platform-android__kind-proposal__state-longText__cause-none.light.png` |
| platform=android, kind=proposal, state=notSent, cause=none | dark | `BotDecisionCard/platform-android__kind-proposal__state-notSent__cause-none.dark.png` |
| platform=android, kind=proposal, state=notSent, cause=none | light | `BotDecisionCard/platform-android__kind-proposal__state-notSent__cause-none.light.png` |
| platform=android, kind=proposal, state=offline, cause=none | dark | `BotDecisionCard/platform-android__kind-proposal__state-offline__cause-none.dark.png` |
| platform=android, kind=proposal, state=offline, cause=none | light | `BotDecisionCard/platform-android__kind-proposal__state-offline__cause-none.light.png` |
| platform=android, kind=proposal, state=resolved, cause=none | dark | `BotDecisionCard/platform-android__kind-proposal__state-resolved__cause-none.dark.png` |
| platform=android, kind=proposal, state=resolved, cause=none | light | `BotDecisionCard/platform-android__kind-proposal__state-resolved__cause-none.light.png` |
| platform=android, kind=proposal, state=resolvedElsewhere, cause=none | dark | `BotDecisionCard/platform-android__kind-proposal__state-resolvedElsewhere__cause-none.dark.png` |
| platform=android, kind=proposal, state=resolvedElsewhere, cause=none | light | `BotDecisionCard/platform-android__kind-proposal__state-resolvedElsewhere__cause-none.light.png` |
| platform=android, kind=proposal, state=declined, cause=none | dark | `BotDecisionCard/platform-android__kind-proposal__state-declined__cause-none.dark.png` |
| platform=android, kind=proposal, state=declined, cause=none | light | `BotDecisionCard/platform-android__kind-proposal__state-declined__cause-none.light.png` |
| platform=android, kind=guardrail, state=open, cause=none, asked=true | dark | `BotDecisionCard/platform-android__kind-guardrail__state-open__cause-none__asked-true.dark.png` |
| platform=android, kind=guardrail, state=open, cause=none, asked=true | light | `BotDecisionCard/platform-android__kind-guardrail__state-open__cause-none__asked-true.light.png` |
| platform=android, kind=guardrail, state=open, cause=none, asked=false | dark | `BotDecisionCard/platform-android__kind-guardrail__state-open__cause-none__asked-false.dark.png` |
| platform=android, kind=guardrail, state=open, cause=none, asked=false | light | `BotDecisionCard/platform-android__kind-guardrail__state-open__cause-none__asked-false.light.png` |
| platform=android, kind=agentPermission, state=open, cause=none, asked=true | dark | `BotDecisionCard/platform-android__kind-agentPermission__state-open__cause-none__asked-true.dark.png` |
| platform=android, kind=agentPermission, state=open, cause=none, asked=true | light | `BotDecisionCard/platform-android__kind-agentPermission__state-open__cause-none__asked-true.light.png` |
| platform=android, kind=agentPermission, state=open, cause=none, asked=false | dark | `BotDecisionCard/platform-android__kind-agentPermission__state-open__cause-none__asked-false.dark.png` |
| platform=android, kind=agentPermission, state=open, cause=none, asked=false | light | `BotDecisionCard/platform-android__kind-agentPermission__state-open__cause-none__asked-false.light.png` |
| platform=desk, kind=question, state=open, cause=none, bare=true | dark | `BotDecisionCard/platform-desk__kind-question__state-open__cause-none__bare-true.dark.png` |
| platform=desk, kind=question, state=open, cause=none, bare=true | light | `BotDecisionCard/platform-desk__kind-question__state-open__cause-none__bare-true.light.png` |
| platform=desk, kind=question, state=open, cause=none, bare=false | dark | `BotDecisionCard/platform-desk__kind-question__state-open__cause-none__bare-false.dark.png` |
| platform=desk, kind=question, state=open, cause=none, bare=false | light | `BotDecisionCard/platform-desk__kind-question__state-open__cause-none__bare-false.light.png` |
| platform=desk, kind=guardrail, state=open, cause=none, bare=true | dark | `BotDecisionCard/platform-desk__kind-guardrail__state-open__cause-none__bare-true.dark.png` |
| platform=desk, kind=guardrail, state=open, cause=none, bare=true | light | `BotDecisionCard/platform-desk__kind-guardrail__state-open__cause-none__bare-true.light.png` |
| platform=desk, kind=guardrail, state=open, cause=none, bare=false | dark | `BotDecisionCard/platform-desk__kind-guardrail__state-open__cause-none__bare-false.dark.png` |
| platform=desk, kind=guardrail, state=open, cause=none, bare=false | light | `BotDecisionCard/platform-desk__kind-guardrail__state-open__cause-none__bare-false.light.png` |
| platform=desk, kind=reconnect, state=open, cause=none, bare=true | dark | `BotDecisionCard/platform-desk__kind-reconnect__state-open__cause-none__bare-true.dark.png` |
| platform=desk, kind=reconnect, state=open, cause=none, bare=true | light | `BotDecisionCard/platform-desk__kind-reconnect__state-open__cause-none__bare-true.light.png` |
| platform=desk, kind=reconnect, state=open, cause=none, bare=false | dark | `BotDecisionCard/platform-desk__kind-reconnect__state-open__cause-none__bare-false.dark.png` |
| platform=desk, kind=reconnect, state=open, cause=none, bare=false | light | `BotDecisionCard/platform-desk__kind-reconnect__state-open__cause-none__bare-false.light.png` |
| platform=desk, kind=connect, state=open, cause=none, bare=true | dark | `BotDecisionCard/platform-desk__kind-connect__state-open__cause-none__bare-true.dark.png` |
| platform=desk, kind=connect, state=open, cause=none, bare=true | light | `BotDecisionCard/platform-desk__kind-connect__state-open__cause-none__bare-true.light.png` |
| platform=desk, kind=connect, state=open, cause=none, bare=false | dark | `BotDecisionCard/platform-desk__kind-connect__state-open__cause-none__bare-false.dark.png` |
| platform=desk, kind=connect, state=open, cause=none, bare=false | light | `BotDecisionCard/platform-desk__kind-connect__state-open__cause-none__bare-false.light.png` |
| platform=desk, kind=turnOn, state=open, cause=none, bare=true | dark | `BotDecisionCard/platform-desk__kind-turnOn__state-open__cause-none__bare-true.dark.png` |
| platform=desk, kind=turnOn, state=open, cause=none, bare=true | light | `BotDecisionCard/platform-desk__kind-turnOn__state-open__cause-none__bare-true.light.png` |
| platform=desk, kind=turnOn, state=open, cause=none, bare=false | dark | `BotDecisionCard/platform-desk__kind-turnOn__state-open__cause-none__bare-false.dark.png` |
| platform=desk, kind=turnOn, state=open, cause=none, bare=false | light | `BotDecisionCard/platform-desk__kind-turnOn__state-open__cause-none__bare-false.light.png` |
| platform=desk, kind=agentQuestion, state=open, cause=none, bare=true | dark | `BotDecisionCard/platform-desk__kind-agentQuestion__state-open__cause-none__bare-true.dark.png` |
| platform=desk, kind=agentQuestion, state=open, cause=none, bare=true | light | `BotDecisionCard/platform-desk__kind-agentQuestion__state-open__cause-none__bare-true.light.png` |
| platform=desk, kind=agentQuestion, state=open, cause=none, bare=false | dark | `BotDecisionCard/platform-desk__kind-agentQuestion__state-open__cause-none__bare-false.dark.png` |
| platform=desk, kind=agentQuestion, state=open, cause=none, bare=false | light | `BotDecisionCard/platform-desk__kind-agentQuestion__state-open__cause-none__bare-false.light.png` |
| platform=desk, kind=agentSeveral, state=open, cause=none, bare=true | dark | `BotDecisionCard/platform-desk__kind-agentSeveral__state-open__cause-none__bare-true.dark.png` |
| platform=desk, kind=agentSeveral, state=open, cause=none, bare=true | light | `BotDecisionCard/platform-desk__kind-agentSeveral__state-open__cause-none__bare-true.light.png` |
| platform=desk, kind=agentSeveral, state=open, cause=none, bare=false | dark | `BotDecisionCard/platform-desk__kind-agentSeveral__state-open__cause-none__bare-false.dark.png` |
| platform=desk, kind=agentSeveral, state=open, cause=none, bare=false | light | `BotDecisionCard/platform-desk__kind-agentSeveral__state-open__cause-none__bare-false.light.png` |
| platform=desk, kind=agentPermission, state=open, cause=none, bare=true | dark | `BotDecisionCard/platform-desk__kind-agentPermission__state-open__cause-none__bare-true.dark.png` |
| platform=desk, kind=agentPermission, state=open, cause=none, bare=true | light | `BotDecisionCard/platform-desk__kind-agentPermission__state-open__cause-none__bare-true.light.png` |
| platform=desk, kind=agentPermission, state=open, cause=none, bare=false | dark | `BotDecisionCard/platform-desk__kind-agentPermission__state-open__cause-none__bare-false.dark.png` |
| platform=desk, kind=agentPermission, state=open, cause=none, bare=false | light | `BotDecisionCard/platform-desk__kind-agentPermission__state-open__cause-none__bare-false.light.png` |
| platform=desk, kind=agentGuardrail, state=open, cause=none, bare=true | dark | `BotDecisionCard/platform-desk__kind-agentGuardrail__state-open__cause-none__bare-true.dark.png` |
| platform=desk, kind=agentGuardrail, state=open, cause=none, bare=true | light | `BotDecisionCard/platform-desk__kind-agentGuardrail__state-open__cause-none__bare-true.light.png` |
| platform=desk, kind=agentGuardrail, state=open, cause=none, bare=false | dark | `BotDecisionCard/platform-desk__kind-agentGuardrail__state-open__cause-none__bare-false.dark.png` |
| platform=desk, kind=agentGuardrail, state=open, cause=none, bare=false | light | `BotDecisionCard/platform-desk__kind-agentGuardrail__state-open__cause-none__bare-false.light.png` |
| platform=desk, kind=agentTerminal, state=open, cause=none, bare=true | dark | `BotDecisionCard/platform-desk__kind-agentTerminal__state-open__cause-none__bare-true.dark.png` |
| platform=desk, kind=agentTerminal, state=open, cause=none, bare=true | light | `BotDecisionCard/platform-desk__kind-agentTerminal__state-open__cause-none__bare-true.light.png` |
| platform=desk, kind=agentTerminal, state=open, cause=none, bare=false | dark | `BotDecisionCard/platform-desk__kind-agentTerminal__state-open__cause-none__bare-false.dark.png` |
| platform=desk, kind=agentTerminal, state=open, cause=none, bare=false | light | `BotDecisionCard/platform-desk__kind-agentTerminal__state-open__cause-none__bare-false.light.png` |
| platform=desk, kind=proposal, state=open, cause=none, bare=true | dark | `BotDecisionCard/platform-desk__kind-proposal__state-open__cause-none__bare-true.dark.png` |
| platform=desk, kind=proposal, state=open, cause=none, bare=true | light | `BotDecisionCard/platform-desk__kind-proposal__state-open__cause-none__bare-true.light.png` |
| platform=desk, kind=proposal, state=open, cause=none, bare=false | dark | `BotDecisionCard/platform-desk__kind-proposal__state-open__cause-none__bare-false.dark.png` |
| platform=desk, kind=proposal, state=open, cause=none, bare=false | light | `BotDecisionCard/platform-desk__kind-proposal__state-open__cause-none__bare-false.light.png` |
| platform=ios, kind=question, state=open, cause=none, bare=true | dark | `BotDecisionCard/platform-ios__kind-question__state-open__cause-none__bare-true.dark.png` |
| platform=ios, kind=question, state=open, cause=none, bare=true | light | `BotDecisionCard/platform-ios__kind-question__state-open__cause-none__bare-true.light.png` |
| platform=ios, kind=question, state=open, cause=none, bare=false | dark | `BotDecisionCard/platform-ios__kind-question__state-open__cause-none__bare-false.dark.png` |
| platform=ios, kind=question, state=open, cause=none, bare=false | light | `BotDecisionCard/platform-ios__kind-question__state-open__cause-none__bare-false.light.png` |
| platform=ios, kind=guardrail, state=open, cause=none, bare=true | dark | `BotDecisionCard/platform-ios__kind-guardrail__state-open__cause-none__bare-true.dark.png` |
| platform=ios, kind=guardrail, state=open, cause=none, bare=true | light | `BotDecisionCard/platform-ios__kind-guardrail__state-open__cause-none__bare-true.light.png` |
| platform=ios, kind=guardrail, state=open, cause=none, bare=false | dark | `BotDecisionCard/platform-ios__kind-guardrail__state-open__cause-none__bare-false.dark.png` |
| platform=ios, kind=guardrail, state=open, cause=none, bare=false | light | `BotDecisionCard/platform-ios__kind-guardrail__state-open__cause-none__bare-false.light.png` |
| platform=ios, kind=reconnect, state=open, cause=none, bare=true | dark | `BotDecisionCard/platform-ios__kind-reconnect__state-open__cause-none__bare-true.dark.png` |
| platform=ios, kind=reconnect, state=open, cause=none, bare=true | light | `BotDecisionCard/platform-ios__kind-reconnect__state-open__cause-none__bare-true.light.png` |
| platform=ios, kind=reconnect, state=open, cause=none, bare=false | dark | `BotDecisionCard/platform-ios__kind-reconnect__state-open__cause-none__bare-false.dark.png` |
| platform=ios, kind=reconnect, state=open, cause=none, bare=false | light | `BotDecisionCard/platform-ios__kind-reconnect__state-open__cause-none__bare-false.light.png` |
| platform=ios, kind=connect, state=open, cause=none, bare=true | dark | `BotDecisionCard/platform-ios__kind-connect__state-open__cause-none__bare-true.dark.png` |
| platform=ios, kind=connect, state=open, cause=none, bare=true | light | `BotDecisionCard/platform-ios__kind-connect__state-open__cause-none__bare-true.light.png` |
| platform=ios, kind=connect, state=open, cause=none, bare=false | dark | `BotDecisionCard/platform-ios__kind-connect__state-open__cause-none__bare-false.dark.png` |
| platform=ios, kind=connect, state=open, cause=none, bare=false | light | `BotDecisionCard/platform-ios__kind-connect__state-open__cause-none__bare-false.light.png` |
| platform=ios, kind=turnOn, state=open, cause=none, bare=true | dark | `BotDecisionCard/platform-ios__kind-turnOn__state-open__cause-none__bare-true.dark.png` |
| platform=ios, kind=turnOn, state=open, cause=none, bare=true | light | `BotDecisionCard/platform-ios__kind-turnOn__state-open__cause-none__bare-true.light.png` |
| platform=ios, kind=turnOn, state=open, cause=none, bare=false | dark | `BotDecisionCard/platform-ios__kind-turnOn__state-open__cause-none__bare-false.dark.png` |
| platform=ios, kind=turnOn, state=open, cause=none, bare=false | light | `BotDecisionCard/platform-ios__kind-turnOn__state-open__cause-none__bare-false.light.png` |
| platform=ios, kind=agentQuestion, state=open, cause=none, bare=true | dark | `BotDecisionCard/platform-ios__kind-agentQuestion__state-open__cause-none__bare-true.dark.png` |
| platform=ios, kind=agentQuestion, state=open, cause=none, bare=true | light | `BotDecisionCard/platform-ios__kind-agentQuestion__state-open__cause-none__bare-true.light.png` |
| platform=ios, kind=agentQuestion, state=open, cause=none, bare=false | dark | `BotDecisionCard/platform-ios__kind-agentQuestion__state-open__cause-none__bare-false.dark.png` |
| platform=ios, kind=agentQuestion, state=open, cause=none, bare=false | light | `BotDecisionCard/platform-ios__kind-agentQuestion__state-open__cause-none__bare-false.light.png` |
| platform=ios, kind=agentSeveral, state=open, cause=none, bare=true | dark | `BotDecisionCard/platform-ios__kind-agentSeveral__state-open__cause-none__bare-true.dark.png` |
| platform=ios, kind=agentSeveral, state=open, cause=none, bare=true | light | `BotDecisionCard/platform-ios__kind-agentSeveral__state-open__cause-none__bare-true.light.png` |
| platform=ios, kind=agentSeveral, state=open, cause=none, bare=false | dark | `BotDecisionCard/platform-ios__kind-agentSeveral__state-open__cause-none__bare-false.dark.png` |
| platform=ios, kind=agentSeveral, state=open, cause=none, bare=false | light | `BotDecisionCard/platform-ios__kind-agentSeveral__state-open__cause-none__bare-false.light.png` |
| platform=ios, kind=agentPermission, state=open, cause=none, bare=true | dark | `BotDecisionCard/platform-ios__kind-agentPermission__state-open__cause-none__bare-true.dark.png` |
| platform=ios, kind=agentPermission, state=open, cause=none, bare=true | light | `BotDecisionCard/platform-ios__kind-agentPermission__state-open__cause-none__bare-true.light.png` |
| platform=ios, kind=agentPermission, state=open, cause=none, bare=false | dark | `BotDecisionCard/platform-ios__kind-agentPermission__state-open__cause-none__bare-false.dark.png` |
| platform=ios, kind=agentPermission, state=open, cause=none, bare=false | light | `BotDecisionCard/platform-ios__kind-agentPermission__state-open__cause-none__bare-false.light.png` |
| platform=ios, kind=agentGuardrail, state=open, cause=none, bare=true | dark | `BotDecisionCard/platform-ios__kind-agentGuardrail__state-open__cause-none__bare-true.dark.png` |
| platform=ios, kind=agentGuardrail, state=open, cause=none, bare=true | light | `BotDecisionCard/platform-ios__kind-agentGuardrail__state-open__cause-none__bare-true.light.png` |
| platform=ios, kind=agentGuardrail, state=open, cause=none, bare=false | dark | `BotDecisionCard/platform-ios__kind-agentGuardrail__state-open__cause-none__bare-false.dark.png` |
| platform=ios, kind=agentGuardrail, state=open, cause=none, bare=false | light | `BotDecisionCard/platform-ios__kind-agentGuardrail__state-open__cause-none__bare-false.light.png` |
| platform=ios, kind=agentTerminal, state=open, cause=none, bare=true | dark | `BotDecisionCard/platform-ios__kind-agentTerminal__state-open__cause-none__bare-true.dark.png` |
| platform=ios, kind=agentTerminal, state=open, cause=none, bare=true | light | `BotDecisionCard/platform-ios__kind-agentTerminal__state-open__cause-none__bare-true.light.png` |
| platform=ios, kind=agentTerminal, state=open, cause=none, bare=false | dark | `BotDecisionCard/platform-ios__kind-agentTerminal__state-open__cause-none__bare-false.dark.png` |
| platform=ios, kind=agentTerminal, state=open, cause=none, bare=false | light | `BotDecisionCard/platform-ios__kind-agentTerminal__state-open__cause-none__bare-false.light.png` |
| platform=ios, kind=proposal, state=open, cause=none, bare=true | dark | `BotDecisionCard/platform-ios__kind-proposal__state-open__cause-none__bare-true.dark.png` |
| platform=ios, kind=proposal, state=open, cause=none, bare=true | light | `BotDecisionCard/platform-ios__kind-proposal__state-open__cause-none__bare-true.light.png` |
| platform=ios, kind=proposal, state=open, cause=none, bare=false | dark | `BotDecisionCard/platform-ios__kind-proposal__state-open__cause-none__bare-false.dark.png` |
| platform=ios, kind=proposal, state=open, cause=none, bare=false | light | `BotDecisionCard/platform-ios__kind-proposal__state-open__cause-none__bare-false.light.png` |
| platform=android, kind=question, state=open, cause=none, bare=true | dark | `BotDecisionCard/platform-android__kind-question__state-open__cause-none__bare-true.dark.png` |
| platform=android, kind=question, state=open, cause=none, bare=true | light | `BotDecisionCard/platform-android__kind-question__state-open__cause-none__bare-true.light.png` |
| platform=android, kind=question, state=open, cause=none, bare=false | dark | `BotDecisionCard/platform-android__kind-question__state-open__cause-none__bare-false.dark.png` |
| platform=android, kind=question, state=open, cause=none, bare=false | light | `BotDecisionCard/platform-android__kind-question__state-open__cause-none__bare-false.light.png` |
| platform=android, kind=guardrail, state=open, cause=none, bare=true | dark | `BotDecisionCard/platform-android__kind-guardrail__state-open__cause-none__bare-true.dark.png` |
| platform=android, kind=guardrail, state=open, cause=none, bare=true | light | `BotDecisionCard/platform-android__kind-guardrail__state-open__cause-none__bare-true.light.png` |
| platform=android, kind=guardrail, state=open, cause=none, bare=false | dark | `BotDecisionCard/platform-android__kind-guardrail__state-open__cause-none__bare-false.dark.png` |
| platform=android, kind=guardrail, state=open, cause=none, bare=false | light | `BotDecisionCard/platform-android__kind-guardrail__state-open__cause-none__bare-false.light.png` |
| platform=android, kind=reconnect, state=open, cause=none, bare=true | dark | `BotDecisionCard/platform-android__kind-reconnect__state-open__cause-none__bare-true.dark.png` |
| platform=android, kind=reconnect, state=open, cause=none, bare=true | light | `BotDecisionCard/platform-android__kind-reconnect__state-open__cause-none__bare-true.light.png` |
| platform=android, kind=reconnect, state=open, cause=none, bare=false | dark | `BotDecisionCard/platform-android__kind-reconnect__state-open__cause-none__bare-false.dark.png` |
| platform=android, kind=reconnect, state=open, cause=none, bare=false | light | `BotDecisionCard/platform-android__kind-reconnect__state-open__cause-none__bare-false.light.png` |
| platform=android, kind=connect, state=open, cause=none, bare=true | dark | `BotDecisionCard/platform-android__kind-connect__state-open__cause-none__bare-true.dark.png` |
| platform=android, kind=connect, state=open, cause=none, bare=true | light | `BotDecisionCard/platform-android__kind-connect__state-open__cause-none__bare-true.light.png` |
| platform=android, kind=connect, state=open, cause=none, bare=false | dark | `BotDecisionCard/platform-android__kind-connect__state-open__cause-none__bare-false.dark.png` |
| platform=android, kind=connect, state=open, cause=none, bare=false | light | `BotDecisionCard/platform-android__kind-connect__state-open__cause-none__bare-false.light.png` |
| platform=android, kind=turnOn, state=open, cause=none, bare=true | dark | `BotDecisionCard/platform-android__kind-turnOn__state-open__cause-none__bare-true.dark.png` |
| platform=android, kind=turnOn, state=open, cause=none, bare=true | light | `BotDecisionCard/platform-android__kind-turnOn__state-open__cause-none__bare-true.light.png` |
| platform=android, kind=turnOn, state=open, cause=none, bare=false | dark | `BotDecisionCard/platform-android__kind-turnOn__state-open__cause-none__bare-false.dark.png` |
| platform=android, kind=turnOn, state=open, cause=none, bare=false | light | `BotDecisionCard/platform-android__kind-turnOn__state-open__cause-none__bare-false.light.png` |
| platform=android, kind=agentQuestion, state=open, cause=none, bare=true | dark | `BotDecisionCard/platform-android__kind-agentQuestion__state-open__cause-none__bare-true.dark.png` |
| platform=android, kind=agentQuestion, state=open, cause=none, bare=true | light | `BotDecisionCard/platform-android__kind-agentQuestion__state-open__cause-none__bare-true.light.png` |
| platform=android, kind=agentQuestion, state=open, cause=none, bare=false | dark | `BotDecisionCard/platform-android__kind-agentQuestion__state-open__cause-none__bare-false.dark.png` |
| platform=android, kind=agentQuestion, state=open, cause=none, bare=false | light | `BotDecisionCard/platform-android__kind-agentQuestion__state-open__cause-none__bare-false.light.png` |
| platform=android, kind=agentSeveral, state=open, cause=none, bare=true | dark | `BotDecisionCard/platform-android__kind-agentSeveral__state-open__cause-none__bare-true.dark.png` |
| platform=android, kind=agentSeveral, state=open, cause=none, bare=true | light | `BotDecisionCard/platform-android__kind-agentSeveral__state-open__cause-none__bare-true.light.png` |
| platform=android, kind=agentSeveral, state=open, cause=none, bare=false | dark | `BotDecisionCard/platform-android__kind-agentSeveral__state-open__cause-none__bare-false.dark.png` |
| platform=android, kind=agentSeveral, state=open, cause=none, bare=false | light | `BotDecisionCard/platform-android__kind-agentSeveral__state-open__cause-none__bare-false.light.png` |
| platform=android, kind=agentPermission, state=open, cause=none, bare=true | dark | `BotDecisionCard/platform-android__kind-agentPermission__state-open__cause-none__bare-true.dark.png` |
| platform=android, kind=agentPermission, state=open, cause=none, bare=true | light | `BotDecisionCard/platform-android__kind-agentPermission__state-open__cause-none__bare-true.light.png` |
| platform=android, kind=agentPermission, state=open, cause=none, bare=false | dark | `BotDecisionCard/platform-android__kind-agentPermission__state-open__cause-none__bare-false.dark.png` |
| platform=android, kind=agentPermission, state=open, cause=none, bare=false | light | `BotDecisionCard/platform-android__kind-agentPermission__state-open__cause-none__bare-false.light.png` |
| platform=android, kind=agentGuardrail, state=open, cause=none, bare=true | dark | `BotDecisionCard/platform-android__kind-agentGuardrail__state-open__cause-none__bare-true.dark.png` |
| platform=android, kind=agentGuardrail, state=open, cause=none, bare=true | light | `BotDecisionCard/platform-android__kind-agentGuardrail__state-open__cause-none__bare-true.light.png` |
| platform=android, kind=agentGuardrail, state=open, cause=none, bare=false | dark | `BotDecisionCard/platform-android__kind-agentGuardrail__state-open__cause-none__bare-false.dark.png` |
| platform=android, kind=agentGuardrail, state=open, cause=none, bare=false | light | `BotDecisionCard/platform-android__kind-agentGuardrail__state-open__cause-none__bare-false.light.png` |
| platform=android, kind=agentTerminal, state=open, cause=none, bare=true | dark | `BotDecisionCard/platform-android__kind-agentTerminal__state-open__cause-none__bare-true.dark.png` |
| platform=android, kind=agentTerminal, state=open, cause=none, bare=true | light | `BotDecisionCard/platform-android__kind-agentTerminal__state-open__cause-none__bare-true.light.png` |
| platform=android, kind=agentTerminal, state=open, cause=none, bare=false | dark | `BotDecisionCard/platform-android__kind-agentTerminal__state-open__cause-none__bare-false.dark.png` |
| platform=android, kind=agentTerminal, state=open, cause=none, bare=false | light | `BotDecisionCard/platform-android__kind-agentTerminal__state-open__cause-none__bare-false.light.png` |
| platform=android, kind=proposal, state=open, cause=none, bare=true | dark | `BotDecisionCard/platform-android__kind-proposal__state-open__cause-none__bare-true.dark.png` |
| platform=android, kind=proposal, state=open, cause=none, bare=true | light | `BotDecisionCard/platform-android__kind-proposal__state-open__cause-none__bare-true.light.png` |
| platform=android, kind=proposal, state=open, cause=none, bare=false | dark | `BotDecisionCard/platform-android__kind-proposal__state-open__cause-none__bare-false.dark.png` |
| platform=android, kind=proposal, state=open, cause=none, bare=false | light | `BotDecisionCard/platform-android__kind-proposal__state-open__cause-none__bare-false.light.png` |

## Shared components

- **MarkIcon** (theme={{theme}}, platform={{platform}}, who=iris, size={{s.mark}})
- **MarkIcon** (theme={{theme}}, platform={{platform}}, who={{card.who}}, size={{s.icon}})
- **ConnectorMark** (theme={{theme}}, platform={{platform}}, of={{card.of}}, size={{s.icon}})

## Token

`--danger`, `--elevation-composer`, `--elevation-composer-focus`, `--elevation-overlay`, `--fg`, `--fg-disabled`, `--fg-muted`, `--fg-on-danger`, `--fg-on-primary`, `--fg-subtle`, `--fg-terminal`, `--fill-faint`, `--fill-primary`, `--fill-regular`, `--fill-strong`, `--font-mono`, `--font-sans`, `--line`, `--line-control`, `--line-focus`, `--line-hair`, `--radius-capsule`, `--radius-card`, `--radius-inner`, `--radius-panel`, `--radius-row`, `--status-attention`, `--surface-card`, `--surface-float`, `--surface-terminal`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- section aria-label=“{{ariaLabel}}”
  - if `{{line}}`
    - button aria-expanded=“false” type=“button”
      - “{{line.result}}”
      - “{{line.title}}”
      - “{{line.note}}”
      - svg
  - if `{{answers}}`
    - button aria-expanded=“false” type=“button” “2 earlier answers”
    - “{{answers.result}}”
    - “· {{answers.note}}”
    - “{{answers.asked}}”
    - if `{{answers.words}}` “{{answers.words}}”
    - if `{{answers.corrects}}`
      - button aria-label=“Correct the answer to: {{answers.asked}}” type=“button” “Correct…”
  - if `{{card}}`
    - if `{{head}}`
      - header
        - if `{{away}}`
          - component **MarkIcon**
          - “Iris”
        - if `{{card.guardrail}}`
          - svg
          - “Guardrail”
        - if `{{card.error}}` “Failed”
        - if `{{card.who}}`
          - component **MarkIcon**
        - if `{{card.of}}`
          - component **ConnectorMark**
        - “{{card.what}}”
        - if `{{card.time}}` “{{card.time}}”
        - if `{{closes}}`
          - button aria-label=“Details of this Task” type=“button”
            - svg
          - button aria-label=“Close” type=“button”
            - svg
    - if `{{card.step}}`
      - button aria-label=“{{card.step}}. Back to question 1” type=“button”
        - svg
        - “{{card.step}}”
    - h3 “{{card.title}}”
    - if `{{card.origin}}`
      - button type=“button”
        - “Asked by”
        - “{{card.origin.who}}”
        - “in”
        - “{{card.origin.where}}”
        - svg
    - if `{{card.about}}`
      - p “{{card.about}}”
    - if `{{card.done}}`
      - h4 “It is done when”
      - ul
        - each `{{card.done}}` as `d`
          - li “{{d}}”
    - if `{{card.codeHead}}`
      - p “{{card.codeHead}}”
    - if `{{card.code}}`
      - pre aria-label=“{{card.codeLabel}}”
        - “{{card.code}}”
        - if `{{cut}}` “{{cut}}”
    - if `{{taskCut}}`
      - p “{{cut}}”
    - if `{{cut}}`
      - button type=“button” “Show full text”
    - if `{{card.facts}}`
      - p “{{card.facts}}”
    - if `{{card.message}}`
      - p aria-label=“Your message” “{{card.message}}”
    - if `{{services}}`
      - ul
        - each `{{services}}` as `v`
          - li
            - “{{v.name}}”
            - “{{v.note}}”
            - button aria-label=“Connect {{v.name}}” type=“button” “Connect”
    - if `{{offline}}`
      - div role=“status”
        - p “Computer offline”
        - p “{{offline}}”
    - if `{{rows}}`
      - div role=“group” aria-label=“Options”
        - each `{{rows}}` as `o`
          - button role=“{{o.role}}” aria-checked=“{{o.checked}}” type=“button”
            - if `{{o.box}}`
              - if `{{o.on}}`
                - svg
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
      - p “{{waitsFor}}”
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
          - each `{{quiet}}` as `q`
            - button type=“button” “{{q}}”

## Copy

### Template

- “2 earlier answers”
- “· {{answers.note}}”
- “Correct the answer to: {{answers.asked}}”
- “Correct…”
- “Iris”
- “Guardrail”
- “Failed”
- “Details of this Task”
- “Close”
- “{{card.step}}. Back to question 1”
- “Asked by”
- “in”
- “It is done when”
- “Show full text”
- “Your message”
- “Connect {{v.name}}”
- “Connect”
- “Computer offline”
- “Options”

### Script (default data and state-switched copy)

- “Fix Safari pay click”
- “The disk of Cloud computer is full”
- “So the work could not start. Nothing was changed.”
- “What Git said”
- “Try again”
- “Tell Iris what to do…”
- “Cancel Task…”
- “Send”
- “What should Iris do?”
- “Use the folder on the second disk.”
- “Update Vite to 7.2”
- “Vite 7.2 does not work with a plugin you use”
- “vite-plugin-pwa has no version for it yet. Claude Code tried twice.”
- “Leave the plugin out for now”
- “Wait for the plugin, then try again”
- “vite-plugin-pwa 0.19 does not work with Vite 7. I tried its beta and an override. Both end in the same error.”
- “What the agent said”
- “Tell Iris what to try…”
- “Open terminal”
- “What should Iris try?”
- “Leave the plugin out for now and note it in the README.”
- “Remove the old payment code”
- “Claude Code stopped before it was done”
- “Its terminal closed twice. What it changed is still there.”
- “Start again”
- “Start with the tests this time.”
- “DeepSeek did not answer”
- “Nothing was changed. Retry sends your message again.”
- “What DeepSeek said”
- “Retry”
- “Use another model”
- “Your message was not finished”
- “The Cloud computer restarted while Iris was working on it. Part of it may be done already.”
- “Checkout totals round wrong for JPY. Take a look.”
- “Dismiss”
- “Waiting for reply”
- “Fix only Safari this time, or both?”
- “Chrome fails now and then on the same page.”
- “Fix only Safari now, and make a separate task for Chrome with what was found so far”
- “Fix both together, even if it takes until tomorrow”
- “Only Safari”
- “Both”
- “Add an index to the orders table?”
- “This changes your live database, so Iris always asks you.”
- “psql "$PROD_DATABASE_URL" -f migrations/0312_orders_idx.sql”
- “Will run”
- “On staging it took less than 2 seconds.”
- “Approve”
- “Decline with note…”
- “Decline”
- “What should Iris do instead?”
- “Wait until the sale is over on Friday, then ask again.”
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
- “Iris needs it to read the page you linked. MacBook Pro is already signed in as Payments wiki.”
- “Turn on”
- “Should the new test cover Chrome too?”
- “Safari and Chrome”
- “Answer in your own words…”
- “Your answer”
- “Safari now. Chrome goes in a follow-up.”
- “Question 2 of 2”
- “Which checks should be done?”
- “You can choose more than one.”
- “Unit tests”
- “Browser tests”
- “Lint”
- “Add Playwright to the project?”
- “Claude Code needs it to test the button in a real browser.”
- “pnpm add -D @playwright/test”
- “Always approve pnpm add”
- “What should the agent do instead?”
- “Use the runner that is there.”
- “Add an orders index”
- “Answer the agent in its terminal”
- “Sigo cannot show all of this request, so it cannot be answered here.”
- “Proposed Task”
- “Make the payout export faster”
- “The export builds the whole file before it sends anything, so it times out for merchants with many payouts. Send it in parts instead.”
- “A month with 200,000 payouts downloads without a timeout”
- “The file has the same columns and order as today”
- “The export tests pass”
- “Start”
- “Don’t start”
- “Iris wrote this from what was said there. Start gives it to an agent, as if you had asked.”
- “Mei”
- “#eng (Telegram)”
- “Save a line in MEMORY.md?”
- “Iris received text from outside, such as from a connected service, so its changes need your approval. To end this, decide here, then start fresh.”
- “Use pnpm, never npm”
- “Open”
- “Cancel”
- “psql "$PROD_DATABASE_URL" <<'SQL'”
- “UPDATE orders SET region = 'eu-”
- “' WHERE shard =”
- “Keep the button where it is and show how far the download is. Merchants with fewer than 1,000 payouts should not notice a change. The month report is made at night and is not part of this.”
- “Tell Iris”
- “You told Iris what to try”
- “Started again”
- “Sent again”
- “Approved”
- “GitHub Issues connected”
- “Signed in again”
- “Connected”
- “Turned on”
- “Only Safari, Unit tests, Browser tests”
- “Not started”
- “Started”
- “Answered elsewhere, or the agent went on”
- “A newer message went through”
- “You canceled the Task”
- “Someone else ran it”
- “Changed in settings”
- “Signed in again in settings”
- “Connected in settings”
- “Turned on in settings”
- “No longer needed”
- “Answered elsewhere ·”
- “Answered on”
- “MacBook Pro”
- “#eng (Telegram) ·”
- “Cancel this Task?”
- “Iris stops working on it. What was changed stays in the Worktree. A canceled Task cannot be opened again.”
- “Cancel Task”
- “Keep it”
- “Review”
- “Meta+Enter”
- “Open chat”
- “You corrected Iris”
- “The agent does not have it yet”
- “Iris approved”
- “Options”
- “Actions”
- “Cut here.”
- “more characters”
- “Cut here. 640 more characters and 3 checks”
- “Show the full text to start it.”
- “Show the full text to approve.”
- “Not signed in. Nothing was changed.”
- “Not sent. The Cloud computer did not reply.”
- “Waiting for”
- “… Finish the sign-in in your browser.”
- “GitHub Issues”
- “Issues assigned to Iris”
- “Issues with the label bot”
- “You can answer when the Cloud computer is back.”
- “The Cloud computer keeps this Task. You can answer when the computer is back.”
