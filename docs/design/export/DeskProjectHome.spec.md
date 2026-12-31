<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · Project home (draft) (DeskProjectHome)

- Source: [DeskProjectHome.dc.html](../DeskProjectHome.dc.html)
- Source hash: `sha256:14b3b4a4c44dd61f`
- Page title: Desktop · Project home
- Group: Desktop / Web
- Preview size: 1440 × 900
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `state` | enum | new / newRepository / newNoBot / reading / readingLong / readingFailed / asks / plan / back / ready / calm / watch / review / failed / done / bot / offline / switch / handover / noBot / firstMessage / notLead / guest / oldEmpty / oldTasks / sorted / about / menu / limits / history / historyOne / reviewOffline / answeredElsewhere / netOffline / doneMember / deleted / loading / loadingLong / many / longName / focus / decisionNew / decisionMenu / decisionTaken / activity / chinese / chineseWatch / made / byHand / outcomeMenu / reopened / finished / paused / canceled / unsorted | "back" |
| `width` | enum | wide / narrow / small | "wide" |
| `text` | enum | 100 / 125 | "100" |
| `pinned` | boolean | true / false | false |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| state=new / plan / back / watch / done / bot / offline / switch / handover, pinned=true / false, width=wide, text=100 | desktop | not-started | 0 |
| state=reading / asks / ready / calm / review / failed / noBot / firstMessage / notLead / guest / oldEmpty / oldTasks / sorted, pinned=false, width=wide, text=100 | desktop | not-started | 0 |
| state=back / about / watch / review / handover, pinned=false, width=narrow / small, text=100 | desktop | not-started | 0 |
| state=newRepository / newNoBot / readingLong / readingFailed / menu / limits / history / historyOne / reviewOffline / answeredElsewhere / netOffline / doneMember / deleted / loading / loadingLong / many / longName / focus, pinned=false, width=wide, text=100 | desktop | not-started | 0 |
| state=longName / loadingLong, pinned=false, width=small, text=100 | desktop | not-started | 0 |
| state=back / asks, pinned=false, width=wide, text=125 | desktop | not-started | 0 |
| state=decisionNew / decisionMenu / decisionTaken / activity, pinned=false, width=wide, text=100 | desktop | not-started | 0 |
| state=activity / history, pinned=false, width=narrow / small, text=100 | desktop | not-started | 0 |
| state=chinese / chineseWatch, pinned=true, width=wide, text=100 | desktop | not-started | 0 |
| state=chinese, pinned=true, width=small, text=100 | desktop | not-started | 0 |
| state=made / byHand / outcomeMenu / reopened / finished / paused / canceled / unsorted, pinned=false, width=wide, text=100 | desktop | not-started | 0 |
| state=byHand / unsorted, pinned=false, width=small, text=100 | desktop | not-started | 0 |

