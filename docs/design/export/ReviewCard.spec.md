<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Component · ReviewCard review card (ReviewCard)

- Source: [ReviewCard.dc.html](../ReviewCard.dc.html)
- Source hash: `sha256:4e056096c1f89732`
- Page title: Component · Review card
- Group: Shared components
- Preview size: 680 × 1000
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `platform` | enum | desk / ios / android | "desk" |
| `place` | enum | chat / needsYou / home | "chat" |
| `state` | enum | open / note / sending / accepted / notSent / offline / offlineNotSent / superseded / resolved / resolvedOnBranch / resolvedInFolder / changesRequested / resolvedElsewhere / supersededLine / changes / leftover / discard / loading / changesLoading / changesFailed | "open" |
| `checks` | enum | met / unverified / notMet / many / secondRound / none | "unverified" |
| `repository` | boolean | true / false | true |
| `lent` | boolean | true / false | false |
| `pictures` | boolean | true / false | false |
| `asked` | boolean | true / false | false |
| `focused` | boolean | true / false | false |
| `bare` | data | — | — |
| `when` | data | — | — |
| `revision` | data | — | — |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| platform=desk, place=chat / needsYou, state=open, checks=unverified | desktop | partial | 0 |
| platform=desk, place=chat / needsYou, state=offline / superseded, checks=unverified | desktop | partial | 0 |
| platform=desk, place=chat, state=open, checks=met / notMet / many / secondRound / none | desktop | partial | 0 |
| platform=desk, place=chat, state=open, repository=true / false | desktop | partial | 0 |
| platform=desk, place=chat, state=open, lent=true / false | desktop | partial | 0 |
| platform=desk, place=chat, state=open, pictures=true / false | desktop | partial | 1 |
| platform=desk, place=chat, state=note / sending / notSent / offlineNotSent / resolved / resolvedOnBranch / resolvedInFolder / changesRequested / resolvedElsewhere / supersededLine | desktop | partial | 0 |
| platform=desk, place=chat, state=loading | desktop | partial | 0 |
| platform=desk, place=chat, state=changes / changesLoading / changesFailed | desktop | partial | 1 |
| platform=desk, place=chat, state=leftover / discard | desktop | partial | 0 |
| platform=desk, place=chat / needsYou, state=open, focused=true / false | desktop | partial | 0 |
| platform=ios, place=chat / home, state=open / offline / superseded, checks=unverified | ios | partial | 0 |
| platform=ios, place=chat, state=open, checks=met / notMet / many / secondRound / none | ios | partial | 0 |
| platform=ios, place=chat, state=open, repository=true / false | ios | partial | 0 |
| platform=ios, place=chat, state=open, lent=true / false | ios | partial | 0 |
| platform=ios, place=chat, state=open, pictures=true / false | ios | partial | 1 |
| platform=ios, place=chat, state=note / sending / accepted / notSent / offlineNotSent / resolved / resolvedOnBranch / resolvedInFolder / changesRequested / resolvedElsewhere / supersededLine | ios | partial | 0 |
| platform=ios, place=chat, state=changes / changesLoading / changesFailed | ios | partial | 1 |
| platform=ios, place=chat, state=leftover / discard | ios | partial | 0 |
| platform=ios, place=chat, state=loading | ios | partial | 0 |
| platform=android, place=chat / home, state=open / offline / superseded, checks=unverified | android | partial | 0 |
| platform=android, place=chat, state=open, checks=met / notMet / many / secondRound / none | android | partial | 0 |
| platform=android, place=chat, state=open, repository=true / false | android | partial | 0 |
| platform=android, place=chat, state=open, lent=true / false | android | partial | 0 |
| platform=android, place=chat, state=open, pictures=true / false | android | partial | 1 |
| platform=android, place=chat, state=note / sending / accepted / notSent / offlineNotSent / resolved / resolvedOnBranch / resolvedInFolder / changesRequested / resolvedElsewhere / supersededLine | android | partial | 0 |
| platform=android, place=chat, state=changes / changesLoading / changesFailed | android | partial | 1 |
| platform=android, place=chat, state=leftover / discard | android | partial | 0 |
| platform=android, place=chat, state=loading | android | partial | 0 |
| platform=desk, place=chat / needsYou, state=open, asked=true / false | desktop | partial | 0 |
| platform=ios, place=chat / home, state=open, asked=true / false | ios | partial | 0 |
| platform=android, place=chat / home, state=open, asked=true / false | android | partial | 0 |

