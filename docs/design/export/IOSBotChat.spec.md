<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# iOS · Bot session (IOSBotChat)

- Source: [IOSBotChat.dc.html](../IOSBotChat.dc.html)
- Source hash: `sha256:c71c864e472d2f4f`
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
| `state` | enum | seen / guardrail / longText / outsideText / notSent / question / agentAsks / agentGuardrail / agentTerminal / review / reviewLong / reviewAccepted / reviewNote / reviewOffline / superseded / leftover / waits / failure / replied / answered / answeredElsewhere / working / tasksMixed / tasksAway / typing / mention / botAsked / botAnswered / botOffline / fromBot / routine / routineOpen / routineWorking / routineReplied / routineAsks / routineFailed / modelError / interrupted / paused / asleep / outOfTime / noModel / signIn / limitReached / keyRejected / first / loading / loadingSlow / connecting / offline / failed / update / gone / tasks / tasksEmpty / taskDetails / task / taskFiles / taskFilesAwaited / taskFilesGone / settings / settingsFix / asks / about / skills / limits / rules / routines / routinesTrouble / routinesEmpty / model / modelPlan / modelSaving / modelLoading / modelProblem / fresh / freshStarting / freshAnswering / freshDeciding / freshOffline / freshOutdated / freshUnconfirmed / freshDone / reconnect / reconnectWaiting / reconnectNotSignedIn / reconnected / turnOn / turnedOn / connect / viaTelegram / proposal / remembered / madeRoutine / newBot / newBotMade / newBotOpened / outside / outsideEmpty / outsideOffline / picture / pictures / picturesTen / pictureOpen / pictureRemove / file / skipped / viaLark / cannotSee / onItsWay / removedByYou / removedForRoom / notMoved / awayPictures / attached / uploading / uploadingSent / notAdded / tooBig / tooMany / noSpace / attachedCannotSee / plus / unread / conversations / conversationsOne / conversationsUnread / conversationsArchived / conversationsMenu / new / side / sideWaits / sideArchived / sideMenu / sideRename / sideDelete / sent / thinking / progress / writing / next / stopped / withdrawn / limitBefore / waitSeveral / waitMenu / waitEdit / waitCanceled / asleepBefore / turnWaits / stillWanted / messageNotSent / summaryFailed / full / corrected / forgot | "guardrail" |
| `bot` | data | — | — |
| `w` | data | — | — |
| `h` | data | — | — |
| `top` | data | — | — |
| `pane` | data | — | — |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| platform=ios, state=guardrail / replied / answered / answeredElsewhere / tasks / taskDetails | ios | partial | 1 |
| platform=ios, state=loading / loadingSlow / connecting / offline / failed / update / gone | ios | partial | 0 |
| platform=ios, state=noModel / signIn / limitReached / keyRejected | ios | partial | 0 |
| platform=ios, state=model / modelPlan / modelSaving / modelLoading / modelProblem | ios | partial | 0 |
| platform=ios, state=question / notSent / working / typing / modelError / interrupted / first | ios | partial | 1 |
| platform=ios, state=fresh / freshStarting / freshAnswering / freshDeciding / freshOffline / freshOutdated / freshUnconfirmed | ios | partial | 1 |
| platform=ios, state=freshDone | ios | partial | 0 |
| platform=ios, state=reconnect / reconnectWaiting / reconnectNotSignedIn / reconnected / turnOn / turnedOn / connect | ios | partial | 0 |
| platform=android, state=reconnect / turnOn / connect | android | partial | 0 |
| platform=android, state=guardrail / question | android | partial | 0 |
| platform=ios, state=review / reviewLong / reviewAccepted / reviewNote / reviewOffline / superseded / leftover / failure | ios | partial | 0 |
| platform=ios, state=asks | ios | partial | 0 |
| platform=ios, state=waits | ios | partial | 0 |
| platform=android, state=waits | android | partial | 0 |
| platform=android, state=review / reviewLong / reviewAccepted / reviewNote / reviewOffline / superseded / leftover / failure | android | partial | 0 |
| platform=android, state=asks | android | partial | 0 |
| platform=ios, state=proposal / outside / outsideEmpty / outsideOffline | ios | partial | 0 |
| platform=ios, state=viaTelegram | ios | partial | 0 |
| platform=android, state=proposal / outside / outsideEmpty / outsideOffline | android | partial | 0 |
| platform=android, state=viaTelegram | android | partial | 0 |
| platform=ios, state=picture / pictures / picturesTen / pictureOpen / file / skipped / viaLark / cannotSee | ios | partial | 0 |
| platform=ios, state=onItsWay | ios | not-started | 0 |
| platform=ios, state=awayPictures | ios | partial | 0 |
| platform=ios, state=pictureRemove / removedByYou / removedForRoom / notMoved | ios | partial | 1 |
| platform=ios, state=attached / uploading / uploadingSent / notAdded / tooBig / tooMany / noSpace / attachedCannotSee / plus | ios | partial | 2 |
| platform=android, state=picture / pictures / picturesTen / pictureOpen / file / skipped / viaLark / cannotSee | android | partial | 0 |
| platform=android, state=onItsWay | android | not-started | 0 |
| platform=android, state=awayPictures | android | partial | 0 |
| platform=android, state=pictureRemove / removedByYou / removedForRoom / notMoved | android | partial | 1 |
| platform=android, state=attached / uploading / uploadingSent / notAdded / tooBig / tooMany / noSpace / attachedCannotSee / plus | android | partial | 2 |
| platform=ios, state=task / taskFiles / taskFilesAwaited / taskFilesGone | ios | partial | 0 |
| platform=ios, state=tasksMixed / tasksAway / botAsked / botAnswered / botOffline / fromBot / mention | ios | not-started | 0 |
| platform=ios, state=routine / routineOpen / routineWorking / routineReplied / routineAsks / routineFailed | ios | partial | 0 |
| platform=android, state=task / taskFiles / taskFilesAwaited / taskFilesGone | android | partial | 0 |
| platform=android, state=tasksMixed / tasksAway / botAsked / botAnswered / botOffline / fromBot / mention | android | not-started | 0 |
| platform=android, state=routine / routineOpen / routineWorking / routineReplied / routineAsks / routineFailed | android | partial | 0 |
| platform=ios, state=routines / routinesTrouble / routinesEmpty | ios | partial | 0 |
| platform=android, state=routines / routinesTrouble / routinesEmpty | android | partial | 0 |
| platform=android, state=answered / answeredElsewhere / tasks / taskDetails / loading / loadingSlow / connecting / offline / failed / update / gone / notSent / working / typing / modelError / interrupted / first / reconnectWaiting / reconnectNotSignedIn / reconnected / turnedOn | android | not-started | 0 |
| platform=android, state=noModel / signIn / limitReached / keyRejected | android | not-started | 0 |
| platform=android, state=model / modelPlan / modelSaving / modelLoading / modelProblem | android | not-started | 0 |
| platform=android, state=fresh / freshStarting / freshAnswering / freshDeciding / freshOffline / freshOutdated / freshUnconfirmed | android | not-started | 0 |
| platform=android, state=freshDone | android | not-started | 0 |
| platform=ios, state=newBot / newBotMade / newBotOpened | ios | partial | 0 |
| platform=android, state=newBot / newBotMade / newBotOpened | android | partial | 0 |
| platform=ios, state=unread | ios | partial | 1 |
| platform=ios, state=conversationsOne / conversations / conversationsUnread / conversationsArchived / conversationsMenu | ios | partial | 0 |
| platform=ios, state=new / side / sideWaits / sideArchived | ios | partial | 0 |
| platform=ios, state=sideMenu / sideRename / sideDelete | ios | partial | 1 |
| platform=android, state=unread | android | partial | 0 |
| platform=android, state=conversationsOne / conversations / conversationsUnread / conversationsArchived / conversationsMenu | android | partial | 1 |
| platform=android, state=new / side / sideWaits / sideArchived | android | partial | 0 |
| platform=android, state=sideMenu / sideRename / sideDelete | android | partial | 2 |
| platform=ios, state=longText / outsideText / agentAsks / agentGuardrail / agentTerminal / paused / asleep / outOfTime / tasksEmpty / settings / settingsFix / limits / rules | ios | partial | 0 |
| platform=android, state=longText / outsideText / agentAsks / agentGuardrail / agentTerminal / paused / asleep / outOfTime / tasksEmpty / settings / settingsFix / limits / rules | android | partial | 0 |
| platform=ios, state=about / skills / remembered | ios | partial | 0 |
| platform=ios, state=madeRoutine | ios | not-started | 0 |
| platform=android, state=about / skills / remembered | android | partial | 0 |
| platform=android, state=madeRoutine | android | not-started | 0 |
| platform=ios, state=sent / seen / next / messageNotSent | ios | partial | 0 |
| platform=ios, state=thinking / progress | ios | partial | 0 |
| platform=ios, state=writing / stopped / withdrawn | ios | not-started | 0 |
| platform=ios, state=turnWaits | ios | not-started | 1 |
| platform=ios, state=limitBefore | ios | partial | 0 |
| platform=ios, state=waitSeveral / waitMenu / waitEdit / waitCanceled / asleepBefore / stillWanted | ios | partial | 0 |
| platform=ios, state=summaryFailed | ios | partial | 0 |
| platform=ios, state=full | ios | partial | 1 |
| platform=ios, state=corrected / forgot | ios | partial | 0 |
| platform=android, state=sent / seen / next / messageNotSent | android | partial | 0 |
| platform=android, state=thinking / progress | android | partial | 0 |
| platform=android, state=writing / stopped / withdrawn | android | not-started | 0 |
| platform=android, state=turnWaits | android | not-started | 1 |
| platform=android, state=limitBefore | android | partial | 0 |
| platform=android, state=waitSeveral / waitMenu / waitEdit / waitCanceled / asleepBefore / stillWanted | android | partial | 0 |
| platform=android, state=summaryFailed | android | partial | 0 |
| platform=android, state=full | android | partial | 1 |
| platform=android, state=corrected / forgot | android | partial | 0 |

