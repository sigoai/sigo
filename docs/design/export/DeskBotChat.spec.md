<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · Bot session (DeskBotChat)

- Source: [DeskBotChat.dc.html](../DeskBotChat.dc.html)
- Source hash: `sha256:1dd140ebc755d4fd`
- Page title: Desktop · Bot session
- Group: Desktop / Web
- Preview size: 1440 × 900
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `platform` | enum | desktop / web | "desktop" |
| `state` | enum | first / guardrail / longText / outsideText / review / reviewNote / reviewOffline / superseded / leftover / waits / question / agentAsks / agentGuardrail / agentTerminal / failure / reconnect / connect / turnOn / working / tasksMixed / tasksAway / botAsked / botAnswered / botOffline / fromBot / routine / routineOpen / routineWorking / routineReplied / routineAsks / routineFailed / mention / modelError / interrupted / paused / offline / outOfTime / noModel / notInstalled / signIn / limitReached / keyRejected / loading / loadingLong / notLoaded / updateNeeded / deleted / viaTelegram / proposal / remembered / madeRoutine / newBot / newBotMade / newBotOpened / picture / pictures / picturesTen / pictureOpen / pictureRemove / file / skipped / viaLark / cannotSee / onItsWay / removedByYou / removedForRoom / notMoved / awayPictures / attached / uploading / uploadingSent / notAdded / tooBig / tooMany / noSpace / attachedCannotSee / plus / drop / unread / new / side / sideWaits / sideArchived / sideMenu / sideRename / sideDelete / projectAsked / sent / thinking / progress / writing / seen / next / stopped / withdrawn / limitBefore / waitSeveral / waitEdit / waitCanceled / offlineBefore / turnWaits / stillWanted / messageNotSent / summaryFailed / full / corrected / forgot | "guardrail" |
| `panel` | enum | closed / tasks / task / about / settings / connectors / outside / oneOutside / oneOutsideWorking / oneOutsideEnded / oneOutsidePictures / routine / conversations / conversationsOne / conversationsUnread / conversationsArchived / conversationsMenu / conversationsRename / tasksProjects | "closed" |
| `width` | enum | wide / narrow | "wide" |
| `home` | data | — | — |
| `fresh` | enum | none / confirm / starting / answering / deciding / offline / outdated / unconfirmed / done | "none" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| platform=desktop, panel=closed / tasks, state=guardrail, width=wide | desktop | partial | 0 |
| platform=desktop, panel=tasks, state=guardrail, width=narrow | desktop | partial | 0 |
| platform=desktop, panel=closed, state=offline / outOfTime, fresh=none | desktop | partial | 0 |
| platform=desktop, panel=closed, state=noModel / notInstalled / signIn / limitReached / keyRejected | desktop | partial | 0 |
| platform=desktop, panel=settings, state=guardrail / keyRejected | desktop | partial | 0 |
| platform=desktop, panel=closed, state=notLoaded / updateNeeded / deleted | desktop | partial | 0 |
| platform=desktop, panel=closed, state=question / working / modelError / interrupted / loading / loadingLong, width=wide | desktop | partial | 0 |
| platform=web, panel=closed / tasks, state=guardrail, width=wide | web | partial | 0 |
| platform=web, panel=closed, state=offline / outOfTime | web | partial | 0 |
| platform=web, panel=closed, state=noModel / notInstalled / signIn / limitReached / keyRejected | web | partial | 0 |
| platform=web, panel=settings, state=guardrail / keyRejected | web | partial | 0 |
| platform=web, panel=closed, state=notLoaded / updateNeeded / deleted | web | implemented | 0 |
| platform=desktop, fresh=confirm / deciding / outdated | desktop | implemented | 1 |
| platform=desktop, fresh=starting / answering / offline / unconfirmed / done | desktop | partial | 0 |
| platform=desktop, panel=closed, state=reconnect / connect / turnOn | desktop | partial | 0 |
| platform=web, panel=closed, state=reconnect / connect / turnOn | web | partial | 0 |
| platform=desktop, panel=closed, state=review / reviewOffline / superseded / leftover, width=wide | desktop | partial | 0 |
| platform=desktop, panel=closed, state=failure, width=wide | desktop | partial | 0 |
| platform=desktop, panel=closed, state=waits, width=wide | desktop | partial | 0 |
| platform=web, panel=closed, state=waits, width=wide | web | partial | 0 |
| platform=web, panel=closed, state=review / reviewOffline / superseded / leftover, width=wide | web | partial | 0 |
| platform=web, panel=closed, state=failure, width=wide | web | partial | 0 |
| platform=desktop, panel=outside / oneOutside / oneOutsideWorking / oneOutsideEnded, state=guardrail, width=wide, fresh=none | desktop | partial | 0 |
| platform=desktop, panel=outside / oneOutside, state=offline, width=wide, fresh=none | desktop | partial | 0 |
| platform=desktop, panel=oneOutside, state=guardrail, width=narrow, fresh=none | desktop | partial | 0 |
| platform=desktop, panel=oneOutside, state=guardrail, width=wide, fresh=confirm / unconfirmed | desktop | partial | 0 |
| platform=desktop, panel=closed, state=proposal, width=wide, fresh=none | desktop | partial | 0 |
| platform=desktop, panel=closed, state=viaTelegram, width=wide, fresh=none | desktop | partial | 0 |
| platform=web, panel=outside / oneOutside / oneOutsideWorking / oneOutsideEnded, state=guardrail, width=wide, fresh=none | web | partial | 0 |
| platform=web, panel=outside / oneOutside, state=offline, width=wide, fresh=none | web | partial | 0 |
| platform=web, panel=oneOutside, state=guardrail, width=narrow, fresh=none | web | partial | 0 |
| platform=web, panel=oneOutside, state=guardrail, width=wide, fresh=confirm / unconfirmed | web | partial | 0 |
| platform=web, panel=closed, state=proposal, width=wide, fresh=none | web | partial | 0 |
| platform=web, panel=closed, state=viaTelegram, width=wide, fresh=none | web | partial | 0 |
| platform=desktop, panel=closed, state=longText / outsideText / reviewNote / agentAsks / agentGuardrail / agentTerminal / paused, width=wide, fresh=none | desktop | partial | 0 |
| platform=desktop, panel=connectors, state=guardrail, width=wide, fresh=none | desktop | partial | 0 |
| platform=web, panel=closed, state=longText / outsideText / reviewNote / agentAsks / agentGuardrail / agentTerminal / paused, width=wide, fresh=none | web | partial | 0 |
| platform=web, panel=connectors, state=guardrail, width=wide, fresh=none | web | partial | 0 |
| platform=desktop, panel=closed, state=picture / pictures / picturesTen / pictureOpen / file / skipped / viaLark | desktop | partial | 1 |
| platform=desktop, panel=closed, state=onItsWay | desktop | not-started | 0 |
| platform=desktop, panel=closed, state=awayPictures | desktop | partial | 0 |
| platform=desktop, panel=closed, state=cannotSee | desktop | partial | 0 |
| platform=desktop, panel=closed, state=pictureRemove / removedByYou / removedForRoom / notMoved | desktop | partial | 0 |
| platform=desktop, panel=closed, state=attached / plus / drop | desktop | partial | 2 |
| platform=desktop, panel=closed, state=uploading / uploadingSent / notAdded / tooBig / tooMany / noSpace / attachedCannotSee | desktop | partial | 0 |
| platform=desktop, panel=oneOutsidePictures, state=guardrail | desktop | partial | 0 |
| platform=desktop, panel=closed, state=first, width=wide, fresh=none | desktop | partial | 0 |
| platform=desktop, panel=closed, state=tasksMixed / tasksAway / botAsked / botAnswered / botOffline / fromBot / routine / routineOpen / routineWorking / routineReplied / routineAsks / routineFailed / mention, width=wide, fresh=none | desktop | not-started | 0 |
| platform=desktop, panel=task, state=botAnswered, width=wide, fresh=none | desktop | partial | 1 |
| platform=web, panel=closed, state=first / working, width=wide, fresh=none | web | partial | 0 |
| platform=web, panel=closed, state=tasksMixed / tasksAway / botAsked / botAnswered / botOffline / fromBot / routine / routineOpen / routineWorking / routineReplied / routineAsks / routineFailed / mention, width=wide, fresh=none | web | not-started | 0 |
| platform=web, panel=task, state=botAnswered, width=wide, fresh=none | web | partial | 1 |
| platform=desktop, panel=routine, state=routine / routineOpen / routineWorking / routineReplied / routineAsks / routineFailed, width=wide, fresh=none | desktop | partial | 0 |
| platform=desktop, panel=routine, state=routineOpen, width=narrow, fresh=none | desktop | partial | 0 |
| platform=web, panel=routine, state=routine / routineOpen / routineWorking / routineReplied / routineAsks / routineFailed, width=wide, fresh=none | web | partial | 0 |
| platform=web, panel=routine, state=routineOpen, width=narrow, fresh=none | web | partial | 0 |
| platform=desktop, panel=closed, state=newBot / newBotMade / newBotOpened, width=wide, fresh=none | desktop | partial | 0 |
| platform=web, panel=closed, state=newBot / newBotMade / newBotOpened, width=wide, fresh=none | web | partial | 0 |
| platform=desktop, panel=conversationsOne / conversations / conversationsArchived, state=guardrail, width=wide, fresh=none | desktop | partial | 0 |
| platform=desktop, panel=closed / conversationsUnread, state=unread, width=wide, fresh=none | desktop | implemented | 0 |
| platform=desktop, panel=conversations, state=new / side, width=wide, fresh=none | desktop | implemented | 0 |
| platform=desktop, panel=conversations, state=sideWaits, width=wide, fresh=none | desktop | partial | 0 |
| platform=desktop, panel=conversations, state=sideArchived, width=wide, fresh=none | desktop | implemented | 0 |
| platform=desktop, panel=conversations, state=sideDelete, width=wide, fresh=none | desktop | implemented | 2 |
| platform=desktop, panel=closed, state=new / side, width=wide, fresh=none | desktop | implemented | 0 |
| platform=desktop, panel=closed, state=sideMenu / sideRename, width=wide, fresh=none | desktop | implemented | 0 |
| platform=desktop, panel=conversationsMenu / conversationsRename, state=side, width=wide, fresh=none | desktop | implemented | 0 |
| platform=desktop, panel=closed / conversations, state=side, width=narrow, fresh=none | desktop | implemented | 0 |
| platform=web, panel=conversationsOne / conversations / conversationsArchived, state=guardrail, width=wide, fresh=none | web | partial | 0 |
| platform=web, panel=closed / conversationsUnread, state=unread, width=wide, fresh=none | web | partial | 0 |
| platform=web, panel=conversations, state=new / side, width=wide, fresh=none | web | partial | 0 |
| platform=web, panel=conversations, state=sideWaits, width=wide, fresh=none | web | partial | 0 |
| platform=web, panel=conversations, state=sideArchived, width=wide, fresh=none | web | partial | 0 |
| platform=web, panel=conversations, state=sideDelete, width=wide, fresh=none | web | partial | 1 |
| platform=web, panel=closed, state=new / side, width=wide, fresh=none | web | partial | 0 |
| platform=web, panel=closed, state=sideMenu / sideRename, width=wide, fresh=none | web | partial | 0 |
| platform=web, panel=conversationsMenu / conversationsRename, state=side, width=wide, fresh=none | web | partial | 0 |
| platform=web, panel=closed / conversations, state=side, width=narrow, fresh=none | web | partial | 0 |
| platform=web, panel=tasks, state=guardrail, width=narrow | web | partial | 0 |
| platform=desktop, panel=about, state=guardrail / remembered, width=wide, fresh=none | desktop | partial | 0 |
| platform=desktop, panel=closed, state=remembered, width=wide, fresh=none | desktop | partial | 0 |
| platform=desktop, panel=closed, state=madeRoutine, width=wide, fresh=none | desktop | not-started | 0 |
| platform=web, panel=about, state=guardrail / remembered, width=wide, fresh=none | web | partial | 0 |
| platform=web, panel=closed, state=remembered, width=wide, fresh=none | web | partial | 0 |
| platform=web, panel=closed, state=madeRoutine, width=wide, fresh=none | web | not-started | 0 |
| platform=desktop, panel=closed / tasksProjects, state=projectAsked, width=wide, fresh=none | desktop | not-started | 0 |
| platform=desktop, panel=closed, state=sent / seen / next / messageNotSent, width=wide, fresh=none | desktop | partial | 0 |
| platform=desktop, panel=closed, state=thinking / progress, width=wide, fresh=none | desktop | partial | 0 |
| platform=desktop, panel=closed, state=writing / stopped / withdrawn, width=wide, fresh=none | desktop | not-started | 0 |
| platform=desktop, panel=closed, state=turnWaits, width=wide, fresh=none | desktop | not-started | 1 |
| platform=desktop, panel=closed, state=limitBefore, width=wide, fresh=none | desktop | partial | 0 |
| platform=desktop, panel=closed, state=waitSeveral / waitEdit / waitCanceled / offlineBefore / stillWanted, width=wide, fresh=none | desktop | partial | 0 |
| platform=desktop, panel=closed, state=summaryFailed, width=wide, fresh=none | desktop | partial | 0 |
| platform=desktop, panel=closed, state=full, width=wide, fresh=none | desktop | partial | 1 |
| platform=desktop, panel=closed, state=corrected / forgot, width=wide, fresh=none | desktop | partial | 0 |
| platform=desktop, panel=closed, state=withdrawn, width=narrow, fresh=none | desktop | not-started | 0 |
| platform=desktop, panel=closed, state=turnWaits, width=narrow, fresh=none | desktop | not-started | 1 |
| platform=desktop, panel=closed, state=waitSeveral / stillWanted, width=narrow, fresh=none | desktop | partial | 0 |
| platform=desktop, panel=closed, state=full, width=narrow, fresh=none | desktop | partial | 1 |
| platform=desktop, panel=closed, state=corrected, width=narrow, fresh=none | desktop | partial | 0 |
| platform=web, panel=closed, state=sent / seen / next / messageNotSent, width=wide, fresh=none | web | partial | 0 |
| platform=web, panel=closed, state=thinking / progress, width=wide, fresh=none | web | partial | 0 |
| platform=web, panel=closed, state=writing / stopped / withdrawn, width=wide, fresh=none | web | not-started | 0 |
| platform=web, panel=closed, state=turnWaits, width=wide, fresh=none | web | not-started | 1 |
| platform=web, panel=closed, state=limitBefore, width=wide, fresh=none | web | partial | 0 |
| platform=web, panel=closed, state=waitSeveral / waitEdit / waitCanceled / offlineBefore / stillWanted, width=wide, fresh=none | web | partial | 0 |
| platform=web, panel=closed, state=summaryFailed, width=wide, fresh=none | web | partial | 0 |
| platform=web, panel=closed, state=full, width=wide, fresh=none | web | partial | 1 |
| platform=web, panel=closed, state=corrected / forgot, width=wide, fresh=none | web | partial | 0 |
| platform=web, panel=closed, state=withdrawn, width=narrow, fresh=none | web | not-started | 0 |
| platform=web, panel=closed, state=turnWaits, width=narrow, fresh=none | web | not-started | 1 |
| platform=web, panel=closed, state=waitSeveral / stillWanted, width=narrow, fresh=none | web | partial | 0 |
| platform=web, panel=closed, state=full, width=narrow, fresh=none | web | partial | 1 |
| platform=web, panel=closed, state=corrected, width=narrow, fresh=none | web | partial | 0 |