State screenshots (run `pnpm design:render ReviewCard` into `docs/design/export/ReviewCard/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| platform=desk, place=chat, state=open, checks=unverified | dark | `ReviewCard/platform-desk__place-chat__state-open__checks-unverified.dark.png` |
| platform=desk, place=chat, state=open, checks=unverified | light | `ReviewCard/platform-desk__place-chat__state-open__checks-unverified.light.png` |
| platform=desk, place=needsYou, state=open, checks=unverified | dark | `ReviewCard/platform-desk__place-needsYou__state-open__checks-unverified.dark.png` |
| platform=desk, place=needsYou, state=open, checks=unverified | light | `ReviewCard/platform-desk__place-needsYou__state-open__checks-unverified.light.png` |
| platform=desk, place=chat, state=offline, checks=unverified | dark | `ReviewCard/platform-desk__place-chat__state-offline__checks-unverified.dark.png` |
| platform=desk, place=chat, state=offline, checks=unverified | light | `ReviewCard/platform-desk__place-chat__state-offline__checks-unverified.light.png` |
| platform=desk, place=chat, state=superseded, checks=unverified | dark | `ReviewCard/platform-desk__place-chat__state-superseded__checks-unverified.dark.png` |
| platform=desk, place=chat, state=superseded, checks=unverified | light | `ReviewCard/platform-desk__place-chat__state-superseded__checks-unverified.light.png` |
| platform=desk, place=needsYou, state=offline, checks=unverified | dark | `ReviewCard/platform-desk__place-needsYou__state-offline__checks-unverified.dark.png` |
| platform=desk, place=needsYou, state=offline, checks=unverified | light | `ReviewCard/platform-desk__place-needsYou__state-offline__checks-unverified.light.png` |
| platform=desk, place=needsYou, state=superseded, checks=unverified | dark | `ReviewCard/platform-desk__place-needsYou__state-superseded__checks-unverified.dark.png` |
| platform=desk, place=needsYou, state=superseded, checks=unverified | light | `ReviewCard/platform-desk__place-needsYou__state-superseded__checks-unverified.light.png` |
| platform=desk, place=chat, state=open, checks=met | dark | `ReviewCard/platform-desk__place-chat__state-open__checks-met.dark.png` |
| platform=desk, place=chat, state=open, checks=met | light | `ReviewCard/platform-desk__place-chat__state-open__checks-met.light.png` |
| platform=desk, place=chat, state=open, checks=notMet | dark | `ReviewCard/platform-desk__place-chat__state-open__checks-notMet.dark.png` |
| platform=desk, place=chat, state=open, checks=notMet | light | `ReviewCard/platform-desk__place-chat__state-open__checks-notMet.light.png` |
| platform=desk, place=chat, state=open, checks=many | dark | `ReviewCard/platform-desk__place-chat__state-open__checks-many.dark.png` |
| platform=desk, place=chat, state=open, checks=many | light | `ReviewCard/platform-desk__place-chat__state-open__checks-many.light.png` |
| platform=desk, place=chat, state=open, checks=secondRound | dark | `ReviewCard/platform-desk__place-chat__state-open__checks-secondRound.dark.png` |
| platform=desk, place=chat, state=open, checks=secondRound | light | `ReviewCard/platform-desk__place-chat__state-open__checks-secondRound.light.png` |
| platform=desk, place=chat, state=open, checks=none | dark | `ReviewCard/platform-desk__place-chat__state-open__checks-none.dark.png` |
| platform=desk, place=chat, state=open, checks=none | light | `ReviewCard/platform-desk__place-chat__state-open__checks-none.light.png` |
| platform=desk, place=chat, state=open, repository=true | dark | `ReviewCard/platform-desk__place-chat__state-open__repository-true.dark.png` |
| platform=desk, place=chat, state=open, repository=true | light | `ReviewCard/platform-desk__place-chat__state-open__repository-true.light.png` |
| platform=desk, place=chat, state=open, repository=false | dark | `ReviewCard/platform-desk__place-chat__state-open__repository-false.dark.png` |
| platform=desk, place=chat, state=open, repository=false | light | `ReviewCard/platform-desk__place-chat__state-open__repository-false.light.png` |
| platform=desk, place=chat, state=open, lent=true | dark | `ReviewCard/platform-desk__place-chat__state-open__lent-true.dark.png` |
| platform=desk, place=chat, state=open, lent=true | light | `ReviewCard/platform-desk__place-chat__state-open__lent-true.light.png` |
| platform=desk, place=chat, state=open, lent=false | dark | `ReviewCard/platform-desk__place-chat__state-open__lent-false.dark.png` |
| platform=desk, place=chat, state=open, lent=false | light | `ReviewCard/platform-desk__place-chat__state-open__lent-false.light.png` |
| platform=desk, place=chat, state=open, pictures=true | dark | `ReviewCard/platform-desk__place-chat__state-open__pictures-true.dark.png` |
| platform=desk, place=chat, state=open, pictures=true | light | `ReviewCard/platform-desk__place-chat__state-open__pictures-true.light.png` |
| platform=desk, place=chat, state=open, pictures=false | dark | `ReviewCard/platform-desk__place-chat__state-open__pictures-false.dark.png` |
| platform=desk, place=chat, state=open, pictures=false | light | `ReviewCard/platform-desk__place-chat__state-open__pictures-false.light.png` |
| platform=desk, place=chat, state=note | dark | `ReviewCard/platform-desk__place-chat__state-note.dark.png` |
| platform=desk, place=chat, state=note | light | `ReviewCard/platform-desk__place-chat__state-note.light.png` |
| platform=desk, place=chat, state=sending | dark | `ReviewCard/platform-desk__place-chat__state-sending.dark.png` |
| platform=desk, place=chat, state=sending | light | `ReviewCard/platform-desk__place-chat__state-sending.light.png` |
| platform=desk, place=chat, state=notSent | dark | `ReviewCard/platform-desk__place-chat__state-notSent.dark.png` |
| platform=desk, place=chat, state=notSent | light | `ReviewCard/platform-desk__place-chat__state-notSent.light.png` |
| platform=desk, place=chat, state=offlineNotSent | dark | `ReviewCard/platform-desk__place-chat__state-offlineNotSent.dark.png` |
| platform=desk, place=chat, state=offlineNotSent | light | `ReviewCard/platform-desk__place-chat__state-offlineNotSent.light.png` |
| platform=desk, place=chat, state=resolved | dark | `ReviewCard/platform-desk__place-chat__state-resolved.dark.png` |
| platform=desk, place=chat, state=resolved | light | `ReviewCard/platform-desk__place-chat__state-resolved.light.png` |
| platform=desk, place=chat, state=resolvedOnBranch | dark | `ReviewCard/platform-desk__place-chat__state-resolvedOnBranch.dark.png` |
| platform=desk, place=chat, state=resolvedOnBranch | light | `ReviewCard/platform-desk__place-chat__state-resolvedOnBranch.light.png` |
| platform=desk, place=chat, state=resolvedInFolder | dark | `ReviewCard/platform-desk__place-chat__state-resolvedInFolder.dark.png` |
| platform=desk, place=chat, state=resolvedInFolder | light | `ReviewCard/platform-desk__place-chat__state-resolvedInFolder.light.png` |
| platform=desk, place=chat, state=changesRequested | dark | `ReviewCard/platform-desk__place-chat__state-changesRequested.dark.png` |
| platform=desk, place=chat, state=changesRequested | light | `ReviewCard/platform-desk__place-chat__state-changesRequested.light.png` |
| platform=desk, place=chat, state=resolvedElsewhere | dark | `ReviewCard/platform-desk__place-chat__state-resolvedElsewhere.dark.png` |
| platform=desk, place=chat, state=resolvedElsewhere | light | `ReviewCard/platform-desk__place-chat__state-resolvedElsewhere.light.png` |
| platform=desk, place=chat, state=supersededLine | dark | `ReviewCard/platform-desk__place-chat__state-supersededLine.dark.png` |
| platform=desk, place=chat, state=supersededLine | light | `ReviewCard/platform-desk__place-chat__state-supersededLine.light.png` |
| platform=desk, place=chat, state=loading | dark | `ReviewCard/platform-desk__place-chat__state-loading.dark.png` |
| platform=desk, place=chat, state=loading | light | `ReviewCard/platform-desk__place-chat__state-loading.light.png` |
| platform=desk, place=chat, state=changes | dark | `ReviewCard/platform-desk__place-chat__state-changes.dark.png` |
| platform=desk, place=chat, state=changes | light | `ReviewCard/platform-desk__place-chat__state-changes.light.png` |
| platform=desk, place=chat, state=changesLoading | dark | `ReviewCard/platform-desk__place-chat__state-changesLoading.dark.png` |
| platform=desk, place=chat, state=changesLoading | light | `ReviewCard/platform-desk__place-chat__state-changesLoading.light.png` |
| platform=desk, place=chat, state=changesFailed | dark | `ReviewCard/platform-desk__place-chat__state-changesFailed.dark.png` |
| platform=desk, place=chat, state=changesFailed | light | `ReviewCard/platform-desk__place-chat__state-changesFailed.light.png` |
| platform=desk, place=chat, state=leftover | dark | `ReviewCard/platform-desk__place-chat__state-leftover.dark.png` |
| platform=desk, place=chat, state=leftover | light | `ReviewCard/platform-desk__place-chat__state-leftover.light.png` |
| platform=desk, place=chat, state=discard | dark | `ReviewCard/platform-desk__place-chat__state-discard.dark.png` |
| platform=desk, place=chat, state=discard | light | `ReviewCard/platform-desk__place-chat__state-discard.light.png` |
| platform=desk, place=chat, state=open, focused=true | dark | `ReviewCard/platform-desk__place-chat__state-open__focused-true.dark.png` |
| platform=desk, place=chat, state=open, focused=true | light | `ReviewCard/platform-desk__place-chat__state-open__focused-true.light.png` |
| platform=desk, place=chat, state=open, focused=false | dark | `ReviewCard/platform-desk__place-chat__state-open__focused-false.dark.png` |
| platform=desk, place=chat, state=open, focused=false | light | `ReviewCard/platform-desk__place-chat__state-open__focused-false.light.png` |
| platform=desk, place=needsYou, state=open, focused=true | dark | `ReviewCard/platform-desk__place-needsYou__state-open__focused-true.dark.png` |
| platform=desk, place=needsYou, state=open, focused=true | light | `ReviewCard/platform-desk__place-needsYou__state-open__focused-true.light.png` |
| platform=desk, place=needsYou, state=open, focused=false | dark | `ReviewCard/platform-desk__place-needsYou__state-open__focused-false.dark.png` |
| platform=desk, place=needsYou, state=open, focused=false | light | `ReviewCard/platform-desk__place-needsYou__state-open__focused-false.light.png` |
| platform=ios, place=chat, state=open, checks=unverified | dark | `ReviewCard/platform-ios__place-chat__state-open__checks-unverified.dark.png` |
| platform=ios, place=chat, state=open, checks=unverified | light | `ReviewCard/platform-ios__place-chat__state-open__checks-unverified.light.png` |
| platform=ios, place=chat, state=offline, checks=unverified | dark | `ReviewCard/platform-ios__place-chat__state-offline__checks-unverified.dark.png` |
| platform=ios, place=chat, state=offline, checks=unverified | light | `ReviewCard/platform-ios__place-chat__state-offline__checks-unverified.light.png` |
| platform=ios, place=chat, state=superseded, checks=unverified | dark | `ReviewCard/platform-ios__place-chat__state-superseded__checks-unverified.dark.png` |
| platform=ios, place=chat, state=superseded, checks=unverified | light | `ReviewCard/platform-ios__place-chat__state-superseded__checks-unverified.light.png` |
| platform=ios, place=home, state=open, checks=unverified | dark | `ReviewCard/platform-ios__place-home__state-open__checks-unverified.dark.png` |
| platform=ios, place=home, state=open, checks=unverified | light | `ReviewCard/platform-ios__place-home__state-open__checks-unverified.light.png` |
| platform=ios, place=home, state=offline, checks=unverified | dark | `ReviewCard/platform-ios__place-home__state-offline__checks-unverified.dark.png` |
| platform=ios, place=home, state=offline, checks=unverified | light | `ReviewCard/platform-ios__place-home__state-offline__checks-unverified.light.png` |
| platform=ios, place=home, state=superseded, checks=unverified | dark | `ReviewCard/platform-ios__place-home__state-superseded__checks-unverified.dark.png` |
| platform=ios, place=home, state=superseded, checks=unverified | light | `ReviewCard/platform-ios__place-home__state-superseded__checks-unverified.light.png` |
| platform=ios, place=chat, state=open, checks=met | dark | `ReviewCard/platform-ios__place-chat__state-open__checks-met.dark.png` |
| platform=ios, place=chat, state=open, checks=met | light | `ReviewCard/platform-ios__place-chat__state-open__checks-met.light.png` |
| platform=ios, place=chat, state=open, checks=notMet | dark | `ReviewCard/platform-ios__place-chat__state-open__checks-notMet.dark.png` |
| platform=ios, place=chat, state=open, checks=notMet | light | `ReviewCard/platform-ios__place-chat__state-open__checks-notMet.light.png` |
| platform=ios, place=chat, state=open, checks=many | dark | `ReviewCard/platform-ios__place-chat__state-open__checks-many.dark.png` |
| platform=ios, place=chat, state=open, checks=many | light | `ReviewCard/platform-ios__place-chat__state-open__checks-many.light.png` |
| platform=ios, place=chat, state=open, checks=secondRound | dark | `ReviewCard/platform-ios__place-chat__state-open__checks-secondRound.dark.png` |
| platform=ios, place=chat, state=open, checks=secondRound | light | `ReviewCard/platform-ios__place-chat__state-open__checks-secondRound.light.png` |
| platform=ios, place=chat, state=open, checks=none | dark | `ReviewCard/platform-ios__place-chat__state-open__checks-none.dark.png` |
| platform=ios, place=chat, state=open, checks=none | light | `ReviewCard/platform-ios__place-chat__state-open__checks-none.light.png` |
| platform=ios, place=chat, state=open, repository=true | dark | `ReviewCard/platform-ios__place-chat__state-open__repository-true.dark.png` |
| platform=ios, place=chat, state=open, repository=true | light | `ReviewCard/platform-ios__place-chat__state-open__repository-true.light.png` |
| platform=ios, place=chat, state=open, repository=false | dark | `ReviewCard/platform-ios__place-chat__state-open__repository-false.dark.png` |
| platform=ios, place=chat, state=open, repository=false | light | `ReviewCard/platform-ios__place-chat__state-open__repository-false.light.png` |
| platform=ios, place=chat, state=open, lent=true | dark | `ReviewCard/platform-ios__place-chat__state-open__lent-true.dark.png` |
| platform=ios, place=chat, state=open, lent=true | light | `ReviewCard/platform-ios__place-chat__state-open__lent-true.light.png` |
| platform=ios, place=chat, state=open, lent=false | dark | `ReviewCard/platform-ios__place-chat__state-open__lent-false.dark.png` |
| platform=ios, place=chat, state=open, lent=false | light | `ReviewCard/platform-ios__place-chat__state-open__lent-false.light.png` |
| platform=ios, place=chat, state=open, pictures=true | dark | `ReviewCard/platform-ios__place-chat__state-open__pictures-true.dark.png` |
| platform=ios, place=chat, state=open, pictures=true | light | `ReviewCard/platform-ios__place-chat__state-open__pictures-true.light.png` |
| platform=ios, place=chat, state=open, pictures=false | dark | `ReviewCard/platform-ios__place-chat__state-open__pictures-false.dark.png` |
| platform=ios, place=chat, state=open, pictures=false | light | `ReviewCard/platform-ios__place-chat__state-open__pictures-false.light.png` |
| platform=ios, place=chat, state=note | dark | `ReviewCard/platform-ios__place-chat__state-note.dark.png` |
| platform=ios, place=chat, state=note | light | `ReviewCard/platform-ios__place-chat__state-note.light.png` |
| platform=ios, place=chat, state=sending | dark | `ReviewCard/platform-ios__place-chat__state-sending.dark.png` |
| platform=ios, place=chat, state=sending | light | `ReviewCard/platform-ios__place-chat__state-sending.light.png` |
| platform=ios, place=chat, state=accepted | dark | `ReviewCard/platform-ios__place-chat__state-accepted.dark.png` |
| platform=ios, place=chat, state=accepted | light | `ReviewCard/platform-ios__place-chat__state-accepted.light.png` |
| platform=ios, place=chat, state=notSent | dark | `ReviewCard/platform-ios__place-chat__state-notSent.dark.png` |
| platform=ios, place=chat, state=notSent | light | `ReviewCard/platform-ios__place-chat__state-notSent.light.png` |
| platform=ios, place=chat, state=offlineNotSent | dark | `ReviewCard/platform-ios__place-chat__state-offlineNotSent.dark.png` |
| platform=ios, place=chat, state=offlineNotSent | light | `ReviewCard/platform-ios__place-chat__state-offlineNotSent.light.png` |
| platform=ios, place=chat, state=resolved | dark | `ReviewCard/platform-ios__place-chat__state-resolved.dark.png` |
| platform=ios, place=chat, state=resolved | light | `ReviewCard/platform-ios__place-chat__state-resolved.light.png` |
| platform=ios, place=chat, state=resolvedOnBranch | dark | `ReviewCard/platform-ios__place-chat__state-resolvedOnBranch.dark.png` |
| platform=ios, place=chat, state=resolvedOnBranch | light | `ReviewCard/platform-ios__place-chat__state-resolvedOnBranch.light.png` |
| platform=ios, place=chat, state=resolvedInFolder | dark | `ReviewCard/platform-ios__place-chat__state-resolvedInFolder.dark.png` |
| platform=ios, place=chat, state=resolvedInFolder | light | `ReviewCard/platform-ios__place-chat__state-resolvedInFolder.light.png` |
| platform=ios, place=chat, state=changesRequested | dark | `ReviewCard/platform-ios__place-chat__state-changesRequested.dark.png` |
| platform=ios, place=chat, state=changesRequested | light | `ReviewCard/platform-ios__place-chat__state-changesRequested.light.png` |
| platform=ios, place=chat, state=resolvedElsewhere | dark | `ReviewCard/platform-ios__place-chat__state-resolvedElsewhere.dark.png` |
| platform=ios, place=chat, state=resolvedElsewhere | light | `ReviewCard/platform-ios__place-chat__state-resolvedElsewhere.light.png` |
| platform=ios, place=chat, state=supersededLine | dark | `ReviewCard/platform-ios__place-chat__state-supersededLine.dark.png` |
| platform=ios, place=chat, state=supersededLine | light | `ReviewCard/platform-ios__place-chat__state-supersededLine.light.png` |
| platform=ios, place=chat, state=changes | dark | `ReviewCard/platform-ios__place-chat__state-changes.dark.png` |
| platform=ios, place=chat, state=changes | light | `ReviewCard/platform-ios__place-chat__state-changes.light.png` |
| platform=ios, place=chat, state=changesLoading | dark | `ReviewCard/platform-ios__place-chat__state-changesLoading.dark.png` |
| platform=ios, place=chat, state=changesLoading | light | `ReviewCard/platform-ios__place-chat__state-changesLoading.light.png` |
| platform=ios, place=chat, state=changesFailed | dark | `ReviewCard/platform-ios__place-chat__state-changesFailed.dark.png` |
| platform=ios, place=chat, state=changesFailed | light | `ReviewCard/platform-ios__place-chat__state-changesFailed.light.png` |
| platform=ios, place=chat, state=leftover | dark | `ReviewCard/platform-ios__place-chat__state-leftover.dark.png` |
| platform=ios, place=chat, state=leftover | light | `ReviewCard/platform-ios__place-chat__state-leftover.light.png` |
| platform=ios, place=chat, state=discard | dark | `ReviewCard/platform-ios__place-chat__state-discard.dark.png` |
| platform=ios, place=chat, state=discard | light | `ReviewCard/platform-ios__place-chat__state-discard.light.png` |
| platform=ios, place=chat, state=loading | dark | `ReviewCard/platform-ios__place-chat__state-loading.dark.png` |
| platform=ios, place=chat, state=loading | light | `ReviewCard/platform-ios__place-chat__state-loading.light.png` |
| platform=android, place=chat, state=open, checks=unverified | dark | `ReviewCard/platform-android__place-chat__state-open__checks-unverified.dark.png` |
| platform=android, place=chat, state=open, checks=unverified | light | `ReviewCard/platform-android__place-chat__state-open__checks-unverified.light.png` |
| platform=android, place=chat, state=offline, checks=unverified | dark | `ReviewCard/platform-android__place-chat__state-offline__checks-unverified.dark.png` |
| platform=android, place=chat, state=offline, checks=unverified | light | `ReviewCard/platform-android__place-chat__state-offline__checks-unverified.light.png` |
| platform=android, place=chat, state=superseded, checks=unverified | dark | `ReviewCard/platform-android__place-chat__state-superseded__checks-unverified.dark.png` |
| platform=android, place=chat, state=superseded, checks=unverified | light | `ReviewCard/platform-android__place-chat__state-superseded__checks-unverified.light.png` |
| platform=android, place=home, state=open, checks=unverified | dark | `ReviewCard/platform-android__place-home__state-open__checks-unverified.dark.png` |
| platform=android, place=home, state=open, checks=unverified | light | `ReviewCard/platform-android__place-home__state-open__checks-unverified.light.png` |
| platform=android, place=home, state=offline, checks=unverified | dark | `ReviewCard/platform-android__place-home__state-offline__checks-unverified.dark.png` |
| platform=android, place=home, state=offline, checks=unverified | light | `ReviewCard/platform-android__place-home__state-offline__checks-unverified.light.png` |
| platform=android, place=home, state=superseded, checks=unverified | dark | `ReviewCard/platform-android__place-home__state-superseded__checks-unverified.dark.png` |
| platform=android, place=home, state=superseded, checks=unverified | light | `ReviewCard/platform-android__place-home__state-superseded__checks-unverified.light.png` |
| platform=android, place=chat, state=open, checks=met | dark | `ReviewCard/platform-android__place-chat__state-open__checks-met.dark.png` |
| platform=android, place=chat, state=open, checks=met | light | `ReviewCard/platform-android__place-chat__state-open__checks-met.light.png` |
| platform=android, place=chat, state=open, checks=notMet | dark | `ReviewCard/platform-android__place-chat__state-open__checks-notMet.dark.png` |
| platform=android, place=chat, state=open, checks=notMet | light | `ReviewCard/platform-android__place-chat__state-open__checks-notMet.light.png` |
| platform=android, place=chat, state=open, checks=many | dark | `ReviewCard/platform-android__place-chat__state-open__checks-many.dark.png` |
| platform=android, place=chat, state=open, checks=many | light | `ReviewCard/platform-android__place-chat__state-open__checks-many.light.png` |
| platform=android, place=chat, state=open, checks=secondRound | dark | `ReviewCard/platform-android__place-chat__state-open__checks-secondRound.dark.png` |
| platform=android, place=chat, state=open, checks=secondRound | light | `ReviewCard/platform-android__place-chat__state-open__checks-secondRound.light.png` |
| platform=android, place=chat, state=open, checks=none | dark | `ReviewCard/platform-android__place-chat__state-open__checks-none.dark.png` |
| platform=android, place=chat, state=open, checks=none | light | `ReviewCard/platform-android__place-chat__state-open__checks-none.light.png` |
| platform=android, place=chat, state=open, repository=true | dark | `ReviewCard/platform-android__place-chat__state-open__repository-true.dark.png` |
| platform=android, place=chat, state=open, repository=true | light | `ReviewCard/platform-android__place-chat__state-open__repository-true.light.png` |
| platform=android, place=chat, state=open, repository=false | dark | `ReviewCard/platform-android__place-chat__state-open__repository-false.dark.png` |
| platform=android, place=chat, state=open, repository=false | light | `ReviewCard/platform-android__place-chat__state-open__repository-false.light.png` |
| platform=android, place=chat, state=open, lent=true | dark | `ReviewCard/platform-android__place-chat__state-open__lent-true.dark.png` |
| platform=android, place=chat, state=open, lent=true | light | `ReviewCard/platform-android__place-chat__state-open__lent-true.light.png` |
| platform=android, place=chat, state=open, lent=false | dark | `ReviewCard/platform-android__place-chat__state-open__lent-false.dark.png` |
| platform=android, place=chat, state=open, lent=false | light | `ReviewCard/platform-android__place-chat__state-open__lent-false.light.png` |
| platform=android, place=chat, state=open, pictures=true | dark | `ReviewCard/platform-android__place-chat__state-open__pictures-true.dark.png` |
| platform=android, place=chat, state=open, pictures=true | light | `ReviewCard/platform-android__place-chat__state-open__pictures-true.light.png` |
| platform=android, place=chat, state=open, pictures=false | dark | `ReviewCard/platform-android__place-chat__state-open__pictures-false.dark.png` |
| platform=android, place=chat, state=open, pictures=false | light | `ReviewCard/platform-android__place-chat__state-open__pictures-false.light.png` |
| platform=android, place=chat, state=note | dark | `ReviewCard/platform-android__place-chat__state-note.dark.png` |
| platform=android, place=chat, state=note | light | `ReviewCard/platform-android__place-chat__state-note.light.png` |
| platform=android, place=chat, state=sending | dark | `ReviewCard/platform-android__place-chat__state-sending.dark.png` |
| platform=android, place=chat, state=sending | light | `ReviewCard/platform-android__place-chat__state-sending.light.png` |
| platform=android, place=chat, state=accepted | dark | `ReviewCard/platform-android__place-chat__state-accepted.dark.png` |
| platform=android, place=chat, state=accepted | light | `ReviewCard/platform-android__place-chat__state-accepted.light.png` |
| platform=android, place=chat, state=notSent | dark | `ReviewCard/platform-android__place-chat__state-notSent.dark.png` |
| platform=android, place=chat, state=notSent | light | `ReviewCard/platform-android__place-chat__state-notSent.light.png` |
| platform=android, place=chat, state=offlineNotSent | dark | `ReviewCard/platform-android__place-chat__state-offlineNotSent.dark.png` |
| platform=android, place=chat, state=offlineNotSent | light | `ReviewCard/platform-android__place-chat__state-offlineNotSent.light.png` |
| platform=android, place=chat, state=resolved | dark | `ReviewCard/platform-android__place-chat__state-resolved.dark.png` |
| platform=android, place=chat, state=resolved | light | `ReviewCard/platform-android__place-chat__state-resolved.light.png` |
| platform=android, place=chat, state=resolvedOnBranch | dark | `ReviewCard/platform-android__place-chat__state-resolvedOnBranch.dark.png` |
| platform=android, place=chat, state=resolvedOnBranch | light | `ReviewCard/platform-android__place-chat__state-resolvedOnBranch.light.png` |
| platform=android, place=chat, state=resolvedInFolder | dark | `ReviewCard/platform-android__place-chat__state-resolvedInFolder.dark.png` |
| platform=android, place=chat, state=resolvedInFolder | light | `ReviewCard/platform-android__place-chat__state-resolvedInFolder.light.png` |
| platform=android, place=chat, state=changesRequested | dark | `ReviewCard/platform-android__place-chat__state-changesRequested.dark.png` |
| platform=android, place=chat, state=changesRequested | light | `ReviewCard/platform-android__place-chat__state-changesRequested.light.png` |
| platform=android, place=chat, state=resolvedElsewhere | dark | `ReviewCard/platform-android__place-chat__state-resolvedElsewhere.dark.png` |
| platform=android, place=chat, state=resolvedElsewhere | light | `ReviewCard/platform-android__place-chat__state-resolvedElsewhere.light.png` |
| platform=android, place=chat, state=supersededLine | dark | `ReviewCard/platform-android__place-chat__state-supersededLine.dark.png` |
| platform=android, place=chat, state=supersededLine | light | `ReviewCard/platform-android__place-chat__state-supersededLine.light.png` |
| platform=android, place=chat, state=changes | dark | `ReviewCard/platform-android__place-chat__state-changes.dark.png` |
| platform=android, place=chat, state=changes | light | `ReviewCard/platform-android__place-chat__state-changes.light.png` |
| platform=android, place=chat, state=changesLoading | dark | `ReviewCard/platform-android__place-chat__state-changesLoading.dark.png` |
| platform=android, place=chat, state=changesLoading | light | `ReviewCard/platform-android__place-chat__state-changesLoading.light.png` |
| platform=android, place=chat, state=changesFailed | dark | `ReviewCard/platform-android__place-chat__state-changesFailed.dark.png` |
| platform=android, place=chat, state=changesFailed | light | `ReviewCard/platform-android__place-chat__state-changesFailed.light.png` |
| platform=android, place=chat, state=leftover | dark | `ReviewCard/platform-android__place-chat__state-leftover.dark.png` |
| platform=android, place=chat, state=leftover | light | `ReviewCard/platform-android__place-chat__state-leftover.light.png` |
| platform=android, place=chat, state=discard | dark | `ReviewCard/platform-android__place-chat__state-discard.dark.png` |
| platform=android, place=chat, state=discard | light | `ReviewCard/platform-android__place-chat__state-discard.light.png` |
| platform=android, place=chat, state=loading | dark | `ReviewCard/platform-android__place-chat__state-loading.dark.png` |
| platform=android, place=chat, state=loading | light | `ReviewCard/platform-android__place-chat__state-loading.light.png` |
| platform=desk, place=chat, state=open, asked=true | dark | `ReviewCard/platform-desk__place-chat__state-open__asked-true.dark.png` |
| platform=desk, place=chat, state=open, asked=true | light | `ReviewCard/platform-desk__place-chat__state-open__asked-true.light.png` |
| platform=desk, place=chat, state=open, asked=false | dark | `ReviewCard/platform-desk__place-chat__state-open__asked-false.dark.png` |
| platform=desk, place=chat, state=open, asked=false | light | `ReviewCard/platform-desk__place-chat__state-open__asked-false.light.png` |
| platform=desk, place=needsYou, state=open, asked=true | dark | `ReviewCard/platform-desk__place-needsYou__state-open__asked-true.dark.png` |
| platform=desk, place=needsYou, state=open, asked=true | light | `ReviewCard/platform-desk__place-needsYou__state-open__asked-true.light.png` |
| platform=desk, place=needsYou, state=open, asked=false | dark | `ReviewCard/platform-desk__place-needsYou__state-open__asked-false.dark.png` |
| platform=desk, place=needsYou, state=open, asked=false | light | `ReviewCard/platform-desk__place-needsYou__state-open__asked-false.light.png` |
| platform=ios, place=chat, state=open, asked=true | dark | `ReviewCard/platform-ios__place-chat__state-open__asked-true.dark.png` |
| platform=ios, place=chat, state=open, asked=true | light | `ReviewCard/platform-ios__place-chat__state-open__asked-true.light.png` |
| platform=ios, place=chat, state=open, asked=false | dark | `ReviewCard/platform-ios__place-chat__state-open__asked-false.dark.png` |
| platform=ios, place=chat, state=open, asked=false | light | `ReviewCard/platform-ios__place-chat__state-open__asked-false.light.png` |
| platform=ios, place=home, state=open, asked=true | dark | `ReviewCard/platform-ios__place-home__state-open__asked-true.dark.png` |
| platform=ios, place=home, state=open, asked=true | light | `ReviewCard/platform-ios__place-home__state-open__asked-true.light.png` |
| platform=ios, place=home, state=open, asked=false | dark | `ReviewCard/platform-ios__place-home__state-open__asked-false.dark.png` |
| platform=ios, place=home, state=open, asked=false | light | `ReviewCard/platform-ios__place-home__state-open__asked-false.light.png` |
| platform=android, place=chat, state=open, asked=true | dark | `ReviewCard/platform-android__place-chat__state-open__asked-true.dark.png` |
| platform=android, place=chat, state=open, asked=true | light | `ReviewCard/platform-android__place-chat__state-open__asked-true.light.png` |
| platform=android, place=chat, state=open, asked=false | dark | `ReviewCard/platform-android__place-chat__state-open__asked-false.dark.png` |
| platform=android, place=chat, state=open, asked=false | light | `ReviewCard/platform-android__place-chat__state-open__asked-false.light.png` |
| platform=android, place=home, state=open, asked=true | dark | `ReviewCard/platform-android__place-home__state-open__asked-true.dark.png` |
| platform=android, place=home, state=open, asked=true | light | `ReviewCard/platform-android__place-home__state-open__asked-true.light.png` |
| platform=android, place=home, state=open, asked=false | dark | `ReviewCard/platform-android__place-home__state-open__asked-false.dark.png` |
| platform=android, place=home, state=open, asked=false | light | `ReviewCard/platform-android__place-home__state-open__asked-false.light.png` |

## Shared components

- **MarkIcon** (theme={{theme}}, platform={{platform}}, who=iris, size={{s.mark}})
- **DiffLines** (theme={{theme}}, lines={{diff.desk}})

## Token

`--danger`, `--elevation-composer`, `--elevation-composer-focus`, `--elevation-overlay`, `--fg`, `--fg-diff-added`, `--fg-diff-removed`, `--fg-disabled`, `--fg-muted`, `--fg-on-danger`, `--fg-on-primary`, `--fg-subtle`, `--fill-faint`, `--fill-primary`, `--fill-regular`, `--fill-strong`, `--font-mono`, `--font-sans`, `--line`, `--line-focus`, `--line-glass`, `--radius-capsule`, `--radius-card`, `--radius-inner`, `--radius-panel`, `--radius-row`, `--status-done`, `--surface-card`, `--surface-float`, `--surface-modal`, `--surface-popover`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- section aria-label=“{{ariaLabel}}”
  - if `{{line}}`
    - button aria-expanded=“false” type=“button”
      - if `{{line.done}}`
        - svg
      - “{{line.title}}”
      - “{{line.result}}”
      - svg
    - if `{{result}}`
      - p
        - “{{result.text}}”
        - button type=“button” “{{result.copy}}”
  - if `{{card}}`
    - if `{{away}}`
      - header
        - if `{{away}}`
          - component **MarkIcon**
          - “Iris”
          - “{{card.what}}”
        - “18m”
        - if `{{closes}}`
          - button aria-label=“Details of this Task” type=“button”
            - svg
          - button aria-label=“Close” type=“button”
            - svg
    - if `{{shots}}`
      - div role=“group” aria-label=“Pictures”
        - each `{{shots}}` as `q`
          - button aria-label=“Open {{q.label}}” type=“button”
            - if `{{q.video}}`
              - svg
            - “{{q.label}}”
    - h3 “{{card.title}}”
    - if `{{count}}` “{{count}}”
    - if `{{asked}}`
      - button type=“button”
        - “Asked by”
        - “Mei”
        - “in”
        - “#eng (Telegram)”
        - svg
    - if `{{away}}`
      - p
        - “The agent says:”
        - “{{card.about}}”
    - if `{{notice}}`
      - div role=“status”
        - p “{{notice.title}}”
        - p “{{notice.text}}”
        - if `{{notice.button}}`
          - button type=“button” “{{notice.button}}”
    - if `{{checks}}`
      - ul aria-label=“What you asked for”
        - each `{{checks}}` as `c`
          - li
            - if `{{c.met}}`
              - svg role=“img” aria-label=“Met”
            - if `{{c.unverified}}`
              - svg role=“img” aria-label=“Not verified”
            - if `{{c.notMet}}`
              - svg role=“img” aria-label=“Not met”
            - “{{c.text}}”
            - if `{{c.how}}` “{{c.how}}”
            - if `{{c.whole}}`
              - pre “{{c.whole}}”
            - if `{{c.below}}`
              - button type=“button” “{{c.below}}”
            - if `{{c.beside}}`
              - button type=“button” “{{c.beside}}”
      - if `{{more}}`
        - button aria-expanded=“false” type=“button”
          - if `{{moreMet}}`
            - svg
          - “{{more}}”
          - svg
    - if `{{noList}}`
      - p “{{noList}}”
    - if `{{lentNote}}`
      - p “{{lentNote}}”
    - if `{{noRepository}}`
      - p “No repository: changes not captured”
    - if `{{changesInside}}`
      - button type=“button”
        - svg
        - “{{changesInside}}”
        - svg
    - if `{{note}}`
      - label
        - “What should change?”
        - textarea “{{note}}”
    - if `{{problem}}`
      - p role=“status” “{{problem}}”
    - if `{{effect}}`
      - p “{{effect}}”
    - if `{{hasFoot}}`
      - footer
        - if `{{buttons}}`
          - span role=“group” aria-label=“Actions”
            - each `{{buttons}}` as `b`
              - button type=“button”
                - if `{{b.tick}}`
                  - svg
                - “{{b.text}}”
                - if `{{b.key}}` “{{b.key}}”
        - if `{{changes}}`
          - button type=“button”
            - “{{changes}}”
            - svg
        - if `{{quiet}}`
          - each `{{quiet}}` as `q`
            - button type=“button” “{{q}}”
  - if `{{bones}}`
    - if `{{closes}}`
      - button aria-label=“Close” type=“button”
        - svg
    - div role=“status” aria-label=“Loading the Review”
      - each `{{bones}}` as `b`
  - if `{{diff}}`
    - header
      - h3 “Changes”
      - if `{{diff.counts}}`
        - “6 files”
        - “+142”
        - “−38”
      - button aria-label=“Close” type=“button”
        - svg
    - p “Everything that changed since the work started: committed, not committed, and new files.”
    - if `{{diff.bones}}`
      - div role=“status” aria-label=“Loading the changes”
        - each `{{diff.bones}}` as `b`
    - if `{{diff.failed}}`
      - p role=“status” “The changes could not be read. The computer sent no list of files.”
      - button type=“button” “Close”
    - if `{{diff.desk}}`
      - component **DiffLines**
    - if `{{diff.phone}}`
      - each `{{diff.phone}}` as `f`
        - section aria-label=“{{f.name}}”
          - “{{f.name}}”
          - if `{{f.add}}`
            - “+{{f.add}}”
            - “−{{f.del}}”
          - if `{{f.fact}}`
            - p “{{f.fact}}”
          - if `{{f.lines}}`
            - div role=“table” aria-label=“Changed lines”
              - each `{{f.lines}}` as `l`
                - div role=“row”
                  - “{{l.no}}”
                  - “{{l.sign}}”
                  - “{{l.text}}”
          - if `{{f.note}}`
            - p “{{f.note}}”
  - if `{{left}}`
    - h3 “{{left.title}}”
    - p “{{left.text}}”
    - ul aria-label=“Files that changed after you accepted”
      - each `{{left.files}}` as `f`
        - li
          - “{{f.name}}”
          - “+{{f.add}}”
          - “−{{f.del}}”
    - footer
      - span role=“group” aria-label=“Actions”
        - each `{{left.buttons}}` as `b`
          - button type=“button” “{{b.text}}”

## Copy

### Template

- “Iris”
- “18m”
- “Details of this Task”
- “Close”
- “Pictures”
- “Open {{q.label}}”
- “Asked by”
- “Mei”
- “in”
- “#eng (Telegram)”
- “The agent says:”
- “What you asked for”
- “Met”
- “Not verified”
- “Not met”
- “No repository: changes not captured”
- “What should change?”
- “Actions”
- “Loading the Review”
- “Changes”
- “6 files”
- “+142”
- “−38”
- “Everything that changed since the work started: committed, not committed, and new files.”
- “Loading the changes”
- “The changes could not be read. The computer sent no list of files.”
- “+{{f.add}}”
- “−{{f.del}}”
- “Changed lines”
- “Files that changed after you accepted”

### Script (default data and state-switched copy)

- “px 0”
- “Fix Safari pay click”
- “Met”
- “Not verified”
- “Not met”
- “The label fits in German on a narrow phone”
- “Does not work yet: 1 of 6 tests failed.”
- “VoiceOver reads the button label and the price”
- “Nobody checked this. Try it yourself.”
- “Try it”
- “The pay window opens within 300 ms in Safari 17”
- “pnpm test pay-safari: 14 passed”
- “Chrome and Firefox behave as before”
- “pnpm test:e2e checkout: 38 passed”
- “cat > pay-safari.spec.ts <<'E'”
- “Checked last time, not again after your changes.”
- “…: 14 passed”
- “Hide the command”
- “test('opens within 300 ms', payWindowOpens); E pnpm test pay-safari”
- “The same command as for “The pay window opens within 300 ms in Safari 17”: 14 passed”
- “pnpm test pay-label: 6 passed”
- “The pay window opens when a pop-up blocker is on, also when the person has blocked pop-ups for this site only and opened it from a saved bookmark”
- “Yen amounts have no decimals”
- “All checked”
- “Accepted”
- “You asked for changes”
- “Accepted on another device”
- “Replaced by a newer one”
- “Request changes”
- “Cancel”
- “Accepting…”
- “Accept”
- “Request changes…”
- “Meta+Enter”
- “Later”
- “Open chat”
- “export function PayButton({ total }) {”
- “New file”
- “export function usePayClick(pay) {”
- “Show it”
- “test('opens within 300 ms', async ({ page }) => {”
- “This file is long.”
- “Can be run as a program now”
- “No lines were changed.”
- “Renamed from apps/checkout/src/icon.png”
- “A picture. Its lines cannot be shown.”
- “Tap to show it.”
- “The result is on branch sigo/fix-safari-pay-click”
- “Copy name”
- “The result is in /Users/ada/.sigo-host/worktrees/shop-pay-click. Sigo could not put the result on a branch. Git took too long.”
- “Copy path”
- “Review”
- “Changes”
- “Changed after you accepted”
- “Review · Cloud computer”
- “Safari held the click back. The button now reacts to the press itself, and to the keyboard.”
- “There is a newer result”
- “This one can no longer be accepted.”
- “Computer offline”
- “Your answer was not sent.”
- “The Cloud computer keeps this Task. You can accept it when the computer is back. What you see is from 4 minutes ago.”
- “All 3 checked”
- “This Task has no checklist, so nothing was checked against one.”
- “Safari”
- “Chrome”
- “Recording, 0:42”
- “Counted from when you lent the terminal. Your own edits since then may be among them.”
- “Show the total on the button too, so VoiceOver reads it.”
- “Not sent. The Cloud computer did not reply.”
- “Iris goes on with it and shows you the new result here.”
- “Discard the changes in 2 files?”
- “They cannot be brought back. What you accepted stays.”
- “They are not in what you accepted. They stay until you decide.”
- “Discard changes”
- “Open follow-up Task”
- “Discard changes…”