State screenshots (run `pnpm design:render IOSBotChat` into `docs/design/export/IOSBotChat/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| platform=ios, state=guardrail | dark | `IOSBotChat/platform-ios__state-guardrail.dark.png` |
| platform=ios, state=guardrail | light | `IOSBotChat/platform-ios__state-guardrail.light.png` |
| platform=ios, state=replied | dark | `IOSBotChat/platform-ios__state-replied.dark.png` |
| platform=ios, state=replied | light | `IOSBotChat/platform-ios__state-replied.light.png` |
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
| platform=ios, state=modelPlan | dark | `IOSBotChat/platform-ios__state-modelPlan.dark.png` |
| platform=ios, state=modelPlan | light | `IOSBotChat/platform-ios__state-modelPlan.light.png` |
| platform=ios, state=modelSaving | dark | `IOSBotChat/platform-ios__state-modelSaving.dark.png` |
| platform=ios, state=modelSaving | light | `IOSBotChat/platform-ios__state-modelSaving.light.png` |
| platform=ios, state=modelLoading | dark | `IOSBotChat/platform-ios__state-modelLoading.dark.png` |
| platform=ios, state=modelLoading | light | `IOSBotChat/platform-ios__state-modelLoading.light.png` |
| platform=ios, state=modelProblem | dark | `IOSBotChat/platform-ios__state-modelProblem.dark.png` |
| platform=ios, state=modelProblem | light | `IOSBotChat/platform-ios__state-modelProblem.light.png` |
| platform=ios, state=question | dark | `IOSBotChat/platform-ios__state-question.dark.png` |
| platform=ios, state=question | light | `IOSBotChat/platform-ios__state-question.light.png` |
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
| platform=ios, state=reviewLong | dark | `IOSBotChat/platform-ios__state-reviewLong.dark.png` |
| platform=ios, state=reviewLong | light | `IOSBotChat/platform-ios__state-reviewLong.light.png` |
| platform=ios, state=reviewAccepted | dark | `IOSBotChat/platform-ios__state-reviewAccepted.dark.png` |
| platform=ios, state=reviewAccepted | light | `IOSBotChat/platform-ios__state-reviewAccepted.light.png` |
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
| platform=ios, state=asks | dark | `IOSBotChat/platform-ios__state-asks.dark.png` |
| platform=ios, state=asks | light | `IOSBotChat/platform-ios__state-asks.light.png` |
| platform=ios, state=waits | dark | `IOSBotChat/platform-ios__state-waits.dark.png` |
| platform=ios, state=waits | light | `IOSBotChat/platform-ios__state-waits.light.png` |
| platform=android, state=waits | dark | `IOSBotChat/platform-android__state-waits.dark.png` |
| platform=android, state=waits | light | `IOSBotChat/platform-android__state-waits.light.png` |
| platform=android, state=review | dark | `IOSBotChat/platform-android__state-review.dark.png` |
| platform=android, state=review | light | `IOSBotChat/platform-android__state-review.light.png` |
| platform=android, state=reviewLong | dark | `IOSBotChat/platform-android__state-reviewLong.dark.png` |
| platform=android, state=reviewLong | light | `IOSBotChat/platform-android__state-reviewLong.light.png` |
| platform=android, state=reviewAccepted | dark | `IOSBotChat/platform-android__state-reviewAccepted.dark.png` |
| platform=android, state=reviewAccepted | light | `IOSBotChat/platform-android__state-reviewAccepted.light.png` |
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
| platform=android, state=asks | dark | `IOSBotChat/platform-android__state-asks.dark.png` |
| platform=android, state=asks | light | `IOSBotChat/platform-android__state-asks.light.png` |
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
| platform=ios, state=picture | dark | `IOSBotChat/platform-ios__state-picture.dark.png` |
| platform=ios, state=picture | light | `IOSBotChat/platform-ios__state-picture.light.png` |
| platform=ios, state=pictures | dark | `IOSBotChat/platform-ios__state-pictures.dark.png` |
| platform=ios, state=pictures | light | `IOSBotChat/platform-ios__state-pictures.light.png` |
| platform=ios, state=picturesTen | dark | `IOSBotChat/platform-ios__state-picturesTen.dark.png` |
| platform=ios, state=picturesTen | light | `IOSBotChat/platform-ios__state-picturesTen.light.png` |
| platform=ios, state=pictureOpen | dark | `IOSBotChat/platform-ios__state-pictureOpen.dark.png` |
| platform=ios, state=pictureOpen | light | `IOSBotChat/platform-ios__state-pictureOpen.light.png` |
| platform=ios, state=file | dark | `IOSBotChat/platform-ios__state-file.dark.png` |
| platform=ios, state=file | light | `IOSBotChat/platform-ios__state-file.light.png` |
| platform=ios, state=skipped | dark | `IOSBotChat/platform-ios__state-skipped.dark.png` |
| platform=ios, state=skipped | light | `IOSBotChat/platform-ios__state-skipped.light.png` |
| platform=ios, state=viaLark | dark | `IOSBotChat/platform-ios__state-viaLark.dark.png` |
| platform=ios, state=viaLark | light | `IOSBotChat/platform-ios__state-viaLark.light.png` |
| platform=ios, state=cannotSee | dark | `IOSBotChat/platform-ios__state-cannotSee.dark.png` |
| platform=ios, state=cannotSee | light | `IOSBotChat/platform-ios__state-cannotSee.light.png` |
| platform=ios, state=onItsWay | dark | `IOSBotChat/platform-ios__state-onItsWay.dark.png` |
| platform=ios, state=onItsWay | light | `IOSBotChat/platform-ios__state-onItsWay.light.png` |
| platform=ios, state=awayPictures | dark | `IOSBotChat/platform-ios__state-awayPictures.dark.png` |
| platform=ios, state=awayPictures | light | `IOSBotChat/platform-ios__state-awayPictures.light.png` |
| platform=ios, state=pictureRemove | dark | `IOSBotChat/platform-ios__state-pictureRemove.dark.png` |
| platform=ios, state=pictureRemove | light | `IOSBotChat/platform-ios__state-pictureRemove.light.png` |
| platform=ios, state=removedByYou | dark | `IOSBotChat/platform-ios__state-removedByYou.dark.png` |
| platform=ios, state=removedByYou | light | `IOSBotChat/platform-ios__state-removedByYou.light.png` |
| platform=ios, state=removedForRoom | dark | `IOSBotChat/platform-ios__state-removedForRoom.dark.png` |
| platform=ios, state=removedForRoom | light | `IOSBotChat/platform-ios__state-removedForRoom.light.png` |
| platform=ios, state=notMoved | dark | `IOSBotChat/platform-ios__state-notMoved.dark.png` |
| platform=ios, state=notMoved | light | `IOSBotChat/platform-ios__state-notMoved.light.png` |
| platform=ios, state=attached | dark | `IOSBotChat/platform-ios__state-attached.dark.png` |
| platform=ios, state=attached | light | `IOSBotChat/platform-ios__state-attached.light.png` |
| platform=ios, state=uploading | dark | `IOSBotChat/platform-ios__state-uploading.dark.png` |
| platform=ios, state=uploading | light | `IOSBotChat/platform-ios__state-uploading.light.png` |
| platform=ios, state=uploadingSent | dark | `IOSBotChat/platform-ios__state-uploadingSent.dark.png` |
| platform=ios, state=uploadingSent | light | `IOSBotChat/platform-ios__state-uploadingSent.light.png` |
| platform=ios, state=notAdded | dark | `IOSBotChat/platform-ios__state-notAdded.dark.png` |
| platform=ios, state=notAdded | light | `IOSBotChat/platform-ios__state-notAdded.light.png` |
| platform=ios, state=tooBig | dark | `IOSBotChat/platform-ios__state-tooBig.dark.png` |
| platform=ios, state=tooBig | light | `IOSBotChat/platform-ios__state-tooBig.light.png` |
| platform=ios, state=tooMany | dark | `IOSBotChat/platform-ios__state-tooMany.dark.png` |
| platform=ios, state=tooMany | light | `IOSBotChat/platform-ios__state-tooMany.light.png` |
| platform=ios, state=noSpace | dark | `IOSBotChat/platform-ios__state-noSpace.dark.png` |
| platform=ios, state=noSpace | light | `IOSBotChat/platform-ios__state-noSpace.light.png` |
| platform=ios, state=attachedCannotSee | dark | `IOSBotChat/platform-ios__state-attachedCannotSee.dark.png` |
| platform=ios, state=attachedCannotSee | light | `IOSBotChat/platform-ios__state-attachedCannotSee.light.png` |
| platform=ios, state=plus | dark | `IOSBotChat/platform-ios__state-plus.dark.png` |
| platform=ios, state=plus | light | `IOSBotChat/platform-ios__state-plus.light.png` |
| platform=android, state=picture | dark | `IOSBotChat/platform-android__state-picture.dark.png` |
| platform=android, state=picture | light | `IOSBotChat/platform-android__state-picture.light.png` |
| platform=android, state=pictures | dark | `IOSBotChat/platform-android__state-pictures.dark.png` |
| platform=android, state=pictures | light | `IOSBotChat/platform-android__state-pictures.light.png` |
| platform=android, state=picturesTen | dark | `IOSBotChat/platform-android__state-picturesTen.dark.png` |
| platform=android, state=picturesTen | light | `IOSBotChat/platform-android__state-picturesTen.light.png` |
| platform=android, state=pictureOpen | dark | `IOSBotChat/platform-android__state-pictureOpen.dark.png` |
| platform=android, state=pictureOpen | light | `IOSBotChat/platform-android__state-pictureOpen.light.png` |
| platform=android, state=file | dark | `IOSBotChat/platform-android__state-file.dark.png` |
| platform=android, state=file | light | `IOSBotChat/platform-android__state-file.light.png` |
| platform=android, state=skipped | dark | `IOSBotChat/platform-android__state-skipped.dark.png` |
| platform=android, state=skipped | light | `IOSBotChat/platform-android__state-skipped.light.png` |
| platform=android, state=viaLark | dark | `IOSBotChat/platform-android__state-viaLark.dark.png` |
| platform=android, state=viaLark | light | `IOSBotChat/platform-android__state-viaLark.light.png` |
| platform=android, state=cannotSee | dark | `IOSBotChat/platform-android__state-cannotSee.dark.png` |
| platform=android, state=cannotSee | light | `IOSBotChat/platform-android__state-cannotSee.light.png` |
| platform=android, state=onItsWay | dark | `IOSBotChat/platform-android__state-onItsWay.dark.png` |
| platform=android, state=onItsWay | light | `IOSBotChat/platform-android__state-onItsWay.light.png` |
| platform=android, state=awayPictures | dark | `IOSBotChat/platform-android__state-awayPictures.dark.png` |
| platform=android, state=awayPictures | light | `IOSBotChat/platform-android__state-awayPictures.light.png` |
| platform=android, state=pictureRemove | dark | `IOSBotChat/platform-android__state-pictureRemove.dark.png` |
| platform=android, state=pictureRemove | light | `IOSBotChat/platform-android__state-pictureRemove.light.png` |
| platform=android, state=removedByYou | dark | `IOSBotChat/platform-android__state-removedByYou.dark.png` |
| platform=android, state=removedByYou | light | `IOSBotChat/platform-android__state-removedByYou.light.png` |
| platform=android, state=removedForRoom | dark | `IOSBotChat/platform-android__state-removedForRoom.dark.png` |
| platform=android, state=removedForRoom | light | `IOSBotChat/platform-android__state-removedForRoom.light.png` |
| platform=android, state=notMoved | dark | `IOSBotChat/platform-android__state-notMoved.dark.png` |
| platform=android, state=notMoved | light | `IOSBotChat/platform-android__state-notMoved.light.png` |
| platform=android, state=attached | dark | `IOSBotChat/platform-android__state-attached.dark.png` |
| platform=android, state=attached | light | `IOSBotChat/platform-android__state-attached.light.png` |
| platform=android, state=uploading | dark | `IOSBotChat/platform-android__state-uploading.dark.png` |
| platform=android, state=uploading | light | `IOSBotChat/platform-android__state-uploading.light.png` |
| platform=android, state=uploadingSent | dark | `IOSBotChat/platform-android__state-uploadingSent.dark.png` |
| platform=android, state=uploadingSent | light | `IOSBotChat/platform-android__state-uploadingSent.light.png` |
| platform=android, state=notAdded | dark | `IOSBotChat/platform-android__state-notAdded.dark.png` |
| platform=android, state=notAdded | light | `IOSBotChat/platform-android__state-notAdded.light.png` |
| platform=android, state=tooBig | dark | `IOSBotChat/platform-android__state-tooBig.dark.png` |
| platform=android, state=tooBig | light | `IOSBotChat/platform-android__state-tooBig.light.png` |
| platform=android, state=tooMany | dark | `IOSBotChat/platform-android__state-tooMany.dark.png` |
| platform=android, state=tooMany | light | `IOSBotChat/platform-android__state-tooMany.light.png` |
| platform=android, state=noSpace | dark | `IOSBotChat/platform-android__state-noSpace.dark.png` |
| platform=android, state=noSpace | light | `IOSBotChat/platform-android__state-noSpace.light.png` |
| platform=android, state=attachedCannotSee | dark | `IOSBotChat/platform-android__state-attachedCannotSee.dark.png` |
| platform=android, state=attachedCannotSee | light | `IOSBotChat/platform-android__state-attachedCannotSee.light.png` |
| platform=android, state=plus | dark | `IOSBotChat/platform-android__state-plus.dark.png` |
| platform=android, state=plus | light | `IOSBotChat/platform-android__state-plus.light.png` |
| platform=ios, state=task | dark | `IOSBotChat/platform-ios__state-task.dark.png` |
| platform=ios, state=task | light | `IOSBotChat/platform-ios__state-task.light.png` |
| platform=ios, state=taskFiles | dark | `IOSBotChat/platform-ios__state-taskFiles.dark.png` |
| platform=ios, state=taskFiles | light | `IOSBotChat/platform-ios__state-taskFiles.light.png` |
| platform=ios, state=taskFilesAwaited | dark | `IOSBotChat/platform-ios__state-taskFilesAwaited.dark.png` |
| platform=ios, state=taskFilesAwaited | light | `IOSBotChat/platform-ios__state-taskFilesAwaited.light.png` |
| platform=ios, state=taskFilesGone | dark | `IOSBotChat/platform-ios__state-taskFilesGone.dark.png` |
| platform=ios, state=taskFilesGone | light | `IOSBotChat/platform-ios__state-taskFilesGone.light.png` |
| platform=ios, state=tasksMixed | dark | `IOSBotChat/platform-ios__state-tasksMixed.dark.png` |
| platform=ios, state=tasksMixed | light | `IOSBotChat/platform-ios__state-tasksMixed.light.png` |
| platform=ios, state=tasksAway | dark | `IOSBotChat/platform-ios__state-tasksAway.dark.png` |
| platform=ios, state=tasksAway | light | `IOSBotChat/platform-ios__state-tasksAway.light.png` |
| platform=ios, state=botAsked | dark | `IOSBotChat/platform-ios__state-botAsked.dark.png` |
| platform=ios, state=botAsked | light | `IOSBotChat/platform-ios__state-botAsked.light.png` |
| platform=ios, state=botAnswered | dark | `IOSBotChat/platform-ios__state-botAnswered.dark.png` |
| platform=ios, state=botAnswered | light | `IOSBotChat/platform-ios__state-botAnswered.light.png` |
| platform=ios, state=botOffline | dark | `IOSBotChat/platform-ios__state-botOffline.dark.png` |
| platform=ios, state=botOffline | light | `IOSBotChat/platform-ios__state-botOffline.light.png` |
| platform=ios, state=fromBot | dark | `IOSBotChat/platform-ios__state-fromBot.dark.png` |
| platform=ios, state=fromBot | light | `IOSBotChat/platform-ios__state-fromBot.light.png` |
| platform=ios, state=mention | dark | `IOSBotChat/platform-ios__state-mention.dark.png` |
| platform=ios, state=mention | light | `IOSBotChat/platform-ios__state-mention.light.png` |
| platform=ios, state=routine | dark | `IOSBotChat/platform-ios__state-routine.dark.png` |
| platform=ios, state=routine | light | `IOSBotChat/platform-ios__state-routine.light.png` |
| platform=ios, state=routineOpen | dark | `IOSBotChat/platform-ios__state-routineOpen.dark.png` |
| platform=ios, state=routineOpen | light | `IOSBotChat/platform-ios__state-routineOpen.light.png` |
| platform=ios, state=routineWorking | dark | `IOSBotChat/platform-ios__state-routineWorking.dark.png` |
| platform=ios, state=routineWorking | light | `IOSBotChat/platform-ios__state-routineWorking.light.png` |
| platform=ios, state=routineReplied | dark | `IOSBotChat/platform-ios__state-routineReplied.dark.png` |
| platform=ios, state=routineReplied | light | `IOSBotChat/platform-ios__state-routineReplied.light.png` |
| platform=ios, state=routineAsks | dark | `IOSBotChat/platform-ios__state-routineAsks.dark.png` |
| platform=ios, state=routineAsks | light | `IOSBotChat/platform-ios__state-routineAsks.light.png` |
| platform=ios, state=routineFailed | dark | `IOSBotChat/platform-ios__state-routineFailed.dark.png` |
| platform=ios, state=routineFailed | light | `IOSBotChat/platform-ios__state-routineFailed.light.png` |
| platform=android, state=task | dark | `IOSBotChat/platform-android__state-task.dark.png` |
| platform=android, state=task | light | `IOSBotChat/platform-android__state-task.light.png` |
| platform=android, state=taskFiles | dark | `IOSBotChat/platform-android__state-taskFiles.dark.png` |
| platform=android, state=taskFiles | light | `IOSBotChat/platform-android__state-taskFiles.light.png` |
| platform=android, state=taskFilesAwaited | dark | `IOSBotChat/platform-android__state-taskFilesAwaited.dark.png` |
| platform=android, state=taskFilesAwaited | light | `IOSBotChat/platform-android__state-taskFilesAwaited.light.png` |
| platform=android, state=taskFilesGone | dark | `IOSBotChat/platform-android__state-taskFilesGone.dark.png` |
| platform=android, state=taskFilesGone | light | `IOSBotChat/platform-android__state-taskFilesGone.light.png` |
| platform=android, state=tasksMixed | dark | `IOSBotChat/platform-android__state-tasksMixed.dark.png` |
| platform=android, state=tasksMixed | light | `IOSBotChat/platform-android__state-tasksMixed.light.png` |
| platform=android, state=tasksAway | dark | `IOSBotChat/platform-android__state-tasksAway.dark.png` |
| platform=android, state=tasksAway | light | `IOSBotChat/platform-android__state-tasksAway.light.png` |
| platform=android, state=botAsked | dark | `IOSBotChat/platform-android__state-botAsked.dark.png` |
| platform=android, state=botAsked | light | `IOSBotChat/platform-android__state-botAsked.light.png` |
| platform=android, state=botAnswered | dark | `IOSBotChat/platform-android__state-botAnswered.dark.png` |
| platform=android, state=botAnswered | light | `IOSBotChat/platform-android__state-botAnswered.light.png` |
| platform=android, state=botOffline | dark | `IOSBotChat/platform-android__state-botOffline.dark.png` |
| platform=android, state=botOffline | light | `IOSBotChat/platform-android__state-botOffline.light.png` |
| platform=android, state=fromBot | dark | `IOSBotChat/platform-android__state-fromBot.dark.png` |
| platform=android, state=fromBot | light | `IOSBotChat/platform-android__state-fromBot.light.png` |
| platform=android, state=mention | dark | `IOSBotChat/platform-android__state-mention.dark.png` |
| platform=android, state=mention | light | `IOSBotChat/platform-android__state-mention.light.png` |
| platform=android, state=routine | dark | `IOSBotChat/platform-android__state-routine.dark.png` |
| platform=android, state=routine | light | `IOSBotChat/platform-android__state-routine.light.png` |
| platform=android, state=routineOpen | dark | `IOSBotChat/platform-android__state-routineOpen.dark.png` |
| platform=android, state=routineOpen | light | `IOSBotChat/platform-android__state-routineOpen.light.png` |
| platform=android, state=routineWorking | dark | `IOSBotChat/platform-android__state-routineWorking.dark.png` |
| platform=android, state=routineWorking | light | `IOSBotChat/platform-android__state-routineWorking.light.png` |
| platform=android, state=routineReplied | dark | `IOSBotChat/platform-android__state-routineReplied.dark.png` |
| platform=android, state=routineReplied | light | `IOSBotChat/platform-android__state-routineReplied.light.png` |
| platform=android, state=routineAsks | dark | `IOSBotChat/platform-android__state-routineAsks.dark.png` |
| platform=android, state=routineAsks | light | `IOSBotChat/platform-android__state-routineAsks.light.png` |
| platform=android, state=routineFailed | dark | `IOSBotChat/platform-android__state-routineFailed.dark.png` |
| platform=android, state=routineFailed | light | `IOSBotChat/platform-android__state-routineFailed.light.png` |
| platform=ios, state=routines | dark | `IOSBotChat/platform-ios__state-routines.dark.png` |
| platform=ios, state=routines | light | `IOSBotChat/platform-ios__state-routines.light.png` |
| platform=ios, state=routinesTrouble | dark | `IOSBotChat/platform-ios__state-routinesTrouble.dark.png` |
| platform=ios, state=routinesTrouble | light | `IOSBotChat/platform-ios__state-routinesTrouble.light.png` |
| platform=ios, state=routinesEmpty | dark | `IOSBotChat/platform-ios__state-routinesEmpty.dark.png` |
| platform=ios, state=routinesEmpty | light | `IOSBotChat/platform-ios__state-routinesEmpty.light.png` |
| platform=android, state=routines | dark | `IOSBotChat/platform-android__state-routines.dark.png` |
| platform=android, state=routines | light | `IOSBotChat/platform-android__state-routines.light.png` |
| platform=android, state=routinesTrouble | dark | `IOSBotChat/platform-android__state-routinesTrouble.dark.png` |
| platform=android, state=routinesTrouble | light | `IOSBotChat/platform-android__state-routinesTrouble.light.png` |
| platform=android, state=routinesEmpty | dark | `IOSBotChat/platform-android__state-routinesEmpty.dark.png` |
| platform=android, state=routinesEmpty | light | `IOSBotChat/platform-android__state-routinesEmpty.light.png` |
| platform=android, state=answered | dark | `IOSBotChat/platform-android__state-answered.dark.png` |
| platform=android, state=answered | light | `IOSBotChat/platform-android__state-answered.light.png` |
| platform=android, state=answeredElsewhere | dark | `IOSBotChat/platform-android__state-answeredElsewhere.dark.png` |
| platform=android, state=answeredElsewhere | light | `IOSBotChat/platform-android__state-answeredElsewhere.light.png` |
| platform=android, state=tasks | dark | `IOSBotChat/platform-android__state-tasks.dark.png` |
| platform=android, state=tasks | light | `IOSBotChat/platform-android__state-tasks.light.png` |
| platform=android, state=taskDetails | dark | `IOSBotChat/platform-android__state-taskDetails.dark.png` |
| platform=android, state=taskDetails | light | `IOSBotChat/platform-android__state-taskDetails.light.png` |
| platform=android, state=loading | dark | `IOSBotChat/platform-android__state-loading.dark.png` |
| platform=android, state=loading | light | `IOSBotChat/platform-android__state-loading.light.png` |
| platform=android, state=loadingSlow | dark | `IOSBotChat/platform-android__state-loadingSlow.dark.png` |
| platform=android, state=loadingSlow | light | `IOSBotChat/platform-android__state-loadingSlow.light.png` |
| platform=android, state=connecting | dark | `IOSBotChat/platform-android__state-connecting.dark.png` |
| platform=android, state=connecting | light | `IOSBotChat/platform-android__state-connecting.light.png` |
| platform=android, state=offline | dark | `IOSBotChat/platform-android__state-offline.dark.png` |
| platform=android, state=offline | light | `IOSBotChat/platform-android__state-offline.light.png` |
| platform=android, state=failed | dark | `IOSBotChat/platform-android__state-failed.dark.png` |
| platform=android, state=failed | light | `IOSBotChat/platform-android__state-failed.light.png` |
| platform=android, state=update | dark | `IOSBotChat/platform-android__state-update.dark.png` |
| platform=android, state=update | light | `IOSBotChat/platform-android__state-update.light.png` |
| platform=android, state=gone | dark | `IOSBotChat/platform-android__state-gone.dark.png` |
| platform=android, state=gone | light | `IOSBotChat/platform-android__state-gone.light.png` |
| platform=android, state=notSent | dark | `IOSBotChat/platform-android__state-notSent.dark.png` |
| platform=android, state=notSent | light | `IOSBotChat/platform-android__state-notSent.light.png` |
| platform=android, state=working | dark | `IOSBotChat/platform-android__state-working.dark.png` |
| platform=android, state=working | light | `IOSBotChat/platform-android__state-working.light.png` |
| platform=android, state=typing | dark | `IOSBotChat/platform-android__state-typing.dark.png` |
| platform=android, state=typing | light | `IOSBotChat/platform-android__state-typing.light.png` |
| platform=android, state=modelError | dark | `IOSBotChat/platform-android__state-modelError.dark.png` |
| platform=android, state=modelError | light | `IOSBotChat/platform-android__state-modelError.light.png` |
| platform=android, state=interrupted | dark | `IOSBotChat/platform-android__state-interrupted.dark.png` |
| platform=android, state=interrupted | light | `IOSBotChat/platform-android__state-interrupted.light.png` |
| platform=android, state=first | dark | `IOSBotChat/platform-android__state-first.dark.png` |
| platform=android, state=first | light | `IOSBotChat/platform-android__state-first.light.png` |
| platform=android, state=reconnectWaiting | dark | `IOSBotChat/platform-android__state-reconnectWaiting.dark.png` |
| platform=android, state=reconnectWaiting | light | `IOSBotChat/platform-android__state-reconnectWaiting.light.png` |
| platform=android, state=reconnectNotSignedIn | dark | `IOSBotChat/platform-android__state-reconnectNotSignedIn.dark.png` |
| platform=android, state=reconnectNotSignedIn | light | `IOSBotChat/platform-android__state-reconnectNotSignedIn.light.png` |
| platform=android, state=reconnected | dark | `IOSBotChat/platform-android__state-reconnected.dark.png` |
| platform=android, state=reconnected | light | `IOSBotChat/platform-android__state-reconnected.light.png` |
| platform=android, state=turnedOn | dark | `IOSBotChat/platform-android__state-turnedOn.dark.png` |
| platform=android, state=turnedOn | light | `IOSBotChat/platform-android__state-turnedOn.light.png` |
| platform=android, state=noModel | dark | `IOSBotChat/platform-android__state-noModel.dark.png` |
| platform=android, state=noModel | light | `IOSBotChat/platform-android__state-noModel.light.png` |
| platform=android, state=signIn | dark | `IOSBotChat/platform-android__state-signIn.dark.png` |
| platform=android, state=signIn | light | `IOSBotChat/platform-android__state-signIn.light.png` |
| platform=android, state=limitReached | dark | `IOSBotChat/platform-android__state-limitReached.dark.png` |
| platform=android, state=limitReached | light | `IOSBotChat/platform-android__state-limitReached.light.png` |
| platform=android, state=keyRejected | dark | `IOSBotChat/platform-android__state-keyRejected.dark.png` |
| platform=android, state=keyRejected | light | `IOSBotChat/platform-android__state-keyRejected.light.png` |
| platform=android, state=model | dark | `IOSBotChat/platform-android__state-model.dark.png` |
| platform=android, state=model | light | `IOSBotChat/platform-android__state-model.light.png` |
| platform=android, state=modelPlan | dark | `IOSBotChat/platform-android__state-modelPlan.dark.png` |
| platform=android, state=modelPlan | light | `IOSBotChat/platform-android__state-modelPlan.light.png` |
| platform=android, state=modelSaving | dark | `IOSBotChat/platform-android__state-modelSaving.dark.png` |
| platform=android, state=modelSaving | light | `IOSBotChat/platform-android__state-modelSaving.light.png` |
| platform=android, state=modelLoading | dark | `IOSBotChat/platform-android__state-modelLoading.dark.png` |
| platform=android, state=modelLoading | light | `IOSBotChat/platform-android__state-modelLoading.light.png` |
| platform=android, state=modelProblem | dark | `IOSBotChat/platform-android__state-modelProblem.dark.png` |
| platform=android, state=modelProblem | light | `IOSBotChat/platform-android__state-modelProblem.light.png` |
| platform=android, state=fresh | dark | `IOSBotChat/platform-android__state-fresh.dark.png` |
| platform=android, state=fresh | light | `IOSBotChat/platform-android__state-fresh.light.png` |
| platform=android, state=freshStarting | dark | `IOSBotChat/platform-android__state-freshStarting.dark.png` |
| platform=android, state=freshStarting | light | `IOSBotChat/platform-android__state-freshStarting.light.png` |
| platform=android, state=freshAnswering | dark | `IOSBotChat/platform-android__state-freshAnswering.dark.png` |
| platform=android, state=freshAnswering | light | `IOSBotChat/platform-android__state-freshAnswering.light.png` |
| platform=android, state=freshDeciding | dark | `IOSBotChat/platform-android__state-freshDeciding.dark.png` |
| platform=android, state=freshDeciding | light | `IOSBotChat/platform-android__state-freshDeciding.light.png` |
| platform=android, state=freshOffline | dark | `IOSBotChat/platform-android__state-freshOffline.dark.png` |
| platform=android, state=freshOffline | light | `IOSBotChat/platform-android__state-freshOffline.light.png` |
| platform=android, state=freshOutdated | dark | `IOSBotChat/platform-android__state-freshOutdated.dark.png` |
| platform=android, state=freshOutdated | light | `IOSBotChat/platform-android__state-freshOutdated.light.png` |
| platform=android, state=freshUnconfirmed | dark | `IOSBotChat/platform-android__state-freshUnconfirmed.dark.png` |
| platform=android, state=freshUnconfirmed | light | `IOSBotChat/platform-android__state-freshUnconfirmed.light.png` |
| platform=android, state=freshDone | dark | `IOSBotChat/platform-android__state-freshDone.dark.png` |
| platform=android, state=freshDone | light | `IOSBotChat/platform-android__state-freshDone.light.png` |
| platform=ios, state=newBot | dark | `IOSBotChat/platform-ios__state-newBot.dark.png` |
| platform=ios, state=newBot | light | `IOSBotChat/platform-ios__state-newBot.light.png` |
| platform=ios, state=newBotMade | dark | `IOSBotChat/platform-ios__state-newBotMade.dark.png` |
| platform=ios, state=newBotMade | light | `IOSBotChat/platform-ios__state-newBotMade.light.png` |
| platform=ios, state=newBotOpened | dark | `IOSBotChat/platform-ios__state-newBotOpened.dark.png` |
| platform=ios, state=newBotOpened | light | `IOSBotChat/platform-ios__state-newBotOpened.light.png` |
| platform=android, state=newBot | dark | `IOSBotChat/platform-android__state-newBot.dark.png` |
| platform=android, state=newBot | light | `IOSBotChat/platform-android__state-newBot.light.png` |
| platform=android, state=newBotMade | dark | `IOSBotChat/platform-android__state-newBotMade.dark.png` |
| platform=android, state=newBotMade | light | `IOSBotChat/platform-android__state-newBotMade.light.png` |
| platform=android, state=newBotOpened | dark | `IOSBotChat/platform-android__state-newBotOpened.dark.png` |
| platform=android, state=newBotOpened | light | `IOSBotChat/platform-android__state-newBotOpened.light.png` |
| platform=ios, state=unread | dark | `IOSBotChat/platform-ios__state-unread.dark.png` |
| platform=ios, state=unread | light | `IOSBotChat/platform-ios__state-unread.light.png` |
| platform=ios, state=conversationsOne | dark | `IOSBotChat/platform-ios__state-conversationsOne.dark.png` |
| platform=ios, state=conversationsOne | light | `IOSBotChat/platform-ios__state-conversationsOne.light.png` |
| platform=ios, state=conversations | dark | `IOSBotChat/platform-ios__state-conversations.dark.png` |
| platform=ios, state=conversations | light | `IOSBotChat/platform-ios__state-conversations.light.png` |
| platform=ios, state=conversationsUnread | dark | `IOSBotChat/platform-ios__state-conversationsUnread.dark.png` |
| platform=ios, state=conversationsUnread | light | `IOSBotChat/platform-ios__state-conversationsUnread.light.png` |
| platform=ios, state=conversationsArchived | dark | `IOSBotChat/platform-ios__state-conversationsArchived.dark.png` |
| platform=ios, state=conversationsArchived | light | `IOSBotChat/platform-ios__state-conversationsArchived.light.png` |
| platform=ios, state=conversationsMenu | dark | `IOSBotChat/platform-ios__state-conversationsMenu.dark.png` |
| platform=ios, state=conversationsMenu | light | `IOSBotChat/platform-ios__state-conversationsMenu.light.png` |
| platform=ios, state=new | dark | `IOSBotChat/platform-ios__state-new.dark.png` |
| platform=ios, state=new | light | `IOSBotChat/platform-ios__state-new.light.png` |
| platform=ios, state=side | dark | `IOSBotChat/platform-ios__state-side.dark.png` |
| platform=ios, state=side | light | `IOSBotChat/platform-ios__state-side.light.png` |
| platform=ios, state=sideWaits | dark | `IOSBotChat/platform-ios__state-sideWaits.dark.png` |
| platform=ios, state=sideWaits | light | `IOSBotChat/platform-ios__state-sideWaits.light.png` |
| platform=ios, state=sideArchived | dark | `IOSBotChat/platform-ios__state-sideArchived.dark.png` |
| platform=ios, state=sideArchived | light | `IOSBotChat/platform-ios__state-sideArchived.light.png` |
| platform=ios, state=sideMenu | dark | `IOSBotChat/platform-ios__state-sideMenu.dark.png` |
| platform=ios, state=sideMenu | light | `IOSBotChat/platform-ios__state-sideMenu.light.png` |
| platform=ios, state=sideRename | dark | `IOSBotChat/platform-ios__state-sideRename.dark.png` |
| platform=ios, state=sideRename | light | `IOSBotChat/platform-ios__state-sideRename.light.png` |
| platform=ios, state=sideDelete | dark | `IOSBotChat/platform-ios__state-sideDelete.dark.png` |
| platform=ios, state=sideDelete | light | `IOSBotChat/platform-ios__state-sideDelete.light.png` |
| platform=android, state=unread | dark | `IOSBotChat/platform-android__state-unread.dark.png` |
| platform=android, state=unread | light | `IOSBotChat/platform-android__state-unread.light.png` |
| platform=android, state=conversationsOne | dark | `IOSBotChat/platform-android__state-conversationsOne.dark.png` |
| platform=android, state=conversationsOne | light | `IOSBotChat/platform-android__state-conversationsOne.light.png` |
| platform=android, state=conversations | dark | `IOSBotChat/platform-android__state-conversations.dark.png` |
| platform=android, state=conversations | light | `IOSBotChat/platform-android__state-conversations.light.png` |
| platform=android, state=conversationsUnread | dark | `IOSBotChat/platform-android__state-conversationsUnread.dark.png` |
| platform=android, state=conversationsUnread | light | `IOSBotChat/platform-android__state-conversationsUnread.light.png` |
| platform=android, state=conversationsArchived | dark | `IOSBotChat/platform-android__state-conversationsArchived.dark.png` |
| platform=android, state=conversationsArchived | light | `IOSBotChat/platform-android__state-conversationsArchived.light.png` |
| platform=android, state=conversationsMenu | dark | `IOSBotChat/platform-android__state-conversationsMenu.dark.png` |
| platform=android, state=conversationsMenu | light | `IOSBotChat/platform-android__state-conversationsMenu.light.png` |
| platform=android, state=new | dark | `IOSBotChat/platform-android__state-new.dark.png` |
| platform=android, state=new | light | `IOSBotChat/platform-android__state-new.light.png` |
| platform=android, state=side | dark | `IOSBotChat/platform-android__state-side.dark.png` |
| platform=android, state=side | light | `IOSBotChat/platform-android__state-side.light.png` |
| platform=android, state=sideWaits | dark | `IOSBotChat/platform-android__state-sideWaits.dark.png` |
| platform=android, state=sideWaits | light | `IOSBotChat/platform-android__state-sideWaits.light.png` |
| platform=android, state=sideArchived | dark | `IOSBotChat/platform-android__state-sideArchived.dark.png` |
| platform=android, state=sideArchived | light | `IOSBotChat/platform-android__state-sideArchived.light.png` |
| platform=android, state=sideMenu | dark | `IOSBotChat/platform-android__state-sideMenu.dark.png` |
| platform=android, state=sideMenu | light | `IOSBotChat/platform-android__state-sideMenu.light.png` |
| platform=android, state=sideRename | dark | `IOSBotChat/platform-android__state-sideRename.dark.png` |
| platform=android, state=sideRename | light | `IOSBotChat/platform-android__state-sideRename.light.png` |
| platform=android, state=sideDelete | dark | `IOSBotChat/platform-android__state-sideDelete.dark.png` |
| platform=android, state=sideDelete | light | `IOSBotChat/platform-android__state-sideDelete.light.png` |
| platform=ios, state=longText | dark | `IOSBotChat/platform-ios__state-longText.dark.png` |
| platform=ios, state=longText | light | `IOSBotChat/platform-ios__state-longText.light.png` |
| platform=ios, state=outsideText | dark | `IOSBotChat/platform-ios__state-outsideText.dark.png` |
| platform=ios, state=outsideText | light | `IOSBotChat/platform-ios__state-outsideText.light.png` |
| platform=ios, state=agentAsks | dark | `IOSBotChat/platform-ios__state-agentAsks.dark.png` |
| platform=ios, state=agentAsks | light | `IOSBotChat/platform-ios__state-agentAsks.light.png` |
| platform=ios, state=agentGuardrail | dark | `IOSBotChat/platform-ios__state-agentGuardrail.dark.png` |
| platform=ios, state=agentGuardrail | light | `IOSBotChat/platform-ios__state-agentGuardrail.light.png` |
| platform=ios, state=agentTerminal | dark | `IOSBotChat/platform-ios__state-agentTerminal.dark.png` |
| platform=ios, state=agentTerminal | light | `IOSBotChat/platform-ios__state-agentTerminal.light.png` |
| platform=ios, state=paused | dark | `IOSBotChat/platform-ios__state-paused.dark.png` |
| platform=ios, state=paused | light | `IOSBotChat/platform-ios__state-paused.light.png` |
| platform=ios, state=asleep | dark | `IOSBotChat/platform-ios__state-asleep.dark.png` |
| platform=ios, state=asleep | light | `IOSBotChat/platform-ios__state-asleep.light.png` |
| platform=ios, state=outOfTime | dark | `IOSBotChat/platform-ios__state-outOfTime.dark.png` |
| platform=ios, state=outOfTime | light | `IOSBotChat/platform-ios__state-outOfTime.light.png` |
| platform=ios, state=tasksEmpty | dark | `IOSBotChat/platform-ios__state-tasksEmpty.dark.png` |
| platform=ios, state=tasksEmpty | light | `IOSBotChat/platform-ios__state-tasksEmpty.light.png` |
| platform=ios, state=settings | dark | `IOSBotChat/platform-ios__state-settings.dark.png` |
| platform=ios, state=settings | light | `IOSBotChat/platform-ios__state-settings.light.png` |
| platform=ios, state=settingsFix | dark | `IOSBotChat/platform-ios__state-settingsFix.dark.png` |
| platform=ios, state=settingsFix | light | `IOSBotChat/platform-ios__state-settingsFix.light.png` |
| platform=ios, state=limits | dark | `IOSBotChat/platform-ios__state-limits.dark.png` |
| platform=ios, state=limits | light | `IOSBotChat/platform-ios__state-limits.light.png` |
| platform=ios, state=rules | dark | `IOSBotChat/platform-ios__state-rules.dark.png` |
| platform=ios, state=rules | light | `IOSBotChat/platform-ios__state-rules.light.png` |
| platform=android, state=longText | dark | `IOSBotChat/platform-android__state-longText.dark.png` |
| platform=android, state=longText | light | `IOSBotChat/platform-android__state-longText.light.png` |
| platform=android, state=outsideText | dark | `IOSBotChat/platform-android__state-outsideText.dark.png` |
| platform=android, state=outsideText | light | `IOSBotChat/platform-android__state-outsideText.light.png` |
| platform=android, state=agentAsks | dark | `IOSBotChat/platform-android__state-agentAsks.dark.png` |
| platform=android, state=agentAsks | light | `IOSBotChat/platform-android__state-agentAsks.light.png` |
| platform=android, state=agentGuardrail | dark | `IOSBotChat/platform-android__state-agentGuardrail.dark.png` |
| platform=android, state=agentGuardrail | light | `IOSBotChat/platform-android__state-agentGuardrail.light.png` |
| platform=android, state=agentTerminal | dark | `IOSBotChat/platform-android__state-agentTerminal.dark.png` |
| platform=android, state=agentTerminal | light | `IOSBotChat/platform-android__state-agentTerminal.light.png` |
| platform=android, state=paused | dark | `IOSBotChat/platform-android__state-paused.dark.png` |
| platform=android, state=paused | light | `IOSBotChat/platform-android__state-paused.light.png` |
| platform=android, state=asleep | dark | `IOSBotChat/platform-android__state-asleep.dark.png` |
| platform=android, state=asleep | light | `IOSBotChat/platform-android__state-asleep.light.png` |
| platform=android, state=outOfTime | dark | `IOSBotChat/platform-android__state-outOfTime.dark.png` |
| platform=android, state=outOfTime | light | `IOSBotChat/platform-android__state-outOfTime.light.png` |
| platform=android, state=tasksEmpty | dark | `IOSBotChat/platform-android__state-tasksEmpty.dark.png` |
| platform=android, state=tasksEmpty | light | `IOSBotChat/platform-android__state-tasksEmpty.light.png` |
| platform=android, state=settings | dark | `IOSBotChat/platform-android__state-settings.dark.png` |
| platform=android, state=settings | light | `IOSBotChat/platform-android__state-settings.light.png` |
| platform=android, state=settingsFix | dark | `IOSBotChat/platform-android__state-settingsFix.dark.png` |
| platform=android, state=settingsFix | light | `IOSBotChat/platform-android__state-settingsFix.light.png` |
| platform=android, state=limits | dark | `IOSBotChat/platform-android__state-limits.dark.png` |
| platform=android, state=limits | light | `IOSBotChat/platform-android__state-limits.light.png` |
| platform=android, state=rules | dark | `IOSBotChat/platform-android__state-rules.dark.png` |
| platform=android, state=rules | light | `IOSBotChat/platform-android__state-rules.light.png` |
| platform=ios, state=about | dark | `IOSBotChat/platform-ios__state-about.dark.png` |
| platform=ios, state=about | light | `IOSBotChat/platform-ios__state-about.light.png` |
| platform=ios, state=skills | dark | `IOSBotChat/platform-ios__state-skills.dark.png` |
| platform=ios, state=skills | light | `IOSBotChat/platform-ios__state-skills.light.png` |
| platform=ios, state=remembered | dark | `IOSBotChat/platform-ios__state-remembered.dark.png` |
| platform=ios, state=remembered | light | `IOSBotChat/platform-ios__state-remembered.light.png` |
| platform=ios, state=madeRoutine | dark | `IOSBotChat/platform-ios__state-madeRoutine.dark.png` |
| platform=ios, state=madeRoutine | light | `IOSBotChat/platform-ios__state-madeRoutine.light.png` |
| platform=android, state=about | dark | `IOSBotChat/platform-android__state-about.dark.png` |
| platform=android, state=about | light | `IOSBotChat/platform-android__state-about.light.png` |
| platform=android, state=skills | dark | `IOSBotChat/platform-android__state-skills.dark.png` |
| platform=android, state=skills | light | `IOSBotChat/platform-android__state-skills.light.png` |
| platform=android, state=remembered | dark | `IOSBotChat/platform-android__state-remembered.dark.png` |
| platform=android, state=remembered | light | `IOSBotChat/platform-android__state-remembered.light.png` |
| platform=android, state=madeRoutine | dark | `IOSBotChat/platform-android__state-madeRoutine.dark.png` |
| platform=android, state=madeRoutine | light | `IOSBotChat/platform-android__state-madeRoutine.light.png` |
| platform=ios, state=sent | dark | `IOSBotChat/platform-ios__state-sent.dark.png` |
| platform=ios, state=sent | light | `IOSBotChat/platform-ios__state-sent.light.png` |
| platform=ios, state=seen | dark | `IOSBotChat/platform-ios__state-seen.dark.png` |
| platform=ios, state=seen | light | `IOSBotChat/platform-ios__state-seen.light.png` |
| platform=ios, state=next | dark | `IOSBotChat/platform-ios__state-next.dark.png` |
| platform=ios, state=next | light | `IOSBotChat/platform-ios__state-next.light.png` |
| platform=ios, state=messageNotSent | dark | `IOSBotChat/platform-ios__state-messageNotSent.dark.png` |
| platform=ios, state=messageNotSent | light | `IOSBotChat/platform-ios__state-messageNotSent.light.png` |
| platform=ios, state=thinking | dark | `IOSBotChat/platform-ios__state-thinking.dark.png` |
| platform=ios, state=thinking | light | `IOSBotChat/platform-ios__state-thinking.light.png` |
| platform=ios, state=progress | dark | `IOSBotChat/platform-ios__state-progress.dark.png` |
| platform=ios, state=progress | light | `IOSBotChat/platform-ios__state-progress.light.png` |
| platform=ios, state=writing | dark | `IOSBotChat/platform-ios__state-writing.dark.png` |
| platform=ios, state=writing | light | `IOSBotChat/platform-ios__state-writing.light.png` |
| platform=ios, state=stopped | dark | `IOSBotChat/platform-ios__state-stopped.dark.png` |
| platform=ios, state=stopped | light | `IOSBotChat/platform-ios__state-stopped.light.png` |
| platform=ios, state=withdrawn | dark | `IOSBotChat/platform-ios__state-withdrawn.dark.png` |
| platform=ios, state=withdrawn | light | `IOSBotChat/platform-ios__state-withdrawn.light.png` |
| platform=ios, state=turnWaits | dark | `IOSBotChat/platform-ios__state-turnWaits.dark.png` |
| platform=ios, state=turnWaits | light | `IOSBotChat/platform-ios__state-turnWaits.light.png` |
| platform=ios, state=limitBefore | dark | `IOSBotChat/platform-ios__state-limitBefore.dark.png` |
| platform=ios, state=limitBefore | light | `IOSBotChat/platform-ios__state-limitBefore.light.png` |
| platform=ios, state=waitSeveral | dark | `IOSBotChat/platform-ios__state-waitSeveral.dark.png` |
| platform=ios, state=waitSeveral | light | `IOSBotChat/platform-ios__state-waitSeveral.light.png` |
| platform=ios, state=waitMenu | dark | `IOSBotChat/platform-ios__state-waitMenu.dark.png` |
| platform=ios, state=waitMenu | light | `IOSBotChat/platform-ios__state-waitMenu.light.png` |
| platform=ios, state=waitEdit | dark | `IOSBotChat/platform-ios__state-waitEdit.dark.png` |
| platform=ios, state=waitEdit | light | `IOSBotChat/platform-ios__state-waitEdit.light.png` |
| platform=ios, state=waitCanceled | dark | `IOSBotChat/platform-ios__state-waitCanceled.dark.png` |
| platform=ios, state=waitCanceled | light | `IOSBotChat/platform-ios__state-waitCanceled.light.png` |
| platform=ios, state=asleepBefore | dark | `IOSBotChat/platform-ios__state-asleepBefore.dark.png` |
| platform=ios, state=asleepBefore | light | `IOSBotChat/platform-ios__state-asleepBefore.light.png` |
| platform=ios, state=stillWanted | dark | `IOSBotChat/platform-ios__state-stillWanted.dark.png` |
| platform=ios, state=stillWanted | light | `IOSBotChat/platform-ios__state-stillWanted.light.png` |
| platform=ios, state=summaryFailed | dark | `IOSBotChat/platform-ios__state-summaryFailed.dark.png` |
| platform=ios, state=summaryFailed | light | `IOSBotChat/platform-ios__state-summaryFailed.light.png` |
| platform=ios, state=full | dark | `IOSBotChat/platform-ios__state-full.dark.png` |
| platform=ios, state=full | light | `IOSBotChat/platform-ios__state-full.light.png` |
| platform=ios, state=corrected | dark | `IOSBotChat/platform-ios__state-corrected.dark.png` |
| platform=ios, state=corrected | light | `IOSBotChat/platform-ios__state-corrected.light.png` |
| platform=ios, state=forgot | dark | `IOSBotChat/platform-ios__state-forgot.dark.png` |
| platform=ios, state=forgot | light | `IOSBotChat/platform-ios__state-forgot.light.png` |
| platform=android, state=sent | dark | `IOSBotChat/platform-android__state-sent.dark.png` |
| platform=android, state=sent | light | `IOSBotChat/platform-android__state-sent.light.png` |
| platform=android, state=seen | dark | `IOSBotChat/platform-android__state-seen.dark.png` |
| platform=android, state=seen | light | `IOSBotChat/platform-android__state-seen.light.png` |
| platform=android, state=next | dark | `IOSBotChat/platform-android__state-next.dark.png` |
| platform=android, state=next | light | `IOSBotChat/platform-android__state-next.light.png` |
| platform=android, state=messageNotSent | dark | `IOSBotChat/platform-android__state-messageNotSent.dark.png` |
| platform=android, state=messageNotSent | light | `IOSBotChat/platform-android__state-messageNotSent.light.png` |
| platform=android, state=thinking | dark | `IOSBotChat/platform-android__state-thinking.dark.png` |
| platform=android, state=thinking | light | `IOSBotChat/platform-android__state-thinking.light.png` |
| platform=android, state=progress | dark | `IOSBotChat/platform-android__state-progress.dark.png` |
| platform=android, state=progress | light | `IOSBotChat/platform-android__state-progress.light.png` |
| platform=android, state=writing | dark | `IOSBotChat/platform-android__state-writing.dark.png` |
| platform=android, state=writing | light | `IOSBotChat/platform-android__state-writing.light.png` |
| platform=android, state=stopped | dark | `IOSBotChat/platform-android__state-stopped.dark.png` |
| platform=android, state=stopped | light | `IOSBotChat/platform-android__state-stopped.light.png` |
| platform=android, state=withdrawn | dark | `IOSBotChat/platform-android__state-withdrawn.dark.png` |
| platform=android, state=withdrawn | light | `IOSBotChat/platform-android__state-withdrawn.light.png` |
| platform=android, state=turnWaits | dark | `IOSBotChat/platform-android__state-turnWaits.dark.png` |
| platform=android, state=turnWaits | light | `IOSBotChat/platform-android__state-turnWaits.light.png` |
| platform=android, state=limitBefore | dark | `IOSBotChat/platform-android__state-limitBefore.dark.png` |
| platform=android, state=limitBefore | light | `IOSBotChat/platform-android__state-limitBefore.light.png` |
| platform=android, state=waitSeveral | dark | `IOSBotChat/platform-android__state-waitSeveral.dark.png` |
| platform=android, state=waitSeveral | light | `IOSBotChat/platform-android__state-waitSeveral.light.png` |
| platform=android, state=waitMenu | dark | `IOSBotChat/platform-android__state-waitMenu.dark.png` |
| platform=android, state=waitMenu | light | `IOSBotChat/platform-android__state-waitMenu.light.png` |
| platform=android, state=waitEdit | dark | `IOSBotChat/platform-android__state-waitEdit.dark.png` |
| platform=android, state=waitEdit | light | `IOSBotChat/platform-android__state-waitEdit.light.png` |
| platform=android, state=waitCanceled | dark | `IOSBotChat/platform-android__state-waitCanceled.dark.png` |
| platform=android, state=waitCanceled | light | `IOSBotChat/platform-android__state-waitCanceled.light.png` |
| platform=android, state=asleepBefore | dark | `IOSBotChat/platform-android__state-asleepBefore.dark.png` |
| platform=android, state=asleepBefore | light | `IOSBotChat/platform-android__state-asleepBefore.light.png` |
| platform=android, state=stillWanted | dark | `IOSBotChat/platform-android__state-stillWanted.dark.png` |
| platform=android, state=stillWanted | light | `IOSBotChat/platform-android__state-stillWanted.light.png` |
| platform=android, state=summaryFailed | dark | `IOSBotChat/platform-android__state-summaryFailed.dark.png` |
| platform=android, state=summaryFailed | light | `IOSBotChat/platform-android__state-summaryFailed.light.png` |
| platform=android, state=full | dark | `IOSBotChat/platform-android__state-full.dark.png` |
| platform=android, state=full | light | `IOSBotChat/platform-android__state-full.light.png` |
| platform=android, state=corrected | dark | `IOSBotChat/platform-android__state-corrected.dark.png` |
| platform=android, state=corrected | light | `IOSBotChat/platform-android__state-corrected.light.png` |
| platform=android, state=forgot | dark | `IOSBotChat/platform-android__state-forgot.dark.png` |
| platform=android, state=forgot | light | `IOSBotChat/platform-android__state-forgot.light.png` |

## Shared components

- **BotMessage** (theme={{theme}}, platform={{platform}}, bare={{ true }}, state={{m.msg}}, words={{m.words}})
- **BotReply** (theme={{theme}}, platform={{platform}}, bare={{ true }}, state={{m.reply}}, who={{who.mark}})
- **BotAttachments** (theme={{theme}}, platform={{platform}}, bare={{ true }}, state={{m.att}}, computer={{attComputer}})
- **BotBlocks** (theme={{theme}}, platform={{platform}}, bare={{ true }}, block={{m.block}})
- **BotDecisionCard** (theme={{theme}}, platform={{platform}}, kind={{m.card}}, state={{m.state}}, cause={{m.cause}})
- **BotProposalCard** (theme={{theme}}, platform={{platform}}, state=created)
- **ReviewCard** (theme={{theme}}, platform={{platform}}, state={{m.review}}, checks={{m.checks}}, pictures={{m.pictures}})
- **MarkIcon** (theme={{theme}}, platform={{platform}}, who={{who.mark}}, state=working, size=22)
- **MarkIcon** (theme={{theme}}, platform={{platform}}, who={{n.who}}, size=24, quiet={{n.quiet}})
- **TabLight** (theme={{theme}}, count=62)
- **MarkIcon** (theme={{theme}}, platform={{platform}}, who={{k}}, size=20)
- **BotDecisionCard** (bare={{ true }}, theme={{theme}}, platform={{platform}}, kind={{asked.card}}, state={{asked.state}}, cause={{asked.cause}})
- **ReviewCard** (bare={{ true }}, theme={{theme}}, platform={{platform}}, state={{judged.review}}, checks={{judged.checks}}, pictures={{judged.pictures}})
- **BotProposalCard** (bare={{ true }}, theme={{theme}}, platform={{platform}}, state=open)
- **BotAttachments** (theme={{theme}}, platform={{platform}}, bare={{ true }}, state={{tray}}, computer={{attComputer}})
- **StateMark** (theme={{theme}}, platform={{platform}}, size=16, state={{r.mark}})
- **MarkIcon** (theme={{theme}}, platform={{platform}}, who={{who.mark}}, quiet={{resting}}, size=32)
- **MarkIcon** (theme={{theme}}, platform={{platform}}, who={{who.mark}}, size=56)
- **MarkIcon** (theme={{theme}}, platform={{platform}}, who=iris, size=64)
- **BotLendCard** (theme={{theme}}, platform={{platform}}, state=nobody)
- **MarkIcon** (theme={{theme}}, platform={{platform}}, who={{r.who}}, size=24)
- **StateMark** (theme={{theme}}, platform={{platform}}, state=working, size=18)
- **ConnectorMark** (theme={{theme}}, of={{k}}, size=19)

## Token

`--accent`, `--danger`, `--elevation-overlay`, `--fg`, `--fg-disabled`, `--fg-muted`, `--fg-on-danger`, `--fg-on-primary`, `--fg-subtle`, `--fill-faint`, `--fill-primary`, `--fill-regular`, `--fill-scrim`, `--fill-segment`, `--fill-segment-on`, `--fill-strong`, `--line-control`, `--line-glass`, `--line-hair`, `--status-attention`, `--status-done`, `--surface-canvas`, `--surface-card`, `--surface-card-plain`, `--surface-modal`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- main aria-label=“{{chat}}”
  - if `{{thread}}`
    - each `{{thread}}` as `m`
      - if `{{m.mine}}`
        - p “{{m.mine}}”
      - if `{{m.msg}}`
        - component **BotMessage**
      - if `{{m.reply}}`
        - component **BotReply**
      - if `{{m.time}}` “{{m.time}}”
      - if `{{m.att}}`
        - component **BotAttachments**
      - if `{{m.via}}`
        - p “{{m.via}}”
      - if `{{m.iris}}`
        - p
          - “{{m.iris}}”
          - if `{{m.code}}`
            - code “{{m.code}}”
            - “{{m.rest}}”
      - if `{{m.snippet}}`
        - “{{m.before}}”
        - “ts”
        - button type=“button” “Copy”
        - pre “{{m.snippet}}”
      - if `{{m.block}}`
        - component **BotBlocks**
      - if `{{m.card}}`
        - component **BotDecisionCard**
      - if `{{m.made}}`
        - component **BotProposalCard**
      - if `{{m.review}}`
        - component **ReviewCard**
      - if `{{m.working}}`
        - p role=“status”
          - component **MarkIcon**
          - “{{m.working}}”
    - if `{{said}}`
      - p role=“status” “{{said}}”
  - if `{{loading}}`
    - div role=“status” aria-label=“Loading”
      - each `{{bars}}` as `b`
  - if `{{composer}}`
    - if `{{connecting}}`
      - p role=“status” “{{connecting}}”
    - if `{{mention}}`
      - div role=“listbox” aria-label=“Bots and Tasks”
        - each `{{mention}}` as `n`
          - div role=“option” aria-selected=“false”
            - component **MarkIcon**
            - “{{n.name}}”
            - “{{n.line}}”
    - if `{{adds}}`
      - div role=“menu” aria-label=“Add”
        - each `{{adds}}` as `a`
          - button role=“menuitem” type=“button”
            - svg
            - “{{a.name}}”
    - if `{{waits}}`
      - component **TabLight**
    - if `{{crew}}`
      - button type=“button”
        - each `{{crew.marks}}` as `k`
          - component **MarkIcon**
        - “{{crew.text}}”
        - svg
    - if `{{fix}}`
      - section role=“status” aria-label=“{{fix.title}}”
        - h2 “{{fix.title}}”
        - p “{{fix.text}}”
        - each `{{fix.buttons}}` as `b`
          - button type=“button” “{{b.text}}”
    - if `{{asked}}`
      - component **BotDecisionCard**
    - if `{{judged}}`
      - component **ReviewCard**
    - if `{{offer}}`
      - component **BotProposalCard**
    - if `{{about}}`
      - “{{about}}”
      - button aria-label=“{{aboutCross}}” type=“button”
        - svg
    - if `{{note}}`
      - p “{{note}}”
    - if `{{ahead}}`
      - div role=“status”
        - “{{ahead.text}}”
        - if `{{ahead.way}}`
          - button type=“button” “{{ahead.way}}”
    - if `{{line}}`
    - if `{{tray}}`
      - component **BotAttachments**
    - button aria-label=“Add a picture or file” type=“button”
      - svg
    - span role=“textbox” aria-label=“Message {{who.name}}” “{{draft}}”
    - if `{{stops}}`
      - button aria-label=“Stop” type=“button”
        - svg
    - if `{{dictates}}`
      - button aria-label=“Dictate” type=“button”
        - svg
    - if `{{sends}}`
      - button aria-label=“Send” type=“button”
        - svg
  - if `{{chats}}`
    - div role=“list” aria-label=“Conversations”
      - each `{{chats.rows}}` as `r`
        - if `{{r.fold}}`
          - button aria-expanded=“{{r.fold.open}}” type=“button”
            - “Archived”
            - “{{r.fold.count}}”
            - svg
        - if `{{r.name}}`
          - button role=“listitem” aria-label=“{{r.label}}” type=“button”
            - “{{r.name}}”
            - if `{{r.time}}` “{{r.time}}”
            - if `{{r.mark}}`
              - component **StateMark**
            - “{{r.sub}}”
      - if `{{chats.hint}}`
        - p “{{chats.hint}}”
    - button type=“button”
      - svg
      - “New conversation”
  - header aria-label=“Navigation bar”
    - if `{{back}}`
      - a aria-label=“Back” → IOSInbox
        - if `{{ios}}`
          - svg
        - if `{{android}}`
          - svg
    - if `{{listButton}}`
      - button aria-label=“{{listButton}}” type=“button”
        - svg
        - if `{{listWaits}}`
    - component **MarkIcon**
    - h1 “{{heading}}”
    - span role=“status” “{{place}}”
    - if `{{talks}}`
      - button aria-label=“{{talks}}” type=“button”
        - svg
        - if `{{talksNew}}`
    - button aria-label=“{{moreLabel}}” type=“button”
      - if `{{ios}}`
        - svg
      - if `{{android}}`
        - svg
  - if `{{menu}}`
    - div role=“menu” aria-label=“{{menu.label}}”
      - each `{{menu.items}}` as `m`
        - button role=“menuitem” type=“button”
          - svg
          - “{{m.name}}”
  - if `{{pressed}}`
    - article aria-label=“{{pressed.name}}”
      - “{{pressed.name}}”
      - “{{pressed.sub}}”
    - div role=“menu” aria-label=“{{pressed.name}}”
      - each `{{pressed.items}}` as `m`
        - button role=“menuitem” type=“button”
          - svg
          - “{{m.name}}”
  - if `{{message}}`
    - if `{{message.ideas}}`
      - component **MarkIcon**
    - h2 “{{message.title}}”
    - p “{{message.text}}”
    - if `{{message.ideas}}`
      - div role=“group” aria-label=“Ideas”
        - each `{{message.ideas}}` as `i`
          - button type=“button” “{{i}}”
    - if `{{message.action}}`
      - button type=“button” “{{message.action}}”
  - if `{{viewer}}`
    - section role=“dialog” aria-label=“{{viewer.name}}” aria-modal=“true”
      - header
        - button aria-label=“Close” type=“button”
          - svg
        - h2 “{{viewer.name}}”
        - “{{viewer.count}}”
      - svg role=“img” aria-label=“{{viewer.name}}”
      - button type=“button” “Save”
      - button type=“button” “Remove…”
  - if `{{sheet}}`
    - section role=“dialog” aria-label=“{{sheet.title}}” aria-modal=“true”
      - header
        - if `{{sheet.back}}`
          - button aria-label=“Back” type=“button”
            - svg
        - if `{{sheet.tabs}}`
          - div role=“tablist” aria-label=“Tasks, About and Settings”
            - each `{{sheet.tabs}}` as `b`
              - button role=“tab” aria-selected=“{{b.on}}” type=“button” “{{b.name}}”
        - if `{{sheet.head}}`
          - h2 “{{sheet.title}}”
        - button aria-label=“Close” type=“button”
          - svg
      - if `{{sheet.self}}`
        - component **MarkIcon**
        - h2 “Iris”
        - p “{{sheet.self}}”
      - if `{{sheet.text}}`
        - p “{{sheet.text}}”
      - if `{{sheet.notice}}`
        - p role=“status” “{{sheet.notice}}”
      - if `{{sheet.field}}`
        - div role=“textbox” aria-label=“Name of this conversation” “{{sheet.field}}”
      - if `{{sheet.main}}`
        - button type=“button” “{{sheet.main}}”
      - if `{{sheet.details}}`
        - component **BotLendCard**
      - each `{{sheet.groups}}` as `g`
        - if `{{g.label}}`
          - h3
            - “{{g.label}}”
            - if `{{g.aside}}` “{{g.aside}}”
        - each `{{g.rows}}` as `r`
          - button type=“button”
            - if `{{r.who}}`
              - component **MarkIcon**
            - if `{{r.d}}`
              - svg
            - if `{{r.file}}`
              - svg
            - if `{{r.next}}`
            - if `{{r.tick}}`
              - svg
            - “{{r.name}}”
            - if `{{r.line}}` “{{r.line}}”
            - if `{{r.needs}}`
              - span role=“img” aria-label=“Needs you”
            - if `{{r.works}}`
              - component **StateMark**
            - if `{{r.value}}` “{{r.value}}”
            - if `{{r.marks}}`
              - span role=“img” aria-label=“{{r.marksLabel}}”
                - each `{{r.marks}}` as `k`
                  - component **ConnectorMark**
            - if `{{r.menu}}`
              - svg
            - if `{{r.bone}}`
            - if `{{r.saving}}`
              - svg role=“img” aria-label=“Saving”
            - if `{{r.picks}}`
              - svg
            - if `{{r.act}}` “{{r.act}}”
            - if `{{r.opens}}`
              - svg
            - if `{{r.saves}}`
              - svg
            - if `{{r.time}}` “{{r.time}}”
            - if `{{r.on}}`
              - svg
      - if `{{sheet.doc}}`
        - div role=“textbox” aria-label=“{{sheet.title}}”
          - each `{{sheet.doc}}` as `d`
            - h3 “{{d.name}}”
            - ul
              - each `{{d.lines}}` as `l`
                - li “{{l}}”
      - each `{{sheet.facts}}` as `f`
        - if `{{f.name}}`
          - h3 “{{f.name}}”
        - ul
          - each `{{f.lines}}` as `l`
            - li “{{l}}”
      - if `{{sheet.foot}}`
        - p “{{sheet.foot}}”
      - if `{{sheet.action}}`
        - button type=“button” “{{sheet.action}}”

## Copy

### Template

- “ts”
- “Copy”
- “Loading”
- “Bots and Tasks”
- “Add”
- “Add a picture or file”
- “Message {{who.name}}”
- “Stop”
- “Dictate”
- “Send”
- “Conversations”
- “Archived”
- “New conversation”
- “Navigation bar”
- “Back”
- “Ideas”
- “Close”
- “Save”
- “Remove…”
- “Tasks, About and Settings”
- “Iris”
- “Name of this conversation”
- “Needs you”
- “Saving”

### Script (default data and state-switched copy)

- “Safari 15 support”
- “Refunds after a partial capture”
- “Sentry on-call”
- “Mac mini”
- “Nova”
- “MacBook Pro”
- “PR acceptance”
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
- “On it. I’ll tell you when there is something to decide.”
- “It works in Safari 17 now. Before I show it to you, PR acceptance tries it in Safari 16 too.”
- “I’ll show it to you when both versions work.”
- “It works again. Safari held the click back. The button reacts to the press itself now, and to the keyboard.”
- “One new error since yesterday: the page fails when a cart has no address. It is small, so it is being fixed.”
- “Make a Bot that tells me every weekday at 9 which pull requests wait for me.”
- “When a card was only partly captured, what should a refund do?”
- “Refund what was captured and release the rest of the hold. The bank does both at once, so the customer sees one line on the statement.”
- “And when two cards paid?”
- “Then each card gets back its own share, the newest charge first.”
- “I went through all ten. The total changes between the cart and the payment page.”
- “I did not get the video and the trace, but the picture is enough. Safari holds the click back until the payment window is ready.”
- “I can’t see this picture with the model I use now. Tell me what it shows, or choose another model.”
- “Write that down as a rule for refunds.”
- “Can we stop supporting Safari 15?”
- “Yes. 5 of 100 customers have a Safari older than 16. I would keep the pay button working there and stop testing the rest.”
- “Use pnpm in acme-app, never npm.”
- “Got it. I’ll tell every agent that works there.”
- “Check Sentry every weekday at 9 and fix what is new.”
- “I’ll do that. The first time is tomorrow, and I only write when there is something new.”
- “Now make the checkout page open faster.”
- “On it. I’ll write to you there and here when it is done.”
- “via Telegram”
- “Nova can do that. It reads GitHub and changes nothing.”
- “I tell you which pull requests wait for you, every weekday at 9:00. The first list comes tomorrow.”
- “Show the total on the button too.”
- “Done. PR acceptance tried it with VoiceOver this time.”
- “How is it going?”
- “One of these needs a moment from you. The rest goes on by itself.”
- “Update Vite to 7.2, please.”
- “Fixing Safari”
- “Adding the index”
- “I found it in”
- “. Safari holds the click back until the payment window is ready.”
- “Keep the old page for tests.”
- “Planning the next step”
- “People can’t pay in Safari. And two coupons should work together.”
- “These are separate, so two agents are on it.”
- “Which version of Safari do most of our customers have?”
- “Safari 17: 81 of 100. Safari 16 has 14, and the rest is older.”
- “Is error 8F21 gone for good?”
- “My part of it is fixed. Sentry on-call watches the errors, so I asked it too.”
- “No. The pay window opens twice when you press fast. Safari 17 is fine.”
- “Iris has the recording and goes on with it.”
- “Who ran into it?”
- “Two customers. Both paid with a gift card only, and then no address is asked for. The fix covers that too.”
- “I am looking at what is new since 9:00.”
- “Reading Sentry”
- “I am looking at what is new since yesterday.”
- “Checkout totals round wrong for JPY. Take a look.”
- “And a shorter one for Telegram.”
- “Leave out what only changed in the tests.”
- “Today, 7:12”
- “Which of them did Mei merge?”
- “Four: the coupon field, the two price labels, and the test for the receipts.”
- “That is wrong. We release on Thursdays now.”
- “Thursdays, then. The release notes will be ready on Wednesday evening.”
- “Ken is back already. Forget that he is away.”
- “Done. I’ll ask him about the payouts again.”
- “Close the Linear issues that shipped in 0.2.0.”
- “Seven issues shipped. I could not close them: Linear signed me out.”
- “Does the refund flow match the page “Refund rules” in Notion?”
- “Closing 7 issues in Linear”
- “Reading Refund rules in Notion”
- “Any new errors since the release?”
- “Two, both from the same timeout in the payment window. I wrote them down in PAY-39.”
- “DeepSeek rejected the key”
- “Iris goes on as soon as it has a new one.”
- “Replace key”
- “Use another model”
- “The sign-in to Sentry has expired”
- “Iris could not finish this. Sign in again, then start it once more.”
- “Reconnect”
- “Start now”
- “Iris is paused”
- “Nothing is lost. It goes on as soon as you resume it.”
- “Resume”
- “Today’s Cloud computer time is used up”
- “Iris goes on tomorrow at 8:00 by itself.”
- “See plans”
- “Iris needs a model”
- “Use a plan you already pay for, or paste a key.”
- “Choose a model”
- “Codex needs you to sign in”
- “Iris goes on as soon as you are signed in.”
- “Sign in”
- “Do you still need this answered?”
- “Your message waited 7 hours for your Codex plan, which is back now.”
- “Answer it”
- “Cancel message”
- “This conversation is full”
- “Iris could not sum up the older messages, so there is no room for a new one. Nothing was deleted.”
- “Try again”
- “Start fresh…”
- “Your Codex plan is used up until 14:30. What you send waits.”
- “Mac mini is offline. Pictures can be sent when it is back.”
- “Mac mini is offline. What you send waits on this”
- “Double receipts on Friday”
- “How many were sent twice?”
- “Apple Pay on the web”
- “Three steps. The first needs a merchant ID from Apple.”
- “Wording of the new prices”
- “Then “per seat” it is, on every page.”
- “Can you compare the two PDF renderers for the invoices?”
- “The new one is faster, but it breaks long tables.”
- “Dec 18”
- “I would keep the pay button working there and stop testing the rest.”
- “Dec 9”
- “Names for the Pro plan”
- “Then it stays Pro.”
- “Dec 4”
- “Main conversation”
- “Add an index to the orders table?”
- “. Needs you”
- “. Not read”
- “. Archived”
- “Rename…”
- “M21.174 6.812a1 1 0 0 0-3.986-3.987L3.842 16.174a2 2 0 0 0-.5.83l-1.321 4.352a.5.5 0 0 0 .623.622l4.353-1.32a2 2 0 0 0 .83-.497z”
- “Archive”
- “M3 4h18v4H3zM5 8v11a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V8M10 12h4”
- “Delete…”
- “M3 6h18M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2”
- “The payout export times out”
- “#eng (Telegram)”
- “Which test covers the Safari button?”
- “Payments (Telegram)”
- “Who looks at the checkout changes this week?”
- “Why did some receipts arrive twice after the webhook retry on Friday?”
- “Release notes for 0.2.0”
- “Can we still support Safari 15?”
- “Ended · Checkout beta (Telegram)”
- “Settings”
- “Where Iris runs is set on your computer.”
- “Asks you”
- “When unsure”
- “Connectors”
- “GitHub, Linear, Sentry”
- “Chat apps”
- “Telegram”
- “Pause”
- “Model”
- “Add provider…”
- “Claude Code”
- “Sign in required”
- “Provider”
- “Codex”
- “GPT-6.2-Sol”
- “Thinking”
- “High”
- “DeepSeek”
- “DeepSeek Chat”
- “Rename”
- “Save”
- “Delete “”
- “Its messages and the cards in it that you have not answered are deleted for good, but its Tasks stay.”
- “Delete”
- “Tasks”
- “Add an index to the orders table”
- “Needs your answer”
- “Make the checkout page open faster”
- “Claude Code is finding what is slow”
- “Let two coupons work together”
- “Starts next”
- “Not started”
- “Remove the old payment code”
- “Done”
- “Fix Safari pay click”
- “Show the end date of coupons”
- “Show all 12”
- “The pay button on the checkout page does not respond to clicks in Safari.”
- “Open terminal”
- “Done when, 2 of 3”
- “The pay window opens within 300 ms in Safari 17”
- “Chrome and Firefox behave as before”
- “It opens only once in Safari 16”
- “What happened”
- “Claude Code is fixing Safari 16”
- “PR acceptance saw the pay window open twice in Safari 16”
- “Claude Code made it work in Safari 17”
- “PAY-41 in Payments”
- “On its way from MacBook Pro”
- “Removed by you”
- “Done when”
- “Files”
- “Only you”
- “Waits for receipts-december.csv”
- “Iris gave it to Claude Code”
- “No Tasks yet. Tell Iris what to do, and each thing it takes on shows up here.”
- “Write to Iris”
- “Key rejected”
- “Outside conversations”
- “Computer offline. These are the conversations this phone has.”
- “What people ask Iris in a chat app shows up here.”
- “Weekdays at 9:00”
- “When another service calls it”
- “When CI fails in acme-app”
- “Waits for a model”
- “Failed today, 8:52”
- “Turned off, nothing to watch”
- “Routines”
- “What Iris does at a set time, or when something happens.”
- “To add or change one, tell Iris.”
- “To add one, tell Iris what to do and when.”
- “Check Sentry for new errors”
- “Look into failed payouts”
- “Tell me when CI fails”
- “Failed”
- “GPT-6.2-Astra”
- “Iris answers your agents for you. The agent keeps your access; Sigo does not sandbox it.”
- “Iris answers what it can judge and brings you the rest.”
- “Every time”
- “Every question of an agent comes to you.”
- “Always asks you about”
- “Merging into main”
- “Signing in, or a code for it”
- “Changing your live database”
- “What Sigo makes sure of”
- “About”
- “Checkout and payments in acme-app”
- “Rules”
- “What you always want”
- “Memory”
- “What Iris learned by itself”
- “Skills”
- “What it can do step by step”
- “To add or change one, use your computer.”
- “Issue to pull request”
- “Turn a Linear issue into a pull request”
- “Sentry fix”
- “Fix an error and open a pull request”
- “Pull request check”
- “Compare a pull request with its issue”
- “Off”
- “Release notes”
- “Draft them from what was merged”
- “Iris runs no command and writes no file itself.”
- “Iris never allows an agent something from now on.”
- “Iris never stops a terminal you lent.”
- “Every answer Iris gives is listed in the conversation, with Correct.”
- “What Sigo cannot make sure of”
- “What an agent does with access it already has. It works as you, with your accounts. A guardrail sees only what the agent asks for.”
- “Iris reads these before every task.”
- “Its work”
- “Small pull requests, one per issue”
- “New checkout errors within a day”
- “Always”
- “Never push to main. Open a pull request.”
- “Ask before changing the database”
- “Run the checkout tests first”
- “How to talk to me”
- “Start with what you need from me”
- “Say when you are not sure”
- “Remove this picture?”
- “It is deleted from the Cloud computer for good, and Iris no longer sees it. Your message stays.”
- “Remove”
- “Start fresh with Iris?”
- “Iris forgets this conversation for good, but you still see the messages, and its SOUL.md, MEMORY.md, skills and tasks stay as they are.”
- “Starting…”
- “Start fresh”
- “What is this one about?”
- “Iris keeps it apart from your other conversations. It still knows its rules and what it remembers.”
- “What should Iris do?”
- “Tell it here. It works on its own and asks you when it needs a decision.”
- “Take my Linear issues and open pull requests”
- “Watch Sentry and fix new errors”
- “Check pull requests against their issues”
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
- “Nothing happens when I press”
- “Here is what Safari recorded”
- “The console says this too”
- “Write the release notes for 0.2.0, without the fixes.”
- “Hide the list”
- “Show the list, 2 more need you”
- “Iris starts fresh with your next message.”
- “Conversations”
- “New conversation”
- “Check Sentry for new errors, with”
- “Conversations with”
- “New conversation with”
- “, with”
- “Chat with”
- “Conversations, 2 not read”
- “Rename, archive or delete”
- “Tasks, About and Settings”
- “Archived. Your next message brings it back.”
- “A new conversation keeps a subject apart. Iris still knows its rules and what it remembers.”
- “Edit”
- “Copy”
- “M9 9h11v11H9zM5 15H4V4h11v1”
- “M6 6l12 12M18 6 6 18”
- “Keep the message as it was”
- “Do not request changes”
- “Iris on MacBook Pro”
- “Mac mini · offline”
- “Paused”
- “Cloud computer · offline”
- “No connection”
- “Working”
- “Photo library”
- “M6 4h12a3 3 0 0 1 3 3v10a3 3 0 0 1-3 3H6a3 3 0 0 1-3-3V7a3 3 0 0 1 3-3zM21 16l-5-5-8 9M9 8.400a1.600 1.600 0 1 0 0 3.200 1.600 1.600 0 1 0 0-3.200z”
- “Take a photo”
- “M4 8h3l2-3h6l2 3h3v11H4zM12 9.500a3.500 3.500 0 1 0 0 7 3.500 3.500 0 1 0 0-7z”
- “Paste picture”
- “M9 5a3 3 0 0 0-3 3v10a3 3 0 0 0 3 3h6a3 3 0 0 0 3-3V8a3 3 0 0 0-3-3zM9 5V3h6v2”
- “Choose a file”
- “M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8zM14 3v5h5”
- “Connecting to Cloud computer…”
- “Tries pull requests before you see them”
- “Mac mini is offline”
- “Codex is writing the tests”
- “Changes to Fix Safari pay click”
- “Editing your message”
- “Try it in Safari 16 too, @”
- “Keep the old page for tests”
- “Or write what you need now”
- “What should change?”
- “Or say what to change”
- “Or say what to do instead”
- “Or answer in your own words”
- “Or say what to try next”
- “Reply to Iris about this”
- “Message”