State screenshots (run `pnpm design:render DeskBotChat` into `docs/design/export/DeskBotChat/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| platform=desktop, state=guardrail, panel=closed, width=wide | dark | `DeskBotChat/platform-desktop__state-guardrail__panel-closed__width-wide.dark.png` |
| platform=desktop, state=guardrail, panel=closed, width=wide | light | `DeskBotChat/platform-desktop__state-guardrail__panel-closed__width-wide.light.png` |
| platform=desktop, state=guardrail, panel=tasks, width=wide | dark | `DeskBotChat/platform-desktop__state-guardrail__panel-tasks__width-wide.dark.png` |
| platform=desktop, state=guardrail, panel=tasks, width=wide | light | `DeskBotChat/platform-desktop__state-guardrail__panel-tasks__width-wide.light.png` |
| platform=desktop, state=guardrail, panel=tasks, width=narrow | dark | `DeskBotChat/platform-desktop__state-guardrail__panel-tasks__width-narrow.dark.png` |
| platform=desktop, state=guardrail, panel=tasks, width=narrow | light | `DeskBotChat/platform-desktop__state-guardrail__panel-tasks__width-narrow.light.png` |
| platform=desktop, state=offline, panel=closed, fresh=none | dark | `DeskBotChat/platform-desktop__state-offline__panel-closed__fresh-none.dark.png` |
| platform=desktop, state=offline, panel=closed, fresh=none | light | `DeskBotChat/platform-desktop__state-offline__panel-closed__fresh-none.light.png` |
| platform=desktop, state=outOfTime, panel=closed, fresh=none | dark | `DeskBotChat/platform-desktop__state-outOfTime__panel-closed__fresh-none.dark.png` |
| platform=desktop, state=outOfTime, panel=closed, fresh=none | light | `DeskBotChat/platform-desktop__state-outOfTime__panel-closed__fresh-none.light.png` |
| platform=desktop, state=noModel, panel=closed | dark | `DeskBotChat/platform-desktop__state-noModel__panel-closed.dark.png` |
| platform=desktop, state=noModel, panel=closed | light | `DeskBotChat/platform-desktop__state-noModel__panel-closed.light.png` |
| platform=desktop, state=notInstalled, panel=closed | dark | `DeskBotChat/platform-desktop__state-notInstalled__panel-closed.dark.png` |
| platform=desktop, state=notInstalled, panel=closed | light | `DeskBotChat/platform-desktop__state-notInstalled__panel-closed.light.png` |
| platform=desktop, state=signIn, panel=closed | dark | `DeskBotChat/platform-desktop__state-signIn__panel-closed.dark.png` |
| platform=desktop, state=signIn, panel=closed | light | `DeskBotChat/platform-desktop__state-signIn__panel-closed.light.png` |
| platform=desktop, state=limitReached, panel=closed | dark | `DeskBotChat/platform-desktop__state-limitReached__panel-closed.dark.png` |
| platform=desktop, state=limitReached, panel=closed | light | `DeskBotChat/platform-desktop__state-limitReached__panel-closed.light.png` |
| platform=desktop, state=keyRejected, panel=closed | dark | `DeskBotChat/platform-desktop__state-keyRejected__panel-closed.dark.png` |
| platform=desktop, state=keyRejected, panel=closed | light | `DeskBotChat/platform-desktop__state-keyRejected__panel-closed.light.png` |
| platform=desktop, state=guardrail, panel=settings | dark | `DeskBotChat/platform-desktop__state-guardrail__panel-settings.dark.png` |
| platform=desktop, state=guardrail, panel=settings | light | `DeskBotChat/platform-desktop__state-guardrail__panel-settings.light.png` |
| platform=desktop, state=keyRejected, panel=settings | dark | `DeskBotChat/platform-desktop__state-keyRejected__panel-settings.dark.png` |
| platform=desktop, state=keyRejected, panel=settings | light | `DeskBotChat/platform-desktop__state-keyRejected__panel-settings.light.png` |
| platform=desktop, state=notLoaded, panel=closed | dark | `DeskBotChat/platform-desktop__state-notLoaded__panel-closed.dark.png` |
| platform=desktop, state=notLoaded, panel=closed | light | `DeskBotChat/platform-desktop__state-notLoaded__panel-closed.light.png` |
| platform=desktop, state=updateNeeded, panel=closed | dark | `DeskBotChat/platform-desktop__state-updateNeeded__panel-closed.dark.png` |
| platform=desktop, state=updateNeeded, panel=closed | light | `DeskBotChat/platform-desktop__state-updateNeeded__panel-closed.light.png` |
| platform=desktop, state=deleted, panel=closed | dark | `DeskBotChat/platform-desktop__state-deleted__panel-closed.dark.png` |
| platform=desktop, state=deleted, panel=closed | light | `DeskBotChat/platform-desktop__state-deleted__panel-closed.light.png` |
| platform=desktop, state=question, panel=closed, width=wide | dark | `DeskBotChat/platform-desktop__state-question__panel-closed__width-wide.dark.png` |
| platform=desktop, state=question, panel=closed, width=wide | light | `DeskBotChat/platform-desktop__state-question__panel-closed__width-wide.light.png` |
| platform=desktop, state=working, panel=closed, width=wide | dark | `DeskBotChat/platform-desktop__state-working__panel-closed__width-wide.dark.png` |
| platform=desktop, state=working, panel=closed, width=wide | light | `DeskBotChat/platform-desktop__state-working__panel-closed__width-wide.light.png` |
| platform=desktop, state=modelError, panel=closed, width=wide | dark | `DeskBotChat/platform-desktop__state-modelError__panel-closed__width-wide.dark.png` |
| platform=desktop, state=modelError, panel=closed, width=wide | light | `DeskBotChat/platform-desktop__state-modelError__panel-closed__width-wide.light.png` |
| platform=desktop, state=interrupted, panel=closed, width=wide | dark | `DeskBotChat/platform-desktop__state-interrupted__panel-closed__width-wide.dark.png` |
| platform=desktop, state=interrupted, panel=closed, width=wide | light | `DeskBotChat/platform-desktop__state-interrupted__panel-closed__width-wide.light.png` |
| platform=desktop, state=loading, panel=closed, width=wide | dark | `DeskBotChat/platform-desktop__state-loading__panel-closed__width-wide.dark.png` |
| platform=desktop, state=loading, panel=closed, width=wide | light | `DeskBotChat/platform-desktop__state-loading__panel-closed__width-wide.light.png` |
| platform=desktop, state=loadingLong, panel=closed, width=wide | dark | `DeskBotChat/platform-desktop__state-loadingLong__panel-closed__width-wide.dark.png` |
| platform=desktop, state=loadingLong, panel=closed, width=wide | light | `DeskBotChat/platform-desktop__state-loadingLong__panel-closed__width-wide.light.png` |
| platform=web, state=guardrail, panel=closed, width=wide | dark | `DeskBotChat/platform-web__state-guardrail__panel-closed__width-wide.dark.png` |
| platform=web, state=guardrail, panel=closed, width=wide | light | `DeskBotChat/platform-web__state-guardrail__panel-closed__width-wide.light.png` |
| platform=web, state=guardrail, panel=tasks, width=wide | dark | `DeskBotChat/platform-web__state-guardrail__panel-tasks__width-wide.dark.png` |
| platform=web, state=guardrail, panel=tasks, width=wide | light | `DeskBotChat/platform-web__state-guardrail__panel-tasks__width-wide.light.png` |
| platform=web, state=offline, panel=closed | dark | `DeskBotChat/platform-web__state-offline__panel-closed.dark.png` |
| platform=web, state=offline, panel=closed | light | `DeskBotChat/platform-web__state-offline__panel-closed.light.png` |
| platform=web, state=outOfTime, panel=closed | dark | `DeskBotChat/platform-web__state-outOfTime__panel-closed.dark.png` |
| platform=web, state=outOfTime, panel=closed | light | `DeskBotChat/platform-web__state-outOfTime__panel-closed.light.png` |
| platform=web, state=noModel, panel=closed | dark | `DeskBotChat/platform-web__state-noModel__panel-closed.dark.png` |
| platform=web, state=noModel, panel=closed | light | `DeskBotChat/platform-web__state-noModel__panel-closed.light.png` |
| platform=web, state=notInstalled, panel=closed | dark | `DeskBotChat/platform-web__state-notInstalled__panel-closed.dark.png` |
| platform=web, state=notInstalled, panel=closed | light | `DeskBotChat/platform-web__state-notInstalled__panel-closed.light.png` |
| platform=web, state=signIn, panel=closed | dark | `DeskBotChat/platform-web__state-signIn__panel-closed.dark.png` |
| platform=web, state=signIn, panel=closed | light | `DeskBotChat/platform-web__state-signIn__panel-closed.light.png` |
| platform=web, state=limitReached, panel=closed | dark | `DeskBotChat/platform-web__state-limitReached__panel-closed.dark.png` |
| platform=web, state=limitReached, panel=closed | light | `DeskBotChat/platform-web__state-limitReached__panel-closed.light.png` |
| platform=web, state=keyRejected, panel=closed | dark | `DeskBotChat/platform-web__state-keyRejected__panel-closed.dark.png` |
| platform=web, state=keyRejected, panel=closed | light | `DeskBotChat/platform-web__state-keyRejected__panel-closed.light.png` |
| platform=web, state=guardrail, panel=settings | dark | `DeskBotChat/platform-web__state-guardrail__panel-settings.dark.png` |
| platform=web, state=guardrail, panel=settings | light | `DeskBotChat/platform-web__state-guardrail__panel-settings.light.png` |
| platform=web, state=keyRejected, panel=settings | dark | `DeskBotChat/platform-web__state-keyRejected__panel-settings.dark.png` |
| platform=web, state=keyRejected, panel=settings | light | `DeskBotChat/platform-web__state-keyRejected__panel-settings.light.png` |
| platform=web, state=notLoaded, panel=closed | dark | `DeskBotChat/platform-web__state-notLoaded__panel-closed.dark.png` |
| platform=web, state=notLoaded, panel=closed | light | `DeskBotChat/platform-web__state-notLoaded__panel-closed.light.png` |
| platform=web, state=updateNeeded, panel=closed | dark | `DeskBotChat/platform-web__state-updateNeeded__panel-closed.dark.png` |
| platform=web, state=updateNeeded, panel=closed | light | `DeskBotChat/platform-web__state-updateNeeded__panel-closed.light.png` |
| platform=web, state=deleted, panel=closed | dark | `DeskBotChat/platform-web__state-deleted__panel-closed.dark.png` |
| platform=web, state=deleted, panel=closed | light | `DeskBotChat/platform-web__state-deleted__panel-closed.light.png` |
| platform=desktop, fresh=confirm | dark | `DeskBotChat/platform-desktop__fresh-confirm.dark.png` |
| platform=desktop, fresh=confirm | light | `DeskBotChat/platform-desktop__fresh-confirm.light.png` |
| platform=desktop, fresh=deciding | dark | `DeskBotChat/platform-desktop__fresh-deciding.dark.png` |
| platform=desktop, fresh=deciding | light | `DeskBotChat/platform-desktop__fresh-deciding.light.png` |
| platform=desktop, fresh=outdated | dark | `DeskBotChat/platform-desktop__fresh-outdated.dark.png` |
| platform=desktop, fresh=outdated | light | `DeskBotChat/platform-desktop__fresh-outdated.light.png` |
| platform=desktop, fresh=starting | dark | `DeskBotChat/platform-desktop__fresh-starting.dark.png` |
| platform=desktop, fresh=starting | light | `DeskBotChat/platform-desktop__fresh-starting.light.png` |
| platform=desktop, fresh=answering | dark | `DeskBotChat/platform-desktop__fresh-answering.dark.png` |
| platform=desktop, fresh=answering | light | `DeskBotChat/platform-desktop__fresh-answering.light.png` |
| platform=desktop, fresh=offline | dark | `DeskBotChat/platform-desktop__fresh-offline.dark.png` |
| platform=desktop, fresh=offline | light | `DeskBotChat/platform-desktop__fresh-offline.light.png` |
| platform=desktop, fresh=unconfirmed | dark | `DeskBotChat/platform-desktop__fresh-unconfirmed.dark.png` |
| platform=desktop, fresh=unconfirmed | light | `DeskBotChat/platform-desktop__fresh-unconfirmed.light.png` |
| platform=desktop, fresh=done | dark | `DeskBotChat/platform-desktop__fresh-done.dark.png` |
| platform=desktop, fresh=done | light | `DeskBotChat/platform-desktop__fresh-done.light.png` |
| platform=desktop, state=reconnect, panel=closed | dark | `DeskBotChat/platform-desktop__state-reconnect__panel-closed.dark.png` |
| platform=desktop, state=reconnect, panel=closed | light | `DeskBotChat/platform-desktop__state-reconnect__panel-closed.light.png` |
| platform=desktop, state=connect, panel=closed | dark | `DeskBotChat/platform-desktop__state-connect__panel-closed.dark.png` |
| platform=desktop, state=connect, panel=closed | light | `DeskBotChat/platform-desktop__state-connect__panel-closed.light.png` |
| platform=desktop, state=turnOn, panel=closed | dark | `DeskBotChat/platform-desktop__state-turnOn__panel-closed.dark.png` |
| platform=desktop, state=turnOn, panel=closed | light | `DeskBotChat/platform-desktop__state-turnOn__panel-closed.light.png` |
| platform=web, state=reconnect, panel=closed | dark | `DeskBotChat/platform-web__state-reconnect__panel-closed.dark.png` |
| platform=web, state=reconnect, panel=closed | light | `DeskBotChat/platform-web__state-reconnect__panel-closed.light.png` |
| platform=web, state=connect, panel=closed | dark | `DeskBotChat/platform-web__state-connect__panel-closed.dark.png` |
| platform=web, state=connect, panel=closed | light | `DeskBotChat/platform-web__state-connect__panel-closed.light.png` |
| platform=web, state=turnOn, panel=closed | dark | `DeskBotChat/platform-web__state-turnOn__panel-closed.dark.png` |
| platform=web, state=turnOn, panel=closed | light | `DeskBotChat/platform-web__state-turnOn__panel-closed.light.png` |
| platform=desktop, state=review, panel=closed, width=wide | dark | `DeskBotChat/platform-desktop__state-review__panel-closed__width-wide.dark.png` |
| platform=desktop, state=review, panel=closed, width=wide | light | `DeskBotChat/platform-desktop__state-review__panel-closed__width-wide.light.png` |
| platform=desktop, state=reviewOffline, panel=closed, width=wide | dark | `DeskBotChat/platform-desktop__state-reviewOffline__panel-closed__width-wide.dark.png` |
| platform=desktop, state=reviewOffline, panel=closed, width=wide | light | `DeskBotChat/platform-desktop__state-reviewOffline__panel-closed__width-wide.light.png` |
| platform=desktop, state=superseded, panel=closed, width=wide | dark | `DeskBotChat/platform-desktop__state-superseded__panel-closed__width-wide.dark.png` |
| platform=desktop, state=superseded, panel=closed, width=wide | light | `DeskBotChat/platform-desktop__state-superseded__panel-closed__width-wide.light.png` |
| platform=desktop, state=leftover, panel=closed, width=wide | dark | `DeskBotChat/platform-desktop__state-leftover__panel-closed__width-wide.dark.png` |
| platform=desktop, state=leftover, panel=closed, width=wide | light | `DeskBotChat/platform-desktop__state-leftover__panel-closed__width-wide.light.png` |
| platform=desktop, state=failure, panel=closed, width=wide | dark | `DeskBotChat/platform-desktop__state-failure__panel-closed__width-wide.dark.png` |
| platform=desktop, state=failure, panel=closed, width=wide | light | `DeskBotChat/platform-desktop__state-failure__panel-closed__width-wide.light.png` |
| platform=desktop, state=waits, panel=closed, width=wide | dark | `DeskBotChat/platform-desktop__state-waits__panel-closed__width-wide.dark.png` |
| platform=desktop, state=waits, panel=closed, width=wide | light | `DeskBotChat/platform-desktop__state-waits__panel-closed__width-wide.light.png` |
| platform=web, state=waits, panel=closed, width=wide | dark | `DeskBotChat/platform-web__state-waits__panel-closed__width-wide.dark.png` |
| platform=web, state=waits, panel=closed, width=wide | light | `DeskBotChat/platform-web__state-waits__panel-closed__width-wide.light.png` |
| platform=web, state=review, panel=closed, width=wide | dark | `DeskBotChat/platform-web__state-review__panel-closed__width-wide.dark.png` |
| platform=web, state=review, panel=closed, width=wide | light | `DeskBotChat/platform-web__state-review__panel-closed__width-wide.light.png` |
| platform=web, state=reviewOffline, panel=closed, width=wide | dark | `DeskBotChat/platform-web__state-reviewOffline__panel-closed__width-wide.dark.png` |
| platform=web, state=reviewOffline, panel=closed, width=wide | light | `DeskBotChat/platform-web__state-reviewOffline__panel-closed__width-wide.light.png` |
| platform=web, state=superseded, panel=closed, width=wide | dark | `DeskBotChat/platform-web__state-superseded__panel-closed__width-wide.dark.png` |
| platform=web, state=superseded, panel=closed, width=wide | light | `DeskBotChat/platform-web__state-superseded__panel-closed__width-wide.light.png` |
| platform=web, state=leftover, panel=closed, width=wide | dark | `DeskBotChat/platform-web__state-leftover__panel-closed__width-wide.dark.png` |
| platform=web, state=leftover, panel=closed, width=wide | light | `DeskBotChat/platform-web__state-leftover__panel-closed__width-wide.light.png` |
| platform=web, state=failure, panel=closed, width=wide | dark | `DeskBotChat/platform-web__state-failure__panel-closed__width-wide.dark.png` |
| platform=web, state=failure, panel=closed, width=wide | light | `DeskBotChat/platform-web__state-failure__panel-closed__width-wide.light.png` |
| platform=desktop, state=guardrail, panel=outside, width=wide, fresh=none | dark | `DeskBotChat/platform-desktop__state-guardrail__panel-outside__width-wide__fresh-none.dark.png` |
| platform=desktop, state=guardrail, panel=outside, width=wide, fresh=none | light | `DeskBotChat/platform-desktop__state-guardrail__panel-outside__width-wide__fresh-none.light.png` |
| platform=desktop, state=guardrail, panel=oneOutside, width=wide, fresh=none | dark | `DeskBotChat/platform-desktop__state-guardrail__panel-oneOutside__width-wide__fresh-none.dark.png` |
| platform=desktop, state=guardrail, panel=oneOutside, width=wide, fresh=none | light | `DeskBotChat/platform-desktop__state-guardrail__panel-oneOutside__width-wide__fresh-none.light.png` |
| platform=desktop, state=guardrail, panel=oneOutsideWorking, width=wide, fresh=none | dark | `DeskBotChat/platform-desktop__state-guardrail__panel-oneOutsideWorking__width-wide__fresh-none.dark.png` |
| platform=desktop, state=guardrail, panel=oneOutsideWorking, width=wide, fresh=none | light | `DeskBotChat/platform-desktop__state-guardrail__panel-oneOutsideWorking__width-wide__fresh-none.light.png` |
| platform=desktop, state=guardrail, panel=oneOutsideEnded, width=wide, fresh=none | dark | `DeskBotChat/platform-desktop__state-guardrail__panel-oneOutsideEnded__width-wide__fresh-none.dark.png` |
| platform=desktop, state=guardrail, panel=oneOutsideEnded, width=wide, fresh=none | light | `DeskBotChat/platform-desktop__state-guardrail__panel-oneOutsideEnded__width-wide__fresh-none.light.png` |
| platform=desktop, state=offline, panel=outside, width=wide, fresh=none | dark | `DeskBotChat/platform-desktop__state-offline__panel-outside__width-wide__fresh-none.dark.png` |
| platform=desktop, state=offline, panel=outside, width=wide, fresh=none | light | `DeskBotChat/platform-desktop__state-offline__panel-outside__width-wide__fresh-none.light.png` |
| platform=desktop, state=offline, panel=oneOutside, width=wide, fresh=none | dark | `DeskBotChat/platform-desktop__state-offline__panel-oneOutside__width-wide__fresh-none.dark.png` |
| platform=desktop, state=offline, panel=oneOutside, width=wide, fresh=none | light | `DeskBotChat/platform-desktop__state-offline__panel-oneOutside__width-wide__fresh-none.light.png` |
| platform=desktop, state=guardrail, panel=oneOutside, width=narrow, fresh=none | dark | `DeskBotChat/platform-desktop__state-guardrail__panel-oneOutside__width-narrow__fresh-none.dark.png` |
| platform=desktop, state=guardrail, panel=oneOutside, width=narrow, fresh=none | light | `DeskBotChat/platform-desktop__state-guardrail__panel-oneOutside__width-narrow__fresh-none.light.png` |
| platform=desktop, state=guardrail, panel=oneOutside, width=wide, fresh=confirm | dark | `DeskBotChat/platform-desktop__state-guardrail__panel-oneOutside__width-wide__fresh-confirm.dark.png` |
| platform=desktop, state=guardrail, panel=oneOutside, width=wide, fresh=confirm | light | `DeskBotChat/platform-desktop__state-guardrail__panel-oneOutside__width-wide__fresh-confirm.light.png` |
| platform=desktop, state=guardrail, panel=oneOutside, width=wide, fresh=unconfirmed | dark | `DeskBotChat/platform-desktop__state-guardrail__panel-oneOutside__width-wide__fresh-unconfirmed.dark.png` |
| platform=desktop, state=guardrail, panel=oneOutside, width=wide, fresh=unconfirmed | light | `DeskBotChat/platform-desktop__state-guardrail__panel-oneOutside__width-wide__fresh-unconfirmed.light.png` |
| platform=desktop, state=proposal, panel=closed, width=wide, fresh=none | dark | `DeskBotChat/platform-desktop__state-proposal__panel-closed__width-wide__fresh-none.dark.png` |
| platform=desktop, state=proposal, panel=closed, width=wide, fresh=none | light | `DeskBotChat/platform-desktop__state-proposal__panel-closed__width-wide__fresh-none.light.png` |
| platform=desktop, state=viaTelegram, panel=closed, width=wide, fresh=none | dark | `DeskBotChat/platform-desktop__state-viaTelegram__panel-closed__width-wide__fresh-none.dark.png` |
| platform=desktop, state=viaTelegram, panel=closed, width=wide, fresh=none | light | `DeskBotChat/platform-desktop__state-viaTelegram__panel-closed__width-wide__fresh-none.light.png` |
| platform=web, state=guardrail, panel=outside, width=wide, fresh=none | dark | `DeskBotChat/platform-web__state-guardrail__panel-outside__width-wide__fresh-none.dark.png` |
| platform=web, state=guardrail, panel=outside, width=wide, fresh=none | light | `DeskBotChat/platform-web__state-guardrail__panel-outside__width-wide__fresh-none.light.png` |
| platform=web, state=guardrail, panel=oneOutside, width=wide, fresh=none | dark | `DeskBotChat/platform-web__state-guardrail__panel-oneOutside__width-wide__fresh-none.dark.png` |
| platform=web, state=guardrail, panel=oneOutside, width=wide, fresh=none | light | `DeskBotChat/platform-web__state-guardrail__panel-oneOutside__width-wide__fresh-none.light.png` |
| platform=web, state=guardrail, panel=oneOutsideWorking, width=wide, fresh=none | dark | `DeskBotChat/platform-web__state-guardrail__panel-oneOutsideWorking__width-wide__fresh-none.dark.png` |
| platform=web, state=guardrail, panel=oneOutsideWorking, width=wide, fresh=none | light | `DeskBotChat/platform-web__state-guardrail__panel-oneOutsideWorking__width-wide__fresh-none.light.png` |
| platform=web, state=guardrail, panel=oneOutsideEnded, width=wide, fresh=none | dark | `DeskBotChat/platform-web__state-guardrail__panel-oneOutsideEnded__width-wide__fresh-none.dark.png` |
| platform=web, state=guardrail, panel=oneOutsideEnded, width=wide, fresh=none | light | `DeskBotChat/platform-web__state-guardrail__panel-oneOutsideEnded__width-wide__fresh-none.light.png` |
| platform=web, state=offline, panel=outside, width=wide, fresh=none | dark | `DeskBotChat/platform-web__state-offline__panel-outside__width-wide__fresh-none.dark.png` |
| platform=web, state=offline, panel=outside, width=wide, fresh=none | light | `DeskBotChat/platform-web__state-offline__panel-outside__width-wide__fresh-none.light.png` |
| platform=web, state=offline, panel=oneOutside, width=wide, fresh=none | dark | `DeskBotChat/platform-web__state-offline__panel-oneOutside__width-wide__fresh-none.dark.png` |
| platform=web, state=offline, panel=oneOutside, width=wide, fresh=none | light | `DeskBotChat/platform-web__state-offline__panel-oneOutside__width-wide__fresh-none.light.png` |
| platform=web, state=guardrail, panel=oneOutside, width=narrow, fresh=none | dark | `DeskBotChat/platform-web__state-guardrail__panel-oneOutside__width-narrow__fresh-none.dark.png` |
| platform=web, state=guardrail, panel=oneOutside, width=narrow, fresh=none | light | `DeskBotChat/platform-web__state-guardrail__panel-oneOutside__width-narrow__fresh-none.light.png` |
| platform=web, state=guardrail, panel=oneOutside, width=wide, fresh=confirm | dark | `DeskBotChat/platform-web__state-guardrail__panel-oneOutside__width-wide__fresh-confirm.dark.png` |
| platform=web, state=guardrail, panel=oneOutside, width=wide, fresh=confirm | light | `DeskBotChat/platform-web__state-guardrail__panel-oneOutside__width-wide__fresh-confirm.light.png` |
| platform=web, state=guardrail, panel=oneOutside, width=wide, fresh=unconfirmed | dark | `DeskBotChat/platform-web__state-guardrail__panel-oneOutside__width-wide__fresh-unconfirmed.dark.png` |
| platform=web, state=guardrail, panel=oneOutside, width=wide, fresh=unconfirmed | light | `DeskBotChat/platform-web__state-guardrail__panel-oneOutside__width-wide__fresh-unconfirmed.light.png` |
| platform=web, state=proposal, panel=closed, width=wide, fresh=none | dark | `DeskBotChat/platform-web__state-proposal__panel-closed__width-wide__fresh-none.dark.png` |
| platform=web, state=proposal, panel=closed, width=wide, fresh=none | light | `DeskBotChat/platform-web__state-proposal__panel-closed__width-wide__fresh-none.light.png` |
| platform=web, state=viaTelegram, panel=closed, width=wide, fresh=none | dark | `DeskBotChat/platform-web__state-viaTelegram__panel-closed__width-wide__fresh-none.dark.png` |
| platform=web, state=viaTelegram, panel=closed, width=wide, fresh=none | light | `DeskBotChat/platform-web__state-viaTelegram__panel-closed__width-wide__fresh-none.light.png` |
| platform=desktop, state=longText, panel=closed, width=wide, fresh=none | dark | `DeskBotChat/platform-desktop__state-longText__panel-closed__width-wide__fresh-none.dark.png` |
| platform=desktop, state=longText, panel=closed, width=wide, fresh=none | light | `DeskBotChat/platform-desktop__state-longText__panel-closed__width-wide__fresh-none.light.png` |
| platform=desktop, state=outsideText, panel=closed, width=wide, fresh=none | dark | `DeskBotChat/platform-desktop__state-outsideText__panel-closed__width-wide__fresh-none.dark.png` |
| platform=desktop, state=outsideText, panel=closed, width=wide, fresh=none | light | `DeskBotChat/platform-desktop__state-outsideText__panel-closed__width-wide__fresh-none.light.png` |
| platform=desktop, state=reviewNote, panel=closed, width=wide, fresh=none | dark | `DeskBotChat/platform-desktop__state-reviewNote__panel-closed__width-wide__fresh-none.dark.png` |
| platform=desktop, state=reviewNote, panel=closed, width=wide, fresh=none | light | `DeskBotChat/platform-desktop__state-reviewNote__panel-closed__width-wide__fresh-none.light.png` |
| platform=desktop, state=agentAsks, panel=closed, width=wide, fresh=none | dark | `DeskBotChat/platform-desktop__state-agentAsks__panel-closed__width-wide__fresh-none.dark.png` |
| platform=desktop, state=agentAsks, panel=closed, width=wide, fresh=none | light | `DeskBotChat/platform-desktop__state-agentAsks__panel-closed__width-wide__fresh-none.light.png` |
| platform=desktop, state=agentGuardrail, panel=closed, width=wide, fresh=none | dark | `DeskBotChat/platform-desktop__state-agentGuardrail__panel-closed__width-wide__fresh-none.dark.png` |
| platform=desktop, state=agentGuardrail, panel=closed, width=wide, fresh=none | light | `DeskBotChat/platform-desktop__state-agentGuardrail__panel-closed__width-wide__fresh-none.light.png` |
| platform=desktop, state=agentTerminal, panel=closed, width=wide, fresh=none | dark | `DeskBotChat/platform-desktop__state-agentTerminal__panel-closed__width-wide__fresh-none.dark.png` |
| platform=desktop, state=agentTerminal, panel=closed, width=wide, fresh=none | light | `DeskBotChat/platform-desktop__state-agentTerminal__panel-closed__width-wide__fresh-none.light.png` |
| platform=desktop, state=paused, panel=closed, width=wide, fresh=none | dark | `DeskBotChat/platform-desktop__state-paused__panel-closed__width-wide__fresh-none.dark.png` |
| platform=desktop, state=paused, panel=closed, width=wide, fresh=none | light | `DeskBotChat/platform-desktop__state-paused__panel-closed__width-wide__fresh-none.light.png` |
| platform=desktop, state=guardrail, panel=connectors, width=wide, fresh=none | dark | `DeskBotChat/platform-desktop__state-guardrail__panel-connectors__width-wide__fresh-none.dark.png` |
| platform=desktop, state=guardrail, panel=connectors, width=wide, fresh=none | light | `DeskBotChat/platform-desktop__state-guardrail__panel-connectors__width-wide__fresh-none.light.png` |
| platform=web, state=longText, panel=closed, width=wide, fresh=none | dark | `DeskBotChat/platform-web__state-longText__panel-closed__width-wide__fresh-none.dark.png` |
| platform=web, state=longText, panel=closed, width=wide, fresh=none | light | `DeskBotChat/platform-web__state-longText__panel-closed__width-wide__fresh-none.light.png` |
| platform=web, state=outsideText, panel=closed, width=wide, fresh=none | dark | `DeskBotChat/platform-web__state-outsideText__panel-closed__width-wide__fresh-none.dark.png` |
| platform=web, state=outsideText, panel=closed, width=wide, fresh=none | light | `DeskBotChat/platform-web__state-outsideText__panel-closed__width-wide__fresh-none.light.png` |
| platform=web, state=reviewNote, panel=closed, width=wide, fresh=none | dark | `DeskBotChat/platform-web__state-reviewNote__panel-closed__width-wide__fresh-none.dark.png` |
| platform=web, state=reviewNote, panel=closed, width=wide, fresh=none | light | `DeskBotChat/platform-web__state-reviewNote__panel-closed__width-wide__fresh-none.light.png` |
| platform=web, state=agentAsks, panel=closed, width=wide, fresh=none | dark | `DeskBotChat/platform-web__state-agentAsks__panel-closed__width-wide__fresh-none.dark.png` |
| platform=web, state=agentAsks, panel=closed, width=wide, fresh=none | light | `DeskBotChat/platform-web__state-agentAsks__panel-closed__width-wide__fresh-none.light.png` |
| platform=web, state=agentGuardrail, panel=closed, width=wide, fresh=none | dark | `DeskBotChat/platform-web__state-agentGuardrail__panel-closed__width-wide__fresh-none.dark.png` |
| platform=web, state=agentGuardrail, panel=closed, width=wide, fresh=none | light | `DeskBotChat/platform-web__state-agentGuardrail__panel-closed__width-wide__fresh-none.light.png` |
| platform=web, state=agentTerminal, panel=closed, width=wide, fresh=none | dark | `DeskBotChat/platform-web__state-agentTerminal__panel-closed__width-wide__fresh-none.dark.png` |
| platform=web, state=agentTerminal, panel=closed, width=wide, fresh=none | light | `DeskBotChat/platform-web__state-agentTerminal__panel-closed__width-wide__fresh-none.light.png` |
| platform=web, state=paused, panel=closed, width=wide, fresh=none | dark | `DeskBotChat/platform-web__state-paused__panel-closed__width-wide__fresh-none.dark.png` |
| platform=web, state=paused, panel=closed, width=wide, fresh=none | light | `DeskBotChat/platform-web__state-paused__panel-closed__width-wide__fresh-none.light.png` |
| platform=web, state=guardrail, panel=connectors, width=wide, fresh=none | dark | `DeskBotChat/platform-web__state-guardrail__panel-connectors__width-wide__fresh-none.dark.png` |
| platform=web, state=guardrail, panel=connectors, width=wide, fresh=none | light | `DeskBotChat/platform-web__state-guardrail__panel-connectors__width-wide__fresh-none.light.png` |
| platform=desktop, state=picture, panel=closed | dark | `DeskBotChat/platform-desktop__state-picture__panel-closed.dark.png` |
| platform=desktop, state=picture, panel=closed | light | `DeskBotChat/platform-desktop__state-picture__panel-closed.light.png` |
| platform=desktop, state=pictures, panel=closed | dark | `DeskBotChat/platform-desktop__state-pictures__panel-closed.dark.png` |
| platform=desktop, state=pictures, panel=closed | light | `DeskBotChat/platform-desktop__state-pictures__panel-closed.light.png` |
| platform=desktop, state=picturesTen, panel=closed | dark | `DeskBotChat/platform-desktop__state-picturesTen__panel-closed.dark.png` |
| platform=desktop, state=picturesTen, panel=closed | light | `DeskBotChat/platform-desktop__state-picturesTen__panel-closed.light.png` |
| platform=desktop, state=pictureOpen, panel=closed | dark | `DeskBotChat/platform-desktop__state-pictureOpen__panel-closed.dark.png` |
| platform=desktop, state=pictureOpen, panel=closed | light | `DeskBotChat/platform-desktop__state-pictureOpen__panel-closed.light.png` |
| platform=desktop, state=file, panel=closed | dark | `DeskBotChat/platform-desktop__state-file__panel-closed.dark.png` |
| platform=desktop, state=file, panel=closed | light | `DeskBotChat/platform-desktop__state-file__panel-closed.light.png` |
| platform=desktop, state=skipped, panel=closed | dark | `DeskBotChat/platform-desktop__state-skipped__panel-closed.dark.png` |
| platform=desktop, state=skipped, panel=closed | light | `DeskBotChat/platform-desktop__state-skipped__panel-closed.light.png` |
| platform=desktop, state=viaLark, panel=closed | dark | `DeskBotChat/platform-desktop__state-viaLark__panel-closed.dark.png` |
| platform=desktop, state=viaLark, panel=closed | light | `DeskBotChat/platform-desktop__state-viaLark__panel-closed.light.png` |
| platform=desktop, state=onItsWay, panel=closed | dark | `DeskBotChat/platform-desktop__state-onItsWay__panel-closed.dark.png` |
| platform=desktop, state=onItsWay, panel=closed | light | `DeskBotChat/platform-desktop__state-onItsWay__panel-closed.light.png` |
| platform=desktop, state=awayPictures, panel=closed | dark | `DeskBotChat/platform-desktop__state-awayPictures__panel-closed.dark.png` |
| platform=desktop, state=awayPictures, panel=closed | light | `DeskBotChat/platform-desktop__state-awayPictures__panel-closed.light.png` |
| platform=desktop, state=cannotSee, panel=closed | dark | `DeskBotChat/platform-desktop__state-cannotSee__panel-closed.dark.png` |
| platform=desktop, state=cannotSee, panel=closed | light | `DeskBotChat/platform-desktop__state-cannotSee__panel-closed.light.png` |
| platform=desktop, state=pictureRemove, panel=closed | dark | `DeskBotChat/platform-desktop__state-pictureRemove__panel-closed.dark.png` |
| platform=desktop, state=pictureRemove, panel=closed | light | `DeskBotChat/platform-desktop__state-pictureRemove__panel-closed.light.png` |
| platform=desktop, state=removedByYou, panel=closed | dark | `DeskBotChat/platform-desktop__state-removedByYou__panel-closed.dark.png` |
| platform=desktop, state=removedByYou, panel=closed | light | `DeskBotChat/platform-desktop__state-removedByYou__panel-closed.light.png` |
| platform=desktop, state=removedForRoom, panel=closed | dark | `DeskBotChat/platform-desktop__state-removedForRoom__panel-closed.dark.png` |
| platform=desktop, state=removedForRoom, panel=closed | light | `DeskBotChat/platform-desktop__state-removedForRoom__panel-closed.light.png` |
| platform=desktop, state=notMoved, panel=closed | dark | `DeskBotChat/platform-desktop__state-notMoved__panel-closed.dark.png` |
| platform=desktop, state=notMoved, panel=closed | light | `DeskBotChat/platform-desktop__state-notMoved__panel-closed.light.png` |
| platform=desktop, state=attached, panel=closed | dark | `DeskBotChat/platform-desktop__state-attached__panel-closed.dark.png` |
| platform=desktop, state=attached, panel=closed | light | `DeskBotChat/platform-desktop__state-attached__panel-closed.light.png` |
| platform=desktop, state=plus, panel=closed | dark | `DeskBotChat/platform-desktop__state-plus__panel-closed.dark.png` |
| platform=desktop, state=plus, panel=closed | light | `DeskBotChat/platform-desktop__state-plus__panel-closed.light.png` |
| platform=desktop, state=drop, panel=closed | dark | `DeskBotChat/platform-desktop__state-drop__panel-closed.dark.png` |
| platform=desktop, state=drop, panel=closed | light | `DeskBotChat/platform-desktop__state-drop__panel-closed.light.png` |
| platform=desktop, state=uploading, panel=closed | dark | `DeskBotChat/platform-desktop__state-uploading__panel-closed.dark.png` |
| platform=desktop, state=uploading, panel=closed | light | `DeskBotChat/platform-desktop__state-uploading__panel-closed.light.png` |
| platform=desktop, state=uploadingSent, panel=closed | dark | `DeskBotChat/platform-desktop__state-uploadingSent__panel-closed.dark.png` |
| platform=desktop, state=uploadingSent, panel=closed | light | `DeskBotChat/platform-desktop__state-uploadingSent__panel-closed.light.png` |
| platform=desktop, state=notAdded, panel=closed | dark | `DeskBotChat/platform-desktop__state-notAdded__panel-closed.dark.png` |
| platform=desktop, state=notAdded, panel=closed | light | `DeskBotChat/platform-desktop__state-notAdded__panel-closed.light.png` |
| platform=desktop, state=tooBig, panel=closed | dark | `DeskBotChat/platform-desktop__state-tooBig__panel-closed.dark.png` |
| platform=desktop, state=tooBig, panel=closed | light | `DeskBotChat/platform-desktop__state-tooBig__panel-closed.light.png` |
| platform=desktop, state=tooMany, panel=closed | dark | `DeskBotChat/platform-desktop__state-tooMany__panel-closed.dark.png` |
| platform=desktop, state=tooMany, panel=closed | light | `DeskBotChat/platform-desktop__state-tooMany__panel-closed.light.png` |
| platform=desktop, state=noSpace, panel=closed | dark | `DeskBotChat/platform-desktop__state-noSpace__panel-closed.dark.png` |
| platform=desktop, state=noSpace, panel=closed | light | `DeskBotChat/platform-desktop__state-noSpace__panel-closed.light.png` |
| platform=desktop, state=attachedCannotSee, panel=closed | dark | `DeskBotChat/platform-desktop__state-attachedCannotSee__panel-closed.dark.png` |
| platform=desktop, state=attachedCannotSee, panel=closed | light | `DeskBotChat/platform-desktop__state-attachedCannotSee__panel-closed.light.png` |
| platform=desktop, state=guardrail, panel=oneOutsidePictures | dark | `DeskBotChat/platform-desktop__state-guardrail__panel-oneOutsidePictures.dark.png` |
| platform=desktop, state=guardrail, panel=oneOutsidePictures | light | `DeskBotChat/platform-desktop__state-guardrail__panel-oneOutsidePictures.light.png` |
| platform=desktop, state=first, panel=closed, width=wide, fresh=none | dark | `DeskBotChat/platform-desktop__state-first__panel-closed__width-wide__fresh-none.dark.png` |
| platform=desktop, state=first, panel=closed, width=wide, fresh=none | light | `DeskBotChat/platform-desktop__state-first__panel-closed__width-wide__fresh-none.light.png` |
| platform=desktop, state=tasksMixed, panel=closed, width=wide, fresh=none | dark | `DeskBotChat/platform-desktop__state-tasksMixed__panel-closed__width-wide__fresh-none.dark.png` |
| platform=desktop, state=tasksMixed, panel=closed, width=wide, fresh=none | light | `DeskBotChat/platform-desktop__state-tasksMixed__panel-closed__width-wide__fresh-none.light.png` |
| platform=desktop, state=tasksAway, panel=closed, width=wide, fresh=none | dark | `DeskBotChat/platform-desktop__state-tasksAway__panel-closed__width-wide__fresh-none.dark.png` |
| platform=desktop, state=tasksAway, panel=closed, width=wide, fresh=none | light | `DeskBotChat/platform-desktop__state-tasksAway__panel-closed__width-wide__fresh-none.light.png` |
| platform=desktop, state=botAsked, panel=closed, width=wide, fresh=none | dark | `DeskBotChat/platform-desktop__state-botAsked__panel-closed__width-wide__fresh-none.dark.png` |
| platform=desktop, state=botAsked, panel=closed, width=wide, fresh=none | light | `DeskBotChat/platform-desktop__state-botAsked__panel-closed__width-wide__fresh-none.light.png` |
| platform=desktop, state=botAnswered, panel=closed, width=wide, fresh=none | dark | `DeskBotChat/platform-desktop__state-botAnswered__panel-closed__width-wide__fresh-none.dark.png` |
| platform=desktop, state=botAnswered, panel=closed, width=wide, fresh=none | light | `DeskBotChat/platform-desktop__state-botAnswered__panel-closed__width-wide__fresh-none.light.png` |
| platform=desktop, state=botOffline, panel=closed, width=wide, fresh=none | dark | `DeskBotChat/platform-desktop__state-botOffline__panel-closed__width-wide__fresh-none.dark.png` |
| platform=desktop, state=botOffline, panel=closed, width=wide, fresh=none | light | `DeskBotChat/platform-desktop__state-botOffline__panel-closed__width-wide__fresh-none.light.png` |
| platform=desktop, state=fromBot, panel=closed, width=wide, fresh=none | dark | `DeskBotChat/platform-desktop__state-fromBot__panel-closed__width-wide__fresh-none.dark.png` |
| platform=desktop, state=fromBot, panel=closed, width=wide, fresh=none | light | `DeskBotChat/platform-desktop__state-fromBot__panel-closed__width-wide__fresh-none.light.png` |
| platform=desktop, state=routine, panel=closed, width=wide, fresh=none | dark | `DeskBotChat/platform-desktop__state-routine__panel-closed__width-wide__fresh-none.dark.png` |
| platform=desktop, state=routine, panel=closed, width=wide, fresh=none | light | `DeskBotChat/platform-desktop__state-routine__panel-closed__width-wide__fresh-none.light.png` |
| platform=desktop, state=routineOpen, panel=closed, width=wide, fresh=none | dark | `DeskBotChat/platform-desktop__state-routineOpen__panel-closed__width-wide__fresh-none.dark.png` |
| platform=desktop, state=routineOpen, panel=closed, width=wide, fresh=none | light | `DeskBotChat/platform-desktop__state-routineOpen__panel-closed__width-wide__fresh-none.light.png` |
| platform=desktop, state=routineWorking, panel=closed, width=wide, fresh=none | dark | `DeskBotChat/platform-desktop__state-routineWorking__panel-closed__width-wide__fresh-none.dark.png` |
| platform=desktop, state=routineWorking, panel=closed, width=wide, fresh=none | light | `DeskBotChat/platform-desktop__state-routineWorking__panel-closed__width-wide__fresh-none.light.png` |
| platform=desktop, state=routineReplied, panel=closed, width=wide, fresh=none | dark | `DeskBotChat/platform-desktop__state-routineReplied__panel-closed__width-wide__fresh-none.dark.png` |
| platform=desktop, state=routineReplied, panel=closed, width=wide, fresh=none | light | `DeskBotChat/platform-desktop__state-routineReplied__panel-closed__width-wide__fresh-none.light.png` |
| platform=desktop, state=routineAsks, panel=closed, width=wide, fresh=none | dark | `DeskBotChat/platform-desktop__state-routineAsks__panel-closed__width-wide__fresh-none.dark.png` |
| platform=desktop, state=routineAsks, panel=closed, width=wide, fresh=none | light | `DeskBotChat/platform-desktop__state-routineAsks__panel-closed__width-wide__fresh-none.light.png` |
| platform=desktop, state=routineFailed, panel=closed, width=wide, fresh=none | dark | `DeskBotChat/platform-desktop__state-routineFailed__panel-closed__width-wide__fresh-none.dark.png` |
| platform=desktop, state=routineFailed, panel=closed, width=wide, fresh=none | light | `DeskBotChat/platform-desktop__state-routineFailed__panel-closed__width-wide__fresh-none.light.png` |
| platform=desktop, state=mention, panel=closed, width=wide, fresh=none | dark | `DeskBotChat/platform-desktop__state-mention__panel-closed__width-wide__fresh-none.dark.png` |
| platform=desktop, state=mention, panel=closed, width=wide, fresh=none | light | `DeskBotChat/platform-desktop__state-mention__panel-closed__width-wide__fresh-none.light.png` |
| platform=desktop, state=botAnswered, panel=task, width=wide, fresh=none | dark | `DeskBotChat/platform-desktop__state-botAnswered__panel-task__width-wide__fresh-none.dark.png` |
| platform=desktop, state=botAnswered, panel=task, width=wide, fresh=none | light | `DeskBotChat/platform-desktop__state-botAnswered__panel-task__width-wide__fresh-none.light.png` |
| platform=web, state=first, panel=closed, width=wide, fresh=none | dark | `DeskBotChat/platform-web__state-first__panel-closed__width-wide__fresh-none.dark.png` |
| platform=web, state=first, panel=closed, width=wide, fresh=none | light | `DeskBotChat/platform-web__state-first__panel-closed__width-wide__fresh-none.light.png` |
| platform=web, state=working, panel=closed, width=wide, fresh=none | dark | `DeskBotChat/platform-web__state-working__panel-closed__width-wide__fresh-none.dark.png` |
| platform=web, state=working, panel=closed, width=wide, fresh=none | light | `DeskBotChat/platform-web__state-working__panel-closed__width-wide__fresh-none.light.png` |
| platform=web, state=tasksMixed, panel=closed, width=wide, fresh=none | dark | `DeskBotChat/platform-web__state-tasksMixed__panel-closed__width-wide__fresh-none.dark.png` |
| platform=web, state=tasksMixed, panel=closed, width=wide, fresh=none | light | `DeskBotChat/platform-web__state-tasksMixed__panel-closed__width-wide__fresh-none.light.png` |
| platform=web, state=tasksAway, panel=closed, width=wide, fresh=none | dark | `DeskBotChat/platform-web__state-tasksAway__panel-closed__width-wide__fresh-none.dark.png` |
| platform=web, state=tasksAway, panel=closed, width=wide, fresh=none | light | `DeskBotChat/platform-web__state-tasksAway__panel-closed__width-wide__fresh-none.light.png` |
| platform=web, state=botAsked, panel=closed, width=wide, fresh=none | dark | `DeskBotChat/platform-web__state-botAsked__panel-closed__width-wide__fresh-none.dark.png` |
| platform=web, state=botAsked, panel=closed, width=wide, fresh=none | light | `DeskBotChat/platform-web__state-botAsked__panel-closed__width-wide__fresh-none.light.png` |
| platform=web, state=botAnswered, panel=closed, width=wide, fresh=none | dark | `DeskBotChat/platform-web__state-botAnswered__panel-closed__width-wide__fresh-none.dark.png` |
| platform=web, state=botAnswered, panel=closed, width=wide, fresh=none | light | `DeskBotChat/platform-web__state-botAnswered__panel-closed__width-wide__fresh-none.light.png` |
| platform=web, state=botOffline, panel=closed, width=wide, fresh=none | dark | `DeskBotChat/platform-web__state-botOffline__panel-closed__width-wide__fresh-none.dark.png` |
| platform=web, state=botOffline, panel=closed, width=wide, fresh=none | light | `DeskBotChat/platform-web__state-botOffline__panel-closed__width-wide__fresh-none.light.png` |
| platform=web, state=fromBot, panel=closed, width=wide, fresh=none | dark | `DeskBotChat/platform-web__state-fromBot__panel-closed__width-wide__fresh-none.dark.png` |
| platform=web, state=fromBot, panel=closed, width=wide, fresh=none | light | `DeskBotChat/platform-web__state-fromBot__panel-closed__width-wide__fresh-none.light.png` |
| platform=web, state=routine, panel=closed, width=wide, fresh=none | dark | `DeskBotChat/platform-web__state-routine__panel-closed__width-wide__fresh-none.dark.png` |
| platform=web, state=routine, panel=closed, width=wide, fresh=none | light | `DeskBotChat/platform-web__state-routine__panel-closed__width-wide__fresh-none.light.png` |
| platform=web, state=routineOpen, panel=closed, width=wide, fresh=none | dark | `DeskBotChat/platform-web__state-routineOpen__panel-closed__width-wide__fresh-none.dark.png` |
| platform=web, state=routineOpen, panel=closed, width=wide, fresh=none | light | `DeskBotChat/platform-web__state-routineOpen__panel-closed__width-wide__fresh-none.light.png` |
| platform=web, state=routineWorking, panel=closed, width=wide, fresh=none | dark | `DeskBotChat/platform-web__state-routineWorking__panel-closed__width-wide__fresh-none.dark.png` |
| platform=web, state=routineWorking, panel=closed, width=wide, fresh=none | light | `DeskBotChat/platform-web__state-routineWorking__panel-closed__width-wide__fresh-none.light.png` |
| platform=web, state=routineReplied, panel=closed, width=wide, fresh=none | dark | `DeskBotChat/platform-web__state-routineReplied__panel-closed__width-wide__fresh-none.dark.png` |
| platform=web, state=routineReplied, panel=closed, width=wide, fresh=none | light | `DeskBotChat/platform-web__state-routineReplied__panel-closed__width-wide__fresh-none.light.png` |
| platform=web, state=routineAsks, panel=closed, width=wide, fresh=none | dark | `DeskBotChat/platform-web__state-routineAsks__panel-closed__width-wide__fresh-none.dark.png` |
| platform=web, state=routineAsks, panel=closed, width=wide, fresh=none | light | `DeskBotChat/platform-web__state-routineAsks__panel-closed__width-wide__fresh-none.light.png` |
| platform=web, state=routineFailed, panel=closed, width=wide, fresh=none | dark | `DeskBotChat/platform-web__state-routineFailed__panel-closed__width-wide__fresh-none.dark.png` |
| platform=web, state=routineFailed, panel=closed, width=wide, fresh=none | light | `DeskBotChat/platform-web__state-routineFailed__panel-closed__width-wide__fresh-none.light.png` |
| platform=web, state=mention, panel=closed, width=wide, fresh=none | dark | `DeskBotChat/platform-web__state-mention__panel-closed__width-wide__fresh-none.dark.png` |
| platform=web, state=mention, panel=closed, width=wide, fresh=none | light | `DeskBotChat/platform-web__state-mention__panel-closed__width-wide__fresh-none.light.png` |
| platform=web, state=botAnswered, panel=task, width=wide, fresh=none | dark | `DeskBotChat/platform-web__state-botAnswered__panel-task__width-wide__fresh-none.dark.png` |
| platform=web, state=botAnswered, panel=task, width=wide, fresh=none | light | `DeskBotChat/platform-web__state-botAnswered__panel-task__width-wide__fresh-none.light.png` |
| platform=desktop, state=routine, panel=routine, width=wide, fresh=none | dark | `DeskBotChat/platform-desktop__state-routine__panel-routine__width-wide__fresh-none.dark.png` |
| platform=desktop, state=routine, panel=routine, width=wide, fresh=none | light | `DeskBotChat/platform-desktop__state-routine__panel-routine__width-wide__fresh-none.light.png` |
| platform=desktop, state=routineOpen, panel=routine, width=wide, fresh=none | dark | `DeskBotChat/platform-desktop__state-routineOpen__panel-routine__width-wide__fresh-none.dark.png` |
| platform=desktop, state=routineOpen, panel=routine, width=wide, fresh=none | light | `DeskBotChat/platform-desktop__state-routineOpen__panel-routine__width-wide__fresh-none.light.png` |
| platform=desktop, state=routineWorking, panel=routine, width=wide, fresh=none | dark | `DeskBotChat/platform-desktop__state-routineWorking__panel-routine__width-wide__fresh-none.dark.png` |
| platform=desktop, state=routineWorking, panel=routine, width=wide, fresh=none | light | `DeskBotChat/platform-desktop__state-routineWorking__panel-routine__width-wide__fresh-none.light.png` |
| platform=desktop, state=routineReplied, panel=routine, width=wide, fresh=none | dark | `DeskBotChat/platform-desktop__state-routineReplied__panel-routine__width-wide__fresh-none.dark.png` |
| platform=desktop, state=routineReplied, panel=routine, width=wide, fresh=none | light | `DeskBotChat/platform-desktop__state-routineReplied__panel-routine__width-wide__fresh-none.light.png` |
| platform=desktop, state=routineAsks, panel=routine, width=wide, fresh=none | dark | `DeskBotChat/platform-desktop__state-routineAsks__panel-routine__width-wide__fresh-none.dark.png` |
| platform=desktop, state=routineAsks, panel=routine, width=wide, fresh=none | light | `DeskBotChat/platform-desktop__state-routineAsks__panel-routine__width-wide__fresh-none.light.png` |
| platform=desktop, state=routineFailed, panel=routine, width=wide, fresh=none | dark | `DeskBotChat/platform-desktop__state-routineFailed__panel-routine__width-wide__fresh-none.dark.png` |
| platform=desktop, state=routineFailed, panel=routine, width=wide, fresh=none | light | `DeskBotChat/platform-desktop__state-routineFailed__panel-routine__width-wide__fresh-none.light.png` |
| platform=desktop, state=routineOpen, panel=routine, width=narrow, fresh=none | dark | `DeskBotChat/platform-desktop__state-routineOpen__panel-routine__width-narrow__fresh-none.dark.png` |
| platform=desktop, state=routineOpen, panel=routine, width=narrow, fresh=none | light | `DeskBotChat/platform-desktop__state-routineOpen__panel-routine__width-narrow__fresh-none.light.png` |
| platform=web, state=routine, panel=routine, width=wide, fresh=none | dark | `DeskBotChat/platform-web__state-routine__panel-routine__width-wide__fresh-none.dark.png` |
| platform=web, state=routine, panel=routine, width=wide, fresh=none | light | `DeskBotChat/platform-web__state-routine__panel-routine__width-wide__fresh-none.light.png` |
| platform=web, state=routineOpen, panel=routine, width=wide, fresh=none | dark | `DeskBotChat/platform-web__state-routineOpen__panel-routine__width-wide__fresh-none.dark.png` |
| platform=web, state=routineOpen, panel=routine, width=wide, fresh=none | light | `DeskBotChat/platform-web__state-routineOpen__panel-routine__width-wide__fresh-none.light.png` |
| platform=web, state=routineWorking, panel=routine, width=wide, fresh=none | dark | `DeskBotChat/platform-web__state-routineWorking__panel-routine__width-wide__fresh-none.dark.png` |
| platform=web, state=routineWorking, panel=routine, width=wide, fresh=none | light | `DeskBotChat/platform-web__state-routineWorking__panel-routine__width-wide__fresh-none.light.png` |
| platform=web, state=routineReplied, panel=routine, width=wide, fresh=none | dark | `DeskBotChat/platform-web__state-routineReplied__panel-routine__width-wide__fresh-none.dark.png` |
| platform=web, state=routineReplied, panel=routine, width=wide, fresh=none | light | `DeskBotChat/platform-web__state-routineReplied__panel-routine__width-wide__fresh-none.light.png` |
| platform=web, state=routineAsks, panel=routine, width=wide, fresh=none | dark | `DeskBotChat/platform-web__state-routineAsks__panel-routine__width-wide__fresh-none.dark.png` |
| platform=web, state=routineAsks, panel=routine, width=wide, fresh=none | light | `DeskBotChat/platform-web__state-routineAsks__panel-routine__width-wide__fresh-none.light.png` |
| platform=web, state=routineFailed, panel=routine, width=wide, fresh=none | dark | `DeskBotChat/platform-web__state-routineFailed__panel-routine__width-wide__fresh-none.dark.png` |
| platform=web, state=routineFailed, panel=routine, width=wide, fresh=none | light | `DeskBotChat/platform-web__state-routineFailed__panel-routine__width-wide__fresh-none.light.png` |
| platform=web, state=routineOpen, panel=routine, width=narrow, fresh=none | dark | `DeskBotChat/platform-web__state-routineOpen__panel-routine__width-narrow__fresh-none.dark.png` |
| platform=web, state=routineOpen, panel=routine, width=narrow, fresh=none | light | `DeskBotChat/platform-web__state-routineOpen__panel-routine__width-narrow__fresh-none.light.png` |
| platform=desktop, state=newBot, panel=closed, width=wide, fresh=none | dark | `DeskBotChat/platform-desktop__state-newBot__panel-closed__width-wide__fresh-none.dark.png` |
| platform=desktop, state=newBot, panel=closed, width=wide, fresh=none | light | `DeskBotChat/platform-desktop__state-newBot__panel-closed__width-wide__fresh-none.light.png` |
| platform=desktop, state=newBotMade, panel=closed, width=wide, fresh=none | dark | `DeskBotChat/platform-desktop__state-newBotMade__panel-closed__width-wide__fresh-none.dark.png` |
| platform=desktop, state=newBotMade, panel=closed, width=wide, fresh=none | light | `DeskBotChat/platform-desktop__state-newBotMade__panel-closed__width-wide__fresh-none.light.png` |
| platform=desktop, state=newBotOpened, panel=closed, width=wide, fresh=none | dark | `DeskBotChat/platform-desktop__state-newBotOpened__panel-closed__width-wide__fresh-none.dark.png` |
| platform=desktop, state=newBotOpened, panel=closed, width=wide, fresh=none | light | `DeskBotChat/platform-desktop__state-newBotOpened__panel-closed__width-wide__fresh-none.light.png` |
| platform=web, state=newBot, panel=closed, width=wide, fresh=none | dark | `DeskBotChat/platform-web__state-newBot__panel-closed__width-wide__fresh-none.dark.png` |
| platform=web, state=newBot, panel=closed, width=wide, fresh=none | light | `DeskBotChat/platform-web__state-newBot__panel-closed__width-wide__fresh-none.light.png` |
| platform=web, state=newBotMade, panel=closed, width=wide, fresh=none | dark | `DeskBotChat/platform-web__state-newBotMade__panel-closed__width-wide__fresh-none.dark.png` |
| platform=web, state=newBotMade, panel=closed, width=wide, fresh=none | light | `DeskBotChat/platform-web__state-newBotMade__panel-closed__width-wide__fresh-none.light.png` |
| platform=web, state=newBotOpened, panel=closed, width=wide, fresh=none | dark | `DeskBotChat/platform-web__state-newBotOpened__panel-closed__width-wide__fresh-none.dark.png` |
| platform=web, state=newBotOpened, panel=closed, width=wide, fresh=none | light | `DeskBotChat/platform-web__state-newBotOpened__panel-closed__width-wide__fresh-none.light.png` |
| platform=desktop, state=guardrail, panel=conversationsOne, width=wide, fresh=none | dark | `DeskBotChat/platform-desktop__state-guardrail__panel-conversationsOne__width-wide__fresh-none.dark.png` |
| platform=desktop, state=guardrail, panel=conversationsOne, width=wide, fresh=none | light | `DeskBotChat/platform-desktop__state-guardrail__panel-conversationsOne__width-wide__fresh-none.light.png` |
| platform=desktop, state=guardrail, panel=conversations, width=wide, fresh=none | dark | `DeskBotChat/platform-desktop__state-guardrail__panel-conversations__width-wide__fresh-none.dark.png` |
| platform=desktop, state=guardrail, panel=conversations, width=wide, fresh=none | light | `DeskBotChat/platform-desktop__state-guardrail__panel-conversations__width-wide__fresh-none.light.png` |
| platform=desktop, state=guardrail, panel=conversationsArchived, width=wide, fresh=none | dark | `DeskBotChat/platform-desktop__state-guardrail__panel-conversationsArchived__width-wide__fresh-none.dark.png` |
| platform=desktop, state=guardrail, panel=conversationsArchived, width=wide, fresh=none | light | `DeskBotChat/platform-desktop__state-guardrail__panel-conversationsArchived__width-wide__fresh-none.light.png` |
| platform=desktop, state=unread, panel=closed, width=wide, fresh=none | dark | `DeskBotChat/platform-desktop__state-unread__panel-closed__width-wide__fresh-none.dark.png` |
| platform=desktop, state=unread, panel=closed, width=wide, fresh=none | light | `DeskBotChat/platform-desktop__state-unread__panel-closed__width-wide__fresh-none.light.png` |
| platform=desktop, state=unread, panel=conversationsUnread, width=wide, fresh=none | dark | `DeskBotChat/platform-desktop__state-unread__panel-conversationsUnread__width-wide__fresh-none.dark.png` |
| platform=desktop, state=unread, panel=conversationsUnread, width=wide, fresh=none | light | `DeskBotChat/platform-desktop__state-unread__panel-conversationsUnread__width-wide__fresh-none.light.png` |
| platform=desktop, state=new, panel=conversations, width=wide, fresh=none | dark | `DeskBotChat/platform-desktop__state-new__panel-conversations__width-wide__fresh-none.dark.png` |
| platform=desktop, state=new, panel=conversations, width=wide, fresh=none | light | `DeskBotChat/platform-desktop__state-new__panel-conversations__width-wide__fresh-none.light.png` |
| platform=desktop, state=side, panel=conversations, width=wide, fresh=none | dark | `DeskBotChat/platform-desktop__state-side__panel-conversations__width-wide__fresh-none.dark.png` |
| platform=desktop, state=side, panel=conversations, width=wide, fresh=none | light | `DeskBotChat/platform-desktop__state-side__panel-conversations__width-wide__fresh-none.light.png` |
| platform=desktop, state=sideWaits, panel=conversations, width=wide, fresh=none | dark | `DeskBotChat/platform-desktop__state-sideWaits__panel-conversations__width-wide__fresh-none.dark.png` |
| platform=desktop, state=sideWaits, panel=conversations, width=wide, fresh=none | light | `DeskBotChat/platform-desktop__state-sideWaits__panel-conversations__width-wide__fresh-none.light.png` |
| platform=desktop, state=sideArchived, panel=conversations, width=wide, fresh=none | dark | `DeskBotChat/platform-desktop__state-sideArchived__panel-conversations__width-wide__fresh-none.dark.png` |
| platform=desktop, state=sideArchived, panel=conversations, width=wide, fresh=none | light | `DeskBotChat/platform-desktop__state-sideArchived__panel-conversations__width-wide__fresh-none.light.png` |
| platform=desktop, state=sideDelete, panel=conversations, width=wide, fresh=none | dark | `DeskBotChat/platform-desktop__state-sideDelete__panel-conversations__width-wide__fresh-none.dark.png` |
| platform=desktop, state=sideDelete, panel=conversations, width=wide, fresh=none | light | `DeskBotChat/platform-desktop__state-sideDelete__panel-conversations__width-wide__fresh-none.light.png` |
| platform=desktop, state=new, panel=closed, width=wide, fresh=none | dark | `DeskBotChat/platform-desktop__state-new__panel-closed__width-wide__fresh-none.dark.png` |
| platform=desktop, state=new, panel=closed, width=wide, fresh=none | light | `DeskBotChat/platform-desktop__state-new__panel-closed__width-wide__fresh-none.light.png` |
| platform=desktop, state=side, panel=closed, width=wide, fresh=none | dark | `DeskBotChat/platform-desktop__state-side__panel-closed__width-wide__fresh-none.dark.png` |
| platform=desktop, state=side, panel=closed, width=wide, fresh=none | light | `DeskBotChat/platform-desktop__state-side__panel-closed__width-wide__fresh-none.light.png` |
| platform=desktop, state=sideMenu, panel=closed, width=wide, fresh=none | dark | `DeskBotChat/platform-desktop__state-sideMenu__panel-closed__width-wide__fresh-none.dark.png` |
| platform=desktop, state=sideMenu, panel=closed, width=wide, fresh=none | light | `DeskBotChat/platform-desktop__state-sideMenu__panel-closed__width-wide__fresh-none.light.png` |
| platform=desktop, state=sideRename, panel=closed, width=wide, fresh=none | dark | `DeskBotChat/platform-desktop__state-sideRename__panel-closed__width-wide__fresh-none.dark.png` |
| platform=desktop, state=sideRename, panel=closed, width=wide, fresh=none | light | `DeskBotChat/platform-desktop__state-sideRename__panel-closed__width-wide__fresh-none.light.png` |
| platform=desktop, state=side, panel=conversationsMenu, width=wide, fresh=none | dark | `DeskBotChat/platform-desktop__state-side__panel-conversationsMenu__width-wide__fresh-none.dark.png` |
| platform=desktop, state=side, panel=conversationsMenu, width=wide, fresh=none | light | `DeskBotChat/platform-desktop__state-side__panel-conversationsMenu__width-wide__fresh-none.light.png` |
| platform=desktop, state=side, panel=conversationsRename, width=wide, fresh=none | dark | `DeskBotChat/platform-desktop__state-side__panel-conversationsRename__width-wide__fresh-none.dark.png` |
| platform=desktop, state=side, panel=conversationsRename, width=wide, fresh=none | light | `DeskBotChat/platform-desktop__state-side__panel-conversationsRename__width-wide__fresh-none.light.png` |
| platform=desktop, state=side, panel=closed, width=narrow, fresh=none | dark | `DeskBotChat/platform-desktop__state-side__panel-closed__width-narrow__fresh-none.dark.png` |
| platform=desktop, state=side, panel=closed, width=narrow, fresh=none | light | `DeskBotChat/platform-desktop__state-side__panel-closed__width-narrow__fresh-none.light.png` |
| platform=desktop, state=side, panel=conversations, width=narrow, fresh=none | dark | `DeskBotChat/platform-desktop__state-side__panel-conversations__width-narrow__fresh-none.dark.png` |
| platform=desktop, state=side, panel=conversations, width=narrow, fresh=none | light | `DeskBotChat/platform-desktop__state-side__panel-conversations__width-narrow__fresh-none.light.png` |
| platform=web, state=guardrail, panel=conversationsOne, width=wide, fresh=none | dark | `DeskBotChat/platform-web__state-guardrail__panel-conversationsOne__width-wide__fresh-none.dark.png` |
| platform=web, state=guardrail, panel=conversationsOne, width=wide, fresh=none | light | `DeskBotChat/platform-web__state-guardrail__panel-conversationsOne__width-wide__fresh-none.light.png` |
| platform=web, state=guardrail, panel=conversations, width=wide, fresh=none | dark | `DeskBotChat/platform-web__state-guardrail__panel-conversations__width-wide__fresh-none.dark.png` |
| platform=web, state=guardrail, panel=conversations, width=wide, fresh=none | light | `DeskBotChat/platform-web__state-guardrail__panel-conversations__width-wide__fresh-none.light.png` |
| platform=web, state=guardrail, panel=conversationsArchived, width=wide, fresh=none | dark | `DeskBotChat/platform-web__state-guardrail__panel-conversationsArchived__width-wide__fresh-none.dark.png` |
| platform=web, state=guardrail, panel=conversationsArchived, width=wide, fresh=none | light | `DeskBotChat/platform-web__state-guardrail__panel-conversationsArchived__width-wide__fresh-none.light.png` |
| platform=web, state=unread, panel=closed, width=wide, fresh=none | dark | `DeskBotChat/platform-web__state-unread__panel-closed__width-wide__fresh-none.dark.png` |
| platform=web, state=unread, panel=closed, width=wide, fresh=none | light | `DeskBotChat/platform-web__state-unread__panel-closed__width-wide__fresh-none.light.png` |
| platform=web, state=unread, panel=conversationsUnread, width=wide, fresh=none | dark | `DeskBotChat/platform-web__state-unread__panel-conversationsUnread__width-wide__fresh-none.dark.png` |
| platform=web, state=unread, panel=conversationsUnread, width=wide, fresh=none | light | `DeskBotChat/platform-web__state-unread__panel-conversationsUnread__width-wide__fresh-none.light.png` |
| platform=web, state=new, panel=conversations, width=wide, fresh=none | dark | `DeskBotChat/platform-web__state-new__panel-conversations__width-wide__fresh-none.dark.png` |
| platform=web, state=new, panel=conversations, width=wide, fresh=none | light | `DeskBotChat/platform-web__state-new__panel-conversations__width-wide__fresh-none.light.png` |
| platform=web, state=side, panel=conversations, width=wide, fresh=none | dark | `DeskBotChat/platform-web__state-side__panel-conversations__width-wide__fresh-none.dark.png` |
| platform=web, state=side, panel=conversations, width=wide, fresh=none | light | `DeskBotChat/platform-web__state-side__panel-conversations__width-wide__fresh-none.light.png` |
| platform=web, state=sideWaits, panel=conversations, width=wide, fresh=none | dark | `DeskBotChat/platform-web__state-sideWaits__panel-conversations__width-wide__fresh-none.dark.png` |
| platform=web, state=sideWaits, panel=conversations, width=wide, fresh=none | light | `DeskBotChat/platform-web__state-sideWaits__panel-conversations__width-wide__fresh-none.light.png` |
| platform=web, state=sideArchived, panel=conversations, width=wide, fresh=none | dark | `DeskBotChat/platform-web__state-sideArchived__panel-conversations__width-wide__fresh-none.dark.png` |
| platform=web, state=sideArchived, panel=conversations, width=wide, fresh=none | light | `DeskBotChat/platform-web__state-sideArchived__panel-conversations__width-wide__fresh-none.light.png` |
| platform=web, state=sideDelete, panel=conversations, width=wide, fresh=none | dark | `DeskBotChat/platform-web__state-sideDelete__panel-conversations__width-wide__fresh-none.dark.png` |
| platform=web, state=sideDelete, panel=conversations, width=wide, fresh=none | light | `DeskBotChat/platform-web__state-sideDelete__panel-conversations__width-wide__fresh-none.light.png` |
| platform=web, state=new, panel=closed, width=wide, fresh=none | dark | `DeskBotChat/platform-web__state-new__panel-closed__width-wide__fresh-none.dark.png` |
| platform=web, state=new, panel=closed, width=wide, fresh=none | light | `DeskBotChat/platform-web__state-new__panel-closed__width-wide__fresh-none.light.png` |
| platform=web, state=side, panel=closed, width=wide, fresh=none | dark | `DeskBotChat/platform-web__state-side__panel-closed__width-wide__fresh-none.dark.png` |
| platform=web, state=side, panel=closed, width=wide, fresh=none | light | `DeskBotChat/platform-web__state-side__panel-closed__width-wide__fresh-none.light.png` |
| platform=web, state=sideMenu, panel=closed, width=wide, fresh=none | dark | `DeskBotChat/platform-web__state-sideMenu__panel-closed__width-wide__fresh-none.dark.png` |
| platform=web, state=sideMenu, panel=closed, width=wide, fresh=none | light | `DeskBotChat/platform-web__state-sideMenu__panel-closed__width-wide__fresh-none.light.png` |
| platform=web, state=sideRename, panel=closed, width=wide, fresh=none | dark | `DeskBotChat/platform-web__state-sideRename__panel-closed__width-wide__fresh-none.dark.png` |
| platform=web, state=sideRename, panel=closed, width=wide, fresh=none | light | `DeskBotChat/platform-web__state-sideRename__panel-closed__width-wide__fresh-none.light.png` |
| platform=web, state=side, panel=conversationsMenu, width=wide, fresh=none | dark | `DeskBotChat/platform-web__state-side__panel-conversationsMenu__width-wide__fresh-none.dark.png` |
| platform=web, state=side, panel=conversationsMenu, width=wide, fresh=none | light | `DeskBotChat/platform-web__state-side__panel-conversationsMenu__width-wide__fresh-none.light.png` |
| platform=web, state=side, panel=conversationsRename, width=wide, fresh=none | dark | `DeskBotChat/platform-web__state-side__panel-conversationsRename__width-wide__fresh-none.dark.png` |
| platform=web, state=side, panel=conversationsRename, width=wide, fresh=none | light | `DeskBotChat/platform-web__state-side__panel-conversationsRename__width-wide__fresh-none.light.png` |
| platform=web, state=side, panel=closed, width=narrow, fresh=none | dark | `DeskBotChat/platform-web__state-side__panel-closed__width-narrow__fresh-none.dark.png` |
| platform=web, state=side, panel=closed, width=narrow, fresh=none | light | `DeskBotChat/platform-web__state-side__panel-closed__width-narrow__fresh-none.light.png` |
| platform=web, state=side, panel=conversations, width=narrow, fresh=none | dark | `DeskBotChat/platform-web__state-side__panel-conversations__width-narrow__fresh-none.dark.png` |
| platform=web, state=side, panel=conversations, width=narrow, fresh=none | light | `DeskBotChat/platform-web__state-side__panel-conversations__width-narrow__fresh-none.light.png` |
| platform=web, state=guardrail, panel=tasks, width=narrow | dark | `DeskBotChat/platform-web__state-guardrail__panel-tasks__width-narrow.dark.png` |
| platform=web, state=guardrail, panel=tasks, width=narrow | light | `DeskBotChat/platform-web__state-guardrail__panel-tasks__width-narrow.light.png` |
| platform=desktop, state=guardrail, panel=about, width=wide, fresh=none | dark | `DeskBotChat/platform-desktop__state-guardrail__panel-about__width-wide__fresh-none.dark.png` |
| platform=desktop, state=guardrail, panel=about, width=wide, fresh=none | light | `DeskBotChat/platform-desktop__state-guardrail__panel-about__width-wide__fresh-none.light.png` |
| platform=desktop, state=remembered, panel=about, width=wide, fresh=none | dark | `DeskBotChat/platform-desktop__state-remembered__panel-about__width-wide__fresh-none.dark.png` |
| platform=desktop, state=remembered, panel=about, width=wide, fresh=none | light | `DeskBotChat/platform-desktop__state-remembered__panel-about__width-wide__fresh-none.light.png` |
| platform=desktop, state=remembered, panel=closed, width=wide, fresh=none | dark | `DeskBotChat/platform-desktop__state-remembered__panel-closed__width-wide__fresh-none.dark.png` |
| platform=desktop, state=remembered, panel=closed, width=wide, fresh=none | light | `DeskBotChat/platform-desktop__state-remembered__panel-closed__width-wide__fresh-none.light.png` |
| platform=desktop, state=madeRoutine, panel=closed, width=wide, fresh=none | dark | `DeskBotChat/platform-desktop__state-madeRoutine__panel-closed__width-wide__fresh-none.dark.png` |
| platform=desktop, state=madeRoutine, panel=closed, width=wide, fresh=none | light | `DeskBotChat/platform-desktop__state-madeRoutine__panel-closed__width-wide__fresh-none.light.png` |
| platform=web, state=guardrail, panel=about, width=wide, fresh=none | dark | `DeskBotChat/platform-web__state-guardrail__panel-about__width-wide__fresh-none.dark.png` |
| platform=web, state=guardrail, panel=about, width=wide, fresh=none | light | `DeskBotChat/platform-web__state-guardrail__panel-about__width-wide__fresh-none.light.png` |
| platform=web, state=remembered, panel=about, width=wide, fresh=none | dark | `DeskBotChat/platform-web__state-remembered__panel-about__width-wide__fresh-none.dark.png` |
| platform=web, state=remembered, panel=about, width=wide, fresh=none | light | `DeskBotChat/platform-web__state-remembered__panel-about__width-wide__fresh-none.light.png` |
| platform=web, state=remembered, panel=closed, width=wide, fresh=none | dark | `DeskBotChat/platform-web__state-remembered__panel-closed__width-wide__fresh-none.dark.png` |
| platform=web, state=remembered, panel=closed, width=wide, fresh=none | light | `DeskBotChat/platform-web__state-remembered__panel-closed__width-wide__fresh-none.light.png` |
| platform=web, state=madeRoutine, panel=closed, width=wide, fresh=none | dark | `DeskBotChat/platform-web__state-madeRoutine__panel-closed__width-wide__fresh-none.dark.png` |
| platform=web, state=madeRoutine, panel=closed, width=wide, fresh=none | light | `DeskBotChat/platform-web__state-madeRoutine__panel-closed__width-wide__fresh-none.light.png` |
| platform=desktop, state=projectAsked, panel=closed, width=wide, fresh=none | dark | `DeskBotChat/platform-desktop__state-projectAsked__panel-closed__width-wide__fresh-none.dark.png` |
| platform=desktop, state=projectAsked, panel=closed, width=wide, fresh=none | light | `DeskBotChat/platform-desktop__state-projectAsked__panel-closed__width-wide__fresh-none.light.png` |
| platform=desktop, state=projectAsked, panel=tasksProjects, width=wide, fresh=none | dark | `DeskBotChat/platform-desktop__state-projectAsked__panel-tasksProjects__width-wide__fresh-none.dark.png` |
| platform=desktop, state=projectAsked, panel=tasksProjects, width=wide, fresh=none | light | `DeskBotChat/platform-desktop__state-projectAsked__panel-tasksProjects__width-wide__fresh-none.light.png` |
| platform=desktop, state=sent, panel=closed, width=wide, fresh=none | dark | `DeskBotChat/platform-desktop__state-sent__panel-closed__width-wide__fresh-none.dark.png` |
| platform=desktop, state=sent, panel=closed, width=wide, fresh=none | light | `DeskBotChat/platform-desktop__state-sent__panel-closed__width-wide__fresh-none.light.png` |
| platform=desktop, state=seen, panel=closed, width=wide, fresh=none | dark | `DeskBotChat/platform-desktop__state-seen__panel-closed__width-wide__fresh-none.dark.png` |
| platform=desktop, state=seen, panel=closed, width=wide, fresh=none | light | `DeskBotChat/platform-desktop__state-seen__panel-closed__width-wide__fresh-none.light.png` |
| platform=desktop, state=next, panel=closed, width=wide, fresh=none | dark | `DeskBotChat/platform-desktop__state-next__panel-closed__width-wide__fresh-none.dark.png` |
| platform=desktop, state=next, panel=closed, width=wide, fresh=none | light | `DeskBotChat/platform-desktop__state-next__panel-closed__width-wide__fresh-none.light.png` |
| platform=desktop, state=messageNotSent, panel=closed, width=wide, fresh=none | dark | `DeskBotChat/platform-desktop__state-messageNotSent__panel-closed__width-wide__fresh-none.dark.png` |
| platform=desktop, state=messageNotSent, panel=closed, width=wide, fresh=none | light | `DeskBotChat/platform-desktop__state-messageNotSent__panel-closed__width-wide__fresh-none.light.png` |
| platform=desktop, state=thinking, panel=closed, width=wide, fresh=none | dark | `DeskBotChat/platform-desktop__state-thinking__panel-closed__width-wide__fresh-none.dark.png` |
| platform=desktop, state=thinking, panel=closed, width=wide, fresh=none | light | `DeskBotChat/platform-desktop__state-thinking__panel-closed__width-wide__fresh-none.light.png` |
| platform=desktop, state=progress, panel=closed, width=wide, fresh=none | dark | `DeskBotChat/platform-desktop__state-progress__panel-closed__width-wide__fresh-none.dark.png` |
| platform=desktop, state=progress, panel=closed, width=wide, fresh=none | light | `DeskBotChat/platform-desktop__state-progress__panel-closed__width-wide__fresh-none.light.png` |
| platform=desktop, state=writing, panel=closed, width=wide, fresh=none | dark | `DeskBotChat/platform-desktop__state-writing__panel-closed__width-wide__fresh-none.dark.png` |
| platform=desktop, state=writing, panel=closed, width=wide, fresh=none | light | `DeskBotChat/platform-desktop__state-writing__panel-closed__width-wide__fresh-none.light.png` |
| platform=desktop, state=stopped, panel=closed, width=wide, fresh=none | dark | `DeskBotChat/platform-desktop__state-stopped__panel-closed__width-wide__fresh-none.dark.png` |
| platform=desktop, state=stopped, panel=closed, width=wide, fresh=none | light | `DeskBotChat/platform-desktop__state-stopped__panel-closed__width-wide__fresh-none.light.png` |
| platform=desktop, state=withdrawn, panel=closed, width=wide, fresh=none | dark | `DeskBotChat/platform-desktop__state-withdrawn__panel-closed__width-wide__fresh-none.dark.png` |
| platform=desktop, state=withdrawn, panel=closed, width=wide, fresh=none | light | `DeskBotChat/platform-desktop__state-withdrawn__panel-closed__width-wide__fresh-none.light.png` |
| platform=desktop, state=turnWaits, panel=closed, width=wide, fresh=none | dark | `DeskBotChat/platform-desktop__state-turnWaits__panel-closed__width-wide__fresh-none.dark.png` |
| platform=desktop, state=turnWaits, panel=closed, width=wide, fresh=none | light | `DeskBotChat/platform-desktop__state-turnWaits__panel-closed__width-wide__fresh-none.light.png` |
| platform=desktop, state=limitBefore, panel=closed, width=wide, fresh=none | dark | `DeskBotChat/platform-desktop__state-limitBefore__panel-closed__width-wide__fresh-none.dark.png` |
| platform=desktop, state=limitBefore, panel=closed, width=wide, fresh=none | light | `DeskBotChat/platform-desktop__state-limitBefore__panel-closed__width-wide__fresh-none.light.png` |
| platform=desktop, state=waitSeveral, panel=closed, width=wide, fresh=none | dark | `DeskBotChat/platform-desktop__state-waitSeveral__panel-closed__width-wide__fresh-none.dark.png` |
| platform=desktop, state=waitSeveral, panel=closed, width=wide, fresh=none | light | `DeskBotChat/platform-desktop__state-waitSeveral__panel-closed__width-wide__fresh-none.light.png` |
| platform=desktop, state=waitEdit, panel=closed, width=wide, fresh=none | dark | `DeskBotChat/platform-desktop__state-waitEdit__panel-closed__width-wide__fresh-none.dark.png` |
| platform=desktop, state=waitEdit, panel=closed, width=wide, fresh=none | light | `DeskBotChat/platform-desktop__state-waitEdit__panel-closed__width-wide__fresh-none.light.png` |
| platform=desktop, state=waitCanceled, panel=closed, width=wide, fresh=none | dark | `DeskBotChat/platform-desktop__state-waitCanceled__panel-closed__width-wide__fresh-none.dark.png` |
| platform=desktop, state=waitCanceled, panel=closed, width=wide, fresh=none | light | `DeskBotChat/platform-desktop__state-waitCanceled__panel-closed__width-wide__fresh-none.light.png` |
| platform=desktop, state=offlineBefore, panel=closed, width=wide, fresh=none | dark | `DeskBotChat/platform-desktop__state-offlineBefore__panel-closed__width-wide__fresh-none.dark.png` |
| platform=desktop, state=offlineBefore, panel=closed, width=wide, fresh=none | light | `DeskBotChat/platform-desktop__state-offlineBefore__panel-closed__width-wide__fresh-none.light.png` |
| platform=desktop, state=stillWanted, panel=closed, width=wide, fresh=none | dark | `DeskBotChat/platform-desktop__state-stillWanted__panel-closed__width-wide__fresh-none.dark.png` |
| platform=desktop, state=stillWanted, panel=closed, width=wide, fresh=none | light | `DeskBotChat/platform-desktop__state-stillWanted__panel-closed__width-wide__fresh-none.light.png` |
| platform=desktop, state=summaryFailed, panel=closed, width=wide, fresh=none | dark | `DeskBotChat/platform-desktop__state-summaryFailed__panel-closed__width-wide__fresh-none.dark.png` |
| platform=desktop, state=summaryFailed, panel=closed, width=wide, fresh=none | light | `DeskBotChat/platform-desktop__state-summaryFailed__panel-closed__width-wide__fresh-none.light.png` |
| platform=desktop, state=full, panel=closed, width=wide, fresh=none | dark | `DeskBotChat/platform-desktop__state-full__panel-closed__width-wide__fresh-none.dark.png` |
| platform=desktop, state=full, panel=closed, width=wide, fresh=none | light | `DeskBotChat/platform-desktop__state-full__panel-closed__width-wide__fresh-none.light.png` |
| platform=desktop, state=corrected, panel=closed, width=wide, fresh=none | dark | `DeskBotChat/platform-desktop__state-corrected__panel-closed__width-wide__fresh-none.dark.png` |
| platform=desktop, state=corrected, panel=closed, width=wide, fresh=none | light | `DeskBotChat/platform-desktop__state-corrected__panel-closed__width-wide__fresh-none.light.png` |
| platform=desktop, state=forgot, panel=closed, width=wide, fresh=none | dark | `DeskBotChat/platform-desktop__state-forgot__panel-closed__width-wide__fresh-none.dark.png` |
| platform=desktop, state=forgot, panel=closed, width=wide, fresh=none | light | `DeskBotChat/platform-desktop__state-forgot__panel-closed__width-wide__fresh-none.light.png` |
| platform=desktop, state=withdrawn, panel=closed, width=narrow, fresh=none | dark | `DeskBotChat/platform-desktop__state-withdrawn__panel-closed__width-narrow__fresh-none.dark.png` |
| platform=desktop, state=withdrawn, panel=closed, width=narrow, fresh=none | light | `DeskBotChat/platform-desktop__state-withdrawn__panel-closed__width-narrow__fresh-none.light.png` |
| platform=desktop, state=turnWaits, panel=closed, width=narrow, fresh=none | dark | `DeskBotChat/platform-desktop__state-turnWaits__panel-closed__width-narrow__fresh-none.dark.png` |
| platform=desktop, state=turnWaits, panel=closed, width=narrow, fresh=none | light | `DeskBotChat/platform-desktop__state-turnWaits__panel-closed__width-narrow__fresh-none.light.png` |
| platform=desktop, state=waitSeveral, panel=closed, width=narrow, fresh=none | dark | `DeskBotChat/platform-desktop__state-waitSeveral__panel-closed__width-narrow__fresh-none.dark.png` |
| platform=desktop, state=waitSeveral, panel=closed, width=narrow, fresh=none | light | `DeskBotChat/platform-desktop__state-waitSeveral__panel-closed__width-narrow__fresh-none.light.png` |
| platform=desktop, state=stillWanted, panel=closed, width=narrow, fresh=none | dark | `DeskBotChat/platform-desktop__state-stillWanted__panel-closed__width-narrow__fresh-none.dark.png` |
| platform=desktop, state=stillWanted, panel=closed, width=narrow, fresh=none | light | `DeskBotChat/platform-desktop__state-stillWanted__panel-closed__width-narrow__fresh-none.light.png` |
| platform=desktop, state=full, panel=closed, width=narrow, fresh=none | dark | `DeskBotChat/platform-desktop__state-full__panel-closed__width-narrow__fresh-none.dark.png` |
| platform=desktop, state=full, panel=closed, width=narrow, fresh=none | light | `DeskBotChat/platform-desktop__state-full__panel-closed__width-narrow__fresh-none.light.png` |
| platform=desktop, state=corrected, panel=closed, width=narrow, fresh=none | dark | `DeskBotChat/platform-desktop__state-corrected__panel-closed__width-narrow__fresh-none.dark.png` |
| platform=desktop, state=corrected, panel=closed, width=narrow, fresh=none | light | `DeskBotChat/platform-desktop__state-corrected__panel-closed__width-narrow__fresh-none.light.png` |
| platform=web, state=sent, panel=closed, width=wide, fresh=none | dark | `DeskBotChat/platform-web__state-sent__panel-closed__width-wide__fresh-none.dark.png` |
| platform=web, state=sent, panel=closed, width=wide, fresh=none | light | `DeskBotChat/platform-web__state-sent__panel-closed__width-wide__fresh-none.light.png` |
| platform=web, state=seen, panel=closed, width=wide, fresh=none | dark | `DeskBotChat/platform-web__state-seen__panel-closed__width-wide__fresh-none.dark.png` |
| platform=web, state=seen, panel=closed, width=wide, fresh=none | light | `DeskBotChat/platform-web__state-seen__panel-closed__width-wide__fresh-none.light.png` |
| platform=web, state=next, panel=closed, width=wide, fresh=none | dark | `DeskBotChat/platform-web__state-next__panel-closed__width-wide__fresh-none.dark.png` |
| platform=web, state=next, panel=closed, width=wide, fresh=none | light | `DeskBotChat/platform-web__state-next__panel-closed__width-wide__fresh-none.light.png` |
| platform=web, state=messageNotSent, panel=closed, width=wide, fresh=none | dark | `DeskBotChat/platform-web__state-messageNotSent__panel-closed__width-wide__fresh-none.dark.png` |
| platform=web, state=messageNotSent, panel=closed, width=wide, fresh=none | light | `DeskBotChat/platform-web__state-messageNotSent__panel-closed__width-wide__fresh-none.light.png` |
| platform=web, state=thinking, panel=closed, width=wide, fresh=none | dark | `DeskBotChat/platform-web__state-thinking__panel-closed__width-wide__fresh-none.dark.png` |
| platform=web, state=thinking, panel=closed, width=wide, fresh=none | light | `DeskBotChat/platform-web__state-thinking__panel-closed__width-wide__fresh-none.light.png` |
| platform=web, state=progress, panel=closed, width=wide, fresh=none | dark | `DeskBotChat/platform-web__state-progress__panel-closed__width-wide__fresh-none.dark.png` |
| platform=web, state=progress, panel=closed, width=wide, fresh=none | light | `DeskBotChat/platform-web__state-progress__panel-closed__width-wide__fresh-none.light.png` |
| platform=web, state=writing, panel=closed, width=wide, fresh=none | dark | `DeskBotChat/platform-web__state-writing__panel-closed__width-wide__fresh-none.dark.png` |
| platform=web, state=writing, panel=closed, width=wide, fresh=none | light | `DeskBotChat/platform-web__state-writing__panel-closed__width-wide__fresh-none.light.png` |
| platform=web, state=stopped, panel=closed, width=wide, fresh=none | dark | `DeskBotChat/platform-web__state-stopped__panel-closed__width-wide__fresh-none.dark.png` |
| platform=web, state=stopped, panel=closed, width=wide, fresh=none | light | `DeskBotChat/platform-web__state-stopped__panel-closed__width-wide__fresh-none.light.png` |
| platform=web, state=withdrawn, panel=closed, width=wide, fresh=none | dark | `DeskBotChat/platform-web__state-withdrawn__panel-closed__width-wide__fresh-none.dark.png` |
| platform=web, state=withdrawn, panel=closed, width=wide, fresh=none | light | `DeskBotChat/platform-web__state-withdrawn__panel-closed__width-wide__fresh-none.light.png` |
| platform=web, state=turnWaits, panel=closed, width=wide, fresh=none | dark | `DeskBotChat/platform-web__state-turnWaits__panel-closed__width-wide__fresh-none.dark.png` |
| platform=web, state=turnWaits, panel=closed, width=wide, fresh=none | light | `DeskBotChat/platform-web__state-turnWaits__panel-closed__width-wide__fresh-none.light.png` |
| platform=web, state=limitBefore, panel=closed, width=wide, fresh=none | dark | `DeskBotChat/platform-web__state-limitBefore__panel-closed__width-wide__fresh-none.dark.png` |
| platform=web, state=limitBefore, panel=closed, width=wide, fresh=none | light | `DeskBotChat/platform-web__state-limitBefore__panel-closed__width-wide__fresh-none.light.png` |
| platform=web, state=waitSeveral, panel=closed, width=wide, fresh=none | dark | `DeskBotChat/platform-web__state-waitSeveral__panel-closed__width-wide__fresh-none.dark.png` |
| platform=web, state=waitSeveral, panel=closed, width=wide, fresh=none | light | `DeskBotChat/platform-web__state-waitSeveral__panel-closed__width-wide__fresh-none.light.png` |
| platform=web, state=waitEdit, panel=closed, width=wide, fresh=none | dark | `DeskBotChat/platform-web__state-waitEdit__panel-closed__width-wide__fresh-none.dark.png` |
| platform=web, state=waitEdit, panel=closed, width=wide, fresh=none | light | `DeskBotChat/platform-web__state-waitEdit__panel-closed__width-wide__fresh-none.light.png` |
| platform=web, state=waitCanceled, panel=closed, width=wide, fresh=none | dark | `DeskBotChat/platform-web__state-waitCanceled__panel-closed__width-wide__fresh-none.dark.png` |
| platform=web, state=waitCanceled, panel=closed, width=wide, fresh=none | light | `DeskBotChat/platform-web__state-waitCanceled__panel-closed__width-wide__fresh-none.light.png` |
| platform=web, state=offlineBefore, panel=closed, width=wide, fresh=none | dark | `DeskBotChat/platform-web__state-offlineBefore__panel-closed__width-wide__fresh-none.dark.png` |
| platform=web, state=offlineBefore, panel=closed, width=wide, fresh=none | light | `DeskBotChat/platform-web__state-offlineBefore__panel-closed__width-wide__fresh-none.light.png` |
| platform=web, state=stillWanted, panel=closed, width=wide, fresh=none | dark | `DeskBotChat/platform-web__state-stillWanted__panel-closed__width-wide__fresh-none.dark.png` |
| platform=web, state=stillWanted, panel=closed, width=wide, fresh=none | light | `DeskBotChat/platform-web__state-stillWanted__panel-closed__width-wide__fresh-none.light.png` |
| platform=web, state=summaryFailed, panel=closed, width=wide, fresh=none | dark | `DeskBotChat/platform-web__state-summaryFailed__panel-closed__width-wide__fresh-none.dark.png` |
| platform=web, state=summaryFailed, panel=closed, width=wide, fresh=none | light | `DeskBotChat/platform-web__state-summaryFailed__panel-closed__width-wide__fresh-none.light.png` |
| platform=web, state=full, panel=closed, width=wide, fresh=none | dark | `DeskBotChat/platform-web__state-full__panel-closed__width-wide__fresh-none.dark.png` |
| platform=web, state=full, panel=closed, width=wide, fresh=none | light | `DeskBotChat/platform-web__state-full__panel-closed__width-wide__fresh-none.light.png` |
| platform=web, state=corrected, panel=closed, width=wide, fresh=none | dark | `DeskBotChat/platform-web__state-corrected__panel-closed__width-wide__fresh-none.dark.png` |
| platform=web, state=corrected, panel=closed, width=wide, fresh=none | light | `DeskBotChat/platform-web__state-corrected__panel-closed__width-wide__fresh-none.light.png` |
| platform=web, state=forgot, panel=closed, width=wide, fresh=none | dark | `DeskBotChat/platform-web__state-forgot__panel-closed__width-wide__fresh-none.dark.png` |
| platform=web, state=forgot, panel=closed, width=wide, fresh=none | light | `DeskBotChat/platform-web__state-forgot__panel-closed__width-wide__fresh-none.light.png` |
| platform=web, state=withdrawn, panel=closed, width=narrow, fresh=none | dark | `DeskBotChat/platform-web__state-withdrawn__panel-closed__width-narrow__fresh-none.dark.png` |
| platform=web, state=withdrawn, panel=closed, width=narrow, fresh=none | light | `DeskBotChat/platform-web__state-withdrawn__panel-closed__width-narrow__fresh-none.light.png` |
| platform=web, state=turnWaits, panel=closed, width=narrow, fresh=none | dark | `DeskBotChat/platform-web__state-turnWaits__panel-closed__width-narrow__fresh-none.dark.png` |
| platform=web, state=turnWaits, panel=closed, width=narrow, fresh=none | light | `DeskBotChat/platform-web__state-turnWaits__panel-closed__width-narrow__fresh-none.light.png` |
| platform=web, state=waitSeveral, panel=closed, width=narrow, fresh=none | dark | `DeskBotChat/platform-web__state-waitSeveral__panel-closed__width-narrow__fresh-none.dark.png` |
| platform=web, state=waitSeveral, panel=closed, width=narrow, fresh=none | light | `DeskBotChat/platform-web__state-waitSeveral__panel-closed__width-narrow__fresh-none.light.png` |
| platform=web, state=stillWanted, panel=closed, width=narrow, fresh=none | dark | `DeskBotChat/platform-web__state-stillWanted__panel-closed__width-narrow__fresh-none.dark.png` |
| platform=web, state=stillWanted, panel=closed, width=narrow, fresh=none | light | `DeskBotChat/platform-web__state-stillWanted__panel-closed__width-narrow__fresh-none.light.png` |
| platform=web, state=full, panel=closed, width=narrow, fresh=none | dark | `DeskBotChat/platform-web__state-full__panel-closed__width-narrow__fresh-none.dark.png` |
| platform=web, state=full, panel=closed, width=narrow, fresh=none | light | `DeskBotChat/platform-web__state-full__panel-closed__width-narrow__fresh-none.light.png` |
| platform=web, state=corrected, panel=closed, width=narrow, fresh=none | dark | `DeskBotChat/platform-web__state-corrected__panel-closed__width-narrow__fresh-none.dark.png` |
| platform=web, state=corrected, panel=closed, width=narrow, fresh=none | light | `DeskBotChat/platform-web__state-corrected__panel-closed__width-narrow__fresh-none.light.png` |

## Shared components

- **DeskShell** (width={{width}}, theme={{theme}}, platform={{platform}}, bots={{shellBots}}, bot-selected={{bot.name}}, offline-machine={{offlineMachine}}, bot-add={{botAdd}}, inbox={{inbox}})
- **MarkIcon** (theme={{theme}}, platform=desk, who={{bot.who}}, state={{mood}}, size=18, quiet={{bot.quiet}})
- **StateMark** (theme={{theme}}, state=done)
- **MarkIcon** (theme={{theme}}, platform=desk, who={{bot.who}}, state={{mood}}, size=18, quiet={{bot.quiet}})
- **StateMark** (theme={{theme}}, state=done)
- **BotBlocks** (theme={{theme}}, platform=desk, bare={{ true }}, block={{talk.begins}})
- **BotAttachments** (theme={{theme}}, platform=desk, bare={{ true }}, state={{talk.att}}, computer={{attComputer}})
- **ReviewCard** (theme={{theme}}, platform=desk, state=resolved, when=20m)
- **ReviewCard** (theme={{theme}}, platform=desk, state={{v.state}}, checks={{v.checks}}, focused={{v.focused}}, pictures={{v.pictures}})
- **BotBlocks** (theme={{theme}}, platform=desk, bare={{ true }}, block={{m.block}})
- **BotMessage** (theme={{theme}}, platform=desk, bare={{ true }}, state={{m.msg}}, words={{m.words}}, device={{device}})
- **BotReply** (theme={{theme}}, platform=desk, bare={{ true }}, state={{m.reply}})
- **ReviewCard** (theme={{theme}}, platform=desk, state={{v.state}}, checks={{v.checks}}, focused={{v.focused}}, pictures={{v.pictures}})
- **BotProposalCard** (theme={{theme}}, platform=desk, state=created)
- **MarkIcon** (theme={{theme}}, platform=desk, who={{bot.who}}, size=52)
- **MarkIcon** (theme={{theme}}, platform=desk, who={{k}}, size=16)
- **ModelNeededCard** (theme={{theme}}, kind={{model}})
- **BotDecisionCard** (bare={{ true }}, theme={{theme}}, platform=desk, kind={{card.kind}}, cause={{card.cause}}, state={{card.state}}, focused={{card.focused}})
- **BotProposalCard** (bare={{ true }}, theme={{theme}}, platform=desk, state=open, focused={{offer}})
- **BotAttachments** (theme={{theme}}, platform=desk, bare={{ true }}, state={{tray}}, computer={{attComputer}})
- **ChatComposer** (theme={{theme}}, bare={{ true }}, part=field, attached={{field.attached}}, who={{bot.name}}, state={{field.state}}, text={{field.text}}, placeholder={{field.placeholder}}, off={{field.off}})
- **DeskBotMaterials** (theme={{theme}}, view={{home}}, bare={{ true }})
- **DeskBotRoutine** (theme={{theme}}, view={{routine.view}}, open={{routine.open}}, bare={{ true }})
- **StateMark** (theme={{theme}}, state=done)
- **StateMark** (theme={{theme}}, state={{r.mark}})

## Token

`--accent-dim`, `--danger`, `--elevation-composer`, `--elevation-modal`, `--elevation-overlay`, `--fg`, `--fg-disabled`, `--fg-muted`, `--fg-on-danger`, `--fg-on-popover`, `--fg-on-primary`, `--fg-on-tile-1`, `--fg-subtle`, `--fill-faint`, `--fill-hover`, `--fill-primary`, `--fill-regular`, `--fill-scrim`, `--fill-selected`, `--fill-strong`, `--font-sans`, `--line`, `--line-focus`, `--line-hair`, `--line-overlay`, `--line-overlay-divider`, `--radius-bubble`, `--radius-capsule`, `--radius-card`, `--radius-inner`, `--radius-panel`, `--radius-row`, `--radius-tile`, `--surface-float`, `--surface-ground`, `--surface-pane`, `--surface-popover`, `--tile-1`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- component **DeskShell**
- main aria-label=“{{heading}}”
  - header
    - if `{{back}}`
      - button aria-label=“{{back}}” type=“button”
        - svg
    - if `{{plain}}`
      - h1
        - button aria-label=“{{title.label}}” aria-expanded=“{{title.open}}” type=“button”
          - component **MarkIcon**
          - “{{title.name}}”
          - if `{{place}}` “{{place}}”
          - if `{{title.dot}}`
            - component **StateMark**
    - if `{{beside}}`
      - button aria-label=“{{title.label}}” aria-expanded=“{{title.open}}” type=“button”
        - component **MarkIcon**
        - “{{title.name}}”
        - if `{{place}}` “{{place}}”
        - if `{{title.dot}}`
          - component **StateMark**
    - if `{{blank}}`
      - h1 “{{heading}}”
    - if `{{named}}`
      - h1
        - button aria-expanded=“{{named.open}}” type=“button”
          - “{{heading}}”
          - svg
    - if `{{renaming}}`
      - span role=“textbox” aria-label=“Name of this conversation” “{{renaming}}”
  - if `{{talk}}`
    - if `{{talk.begins}}`
      - component **BotBlocks**
    - if `{{talk.ask}}`
      - “{{talk.when}}”
      - “{{talk.ask}}”
    - if `{{talk.att}}`
      - “{{talk.when}}”
      - component **BotAttachments**
    - if `{{talk.first}}`
      - p “{{talk.first}}”
    - if `{{talk.settled}}`
      - component **ReviewCard**
    - if `{{talk.project}}`
      - a → DeskProjectHome
        - svg
        - “{{talk.project.name}}”
        - “{{talk.project.about}}”
        - svg
    - each `{{talk.reviews}}` as `v`
      - component **ReviewCard**
    - if `{{talk.again}}` “{{talk.again}}”
    - if `{{talk.via}}`
      - p “{{talk.via}}”
    - if `{{talk.then}}`
      - p “{{talk.then}}”
    - each `{{talk.more}}` as `m`
      - if `{{m.time}}` “{{m.time}}”
      - if `{{m.block}}`
        - component **BotBlocks**
      - if `{{m.mine}}` “{{m.mine}}”
      - if `{{m.p}}`
        - p “{{m.p}}”
      - if `{{m.msg}}`
        - component **BotMessage**
      - if `{{m.reply}}`
        - component **BotReply**
    - each `{{talk.after}}` as `v`
      - component **ReviewCard**
    - if `{{talk.made}}`
      - component **BotProposalCard**
    - if `{{talk.now}}`
      - div role=“status”
        - “{{talk.now}}”
        - “2m”
  - if `{{loading}}`
    - div aria-label=“Loading the conversation”
  - if `{{first}}`
    - component **MarkIcon**
    - h2 “{{first.title}}”
    - p “{{first.text}}”
    - if `{{first.ideas}}`
      - div role=“group” aria-label=“Ideas”
        - each `{{first.ideas}}` as `i`
          - button type=“button”
            - “{{i.text}}”
            - svg
  - if `{{page}}`
    - div role=“status”
      - p “{{page.title}}”
      - p “{{page.body}}”
      - button type=“button” “{{page.button}}”
  - if `{{dock}}`
    - if `{{crew}}`
      - button aria-expanded=“false” type=“button”
        - each `{{crew.marks}}` as `k`
          - component **MarkIcon**
        - “{{crew.text}}”
        - svg
    - if `{{model}}`
      - component **ModelNeededCard**
    - if `{{block}}`
      - section role=“status” aria-label=“{{block.title}}”
        - p “{{block.title}}”
        - p “{{block.body}}”
        - each `{{block.buttons}}` as `b`
          - button type=“button” “{{b.text}}”
    - if `{{card}}`
      - component **BotDecisionCard**
    - if `{{offer}}`
      - component **BotProposalCard**
    - if `{{about}}`
      - “{{about}}”
      - button aria-label=“{{aboutCross}}” type=“button”
        - svg
    - if `{{note}}`
      - p “{{note}}”
    - if `{{ahead}}`
      - p role=“status”
        - “{{ahead.text}}”
        - if `{{ahead.way}}`
          - button type=“button” “{{ahead.way}}”
    - if `{{line}}`
    - if `{{tray}}`
      - component **BotAttachments**
    - component **ChatComposer**
  - if `{{drop}}`
    - div role=“status”
      - p “Drop to add to your message”
      - p “Up to 10 images and files, 20 MB each”
- if `{{veil}}`
- if `{{home}}`
  - if `{{materials}}`
    - component **DeskBotMaterials**
  - if `{{routine}}`
    - component **DeskBotRoutine**
  - if `{{chats}}`
    - aside aria-label=“{{chats.label}}”
      - header
        - div role=“tablist” aria-label=“Bot home”
          - each `{{chats.tabs}}` as `b`
            - button role=“tab” aria-selected=“{{b.on}}” type=“button”
              - “{{b.name}}”
              - if `{{b.dot}}`
                - component **StateMark**
        - button aria-label=“Close” type=“button”
          - svg
      - button aria-pressed=“{{chats.fresh}}” type=“button”
        - svg
        - “New conversation”
      - each `{{chats.rows}}` as `r`
        - if `{{r.fold}}`
          - button aria-expanded=“{{r.fold.open}}” type=“button”
            - “Archived”
            - “{{r.fold.count}}”
            - svg
        - if `{{r.read}}`
          - button aria-label=“{{r.label}}” aria-current=“{{r.current}}” type=“button”
            - “{{r.name}}”
            - “{{r.sub}}”
            - if `{{r.time}}` “{{r.time}}”
            - if `{{r.mark}}`
              - component **StateMark**
        - if `{{r.edit}}`
          - span role=“textbox” aria-label=“Name of this conversation” “{{r.name}}”
      - if `{{chats.hint}}`
        - p “{{chats.hint}}”
- if `{{menu}}`
  - div role=“menu” aria-label=“{{menu.label}}”
    - each `{{menu.items}}` as `m`
      - if `{{m.line}}`
        - span role=“separator”
      - if `{{m.name}}`
        - button role=“menuitem” type=“button”
          - svg
          - “{{m.name}}”
- if `{{viewer}}`
  - section role=“dialog” aria-label=“{{viewer.name}}” aria-modal=“true”
    - header
      - h2 “{{viewer.name}}”
      - “{{viewer.fact}}”
      - button aria-label=“Previous picture” type=“button” title=“Previous (←)”
        - svg
      - “{{viewer.count}}”
      - button aria-label=“Next picture” type=“button” title=“Next (→)”
        - svg
      - button type=“button” “Save”
      - button type=“button” “Remove…”
      - button aria-label=“Close” type=“button” title=“Close (esc)”
        - svg
    - svg role=“img” aria-label=“{{viewer.name}}”
- if `{{ask}}`
  - section role=“alertdialog” aria-label=“{{ask.title}}” aria-modal=“true”
    - h2 “{{ask.title}}”
    - p “{{ask.body}}”
    - if `{{ask.notice}}`
      - p role=“status” “{{ask.notice}}”
    - button type=“button” “Cancel”
    - button type=“button” “{{ask.action}}”
- if `{{said}}`
  - div role=“status” “{{said}}”

## Copy

### Template

- “Name of this conversation”
- “2m”
- “Loading the conversation”
- “Ideas”
- “Drop to add to your message”
- “Up to 10 images and files, 20 MB each”
- “Bot home”
- “Close”
- “New conversation”
- “Archived”
- “Previous picture”
- “Previous (←)”
- “Next picture”
- “Next (→)”
- “Save”
- “Remove…”
- “Close (esc)”
- “Cancel”

### Script (default data and state-switched copy)

- “Safari 15 support”
- “Refunds after a partial capture”
- “Iris”
- “Cloud computer · offline”
- “Sentry on-call”
- “Mac mini · offline”
- “PR acceptance”
- “MacBook Pro”
- “Nova”
- “Cloud computer”
- “· paused”
- “Today, 8:58”
- “People can’t pay in Safari. Can you look?”
- “I found it. Safari holds the click back until the payment window is ready.”
- “The orders page takes a second to open. Can you find out why?”
- “It reads the whole orders table every time. An index fixes that: on staging it went from 1.2 s to 90 ms.”
- “It works again. Safari held the click back. The button reacts to the press itself now, and to the keyboard.”
- “On it. I’ll tell you when there is something to decide.”
- “It works in Safari 17 now. Before I show it to you, PR acceptance tries it in Safari 16 too.”
- “Today, 7:38”
- “When a card was only partly captured, what should a refund do?”
- “Refund what was captured and release the rest of the hold. The bank does both at once, so the customer sees one line on the statement.”
- “And when two cards paid?”
- “Then each card gets back its own share, the newest charge first.”
- “One new error since yesterday: the page fails when a cart has no address. It is small, so it is being fixed.”
- “I went through all ten. The total changes between the cart and the payment page.”
- “I did not get the video and the trace, but the picture is enough. Safari holds the click back until the payment window is ready.”
- “I can’t see this picture with the model I use now. Tell me what it shows, or choose another model.”
- “Today, 8:31”
- “The click comes too late in Safari. That is error 8F21, and I am writing a test for it.”
- “Make a Bot that tells me every weekday at 9 which pull requests wait for me.”
- “Today, 9:12”
- “How is Payments v2 going?”
- “Halfway. Two things wait for you: the Safari fix is ready for your review, and I need to know whether Apple Pay stays on the old path until January 16. I would keep it there.”
- “Payments v2”
- “Keep it there”
- “Noted in the decisions of Payments v2, so Leen and Mei see it too. Apple Pay goes on when Apple confirms the merchant ID.”
- “Show the total on the button too.”
- “Done. PR acceptance tried it with VoiceOver this time.”
- “Update Vite to 7.2, please.”
- “What is still open in Linear for Payments v2?”
- “I am looking it up.”
- “Compare the checkout page with our spec: notion.so/payments/checkout-spec”
- “I can’t open that page yet.”
- “One of these needs a moment from you. The rest goes on by itself.”
- “How is it going?”
- “Now make the checkout page open faster.”
- “People can’t pay in Safari. And two coupons should work together.”
- “These are separate, so two agents are on it. I’ll tell you when there is something to decide.”
- “Which version of Safari do most of our customers have?”
- “Safari 17: 81 of 100. Safari 16 has 14, and the rest is older.”
- “I’ll show it to you when both versions work.”
- “Is error 8F21 gone for good?”
- “My part of it is fixed. Sentry on-call watches the errors, so I asked it too.”
- “No. The pay window opens twice when you press fast. Safari 17 is fine.”
- “Iris has the recording and goes on with it.”
- “I am looking at what is new since 9:00.”
- “Reading Sentry”
- “Who ran into it?”
- “Two customers. Both paid with a gift card only, and then no address is asked for. The fix covers that too.”
- “I am looking at what is new since yesterday.”
- “Dec 9, 16:20”
- “Can we stop supporting Safari 15?”
- “Yes. 5 of 100 customers have a Safari older than 16. I would keep the pay button working there and stop testing the rest.”
- “Check Sentry every weekday at 9 and fix what is new.”
- “I’ll do that. The first time is tomorrow, and I only write when there is something new.”
- “via Telegram”
- “I started an agent on it in its own Worktree. I will write to you there and here when it is done.”
- “Nova can do that. It reads GitHub and changes nothing.”
- “I tell you which pull requests wait for you, every weekday at 9:00. The first list comes tomorrow.”
- “Watch checkout errors and fix what you can.”
- “I look every hour. Error 8F21 is new since this morning, and I am tracing it.”
- “It happens when a coupon is removed twice. I am writing a test for that first.”
- “Write the release notes for 0.2.0 from what was merged.”
- “I have all 31 changes. Now I look at which of them people will notice.”
- “Leave out what only changed in the tests.”
- “And a shorter one for Telegram.”
- “Today, 7:02”
- “Today, 7:12”
- “Which of them did Mei merge?”
- “Four: the coupon field, the two price labels, and the test for the receipts.”
- “Use pnpm in acme-app, never npm.”
- “Got it. I’ll tell every agent that works there.”
- “That is wrong. We release on Thursdays now.”
- “Thursdays, then. The release notes will be ready on Wednesday evening.”
- “Ken is back already. Forget that he is away.”
- “Done. I’ll ask him about the payouts again.”
- “Look at the coupon tests too.”
- “Write that down as a rule for refunds.”
- “The sign-in to Sentry has expired”
- “Iris could not finish this. Sign in again, then start it once more.”
- “Start now”
- “Reconnect”
- “Iris is paused”
- “Nothing is lost. It goes on as soon as you resume it.”
- “Resume”
- “Do you still need this answered?”
- “Your message waited 7 hours for your Codex plan, which is back now.”
- “Cancel message”
- “Answer it”
- “This conversation is full”
- “Iris could not sum up the older messages, so there is no room for a new one. Nothing was deleted.”
- “Start fresh…”
- “Try again”
- “Today’s Cloud computer time is used up”
- “Iris goes on tomorrow at 8:00, or right now on this Mac.”
- “Move to this Mac”
- “See plans”
- “Still waiting for the Cloud computer”
- “It was asleep and is starting. This takes up to a minute.”
- “Mac mini”
- “in this browser”
- “on this Mac”
- “Your Codex plan is used up until 14:30. What you send waits.”
- “Use another model”
- “Mac mini is offline. Pictures can be sent when it is back.”
- “is offline. What you send waits”
- “Move to the cloud…”
- “This conversation did not load”
- “The Cloud computer did not reply. Iris may still be working.”
- “Update Sigo to talk to Iris”
- “The Cloud computer already has a newer version. Nothing is lost.”
- “Update Sigo”
- “Iris was deleted”
- “It was deleted on iPhone, together with this conversation. Its pull requests are still on GitHub.”
- “Close”
- “Iris is still answering. Wait until it is done, or stop it.”
- “Iris is waiting for your decision. Approve or decline its request first.”
- “The computer that runs Iris is not connected. Start fresh when it is back.”
- “Update Sigo on the computer that runs Iris first, then try again.”
- “The computer that runs Iris did not confirm it. Check the connection and try again.”
- “What is this one about?”
- “Iris keeps it apart from your other conversations. It still knows its rules and what it remembers.”
- “What should Iris do?”
- “It works on its own and asks you when it needs a decision.”
- “Take my Linear issues and open pull requests”
- “Watch Sentry and fix new errors”
- “Check pull requests against their issues”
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
- “Make the checkout page open faster”
- “Fix Safari pay click”
- “Fix error 7C04”
- “Check Sentry for new errors”
- “Write the release notes”
- “Nothing happens when I press”
- “Here is what Safari recorded”
- “The console says this too”
- “Add an index to the orders table”
- “Save a line in MEMORY.md?”
- “Fix only Safari, or both?”
- “Make the payout export faster”
- “Update Vite to 7.2”
- “New conversation”
- “Back to the conversation with”
- “Archived. Your next message brings it back.”
- “Conversations”
- “Tasks”
- “About”
- “Settings”
- “: Conversations”
- “A new conversation keeps a subject apart. Iris still knows its rules and what it remembers.”
- “Changes to Fix Safari pay click”
- “Editing your message”
- “Keep the message as it was”
- “Do not request changes”
- “Show the total on the button too, so VoiceOver reads it.”
- “Write the release notes for 0.2.0, without the fixes.”
- “Or say what to do instead”
- “Or answer in your own words”
- “Or say what to try next”
- “Or say what to change”
- “Or write what you need now”
- “Reply to Iris about this”
- “Check Sentry for new errors, about this Routine”
- “, 2 not read”
- “, Conversations, Tasks, About and Settings”
- “Delete “”
- “Its messages and the cards in it that you have not answered are deleted for good, but its Tasks stay.”
- “Delete”
- “Start fresh in this conversation?”
- “Start fresh with Iris?”
- “Iris forgets for good what was said here, but you still see the messages, and nothing changes in the chat app.”
- “Iris forgets this conversation for good, but you still see the messages, and its SOUL.md, MEMORY.md, skills and tasks stay as they are.”
- “Starting…”
- “Start fresh”
- “Remove this picture?”
- “It is deleted from the Cloud computer for good, and Iris no longer sees it. Your message stays.”
- “Remove”
- “Iris starts fresh with your next message.”