State screenshots (run `pnpm design:render DeskProjectHome` into `docs/design/export/DeskProjectHome/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| state=new, width=wide, text=100, pinned=true | dark | `DeskProjectHome/state-new__width-wide__text-100__pinned-true.dark.png` |
| state=new, width=wide, text=100, pinned=true | light | `DeskProjectHome/state-new__width-wide__text-100__pinned-true.light.png` |
| state=new, width=wide, text=100, pinned=false | dark | `DeskProjectHome/state-new__width-wide__text-100__pinned-false.dark.png` |
| state=new, width=wide, text=100, pinned=false | light | `DeskProjectHome/state-new__width-wide__text-100__pinned-false.light.png` |
| state=plan, width=wide, text=100, pinned=true | dark | `DeskProjectHome/state-plan__width-wide__text-100__pinned-true.dark.png` |
| state=plan, width=wide, text=100, pinned=true | light | `DeskProjectHome/state-plan__width-wide__text-100__pinned-true.light.png` |
| state=plan, width=wide, text=100, pinned=false | dark | `DeskProjectHome/state-plan__width-wide__text-100__pinned-false.dark.png` |
| state=plan, width=wide, text=100, pinned=false | light | `DeskProjectHome/state-plan__width-wide__text-100__pinned-false.light.png` |
| state=back, width=wide, text=100, pinned=true | dark | `DeskProjectHome/state-back__width-wide__text-100__pinned-true.dark.png` |
| state=back, width=wide, text=100, pinned=true | light | `DeskProjectHome/state-back__width-wide__text-100__pinned-true.light.png` |
| state=back, width=wide, text=100, pinned=false | dark | `DeskProjectHome/state-back__width-wide__text-100__pinned-false.dark.png` |
| state=back, width=wide, text=100, pinned=false | light | `DeskProjectHome/state-back__width-wide__text-100__pinned-false.light.png` |
| state=watch, width=wide, text=100, pinned=true | dark | `DeskProjectHome/state-watch__width-wide__text-100__pinned-true.dark.png` |
| state=watch, width=wide, text=100, pinned=true | light | `DeskProjectHome/state-watch__width-wide__text-100__pinned-true.light.png` |
| state=watch, width=wide, text=100, pinned=false | dark | `DeskProjectHome/state-watch__width-wide__text-100__pinned-false.dark.png` |
| state=watch, width=wide, text=100, pinned=false | light | `DeskProjectHome/state-watch__width-wide__text-100__pinned-false.light.png` |
| state=done, width=wide, text=100, pinned=true | dark | `DeskProjectHome/state-done__width-wide__text-100__pinned-true.dark.png` |
| state=done, width=wide, text=100, pinned=true | light | `DeskProjectHome/state-done__width-wide__text-100__pinned-true.light.png` |
| state=done, width=wide, text=100, pinned=false | dark | `DeskProjectHome/state-done__width-wide__text-100__pinned-false.dark.png` |
| state=done, width=wide, text=100, pinned=false | light | `DeskProjectHome/state-done__width-wide__text-100__pinned-false.light.png` |
| state=bot, width=wide, text=100, pinned=true | dark | `DeskProjectHome/state-bot__width-wide__text-100__pinned-true.dark.png` |
| state=bot, width=wide, text=100, pinned=true | light | `DeskProjectHome/state-bot__width-wide__text-100__pinned-true.light.png` |
| state=bot, width=wide, text=100, pinned=false | dark | `DeskProjectHome/state-bot__width-wide__text-100__pinned-false.dark.png` |
| state=bot, width=wide, text=100, pinned=false | light | `DeskProjectHome/state-bot__width-wide__text-100__pinned-false.light.png` |
| state=offline, width=wide, text=100, pinned=true | dark | `DeskProjectHome/state-offline__width-wide__text-100__pinned-true.dark.png` |
| state=offline, width=wide, text=100, pinned=true | light | `DeskProjectHome/state-offline__width-wide__text-100__pinned-true.light.png` |
| state=offline, width=wide, text=100, pinned=false | dark | `DeskProjectHome/state-offline__width-wide__text-100__pinned-false.dark.png` |
| state=offline, width=wide, text=100, pinned=false | light | `DeskProjectHome/state-offline__width-wide__text-100__pinned-false.light.png` |
| state=switch, width=wide, text=100, pinned=true | dark | `DeskProjectHome/state-switch__width-wide__text-100__pinned-true.dark.png` |
| state=switch, width=wide, text=100, pinned=true | light | `DeskProjectHome/state-switch__width-wide__text-100__pinned-true.light.png` |
| state=switch, width=wide, text=100, pinned=false | dark | `DeskProjectHome/state-switch__width-wide__text-100__pinned-false.dark.png` |
| state=switch, width=wide, text=100, pinned=false | light | `DeskProjectHome/state-switch__width-wide__text-100__pinned-false.light.png` |
| state=handover, width=wide, text=100, pinned=true | dark | `DeskProjectHome/state-handover__width-wide__text-100__pinned-true.dark.png` |
| state=handover, width=wide, text=100, pinned=true | light | `DeskProjectHome/state-handover__width-wide__text-100__pinned-true.light.png` |
| state=handover, width=wide, text=100, pinned=false | dark | `DeskProjectHome/state-handover__width-wide__text-100__pinned-false.dark.png` |
| state=handover, width=wide, text=100, pinned=false | light | `DeskProjectHome/state-handover__width-wide__text-100__pinned-false.light.png` |
| state=reading, width=wide, text=100, pinned=false | dark | `DeskProjectHome/state-reading__width-wide__text-100__pinned-false.dark.png` |
| state=reading, width=wide, text=100, pinned=false | light | `DeskProjectHome/state-reading__width-wide__text-100__pinned-false.light.png` |
| state=asks, width=wide, text=100, pinned=false | dark | `DeskProjectHome/state-asks__width-wide__text-100__pinned-false.dark.png` |
| state=asks, width=wide, text=100, pinned=false | light | `DeskProjectHome/state-asks__width-wide__text-100__pinned-false.light.png` |
| state=ready, width=wide, text=100, pinned=false | dark | `DeskProjectHome/state-ready__width-wide__text-100__pinned-false.dark.png` |
| state=ready, width=wide, text=100, pinned=false | light | `DeskProjectHome/state-ready__width-wide__text-100__pinned-false.light.png` |
| state=calm, width=wide, text=100, pinned=false | dark | `DeskProjectHome/state-calm__width-wide__text-100__pinned-false.dark.png` |
| state=calm, width=wide, text=100, pinned=false | light | `DeskProjectHome/state-calm__width-wide__text-100__pinned-false.light.png` |
| state=review, width=wide, text=100, pinned=false | dark | `DeskProjectHome/state-review__width-wide__text-100__pinned-false.dark.png` |
| state=review, width=wide, text=100, pinned=false | light | `DeskProjectHome/state-review__width-wide__text-100__pinned-false.light.png` |
| state=failed, width=wide, text=100, pinned=false | dark | `DeskProjectHome/state-failed__width-wide__text-100__pinned-false.dark.png` |
| state=failed, width=wide, text=100, pinned=false | light | `DeskProjectHome/state-failed__width-wide__text-100__pinned-false.light.png` |
| state=noBot, width=wide, text=100, pinned=false | dark | `DeskProjectHome/state-noBot__width-wide__text-100__pinned-false.dark.png` |
| state=noBot, width=wide, text=100, pinned=false | light | `DeskProjectHome/state-noBot__width-wide__text-100__pinned-false.light.png` |
| state=firstMessage, width=wide, text=100, pinned=false | dark | `DeskProjectHome/state-firstMessage__width-wide__text-100__pinned-false.dark.png` |
| state=firstMessage, width=wide, text=100, pinned=false | light | `DeskProjectHome/state-firstMessage__width-wide__text-100__pinned-false.light.png` |
| state=notLead, width=wide, text=100, pinned=false | dark | `DeskProjectHome/state-notLead__width-wide__text-100__pinned-false.dark.png` |
| state=notLead, width=wide, text=100, pinned=false | light | `DeskProjectHome/state-notLead__width-wide__text-100__pinned-false.light.png` |
| state=guest, width=wide, text=100, pinned=false | dark | `DeskProjectHome/state-guest__width-wide__text-100__pinned-false.dark.png` |
| state=guest, width=wide, text=100, pinned=false | light | `DeskProjectHome/state-guest__width-wide__text-100__pinned-false.light.png` |
| state=oldEmpty, width=wide, text=100, pinned=false | dark | `DeskProjectHome/state-oldEmpty__width-wide__text-100__pinned-false.dark.png` |
| state=oldEmpty, width=wide, text=100, pinned=false | light | `DeskProjectHome/state-oldEmpty__width-wide__text-100__pinned-false.light.png` |
| state=oldTasks, width=wide, text=100, pinned=false | dark | `DeskProjectHome/state-oldTasks__width-wide__text-100__pinned-false.dark.png` |
| state=oldTasks, width=wide, text=100, pinned=false | light | `DeskProjectHome/state-oldTasks__width-wide__text-100__pinned-false.light.png` |
| state=sorted, width=wide, text=100, pinned=false | dark | `DeskProjectHome/state-sorted__width-wide__text-100__pinned-false.dark.png` |
| state=sorted, width=wide, text=100, pinned=false | light | `DeskProjectHome/state-sorted__width-wide__text-100__pinned-false.light.png` |
| state=back, width=narrow, text=100, pinned=false | dark | `DeskProjectHome/state-back__width-narrow__text-100__pinned-false.dark.png` |
| state=back, width=narrow, text=100, pinned=false | light | `DeskProjectHome/state-back__width-narrow__text-100__pinned-false.light.png` |
| state=back, width=small, text=100, pinned=false | dark | `DeskProjectHome/state-back__width-small__text-100__pinned-false.dark.png` |
| state=back, width=small, text=100, pinned=false | light | `DeskProjectHome/state-back__width-small__text-100__pinned-false.light.png` |
| state=about, width=narrow, text=100, pinned=false | dark | `DeskProjectHome/state-about__width-narrow__text-100__pinned-false.dark.png` |
| state=about, width=narrow, text=100, pinned=false | light | `DeskProjectHome/state-about__width-narrow__text-100__pinned-false.light.png` |
| state=about, width=small, text=100, pinned=false | dark | `DeskProjectHome/state-about__width-small__text-100__pinned-false.dark.png` |
| state=about, width=small, text=100, pinned=false | light | `DeskProjectHome/state-about__width-small__text-100__pinned-false.light.png` |
| state=watch, width=narrow, text=100, pinned=false | dark | `DeskProjectHome/state-watch__width-narrow__text-100__pinned-false.dark.png` |
| state=watch, width=narrow, text=100, pinned=false | light | `DeskProjectHome/state-watch__width-narrow__text-100__pinned-false.light.png` |
| state=watch, width=small, text=100, pinned=false | dark | `DeskProjectHome/state-watch__width-small__text-100__pinned-false.dark.png` |
| state=watch, width=small, text=100, pinned=false | light | `DeskProjectHome/state-watch__width-small__text-100__pinned-false.light.png` |
| state=review, width=narrow, text=100, pinned=false | dark | `DeskProjectHome/state-review__width-narrow__text-100__pinned-false.dark.png` |
| state=review, width=narrow, text=100, pinned=false | light | `DeskProjectHome/state-review__width-narrow__text-100__pinned-false.light.png` |
| state=review, width=small, text=100, pinned=false | dark | `DeskProjectHome/state-review__width-small__text-100__pinned-false.dark.png` |
| state=review, width=small, text=100, pinned=false | light | `DeskProjectHome/state-review__width-small__text-100__pinned-false.light.png` |
| state=handover, width=narrow, text=100, pinned=false | dark | `DeskProjectHome/state-handover__width-narrow__text-100__pinned-false.dark.png` |
| state=handover, width=narrow, text=100, pinned=false | light | `DeskProjectHome/state-handover__width-narrow__text-100__pinned-false.light.png` |
| state=handover, width=small, text=100, pinned=false | dark | `DeskProjectHome/state-handover__width-small__text-100__pinned-false.dark.png` |
| state=handover, width=small, text=100, pinned=false | light | `DeskProjectHome/state-handover__width-small__text-100__pinned-false.light.png` |
| state=newRepository, width=wide, text=100, pinned=false | dark | `DeskProjectHome/state-newRepository__width-wide__text-100__pinned-false.dark.png` |
| state=newRepository, width=wide, text=100, pinned=false | light | `DeskProjectHome/state-newRepository__width-wide__text-100__pinned-false.light.png` |
| state=newNoBot, width=wide, text=100, pinned=false | dark | `DeskProjectHome/state-newNoBot__width-wide__text-100__pinned-false.dark.png` |
| state=newNoBot, width=wide, text=100, pinned=false | light | `DeskProjectHome/state-newNoBot__width-wide__text-100__pinned-false.light.png` |
| state=readingLong, width=wide, text=100, pinned=false | dark | `DeskProjectHome/state-readingLong__width-wide__text-100__pinned-false.dark.png` |
| state=readingLong, width=wide, text=100, pinned=false | light | `DeskProjectHome/state-readingLong__width-wide__text-100__pinned-false.light.png` |
| state=readingFailed, width=wide, text=100, pinned=false | dark | `DeskProjectHome/state-readingFailed__width-wide__text-100__pinned-false.dark.png` |
| state=readingFailed, width=wide, text=100, pinned=false | light | `DeskProjectHome/state-readingFailed__width-wide__text-100__pinned-false.light.png` |
| state=menu, width=wide, text=100, pinned=false | dark | `DeskProjectHome/state-menu__width-wide__text-100__pinned-false.dark.png` |
| state=menu, width=wide, text=100, pinned=false | light | `DeskProjectHome/state-menu__width-wide__text-100__pinned-false.light.png` |
| state=limits, width=wide, text=100, pinned=false | dark | `DeskProjectHome/state-limits__width-wide__text-100__pinned-false.dark.png` |
| state=limits, width=wide, text=100, pinned=false | light | `DeskProjectHome/state-limits__width-wide__text-100__pinned-false.light.png` |
| state=history, width=wide, text=100, pinned=false | dark | `DeskProjectHome/state-history__width-wide__text-100__pinned-false.dark.png` |
| state=history, width=wide, text=100, pinned=false | light | `DeskProjectHome/state-history__width-wide__text-100__pinned-false.light.png` |
| state=historyOne, width=wide, text=100, pinned=false | dark | `DeskProjectHome/state-historyOne__width-wide__text-100__pinned-false.dark.png` |
| state=historyOne, width=wide, text=100, pinned=false | light | `DeskProjectHome/state-historyOne__width-wide__text-100__pinned-false.light.png` |
| state=reviewOffline, width=wide, text=100, pinned=false | dark | `DeskProjectHome/state-reviewOffline__width-wide__text-100__pinned-false.dark.png` |
| state=reviewOffline, width=wide, text=100, pinned=false | light | `DeskProjectHome/state-reviewOffline__width-wide__text-100__pinned-false.light.png` |
| state=answeredElsewhere, width=wide, text=100, pinned=false | dark | `DeskProjectHome/state-answeredElsewhere__width-wide__text-100__pinned-false.dark.png` |
| state=answeredElsewhere, width=wide, text=100, pinned=false | light | `DeskProjectHome/state-answeredElsewhere__width-wide__text-100__pinned-false.light.png` |
| state=netOffline, width=wide, text=100, pinned=false | dark | `DeskProjectHome/state-netOffline__width-wide__text-100__pinned-false.dark.png` |
| state=netOffline, width=wide, text=100, pinned=false | light | `DeskProjectHome/state-netOffline__width-wide__text-100__pinned-false.light.png` |
| state=doneMember, width=wide, text=100, pinned=false | dark | `DeskProjectHome/state-doneMember__width-wide__text-100__pinned-false.dark.png` |
| state=doneMember, width=wide, text=100, pinned=false | light | `DeskProjectHome/state-doneMember__width-wide__text-100__pinned-false.light.png` |
| state=deleted, width=wide, text=100, pinned=false | dark | `DeskProjectHome/state-deleted__width-wide__text-100__pinned-false.dark.png` |
| state=deleted, width=wide, text=100, pinned=false | light | `DeskProjectHome/state-deleted__width-wide__text-100__pinned-false.light.png` |
| state=loading, width=wide, text=100, pinned=false | dark | `DeskProjectHome/state-loading__width-wide__text-100__pinned-false.dark.png` |
| state=loading, width=wide, text=100, pinned=false | light | `DeskProjectHome/state-loading__width-wide__text-100__pinned-false.light.png` |
| state=loadingLong, width=wide, text=100, pinned=false | dark | `DeskProjectHome/state-loadingLong__width-wide__text-100__pinned-false.dark.png` |
| state=loadingLong, width=wide, text=100, pinned=false | light | `DeskProjectHome/state-loadingLong__width-wide__text-100__pinned-false.light.png` |
| state=many, width=wide, text=100, pinned=false | dark | `DeskProjectHome/state-many__width-wide__text-100__pinned-false.dark.png` |
| state=many, width=wide, text=100, pinned=false | light | `DeskProjectHome/state-many__width-wide__text-100__pinned-false.light.png` |
| state=longName, width=wide, text=100, pinned=false | dark | `DeskProjectHome/state-longName__width-wide__text-100__pinned-false.dark.png` |
| state=longName, width=wide, text=100, pinned=false | light | `DeskProjectHome/state-longName__width-wide__text-100__pinned-false.light.png` |
| state=focus, width=wide, text=100, pinned=false | dark | `DeskProjectHome/state-focus__width-wide__text-100__pinned-false.dark.png` |
| state=focus, width=wide, text=100, pinned=false | light | `DeskProjectHome/state-focus__width-wide__text-100__pinned-false.light.png` |
| state=longName, width=small, text=100, pinned=false | dark | `DeskProjectHome/state-longName__width-small__text-100__pinned-false.dark.png` |
| state=longName, width=small, text=100, pinned=false | light | `DeskProjectHome/state-longName__width-small__text-100__pinned-false.light.png` |
| state=loadingLong, width=small, text=100, pinned=false | dark | `DeskProjectHome/state-loadingLong__width-small__text-100__pinned-false.dark.png` |
| state=loadingLong, width=small, text=100, pinned=false | light | `DeskProjectHome/state-loadingLong__width-small__text-100__pinned-false.light.png` |
| state=back, width=wide, text=125, pinned=false | dark | `DeskProjectHome/state-back__width-wide__text-125__pinned-false.dark.png` |
| state=back, width=wide, text=125, pinned=false | light | `DeskProjectHome/state-back__width-wide__text-125__pinned-false.light.png` |
| state=asks, width=wide, text=125, pinned=false | dark | `DeskProjectHome/state-asks__width-wide__text-125__pinned-false.dark.png` |
| state=asks, width=wide, text=125, pinned=false | light | `DeskProjectHome/state-asks__width-wide__text-125__pinned-false.light.png` |
| state=decisionNew, width=wide, text=100, pinned=false | dark | `DeskProjectHome/state-decisionNew__width-wide__text-100__pinned-false.dark.png` |
| state=decisionNew, width=wide, text=100, pinned=false | light | `DeskProjectHome/state-decisionNew__width-wide__text-100__pinned-false.light.png` |
| state=decisionMenu, width=wide, text=100, pinned=false | dark | `DeskProjectHome/state-decisionMenu__width-wide__text-100__pinned-false.dark.png` |
| state=decisionMenu, width=wide, text=100, pinned=false | light | `DeskProjectHome/state-decisionMenu__width-wide__text-100__pinned-false.light.png` |
| state=decisionTaken, width=wide, text=100, pinned=false | dark | `DeskProjectHome/state-decisionTaken__width-wide__text-100__pinned-false.dark.png` |
| state=decisionTaken, width=wide, text=100, pinned=false | light | `DeskProjectHome/state-decisionTaken__width-wide__text-100__pinned-false.light.png` |
| state=activity, width=wide, text=100, pinned=false | dark | `DeskProjectHome/state-activity__width-wide__text-100__pinned-false.dark.png` |
| state=activity, width=wide, text=100, pinned=false | light | `DeskProjectHome/state-activity__width-wide__text-100__pinned-false.light.png` |
| state=activity, width=narrow, text=100, pinned=false | dark | `DeskProjectHome/state-activity__width-narrow__text-100__pinned-false.dark.png` |
| state=activity, width=narrow, text=100, pinned=false | light | `DeskProjectHome/state-activity__width-narrow__text-100__pinned-false.light.png` |
| state=activity, width=small, text=100, pinned=false | dark | `DeskProjectHome/state-activity__width-small__text-100__pinned-false.dark.png` |
| state=activity, width=small, text=100, pinned=false | light | `DeskProjectHome/state-activity__width-small__text-100__pinned-false.light.png` |
| state=history, width=narrow, text=100, pinned=false | dark | `DeskProjectHome/state-history__width-narrow__text-100__pinned-false.dark.png` |
| state=history, width=narrow, text=100, pinned=false | light | `DeskProjectHome/state-history__width-narrow__text-100__pinned-false.light.png` |
| state=history, width=small, text=100, pinned=false | dark | `DeskProjectHome/state-history__width-small__text-100__pinned-false.dark.png` |
| state=history, width=small, text=100, pinned=false | light | `DeskProjectHome/state-history__width-small__text-100__pinned-false.light.png` |
| state=chinese, width=wide, text=100, pinned=true | dark | `DeskProjectHome/state-chinese__width-wide__text-100__pinned-true.dark.png` |
| state=chinese, width=wide, text=100, pinned=true | light | `DeskProjectHome/state-chinese__width-wide__text-100__pinned-true.light.png` |
| state=chineseWatch, width=wide, text=100, pinned=true | dark | `DeskProjectHome/state-chineseWatch__width-wide__text-100__pinned-true.dark.png` |
| state=chineseWatch, width=wide, text=100, pinned=true | light | `DeskProjectHome/state-chineseWatch__width-wide__text-100__pinned-true.light.png` |
| state=chinese, width=small, text=100, pinned=true | dark | `DeskProjectHome/state-chinese__width-small__text-100__pinned-true.dark.png` |
| state=chinese, width=small, text=100, pinned=true | light | `DeskProjectHome/state-chinese__width-small__text-100__pinned-true.light.png` |
| state=made, width=wide, text=100, pinned=false | dark | `DeskProjectHome/state-made__width-wide__text-100__pinned-false.dark.png` |
| state=made, width=wide, text=100, pinned=false | light | `DeskProjectHome/state-made__width-wide__text-100__pinned-false.light.png` |
| state=byHand, width=wide, text=100, pinned=false | dark | `DeskProjectHome/state-byHand__width-wide__text-100__pinned-false.dark.png` |
| state=byHand, width=wide, text=100, pinned=false | light | `DeskProjectHome/state-byHand__width-wide__text-100__pinned-false.light.png` |
| state=outcomeMenu, width=wide, text=100, pinned=false | dark | `DeskProjectHome/state-outcomeMenu__width-wide__text-100__pinned-false.dark.png` |
| state=outcomeMenu, width=wide, text=100, pinned=false | light | `DeskProjectHome/state-outcomeMenu__width-wide__text-100__pinned-false.light.png` |
| state=reopened, width=wide, text=100, pinned=false | dark | `DeskProjectHome/state-reopened__width-wide__text-100__pinned-false.dark.png` |
| state=reopened, width=wide, text=100, pinned=false | light | `DeskProjectHome/state-reopened__width-wide__text-100__pinned-false.light.png` |
| state=finished, width=wide, text=100, pinned=false | dark | `DeskProjectHome/state-finished__width-wide__text-100__pinned-false.dark.png` |
| state=finished, width=wide, text=100, pinned=false | light | `DeskProjectHome/state-finished__width-wide__text-100__pinned-false.light.png` |
| state=paused, width=wide, text=100, pinned=false | dark | `DeskProjectHome/state-paused__width-wide__text-100__pinned-false.dark.png` |
| state=paused, width=wide, text=100, pinned=false | light | `DeskProjectHome/state-paused__width-wide__text-100__pinned-false.light.png` |
| state=canceled, width=wide, text=100, pinned=false | dark | `DeskProjectHome/state-canceled__width-wide__text-100__pinned-false.dark.png` |
| state=canceled, width=wide, text=100, pinned=false | light | `DeskProjectHome/state-canceled__width-wide__text-100__pinned-false.light.png` |
| state=unsorted, width=wide, text=100, pinned=false | dark | `DeskProjectHome/state-unsorted__width-wide__text-100__pinned-false.dark.png` |
| state=unsorted, width=wide, text=100, pinned=false | light | `DeskProjectHome/state-unsorted__width-wide__text-100__pinned-false.light.png` |
| state=byHand, width=small, text=100, pinned=false | dark | `DeskProjectHome/state-byHand__width-small__text-100__pinned-false.dark.png` |
| state=byHand, width=small, text=100, pinned=false | light | `DeskProjectHome/state-byHand__width-small__text-100__pinned-false.light.png` |
| state=unsorted, width=small, text=100, pinned=false | dark | `DeskProjectHome/state-unsorted__width-small__text-100__pinned-false.dark.png` |
| state=unsorted, width=small, text=100, pinned=false | light | `DeskProjectHome/state-unsorted__width-small__text-100__pinned-false.light.png` |

## Shared components

- **DeskShell** (width={{shellWidth}}, theme={{theme}}, platform=desktop, bots={{bots}}, workspaces=shared, workspaces-active={{inWorkspace}}, projects={{projects}}, worktree={{worktree}}, offline-machine={{offlineMachine}}, inbox={{inbox}})
- **DeskWorkspaceBar** (width={{shellWidth}}, theme={{theme}}, platform=desktop, tab=projects, offline={{netOffline}}, guest={{guest}}, menu=closed, workspace=payments, primary=false)
- **MarkIcon** (theme={{theme}}, platform=desk, who={{mover.who}}, quiet={{mover.quiet}}, size=16)
- **MarkIcon** (theme={{theme}}, platform=desk, who={{m.who}}, size=16)
- **MarkIcon** (theme={{theme}}, platform=desk, who={{c.who}}, size=16)
- **MarkIcon** (theme={{theme}}, platform=desk, who={{speaker}}, size=20)
- **StateMark** (theme={{theme}}, state={{r.state}})
- **MarkIcon** (theme={{theme}}, platform=desk, who={{f.who}}, letter={{f.letter}}, size=18)
- **ChatComposer** (theme={{theme}}, bare={{ true }}, part=field, who={{botName}}, state={{composer}}, off={{off}}, placeholder={{say}})
- **MarkIcon** (theme={{theme}}, platform=desk, who=person, letter={{f.letter}}, size=18)
- **EarlierVersions** (theme={{theme}}, platform=desktop, state={{versions}}, of=project, placed=true)
- **MarkIcon** (theme={{theme}}, platform=desk, who=codex, size=16)
- **MarkIcon** (theme={{theme}}, platform=desk, who=iris, size=16)
- **ReviewCard** (theme={{theme}}, platform=desk, state=open, checks=unverified, pictures=true, focused=true)
- **MarkIcon** (theme={{theme}}, platform=desk, who=iris, size=18)
- **MarkIcon** (theme={{theme}}, platform=desk, who=iris, size=18)
- **ChatComposer** (theme={{theme}}, bare={{ true }}, part=field, who={{botName}}, state=idle, placeholder={{message}})

## Token

`--danger`, `--elevation-composer`, `--elevation-composer-focus`, `--elevation-modal`, `--elevation-overlay`, `--fg`, `--fg-diff-added`, `--fg-diff-removed`, `--fg-disabled`, `--fg-muted`, `--fg-on-popover`, `--fg-on-primary`, `--fg-on-tile-1`, `--fg-on-tile-2`, `--fg-on-tile-3`, `--fg-on-tile-4`, `--fg-subtle`, `--fg-terminal`, `--fill-diff-added`, `--fill-diff-removed`, `--fill-faint`, `--fill-hover`, `--fill-primary`, `--fill-regular`, `--fill-scrim`, `--fill-selected`, `--fill-strong`, `--font-mono`, `--font-sans`, `--line`, `--line-focus`, `--line-hair`, `--line-overlay`, `--line-overlay-divider`, `--radius-bubble`, `--radius-capsule`, `--radius-card`, `--radius-inner`, `--radius-panel`, `--radius-row`, `--radius-tile`, `--status-done`, `--surface-float`, `--surface-ground`, `--surface-pane`, `--surface-popover`, `--surface-terminal`, `--tile-1`, `--tile-2`, `--tile-3`, `--tile-4`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- component **DeskShell**
- component **DeskWorkspaceBar**
- main aria-label=“{{name}}”
  - header
    - button aria-label=“All Projects of Payments” type=“button”
      - svg
      - “All Projects”
    - if `{{mover}}`
      - button aria-expanded=“{{mover.open}}” type=“button”
        - if `{{mover.who}}`
          - component **MarkIcon**
        - “{{mover.text}}”
        - svg
      - if `{{mover.menu}}`
        - div role=“menu” aria-label=“Who moves this Project forward”
          - p “Moves this Project forward for you. The goal, Tasks and decisions stay when you choose another.”
          - each `{{mover.menu}}` as `m`
            - if `{{m.line}}`
              - div role=“separator”
            - button role=“{{m.role}}” aria-checked=“{{m.checked}}” type=“button”
              - if `{{m.who}}`
                - component **MarkIcon**
              - if `{{m.icon}}`
                - svg
              - “{{m.name}}”
              - “{{m.place}}”
              - if `{{m.on}}`
                - svg
    - each `{{pages}}` as `p`
      - button aria-pressed=“{{p.on}}” type=“button” “{{p.text}}”
    - if `{{pin}}`
      - button aria-label=“{{pin.label}}” aria-pressed=“{{pin.on}}” type=“button” title=“{{pin.label}}”
        - svg
    - if `{{dots}}`
      - button aria-label=“More” aria-expanded=“{{dots.open}}” type=“button” title=“More”
        - svg
      - if `{{dots.menu}}`
        - div role=“menu” aria-label=“{{name}}”
          - each `{{dots.menu}}` as `m`
            - if `{{m.line}}`
              - div role=“separator”
            - button role=“menuitem” type=“button”
              - svg
              - “{{m.name}}”
  - if `{{bones}}`
    - section aria-label=“Loading the Project”
      - each `{{bones}}` as `k`
      - if `{{slow}}`
        - p role=“status”
          - “Still loading this Project. The connection is slow.”
          - button type=“button” “Try again”
  - if `{{gone}}`
    - section aria-label=“Payments v2 was deleted”
      - h1 “Payments v2 was deleted”
      - p “You deleted it on December 22. Its Tasks and Documents are still there, and Iris no longer moves it forward. You can restore it until January 21.”
      - button type=“button” “Restore”
  - if `{{fresh}}`
    - section aria-label=“New Project”
      - if `{{fresh.name}}`
        - p
          - svg
          - “{{fresh.name}}”
      - h1 “What should be true when it is done?”
      - p “{{fresh.about}}”
      - p
        - “{{fresh.text}}”
        - “{{fresh.hint}}”
      - each `{{fresh.chips}}` as `c`
        - button aria-label=“{{c.label}}” type=“button”
          - if `{{c.who}}`
            - component **MarkIcon**
          - if `{{c.icon}}`
            - svg
          - “{{c.text}}”
        - if `{{c.menu}}`
          - div role=“listbox” aria-label=“Repositories”
            - each `{{c.menu}}` as `m`
              - if `{{m.line}}`
                - div role=“separator”
              - button role=“option” aria-selected=“{{m.on}}” type=“button”
                - svg
                - “{{m.name}}”
                - “{{m.note}}”
                - if `{{m.tick}}`
                  - svg
      - button aria-label=“{{fresh.go}}” type=“button” title=“{{fresh.go}}”
        - svg
  - if `{{body}}`
    - h1
      - svg
      - “{{name}}”
      - if `{{naming}}`
        - span role=“textbox” aria-label=“Name this Project” “Name this Project”
    - p
      - each `{{about}}` as `a`
        - span role=“{{a.role}}” “{{a.text}}”
    - if `{{news}}`
      - if `{{speaker}}`
        - component **MarkIcon**
      - p “{{news.when}} {{news.text}}”
    - if `{{reads}}`
      - section aria-label=“What Iris has read”
        - each `{{reads}}` as `q`
          - svg role=“img” aria-label=“{{q.said}}”
          - h2 “{{q.title}}”
          - if `{{q.text}}`
            - p “{{q.text}}”
          - if `{{q.now}}`
            - p role=“status”
              - “{{q.now}}”
              - “{{q.time}}”
    - if `{{loose}}`
      - button type=“button” “Show the whole brief”
    - each `{{outcomes}}` as `o`
      - section aria-label=“{{o.title}}”
        - if `{{o.ring}}`
          - span role=“img” aria-label=“{{o.said}}”
            - svg
        - h2
          - span role=“{{o.role}}” “{{o.title}}”
          - “{{o.count}}”
          - if `{{o.menu}}`
            - button aria-label=“More” aria-expanded=“true” type=“button” title=“More”
              - svg
        - if `{{o.menu}}`
          - div role=“menu” aria-label=“{{o.title}}”
            - each `{{o.menu}}` as `m`
              - if `{{m.line}}`
                - div role=“separator”
              - button role=“menuitem” type=“button”
                - svg
                - “{{m.name}}”
        - if `{{o.proof}}`
          - p “{{o.proof}}”
          - each `{{o.shows}}` as `v`
            - button type=“button”
              - svg
              - “{{v.text}}”
        - if `{{o.rows}}`
          - ul
            - each `{{o.rows}}` as `r`
              - li
                - a aria-label=“{{r.name}}, {{r.said}}” → DeskTaskDetail
                - if `{{r.state}}`
                  - component **StateMark**
                - if `{{r.waits}}`
                  - svg
                - “{{r.name}}”
                - “{{r.now}}”
                - if `{{r.faces}}`
                  - each `{{r.faces}}` as `f`
                    - component **MarkIcon**
        - if `{{o.more}}`
          - button aria-expanded=“false” type=“button”
            - “{{o.more}}”
            - svg
        - if `{{o.add}}`
          - button type=“button”
            - svg
            - “Add Task”
    - if `{{write}}`
      - div role=“textbox” aria-label=“What has to be true?” “{{write}}”
      - button type=“button” “Cancel”
      - button type=“button” “Add”
    - if `{{addOutcome}}`
      - button type=“button”
        - svg
        - “Add outcome”
    - if `{{limits}}`
      - section aria-label=“What Iris may do”
        - each `{{limits}}` as `l`
          - h2 “{{l.title}}”
          - each `{{l.lines}}` as `x`
            - p “{{x}}”
    - if `{{dock}}`
      - if `{{undo}}`
        - div role=“status”
          - “{{noticeText}}”
          - button type=“button” “Undo”
          - button aria-label=“Close message” type=“button” title=“Close message”
            - svg
      - if `{{ask}}`
        - section aria-label=“{{ask.title}}”
          - if `{{ask.from}}`
            - if `{{ask.failed}}` “Failed”
            - “{{ask.from}}”
            - “{{ask.place}}”
          - h2 “{{ask.title}}”
          - p “{{ask.text}}”
          - if `{{ask.options}}`
            - div role=“group” aria-label=“Options”
              - each `{{ask.options}}` as `o`
                - button type=“button”
                  - “{{o.key}}”
                  - “{{o.text}}”
          - if `{{ask.quiet}}`
            - button type=“button” “{{ask.quiet}}”
          - if `{{ask.buttons}}`
            - each `{{ask.buttons}}` as `b`
              - button type=“button”
                - “{{b.text}}”
                - if `{{b.keys}}` “⌘⏎”
        - if `{{hasField}}`
      - if `{{hasField}}`
        - component **ChatComposer**
    - if `{{rail}}`
      - aside aria-label=“About this Project”
        - each `{{rail.facts}}` as `f`
          - “{{f.name}}”
          - button aria-label=“{{f.name}}: {{f.value}}” type=“button”
            - if `{{f.letter}}`
              - component **MarkIcon**
            - “{{f.value}}”
        - each `{{rail.parts}}` as `g`
          - section aria-label=“{{g.title}}”
            - h2
              - “{{g.title}}”
              - if `{{g.add}}`
                - button aria-label=“{{g.add}}” type=“button” title=“{{g.add}}”
                  - svg
            - each `{{g.rows}}` as `d`
              - if `{{d.text}}`
                - p “{{d.text}}”
              - if `{{d.by}}`
                - p “{{d.by}}”
              - if `{{d.write}}`
                - div role=“textbox” aria-label=“What was decided?” “{{d.write}}”
                - button type=“button” “Cancel”
                - button type=“button” “Add”
              - if `{{d.menu}}`
                - button aria-label=“More” aria-expanded=“true” type=“button” title=“More”
                  - svg
                - div role=“menu” aria-label=“{{d.text}}”
                  - each `{{d.menu}}` as `m`
                    - button role=“menuitem” type=“button”
                      - svg
                      - “{{m.name}}”
            - if `{{g.none}}`
              - p “{{g.none}}”
    - if `{{versions}}`
      - component **EarlierVersions**
    - if `{{activity}}`
      - aside aria-label=“Activity”
        - h2
          - “Activity”
          - button aria-label=“Close” type=“button” title=“Close”
            - svg
        - ol
          - each `{{activity}}` as `e`
            - li
              - p “{{e.text}}”
              - p “{{e.by}}”
- if `{{veil}}`
- if `{{watch}}`
  - aside aria-label=“{{watchTitle}}”
    - header
      - component **MarkIcon**
      - “{{watchTitle}}”
      - “MacBook Pro”
      - button type=“button” “Take control”
      - button aria-label=“Close” type=“button” title=“Close”
        - svg
    - each `{{watch}}` as `w` “{{w.text}}”
    - footer
      - component **MarkIcon**
      - “Iris answers this agent. You are observing.”
- if `{{review}}`
  - aside aria-label=“Review”
    - header
      - h2 “Review”
      - “{{review.outcome}}”
      - button type=“button” “Open Task”
      - button aria-label=“Close” type=“button” title=“Close”
        - svg
    - if `{{review.away}}`
      - p role=“status” “{{review.away}}”
    - component **ReviewCard**
- if `{{talks}}`
  - aside aria-label=“Conversation”
    - header
      - h2 “Conversation”
      - “Only you see it”
      - button aria-label=“Close” type=“button” title=“Close”
        - svg
    - if `{{first}}`
      - “Today, 9:41”
      - p “Why is this late?”
      - component **MarkIcon**
      - p “Mei’s Task about failed payouts waits for the refund flow, which Leen still works on. Your own two Tasks wait for nobody.”
    - if `{{told}}`
      - “Yesterday, 18:20”
      - p “Keep going tonight. Leave refunds to Leen.”
      - component **MarkIcon**
      - p “Will do. For Apple Pay I would keep the old path until January 16. Apple has not confirmed the merchant ID yet.”
      - div role=“separator” aria-label=“PR acceptance took over from Iris” “PR acceptance took over from Iris”
      - section aria-label=“What PR acceptance was told”
        - h3 “What PR acceptance was told”
        - each `{{told}}` as `s`
          - p “{{s.title}}”
          - each `{{s.lines}}` as `x`
            - p “{{x}}”
    - if `{{veil}}`
      - div role=“status”
        - “{{noticeText}}”
        - button type=“button” “Undo”
        - button aria-label=“Close message” type=“button” title=“Close message”
          - svg
      - component **ChatComposer**
- if `{{may}}`
  - section role=“dialog” aria-label=“What Iris may do in Payments v2” aria-modal=“true”
    - h2 “What Iris may do in Payments v2”
    - p “Approved on December 9. A change holds for what starts next.”
    - “Works in”
    - div role=“group”
      - each `{{may.repos}}` as `q`
        - “{{q}}”
        - button aria-label=“Remove {{q}}” type=“button” title=“Remove {{q}}”
          - svg
      - button type=“button” “Add…”
    - “Agents at once”
    - div role=“radiogroup”
      - each `{{may.agents}}` as `q`
        - button role=“radio” aria-checked=“{{q.on}}” type=“button” “{{q.text}}”
    - “Without asking”
    - div role=“group”
      - each `{{may.alone}}` as `q`
        - button role=“switch” aria-checked=“{{q.on}}” type=“button” “{{q.text}}”
    - “Always asks you first”
    - p “Merging into main, touching live payments or customer data, and changing the goal”
    - button type=“button” “Cancel”
    - button type=“button”
      - “Save”
      - “⌘⏎”
- if `{{swap}}`
  - section role=“alertdialog” aria-label=“Switch to Iris for Payments v2?” aria-modal=“true”
    - h2 “Switch to Iris for Payments v2?”
    - p “Iris starts from the goal, the Tasks and the decisions of the Project.”
    - each `{{swap}}` as `w`
      - “{{w.name}}”
      - “{{w.text}}”
    - button type=“button” “Cancel”
    - button type=“button”
      - “Switch to Iris”
      - “⌘⏎”

## Copy

### Template

- “All Projects of Payments”
- “All Projects”
- “Who moves this Project forward”
- “Moves this Project forward for you. The goal, Tasks and decisions stay when you choose another.”
- “More”
- “Loading the Project”
- “Still loading this Project. The connection is slow.”
- “Try again”
- “Payments v2 was deleted”
- “You deleted it on December 22. Its Tasks and Documents are still there, and Iris no longer moves it forward. You can restore it until January 21.”
- “Restore”
- “New Project”
- “What should be true when it is done?”
- “Repositories”
- “Name this Project”
- “What Iris has read”
- “Show the whole brief”
- “{{r.name}}, {{r.said}}”
- “Add Task”
- “What has to be true?”
- “Cancel”
- “Add”
- “Add outcome”
- “What Iris may do”
- “Undo”
- “Close message”
- “Failed”
- “Options”
- “⌘⏎”
- “About this Project”
- “{{f.name}}: {{f.value}}”
- “What was decided?”
- “Activity”
- “Close”
- “MacBook Pro”
- “Take control”
- “Iris answers this agent. You are observing.”
- “Review”
- “Open Task”
- “Conversation”
- “Only you see it”
- “Today, 9:41”
- “Why is this late?”
- “Mei’s Task about failed payouts waits for the refund flow, which Leen still works on. Your own two Tasks wait for nobody.”
- “Yesterday, 18:20”
- “Keep going tonight. Leave refunds to Leen.”
- “Will do. For Apple Pay I would keep the old path until January 16. Apple has not confirmed the merchant ID yet.”
- “PR acceptance took over from Iris”
- “What PR acceptance was told”
- “What Iris may do in Payments v2”
- “Approved on December 9. A change holds for what starts next.”
- “Works in”
- “Remove {{q}}”
- “Add…”
- “Agents at once”
- “Without asking”
- “Always asks you first”
- “Merging into main, touching live payments or customer data, and changing the goal”
- “Save”
- “Switch to Iris for Payments v2?”
- “Iris starts from the goal, the Tasks and the decisions of the Project.”
- “Switch to Iris”

### Script (default data and state-switched copy)

- “M2.500 4.500h11v7h-11zM2.500 7h11”
- “M4 14V2.500M4 3h8l-2 2.750L12 8.500H4”
- “M5 5.500v5M5 5.500a1.500 1.500 0 1 0 0-3 1.500 1.500 0 0 0 0 3zM5 13.500a1.500 1.500 0 1 0 0-3 1.500 1.500 0 0 0 0 3zM11 6.500a1.500 1.500 0 1 0 0-3 1.500 1.500 0 0 0 0 3zM11 6.500c0 2.500-6 1.500-6 4”
- “M3 13V8M8 13V3M13 13V6”
- “M5 3.500l7.500 4.500L5 12.500z”
- “M3 8.500l3 3 7-7.500”
- “M9 1.750L4 9h4l-1 5.250L12 7H8z”
- “M8 2l1.850 3.750 4.150.600-3 2.920.710 4.130L8 11.450 4.290 13.400 5 9.270 2 6.350l4.150-.600z”
- “Sentry on-call”
- “PR acceptance”
- “Iris”
- “M”
- “L”
- “Z”
- “Fix Safari pay click”
- “Met”
- “Tasks done”
- “A shop takes a card payment by holding the card to the iPhone”
- “Read a card on the iPhone”
- “Starts now”
- “Send the payment to the new ledger”
- “A declined card says why, and can be tried again”
- “Show declined cards and try again”
- “After reading a card”
- “The shop can send a receipt”
- “Send the receipt by email”
- “After the ledger”
- “Every card payment settles through the new ledger”
- “Saved cards for returning customers”
- “Writing the test for expired cards”
- “Codex”
- “Refund flow for partial captures”
- “Leen’s MacBook, 2h”
- “Leen”
- “Claude”
- “Safari and Apple Pay work as well as Chrome”
- “Apple Pay on web checkout”
- “Needs a decision”
- “Ready for your review”
- “Safari checkout fixes”
- “Mei”
- “Safari 16 Apple Pay sheet fallback”
- “After Apple Pay”
- “European cards pass 3-D Secure without a second redirect”
- “Show 3-D Secure errors next to the card field”
- “On staging”
- “When Apple confirms the merchant ID”
- “Tried with test cards of four banks. All stayed on the page.”
- “Recording, 1:12”
- “Edit”
- “M10.500 3l2.500 2.500L5.500 13H3v-2.500z”
- “Add Task”
- “M8 3v10M3 8h10”
- “Not met yet”
- “M6 4L2.500 7.500 6 11M2.500 7.500h7a3.500 3.500 0 0 1 0 7H8”
- “Remove”
- “M2.750 4.250h10.500M6.250 4.250V2.750h3.500v1.500M4 4.250l.750 9h6.500l.750-9”
- “Not started”
- “You”
- “Unassigned”
- “After the pause”
- “Nobody works on it”
- “You opened it again just now.”
- “Failed”
- “Leen’s MacBook, 12m”
- “Waits for Leen’s decision”
- “Waits for Leen’s review”
- “A failed payout is found and paid the same day”
- “Reconcile failed payouts”
- “After the refund flow”
- “Every payout can be checked against the books”
- “Audit payout CSV export”
- “Merchants get a receipt they can read”
- “Send payout receipts in the merchant’s language”
- “January 8”
- “Show saved cards to returning customers, also when one of them has expired”
- “Safari and Apple Pay work as well as Chrome, on every iPhone and Mac that Apple still updates”
- “Outcome”
- “Rests until Mac mini is back”
- “Comparison”
- “Paid on Safari 16 and 17, Chrome and Firefox. Apple Pay was tried on an iPhone.”
- “Recording, 0:48”
- “> Saved cards for returning customers”
- “• Read src/checkout/card-menu.tsx”
- “• Read src/ledger/client.ts”
- “The ledger client already stores a card token,”
- “so the menu only has to list them.”
- “• Edited src/checkout/saved-cards.ts (+64 -0)”
- “? Show expired cards in the menu, or hide them?”
- “Iris: Show them greyed out, with "Expired".”
- “Mei asked for that in PAY-35.”
- “• Ran pnpm test saved-cards”
- “• Writing the test for expired cards (12m)”
- “How a card is paid today”
- “The card form in acme/pay can be used again. Only reading the card is new.”
- “How a payment is booked”
- “acme/ledger does not know payments from an iPhone yet. That is a small change.”
- “What Apple asks for”
- “Reading the terms for card payments on an iPhone”
- “The plan”
- “You can leave, and nothing starts before you have seen it.”
- “An iPhone XS or newer, and one form that the shop signs once.”
- “After your answer.”
- “Ready in a few minutes. You can leave, and nothing starts before you have seen it.”
- “Not read yet.”
- “After Iris has read your code.”
- “> 导出对账单时保留已退款的结算，并用负数标出”
- “• Read src/payouts/export.ts”
- “• Read src/payouts/export.test.ts”
- “现在的导出会跳过已退款的结算，”
- “所以合计和银行对账单对不上。”
- “• Edited src/payouts/export.ts (+18 -4)”
- “41 + // 退款记为负数”
- “? 退款的日期用申请日还是到账日？”
- “Iris: 用到账日。”
- “Leen 在十二月十四日定的。”
- “• Ran pnpm test export”
- “• 正在补充跨月退款的测试 (6m)”
- “修复退款金额对不上的问题”
- “导出的对账单要包含已退款的结算吗？”
- “现在不包含，所以合计和银行对账单总是对不上。Iris 建议包含，并用负数标出，这样财务核对时不用再翻退款记录。”
- “包含，用负数标出”
- “不包含，和现在一样”
- “This takes longer than usual”
- “Apple’s pages have not answered for 5 minutes. Iris can make the plan without them and mark what it could not check.”
- “Plan without them”
- “Reading acme/pay”
- “Iris cannot open acme/pay”
- “The sign-in to GitHub on MacBook Pro has expired. What you wrote is kept, and Iris goes on by itself after you sign in.”
- “Choose another repository…”
- “Reconnect”
- “Keep Apple Pay on the old path until January 16?”
- “Answered on iPhone: Keep the old path”
- “A Bot can plan the rest”
- “It reads your code, suggests what has to be true and makes the Tasks. You can also write all of it here by hand.”
- “New Bot…”
- “You finished this Project on January 15”
- “No Bot works on it any more. The page, its decisions and its Tasks stay.”
- “Reopen”
- “You paused this Project”
- “Agents at work finish what they began, and nothing new starts. You can still review.”
- “Continue”
- “You canceled this Project”
- “No Bot starts anything here. Its Tasks stay as they are, and people can go on with them.”
- “Everything is met”
- “Leen leads this Project and can finish it.”
- “Remind Leen”
- “This is how it was on December 14”
- “Mei edited it. Restoring keeps the versions after it, and changes no Task.”
- “Back to now”
- “Restore this version”
- “Should shops take cards without a connection too?”
- “Online only is ready sooner. Without a connection, a card can still be declined after the customer has left.”
- “Online only for now”
- “With and without a connection”
- “The Safari pay click is fixed”
- “Safari 17, Chrome and Firefox pass. VoiceOver needs your check.”
- “Review”
- “Nobody can test saved cards yet”
- “The test account of the ledger has no cards, and Iris may not add any. Codex tried twice, then Claude Code. The code is written, and everything else goes on.”
- “Go on without this test, and say so in the result”
- “Wait, I will add cards to the test account”
- “Cancel Task…”
- “Let Iris work on your Task here?”
- “Audit payout CSV export is yours and has not started. Iris works on it on MacBook Pro, and you review the result.”
- “Not now”
- “Let Iris start”
- “Should the export list refunded payouts too?”
- “It leaves them out today, so the total never matches the bank. Your answer becomes a decision of the Project, which Mei leads.”
- “List them with a minus”
- “Leave them out, as today”
- “Sort the Tasks by what has to be true?”
- “Iris reads the brief and all 14 Tasks and shows you a suggestion. Nothing changes before you agree.”
- “Sort the Tasks”
- “Go on like this?”
- “With Start, Iris also adds Tasks and works in acme/pay and acme/ledger, with up to 3 agents at once. It asks you before it merges into main or touches live payments.”
- “Only sort them”
- “Start”
- “Mac mini is offline”
- “Sentry on-call goes on by itself when it is back. Mei and Leen go on now, and you can still review.”
- “Switch to Iris…”
- “Start with this plan?”
- “Iris starts two Tasks now and the others when they can start.”
- “It works on staging, but Apple has not confirmed the merchant ID. Switched on now, it can fail for customers. Iris would keep the old path.”
- “Keep the old path”
- “Switch now”
- “Is this what you wanted?”
- “Everything you asked for is met. Finishing keeps the page and the decisions.”
- “Finish Project”
- “Iris suggested it, and you have not decided yet. It works on staging, but Apple has not confirmed the merchant ID, so switching now can fail for customers.”
- “in Payments v2”
- “Paste a link…”
- “商户当天就能收到货款”
- “失败的打款当天重新发起”
- “打款通知改用商户自己的语言”
- “部分退款之后，每一笔结算仍然能和银行对账单一一对上，不需要人工再去核对”
- “导出对账单时保留已退款的结算，并用负数标出，同时写清楚退款到账的日期和原来的订单号”
- “正在补充跨月退款的测试”
- “Safari 上点不动的付款按钮”
- “旧订单的退款也写进新账本”
- “欧洲的银行卡付款不用跳转两次”
- “把 3-D Secure 的错误显示在卡号旁边”
- “Open Tasks”
- “Not sorted yet”
- “Check the new fees page on small phones”
- “Conversation”
- “About”
- “Outcome opened again”
- “Decision taken back”
- “Iris is your Bot in this Project now”
- “PR acceptance took over from Iris”
- “Message”
- “Copy link”
- “M6.500 9.500l3-3M7 4.500l1.250-1.250a3 3 0 0 1 4.500 4.500L11.500 9M9 11.500l-1.250 1.250a3 3 0 0 1-4.500-4.500L4.500 7”
- “Change name and icon…”
- “Earlier versions”
- “M2.750 8a5.250 5.250 0 1 0 1.500-3.700M2.750 2.750v2.500h2.500M8 5.250V8l2 1.250”
- “Activity”
- “M2.500 8h2.500l2-4.500 2.500 9 1.500-4.500h2.500”
- “Pause Project”
- “M6 4v8M10 4v8”
- “Cancel Project”
- “M8 2.500a5.500 5.500 0 1 0 0 11 5.500 5.500 0 0 0 0-11M4.200 4.200l7.600 7.600”
- “Delete”
- “Add and split Tasks for this goal”
- “Start a Task when nothing is in its way”
- “Create Project”
- “Make a plan”
- “The Project starts with this. You make its Tasks, or a Bot of yours plans them later.”
- “Iris reads your code, asks what it has to know, and shows you a plan.”
- “Loyalty points”
- “Shops can take card payments on an iPhone, without a reader”
- “One sentence is enough”
- “Add repository”
- “Choose a repository”
- “Repository: acme/pay”
- “New Bot”
- “Bot: Iris”
- “New Project”
- “Tap to Pay”
- “Instant payouts”
- “把所有银行卡收款迁移到新账本，并在一月底之前关闭旧的结算页面”
- “Move all card payments to the new ledger before January ends”
- “Payments v2”
- “All Tasks”
- “Choose a Bot”
- “is offline”
- “is on it”
- “MacBook Pro”
- “Mac mini”
- “What Iris may do…”
- “M3 5h6M12 5h1M3 11h1M7 11h6M10.500 3.500v3M5.500 9.500v3”
- “Pause Iris here”
- “Open Iris”
- “M5.500 10.500l5-5M6.500 5.500h4v4”
- “Added the outcome “Safari and Apple Pay work as well as Chrome””
- “You, Dec 18”
- “Moved the target from January 9 to January 16”
- “Mei, Dec 14”
- “Added the outcome “European cards pass 3-D Secure without a second redirect””
- “Decided: Refunds and disputes stay on the old ledger for now”
- “Leen, Dec 14”
- “Added acme/ledger”
- “You, Dec 9”
- “Took back “Apple Pay moves first””
- “Gave the lead to zio-314”
- “Leen, Dec 8”
- “Gave the lead to Leen”
- “You, Dec 2”
- “Changed the name from Payments rewrite”
- “Decided: Write to the ledger only through its client”
- “You, Nov 28”
- “Started the Project”
- “Unpin”
- “Pin to sidebar”
- “所有银行卡收款改走新账本，同一笔付款不会记两次。商户当天收到货款，旧的结算页面在 1 月 16 日关闭。”
- “All card payments move to the new ledger, so no payment is booked twice and European cards are paid without leaving the page. The old checkout is switched off”
- “in the new year”
- “on January 16”
- “Shops can take card payments on an iPhone, without a reader.”
- “Merchants get their money the same day, not two days later. Every payout comes with a receipt and can be checked against the books.”
- “Every card payment settles through the new ledger, and European cards pass 3-D Secure without a second redirect. The old checkout is switched off on January 16.”
- “Shops take card payments on an iPhone, without buying a reader. A market stall can start to sell on the day it signs up.”
- “All card payments move to the new ledger, so no payment is booked twice and European cards are paid without leaving the page. The old checkout is switched off on January 16.”
- “昨晚以来：付款按钮在 Safari 上又能点了。我接着做了对账单导出。”
- “European cards now pass. Mei added a Task, and I am finding the outcome it belongs to.”
- “European cards now pass, tried with four banks. The next thing you will see here is saved cards, ready for your review.”
- “I work on the export, because that Task is yours. The plan is Mei’s, so I leave the rest as it is.”
- “Mei put the 3-D Secure errors on staging, and one Task is finished.”
- “Mei moved one Task behind the refund flow in Payments v2.”
- “two of these stand in your brief, the third I read from the Tasks. All 14 Tasks have a place, and none was changed.”
- “the card form you have can be used again. Only reading the card is new. I left offline payments out, as you said.”
- “I took over from Iris, and its work goes on. One thing is still open, so I ask you.”
- “This is how it was at 9:12. Iris goes on here. What the others did since then shows when you are back online.”
- “the Safari pay click is fixed. I went on with saved cards.”
- “Read”
- “Reading”
- “Not yet”
- “Iris goes ahead with”
- “Adding and splitting Tasks for this goal”
- “Changes in acme/pay and acme/ledger”
- “Up to 3 agents at once”
- “Iris asks you before”
- “Merging into main”
- “Touching live payments or customer data”
- “Changing the goal”
- “Progress”
- “All 14 Tasks done”
- “of 14 Tasks done”
- “Lead”
- “Target”
- “Add”
- “December 18, overdue”
- “January 16”
- “Works in”
- “Decisions”
- “先只支持人民币结算，外币等一月之后再说”
- “You, 2h”
- “退款以银行到账时间为准”
- “Documents”
- “结算上线手册”
- “Mei, 5m”
- “十二月九日故障记录”
- “zio-314, Dec 9”
- “One payout a day, at 18:00”
- “Payouts in euros first”
- “Mei, Dec 10”
- “Online payments only for now”
- “You, now”
- “Apple Pay stays on the old path until January 16”
- “You,”
- “not sent yet”
- “You, Dec 23”
- “Refunds and disputes stay on the old ledger for now”
- “Suggested, from your brief”
- “Write to the ledger only through its client”
- “zio-314, Nov 28”
- “Checkout runbook”
- “Refund policy”
- “Leen, Dec 18”
- “Incident log”
- “Add a Document”
- “Add a decision”
- “None yet”
- “Take back”
- “Tell Iris what is missing”
- “Ask Iris about this Project”
- “Or answer in your own words”
- “Or tell Iris what to try”
- “Add something Iris should know”
- “Tell Iris something about this Project”
- “Ask Iris about this result”
- “Or say what to change”
- “Or ask Iris about this Project”
- “Or say what to do instead”
- “Tell Iris something about this Task”
- “You can write to it when it is back”
- “Or say what is missing”
- “Tell Iris something about saved cards”
- “fix/退款金额对不上”
- “Mac mini is offline. What you see is kept in Payments, so you can decide now. The changed lines show when it is back.”
- “Decided”
- “Refunds stay with Leen”
- “Not decided”
- “Keep Apple Pay on the old path until January 16. Iris suggested it.”
- “Running”
- “Saved cards for returning customers, with Codex”
- “Starts again. What was done so far is only on Mac mini.”
- “Iris asks you what is still open.”
- “Stays ready for your review.”
- “Your conversation with Sentry on-call”
- “Stays on Mac mini. Iris gets a summary when it is back.”
- “Cancel”
- “M4 6.5h16v11H4zM4 10.5h16”
- “商户即时到账”
- “M13 3L6 13.500h6L10.500 21 18 10.500h-6z”
- “M6 21V4M6 5h12l-3 4 3 4H6”
- “Add an index to the orders table”
