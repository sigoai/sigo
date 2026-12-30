<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Component · PhoneTerminals list of terminals (PhoneTerminals)

- Source: [PhoneTerminals.dc.html](../PhoneTerminals.dc.html)
- Source hash: `sha256:7418d1dfb3d5c788`
- Page title: Component · PhoneTerminals
- Group: Shared components
- Preview size: 390 × 844
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `platform` | enum | ios / android | "ios" |
| `state` | enum | open / idleOpen / calm / people / mentions / space / spaceMenu / spaceEmpty / outside / offline / spaceOffline / noConnection / updating / updatingLong / loading / waitingLong / empty / menu / swiped / answered / invitation / accessRequest / explainerRequest / askNotify / long | "open" |
| `scroll` | enum | top / scrolled | "top" |
| `lent` | data | — | — |
| `h` | data | — | — |
| `top` | data | — | — |
| `open` | data | — | — |
| `tabs` | data | — | — |
| `plus` | data | — | — |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| platform=ios, state=open / idleOpen / calm / people / mentions / space / offline / spaceOffline / noConnection / updating / updatingLong / loading / waitingLong / empty / menu / swiped / answered / invitation / accessRequest / explainerRequest / askNotify / long, scroll=top / scrolled | ios | partial | 0 |
| platform=ios, state=spaceMenu / spaceEmpty / outside, scroll=top / scrolled | ios | partial | 1 |
| platform=android, state=open / idleOpen / calm / people / mentions / space / spaceMenu / spaceEmpty / outside / offline / spaceOffline / noConnection / updating / updatingLong / loading / waitingLong / empty / menu / swiped / answered / invitation / accessRequest / explainerRequest / askNotify / long, scroll=top / scrolled | android | partial | 1 |

State screenshots (run `pnpm design:render PhoneTerminals` into `docs/design/export/PhoneTerminals/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| platform=ios, state=open, scroll=top | dark | `PhoneTerminals/platform-ios__state-open__scroll-top.dark.png` |
| platform=ios, state=open, scroll=top | light | `PhoneTerminals/platform-ios__state-open__scroll-top.light.png` |
| platform=ios, state=open, scroll=scrolled | dark | `PhoneTerminals/platform-ios__state-open__scroll-scrolled.dark.png` |
| platform=ios, state=open, scroll=scrolled | light | `PhoneTerminals/platform-ios__state-open__scroll-scrolled.light.png` |
| platform=ios, state=idleOpen, scroll=top | dark | `PhoneTerminals/platform-ios__state-idleOpen__scroll-top.dark.png` |
| platform=ios, state=idleOpen, scroll=top | light | `PhoneTerminals/platform-ios__state-idleOpen__scroll-top.light.png` |
| platform=ios, state=idleOpen, scroll=scrolled | dark | `PhoneTerminals/platform-ios__state-idleOpen__scroll-scrolled.dark.png` |
| platform=ios, state=idleOpen, scroll=scrolled | light | `PhoneTerminals/platform-ios__state-idleOpen__scroll-scrolled.light.png` |
| platform=ios, state=calm, scroll=top | dark | `PhoneTerminals/platform-ios__state-calm__scroll-top.dark.png` |
| platform=ios, state=calm, scroll=top | light | `PhoneTerminals/platform-ios__state-calm__scroll-top.light.png` |
| platform=ios, state=calm, scroll=scrolled | dark | `PhoneTerminals/platform-ios__state-calm__scroll-scrolled.dark.png` |
| platform=ios, state=calm, scroll=scrolled | light | `PhoneTerminals/platform-ios__state-calm__scroll-scrolled.light.png` |
| platform=ios, state=people, scroll=top | dark | `PhoneTerminals/platform-ios__state-people__scroll-top.dark.png` |
| platform=ios, state=people, scroll=top | light | `PhoneTerminals/platform-ios__state-people__scroll-top.light.png` |
| platform=ios, state=people, scroll=scrolled | dark | `PhoneTerminals/platform-ios__state-people__scroll-scrolled.dark.png` |
| platform=ios, state=people, scroll=scrolled | light | `PhoneTerminals/platform-ios__state-people__scroll-scrolled.light.png` |
| platform=ios, state=mentions, scroll=top | dark | `PhoneTerminals/platform-ios__state-mentions__scroll-top.dark.png` |
| platform=ios, state=mentions, scroll=top | light | `PhoneTerminals/platform-ios__state-mentions__scroll-top.light.png` |
| platform=ios, state=mentions, scroll=scrolled | dark | `PhoneTerminals/platform-ios__state-mentions__scroll-scrolled.dark.png` |
| platform=ios, state=mentions, scroll=scrolled | light | `PhoneTerminals/platform-ios__state-mentions__scroll-scrolled.light.png` |
| platform=ios, state=space, scroll=top | dark | `PhoneTerminals/platform-ios__state-space__scroll-top.dark.png` |
| platform=ios, state=space, scroll=top | light | `PhoneTerminals/platform-ios__state-space__scroll-top.light.png` |
| platform=ios, state=space, scroll=scrolled | dark | `PhoneTerminals/platform-ios__state-space__scroll-scrolled.dark.png` |
| platform=ios, state=space, scroll=scrolled | light | `PhoneTerminals/platform-ios__state-space__scroll-scrolled.light.png` |
| platform=ios, state=offline, scroll=top | dark | `PhoneTerminals/platform-ios__state-offline__scroll-top.dark.png` |
| platform=ios, state=offline, scroll=top | light | `PhoneTerminals/platform-ios__state-offline__scroll-top.light.png` |
| platform=ios, state=offline, scroll=scrolled | dark | `PhoneTerminals/platform-ios__state-offline__scroll-scrolled.dark.png` |
| platform=ios, state=offline, scroll=scrolled | light | `PhoneTerminals/platform-ios__state-offline__scroll-scrolled.light.png` |
| platform=ios, state=spaceOffline, scroll=top | dark | `PhoneTerminals/platform-ios__state-spaceOffline__scroll-top.dark.png` |
| platform=ios, state=spaceOffline, scroll=top | light | `PhoneTerminals/platform-ios__state-spaceOffline__scroll-top.light.png` |
| platform=ios, state=spaceOffline, scroll=scrolled | dark | `PhoneTerminals/platform-ios__state-spaceOffline__scroll-scrolled.dark.png` |
| platform=ios, state=spaceOffline, scroll=scrolled | light | `PhoneTerminals/platform-ios__state-spaceOffline__scroll-scrolled.light.png` |
| platform=ios, state=noConnection, scroll=top | dark | `PhoneTerminals/platform-ios__state-noConnection__scroll-top.dark.png` |
| platform=ios, state=noConnection, scroll=top | light | `PhoneTerminals/platform-ios__state-noConnection__scroll-top.light.png` |
| platform=ios, state=noConnection, scroll=scrolled | dark | `PhoneTerminals/platform-ios__state-noConnection__scroll-scrolled.dark.png` |
| platform=ios, state=noConnection, scroll=scrolled | light | `PhoneTerminals/platform-ios__state-noConnection__scroll-scrolled.light.png` |
| platform=ios, state=updating, scroll=top | dark | `PhoneTerminals/platform-ios__state-updating__scroll-top.dark.png` |
| platform=ios, state=updating, scroll=top | light | `PhoneTerminals/platform-ios__state-updating__scroll-top.light.png` |
| platform=ios, state=updating, scroll=scrolled | dark | `PhoneTerminals/platform-ios__state-updating__scroll-scrolled.dark.png` |
| platform=ios, state=updating, scroll=scrolled | light | `PhoneTerminals/platform-ios__state-updating__scroll-scrolled.light.png` |
| platform=ios, state=updatingLong, scroll=top | dark | `PhoneTerminals/platform-ios__state-updatingLong__scroll-top.dark.png` |
| platform=ios, state=updatingLong, scroll=top | light | `PhoneTerminals/platform-ios__state-updatingLong__scroll-top.light.png` |
| platform=ios, state=updatingLong, scroll=scrolled | dark | `PhoneTerminals/platform-ios__state-updatingLong__scroll-scrolled.dark.png` |
| platform=ios, state=updatingLong, scroll=scrolled | light | `PhoneTerminals/platform-ios__state-updatingLong__scroll-scrolled.light.png` |
| platform=ios, state=loading, scroll=top | dark | `PhoneTerminals/platform-ios__state-loading__scroll-top.dark.png` |
| platform=ios, state=loading, scroll=top | light | `PhoneTerminals/platform-ios__state-loading__scroll-top.light.png` |
| platform=ios, state=loading, scroll=scrolled | dark | `PhoneTerminals/platform-ios__state-loading__scroll-scrolled.dark.png` |
| platform=ios, state=loading, scroll=scrolled | light | `PhoneTerminals/platform-ios__state-loading__scroll-scrolled.light.png` |
| platform=ios, state=waitingLong, scroll=top | dark | `PhoneTerminals/platform-ios__state-waitingLong__scroll-top.dark.png` |
| platform=ios, state=waitingLong, scroll=top | light | `PhoneTerminals/platform-ios__state-waitingLong__scroll-top.light.png` |
| platform=ios, state=waitingLong, scroll=scrolled | dark | `PhoneTerminals/platform-ios__state-waitingLong__scroll-scrolled.dark.png` |
| platform=ios, state=waitingLong, scroll=scrolled | light | `PhoneTerminals/platform-ios__state-waitingLong__scroll-scrolled.light.png` |
| platform=ios, state=empty, scroll=top | dark | `PhoneTerminals/platform-ios__state-empty__scroll-top.dark.png` |
| platform=ios, state=empty, scroll=top | light | `PhoneTerminals/platform-ios__state-empty__scroll-top.light.png` |
| platform=ios, state=empty, scroll=scrolled | dark | `PhoneTerminals/platform-ios__state-empty__scroll-scrolled.dark.png` |
| platform=ios, state=empty, scroll=scrolled | light | `PhoneTerminals/platform-ios__state-empty__scroll-scrolled.light.png` |
| platform=ios, state=menu, scroll=top | dark | `PhoneTerminals/platform-ios__state-menu__scroll-top.dark.png` |
| platform=ios, state=menu, scroll=top | light | `PhoneTerminals/platform-ios__state-menu__scroll-top.light.png` |
| platform=ios, state=menu, scroll=scrolled | dark | `PhoneTerminals/platform-ios__state-menu__scroll-scrolled.dark.png` |
| platform=ios, state=menu, scroll=scrolled | light | `PhoneTerminals/platform-ios__state-menu__scroll-scrolled.light.png` |
| platform=ios, state=swiped, scroll=top | dark | `PhoneTerminals/platform-ios__state-swiped__scroll-top.dark.png` |
| platform=ios, state=swiped, scroll=top | light | `PhoneTerminals/platform-ios__state-swiped__scroll-top.light.png` |
| platform=ios, state=swiped, scroll=scrolled | dark | `PhoneTerminals/platform-ios__state-swiped__scroll-scrolled.dark.png` |
| platform=ios, state=swiped, scroll=scrolled | light | `PhoneTerminals/platform-ios__state-swiped__scroll-scrolled.light.png` |
| platform=ios, state=answered, scroll=top | dark | `PhoneTerminals/platform-ios__state-answered__scroll-top.dark.png` |
| platform=ios, state=answered, scroll=top | light | `PhoneTerminals/platform-ios__state-answered__scroll-top.light.png` |
| platform=ios, state=answered, scroll=scrolled | dark | `PhoneTerminals/platform-ios__state-answered__scroll-scrolled.dark.png` |
| platform=ios, state=answered, scroll=scrolled | light | `PhoneTerminals/platform-ios__state-answered__scroll-scrolled.light.png` |
| platform=ios, state=invitation, scroll=top | dark | `PhoneTerminals/platform-ios__state-invitation__scroll-top.dark.png` |
| platform=ios, state=invitation, scroll=top | light | `PhoneTerminals/platform-ios__state-invitation__scroll-top.light.png` |
| platform=ios, state=invitation, scroll=scrolled | dark | `PhoneTerminals/platform-ios__state-invitation__scroll-scrolled.dark.png` |
| platform=ios, state=invitation, scroll=scrolled | light | `PhoneTerminals/platform-ios__state-invitation__scroll-scrolled.light.png` |
| platform=ios, state=accessRequest, scroll=top | dark | `PhoneTerminals/platform-ios__state-accessRequest__scroll-top.dark.png` |
| platform=ios, state=accessRequest, scroll=top | light | `PhoneTerminals/platform-ios__state-accessRequest__scroll-top.light.png` |
| platform=ios, state=accessRequest, scroll=scrolled | dark | `PhoneTerminals/platform-ios__state-accessRequest__scroll-scrolled.dark.png` |
| platform=ios, state=accessRequest, scroll=scrolled | light | `PhoneTerminals/platform-ios__state-accessRequest__scroll-scrolled.light.png` |
| platform=ios, state=explainerRequest, scroll=top | dark | `PhoneTerminals/platform-ios__state-explainerRequest__scroll-top.dark.png` |
| platform=ios, state=explainerRequest, scroll=top | light | `PhoneTerminals/platform-ios__state-explainerRequest__scroll-top.light.png` |
| platform=ios, state=explainerRequest, scroll=scrolled | dark | `PhoneTerminals/platform-ios__state-explainerRequest__scroll-scrolled.dark.png` |
| platform=ios, state=explainerRequest, scroll=scrolled | light | `PhoneTerminals/platform-ios__state-explainerRequest__scroll-scrolled.light.png` |
| platform=ios, state=askNotify, scroll=top | dark | `PhoneTerminals/platform-ios__state-askNotify__scroll-top.dark.png` |
| platform=ios, state=askNotify, scroll=top | light | `PhoneTerminals/platform-ios__state-askNotify__scroll-top.light.png` |
| platform=ios, state=askNotify, scroll=scrolled | dark | `PhoneTerminals/platform-ios__state-askNotify__scroll-scrolled.dark.png` |
| platform=ios, state=askNotify, scroll=scrolled | light | `PhoneTerminals/platform-ios__state-askNotify__scroll-scrolled.light.png` |
| platform=ios, state=long, scroll=top | dark | `PhoneTerminals/platform-ios__state-long__scroll-top.dark.png` |
| platform=ios, state=long, scroll=top | light | `PhoneTerminals/platform-ios__state-long__scroll-top.light.png` |
| platform=ios, state=long, scroll=scrolled | dark | `PhoneTerminals/platform-ios__state-long__scroll-scrolled.dark.png` |
| platform=ios, state=long, scroll=scrolled | light | `PhoneTerminals/platform-ios__state-long__scroll-scrolled.light.png` |
| platform=ios, state=spaceMenu, scroll=top | dark | `PhoneTerminals/platform-ios__state-spaceMenu__scroll-top.dark.png` |
| platform=ios, state=spaceMenu, scroll=top | light | `PhoneTerminals/platform-ios__state-spaceMenu__scroll-top.light.png` |
| platform=ios, state=spaceMenu, scroll=scrolled | dark | `PhoneTerminals/platform-ios__state-spaceMenu__scroll-scrolled.dark.png` |
| platform=ios, state=spaceMenu, scroll=scrolled | light | `PhoneTerminals/platform-ios__state-spaceMenu__scroll-scrolled.light.png` |
| platform=ios, state=spaceEmpty, scroll=top | dark | `PhoneTerminals/platform-ios__state-spaceEmpty__scroll-top.dark.png` |
| platform=ios, state=spaceEmpty, scroll=top | light | `PhoneTerminals/platform-ios__state-spaceEmpty__scroll-top.light.png` |
| platform=ios, state=spaceEmpty, scroll=scrolled | dark | `PhoneTerminals/platform-ios__state-spaceEmpty__scroll-scrolled.dark.png` |
| platform=ios, state=spaceEmpty, scroll=scrolled | light | `PhoneTerminals/platform-ios__state-spaceEmpty__scroll-scrolled.light.png` |
| platform=ios, state=outside, scroll=top | dark | `PhoneTerminals/platform-ios__state-outside__scroll-top.dark.png` |
| platform=ios, state=outside, scroll=top | light | `PhoneTerminals/platform-ios__state-outside__scroll-top.light.png` |
| platform=ios, state=outside, scroll=scrolled | dark | `PhoneTerminals/platform-ios__state-outside__scroll-scrolled.dark.png` |
| platform=ios, state=outside, scroll=scrolled | light | `PhoneTerminals/platform-ios__state-outside__scroll-scrolled.light.png` |
| platform=android, state=open, scroll=top | dark | `PhoneTerminals/platform-android__state-open__scroll-top.dark.png` |
| platform=android, state=open, scroll=top | light | `PhoneTerminals/platform-android__state-open__scroll-top.light.png` |
| platform=android, state=open, scroll=scrolled | dark | `PhoneTerminals/platform-android__state-open__scroll-scrolled.dark.png` |
| platform=android, state=open, scroll=scrolled | light | `PhoneTerminals/platform-android__state-open__scroll-scrolled.light.png` |
| platform=android, state=idleOpen, scroll=top | dark | `PhoneTerminals/platform-android__state-idleOpen__scroll-top.dark.png` |
| platform=android, state=idleOpen, scroll=top | light | `PhoneTerminals/platform-android__state-idleOpen__scroll-top.light.png` |
| platform=android, state=idleOpen, scroll=scrolled | dark | `PhoneTerminals/platform-android__state-idleOpen__scroll-scrolled.dark.png` |
| platform=android, state=idleOpen, scroll=scrolled | light | `PhoneTerminals/platform-android__state-idleOpen__scroll-scrolled.light.png` |
| platform=android, state=calm, scroll=top | dark | `PhoneTerminals/platform-android__state-calm__scroll-top.dark.png` |
| platform=android, state=calm, scroll=top | light | `PhoneTerminals/platform-android__state-calm__scroll-top.light.png` |
| platform=android, state=calm, scroll=scrolled | dark | `PhoneTerminals/platform-android__state-calm__scroll-scrolled.dark.png` |
| platform=android, state=calm, scroll=scrolled | light | `PhoneTerminals/platform-android__state-calm__scroll-scrolled.light.png` |
| platform=android, state=people, scroll=top | dark | `PhoneTerminals/platform-android__state-people__scroll-top.dark.png` |
| platform=android, state=people, scroll=top | light | `PhoneTerminals/platform-android__state-people__scroll-top.light.png` |
| platform=android, state=people, scroll=scrolled | dark | `PhoneTerminals/platform-android__state-people__scroll-scrolled.dark.png` |
| platform=android, state=people, scroll=scrolled | light | `PhoneTerminals/platform-android__state-people__scroll-scrolled.light.png` |
| platform=android, state=mentions, scroll=top | dark | `PhoneTerminals/platform-android__state-mentions__scroll-top.dark.png` |
| platform=android, state=mentions, scroll=top | light | `PhoneTerminals/platform-android__state-mentions__scroll-top.light.png` |
| platform=android, state=mentions, scroll=scrolled | dark | `PhoneTerminals/platform-android__state-mentions__scroll-scrolled.dark.png` |
| platform=android, state=mentions, scroll=scrolled | light | `PhoneTerminals/platform-android__state-mentions__scroll-scrolled.light.png` |
| platform=android, state=space, scroll=top | dark | `PhoneTerminals/platform-android__state-space__scroll-top.dark.png` |
| platform=android, state=space, scroll=top | light | `PhoneTerminals/platform-android__state-space__scroll-top.light.png` |
| platform=android, state=space, scroll=scrolled | dark | `PhoneTerminals/platform-android__state-space__scroll-scrolled.dark.png` |
| platform=android, state=space, scroll=scrolled | light | `PhoneTerminals/platform-android__state-space__scroll-scrolled.light.png` |
| platform=android, state=spaceMenu, scroll=top | dark | `PhoneTerminals/platform-android__state-spaceMenu__scroll-top.dark.png` |
| platform=android, state=spaceMenu, scroll=top | light | `PhoneTerminals/platform-android__state-spaceMenu__scroll-top.light.png` |
| platform=android, state=spaceMenu, scroll=scrolled | dark | `PhoneTerminals/platform-android__state-spaceMenu__scroll-scrolled.dark.png` |
| platform=android, state=spaceMenu, scroll=scrolled | light | `PhoneTerminals/platform-android__state-spaceMenu__scroll-scrolled.light.png` |
| platform=android, state=spaceEmpty, scroll=top | dark | `PhoneTerminals/platform-android__state-spaceEmpty__scroll-top.dark.png` |
| platform=android, state=spaceEmpty, scroll=top | light | `PhoneTerminals/platform-android__state-spaceEmpty__scroll-top.light.png` |
| platform=android, state=spaceEmpty, scroll=scrolled | dark | `PhoneTerminals/platform-android__state-spaceEmpty__scroll-scrolled.dark.png` |
| platform=android, state=spaceEmpty, scroll=scrolled | light | `PhoneTerminals/platform-android__state-spaceEmpty__scroll-scrolled.light.png` |
| platform=android, state=outside, scroll=top | dark | `PhoneTerminals/platform-android__state-outside__scroll-top.dark.png` |
| platform=android, state=outside, scroll=top | light | `PhoneTerminals/platform-android__state-outside__scroll-top.light.png` |
| platform=android, state=outside, scroll=scrolled | dark | `PhoneTerminals/platform-android__state-outside__scroll-scrolled.dark.png` |
| platform=android, state=outside, scroll=scrolled | light | `PhoneTerminals/platform-android__state-outside__scroll-scrolled.light.png` |
| platform=android, state=offline, scroll=top | dark | `PhoneTerminals/platform-android__state-offline__scroll-top.dark.png` |
| platform=android, state=offline, scroll=top | light | `PhoneTerminals/platform-android__state-offline__scroll-top.light.png` |
| platform=android, state=offline, scroll=scrolled | dark | `PhoneTerminals/platform-android__state-offline__scroll-scrolled.dark.png` |
| platform=android, state=offline, scroll=scrolled | light | `PhoneTerminals/platform-android__state-offline__scroll-scrolled.light.png` |
| platform=android, state=spaceOffline, scroll=top | dark | `PhoneTerminals/platform-android__state-spaceOffline__scroll-top.dark.png` |
| platform=android, state=spaceOffline, scroll=top | light | `PhoneTerminals/platform-android__state-spaceOffline__scroll-top.light.png` |
| platform=android, state=spaceOffline, scroll=scrolled | dark | `PhoneTerminals/platform-android__state-spaceOffline__scroll-scrolled.dark.png` |
| platform=android, state=spaceOffline, scroll=scrolled | light | `PhoneTerminals/platform-android__state-spaceOffline__scroll-scrolled.light.png` |
| platform=android, state=noConnection, scroll=top | dark | `PhoneTerminals/platform-android__state-noConnection__scroll-top.dark.png` |
| platform=android, state=noConnection, scroll=top | light | `PhoneTerminals/platform-android__state-noConnection__scroll-top.light.png` |
| platform=android, state=noConnection, scroll=scrolled | dark | `PhoneTerminals/platform-android__state-noConnection__scroll-scrolled.dark.png` |
| platform=android, state=noConnection, scroll=scrolled | light | `PhoneTerminals/platform-android__state-noConnection__scroll-scrolled.light.png` |
| platform=android, state=updating, scroll=top | dark | `PhoneTerminals/platform-android__state-updating__scroll-top.dark.png` |
| platform=android, state=updating, scroll=top | light | `PhoneTerminals/platform-android__state-updating__scroll-top.light.png` |
| platform=android, state=updating, scroll=scrolled | dark | `PhoneTerminals/platform-android__state-updating__scroll-scrolled.dark.png` |
| platform=android, state=updating, scroll=scrolled | light | `PhoneTerminals/platform-android__state-updating__scroll-scrolled.light.png` |
| platform=android, state=updatingLong, scroll=top | dark | `PhoneTerminals/platform-android__state-updatingLong__scroll-top.dark.png` |
| platform=android, state=updatingLong, scroll=top | light | `PhoneTerminals/platform-android__state-updatingLong__scroll-top.light.png` |
| platform=android, state=updatingLong, scroll=scrolled | dark | `PhoneTerminals/platform-android__state-updatingLong__scroll-scrolled.dark.png` |
| platform=android, state=updatingLong, scroll=scrolled | light | `PhoneTerminals/platform-android__state-updatingLong__scroll-scrolled.light.png` |
| platform=android, state=loading, scroll=top | dark | `PhoneTerminals/platform-android__state-loading__scroll-top.dark.png` |
| platform=android, state=loading, scroll=top | light | `PhoneTerminals/platform-android__state-loading__scroll-top.light.png` |
| platform=android, state=loading, scroll=scrolled | dark | `PhoneTerminals/platform-android__state-loading__scroll-scrolled.dark.png` |
| platform=android, state=loading, scroll=scrolled | light | `PhoneTerminals/platform-android__state-loading__scroll-scrolled.light.png` |
| platform=android, state=waitingLong, scroll=top | dark | `PhoneTerminals/platform-android__state-waitingLong__scroll-top.dark.png` |
| platform=android, state=waitingLong, scroll=top | light | `PhoneTerminals/platform-android__state-waitingLong__scroll-top.light.png` |
| platform=android, state=waitingLong, scroll=scrolled | dark | `PhoneTerminals/platform-android__state-waitingLong__scroll-scrolled.dark.png` |
| platform=android, state=waitingLong, scroll=scrolled | light | `PhoneTerminals/platform-android__state-waitingLong__scroll-scrolled.light.png` |
| platform=android, state=empty, scroll=top | dark | `PhoneTerminals/platform-android__state-empty__scroll-top.dark.png` |
| platform=android, state=empty, scroll=top | light | `PhoneTerminals/platform-android__state-empty__scroll-top.light.png` |
| platform=android, state=empty, scroll=scrolled | dark | `PhoneTerminals/platform-android__state-empty__scroll-scrolled.dark.png` |
| platform=android, state=empty, scroll=scrolled | light | `PhoneTerminals/platform-android__state-empty__scroll-scrolled.light.png` |
| platform=android, state=menu, scroll=top | dark | `PhoneTerminals/platform-android__state-menu__scroll-top.dark.png` |
| platform=android, state=menu, scroll=top | light | `PhoneTerminals/platform-android__state-menu__scroll-top.light.png` |
| platform=android, state=menu, scroll=scrolled | dark | `PhoneTerminals/platform-android__state-menu__scroll-scrolled.dark.png` |
| platform=android, state=menu, scroll=scrolled | light | `PhoneTerminals/platform-android__state-menu__scroll-scrolled.light.png` |
| platform=android, state=swiped, scroll=top | dark | `PhoneTerminals/platform-android__state-swiped__scroll-top.dark.png` |
| platform=android, state=swiped, scroll=top | light | `PhoneTerminals/platform-android__state-swiped__scroll-top.light.png` |
| platform=android, state=swiped, scroll=scrolled | dark | `PhoneTerminals/platform-android__state-swiped__scroll-scrolled.dark.png` |
| platform=android, state=swiped, scroll=scrolled | light | `PhoneTerminals/platform-android__state-swiped__scroll-scrolled.light.png` |
| platform=android, state=answered, scroll=top | dark | `PhoneTerminals/platform-android__state-answered__scroll-top.dark.png` |
| platform=android, state=answered, scroll=top | light | `PhoneTerminals/platform-android__state-answered__scroll-top.light.png` |
| platform=android, state=answered, scroll=scrolled | dark | `PhoneTerminals/platform-android__state-answered__scroll-scrolled.dark.png` |
| platform=android, state=answered, scroll=scrolled | light | `PhoneTerminals/platform-android__state-answered__scroll-scrolled.light.png` |
| platform=android, state=invitation, scroll=top | dark | `PhoneTerminals/platform-android__state-invitation__scroll-top.dark.png` |
| platform=android, state=invitation, scroll=top | light | `PhoneTerminals/platform-android__state-invitation__scroll-top.light.png` |
| platform=android, state=invitation, scroll=scrolled | dark | `PhoneTerminals/platform-android__state-invitation__scroll-scrolled.dark.png` |
| platform=android, state=invitation, scroll=scrolled | light | `PhoneTerminals/platform-android__state-invitation__scroll-scrolled.light.png` |
| platform=android, state=accessRequest, scroll=top | dark | `PhoneTerminals/platform-android__state-accessRequest__scroll-top.dark.png` |
| platform=android, state=accessRequest, scroll=top | light | `PhoneTerminals/platform-android__state-accessRequest__scroll-top.light.png` |
| platform=android, state=accessRequest, scroll=scrolled | dark | `PhoneTerminals/platform-android__state-accessRequest__scroll-scrolled.dark.png` |
| platform=android, state=accessRequest, scroll=scrolled | light | `PhoneTerminals/platform-android__state-accessRequest__scroll-scrolled.light.png` |
| platform=android, state=explainerRequest, scroll=top | dark | `PhoneTerminals/platform-android__state-explainerRequest__scroll-top.dark.png` |
| platform=android, state=explainerRequest, scroll=top | light | `PhoneTerminals/platform-android__state-explainerRequest__scroll-top.light.png` |
| platform=android, state=explainerRequest, scroll=scrolled | dark | `PhoneTerminals/platform-android__state-explainerRequest__scroll-scrolled.dark.png` |
| platform=android, state=explainerRequest, scroll=scrolled | light | `PhoneTerminals/platform-android__state-explainerRequest__scroll-scrolled.light.png` |
| platform=android, state=askNotify, scroll=top | dark | `PhoneTerminals/platform-android__state-askNotify__scroll-top.dark.png` |
| platform=android, state=askNotify, scroll=top | light | `PhoneTerminals/platform-android__state-askNotify__scroll-top.light.png` |
| platform=android, state=askNotify, scroll=scrolled | dark | `PhoneTerminals/platform-android__state-askNotify__scroll-scrolled.dark.png` |
| platform=android, state=askNotify, scroll=scrolled | light | `PhoneTerminals/platform-android__state-askNotify__scroll-scrolled.light.png` |
| platform=android, state=long, scroll=top | dark | `PhoneTerminals/platform-android__state-long__scroll-top.dark.png` |
| platform=android, state=long, scroll=top | light | `PhoneTerminals/platform-android__state-long__scroll-top.light.png` |
| platform=android, state=long, scroll=scrolled | dark | `PhoneTerminals/platform-android__state-long__scroll-scrolled.dark.png` |
| platform=android, state=long, scroll=scrolled | light | `PhoneTerminals/platform-android__state-long__scroll-scrolled.light.png` |

## Shared components

- **MarkIcon** (theme={{theme}}, platform={{platform}}, who={{r.who}}, letter={{r.letter}}, quiet={{r.off}}, size=26)
- **SpaceMark** (theme={{theme}}, platform={{platform}}, space={{r.space}}, quiet={{r.off}}, size=13)
- **StateMark** (theme={{theme}}, platform={{platform}}, size=16, state=working)
- **EmptyArt** (theme={{theme}}, shape=mark)
- **PhoneTabs** (theme={{theme}}, platform={{platform}}, tab=terminals, terminals={{count}}, bots={{bots}})
- **MarkIcon** (theme={{theme}}, platform={{platform}}, who=claude, size=26)
- **MarkIcon** (theme={{theme}}, platform={{platform}}, who=person, letter={{ask.letter}}, size=26)

## Token

`--elevation-overlay`, `--fg`, `--fg-muted`, `--fg-on-primary`, `--fill-faint`, `--fill-primary`, `--fill-regular`, `--fill-scrim`, `--fill-selected`, `--fill-strong`, `--line-glass`, `--status-attention`, `--surface-canvas`, `--surface-card`, `--surface-glass`, `--surface-modal`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- main aria-label=“Terminals”
  - if `{{note}}`
    - p role=“status” “{{note}}”
  - if `{{retry}}`
    - button type=“button” “Try again”
  - if `{{shapes}}`
    - each `{{shapes}}` as `w`
  - each `{{groups}}` as `g`
    - section aria-label=“{{g.name}}”
      - h2
        - “{{g.name}}”
        - “{{g.count}}”
        - if `{{g.folds}}`
          - button aria-label=“{{g.name}}, {{g.count}}” aria-expanded=“{{g.open}}” type=“button”
            - svg
      - each `{{g.rows}}` as `r`
        - if `{{r.swiped}}`
          - button type=“button” “Mark as read”
          - button type=“button” “Later”
        - button aria-label=“{{r.label}}” aria-current=“{{r.current}}” type=“button”
          - component **MarkIcon**
          - if `{{r.needs}}`
          - “{{r.name}}”
          - if `{{r.space}}`
            - component **SpaceMark**
            - “{{r.space}}”
          - if `{{r.line}}` “{{r.line}}”
          - if `{{r.right}}` “{{r.right}}”
          - if `{{r.runs}}`
            - component **StateMark**
  - if `{{notify}}`
    - “Know when an agent needs you”
    - button type=“button” “Turn on”
- if `{{blank}}`
  - if `{{blank.art}}`
    - component **EmptyArt**
  - h2 “{{blank.title}}”
  - p “{{blank.text}}”
- header aria-label=“Terminals bar”
  - if `{{phone}}`
    - button aria-label=“{{menuLabel}}” type=“button”
      - svg
      - if `{{place.waits}}`
  - h1
    - button aria-label=“{{place.label}}” type=“button”
      - “{{place.name}}”
      - if `{{wide}}`
        - svg
      - if `{{place.dot}}`
  - if `{{updating}}`
    - span role=“status”
      - svg
      - “Updating…”
  - each `{{buttons}}` as `b`
    - button aria-label=“{{b.label}}” type=“button”
      - svg
- if `{{answered}}`
  - div role=“status”
    - “Answered “Mark as unverified””
    - “SIGO-13 wrap-up”
    - button type=“button” “Undo”
- if `{{tabs}}`
  - component **PhoneTabs**
- if `{{placeMenu}}`
  - div role=“menu” aria-label=“More for {{place.name}}”
    - each `{{placeMenu}}` as `m`
      - button role=“menuitem” type=“button”
        - “{{m.label}}”
        - if `{{m.note}}` “{{m.note}}”
- if `{{rowMenu}}`
  - article aria-label=“Audit terminal shortcuts”
    - component **MarkIcon**
    - “Audit terminal shortcuts”
  - div role=“menu” aria-label=“Actions for Audit terminal shortcuts”
    - each `{{rowMenu}}` as `m`
      - button role=“menuitem” type=“button”
        - svg
        - “{{m.label}}”
- if `{{ask}}`
  - section role=“dialog” aria-modal=“true”
    - header
      - component **MarkIcon**
      - “{{ask.from}}”
      - button aria-label=“Close” type=“button”
        - svg
    - h2 “{{ask.title}}”
    - p “{{ask.text}}”
    - button type=“button” “Decline”
    - button type=“button” “{{ask.yes}}”

## Copy

### Template

- “Terminals”
- “Try again”
- “{{g.name}}, {{g.count}}”
- “Mark as read”
- “Later”
- “Know when an agent needs you”
- “Turn on”
- “Terminals bar”
- “Updating…”
- “Answered “Mark as unverified””
- “SIGO-13 wrap-up”
- “Undo”
- “More for {{place.name}}”
- “Audit terminal shortcuts”
- “Actions for Audit terminal shortcuts”
- “Close”
- “Decline”

### Script (default data and state-switched copy)

- “Not in a Space”
- “SIGO-13 wrap-up”
- “Computer slowdown check”
- “Audit terminal shortcuts”
- “Review MR 769”
- “Metrics API”
- “Offline”
- “Claude Code”
- “Check GitHub Runner”
- “L”
- “Leen”
- “Join Payments?”
- “K”
- “Ken”
- “Let Ken into Design Crit?”
- “Let Leen read “How a terminal reaches your phone”?”
- “M”
- “Mei gave you PAY-46”
- “Apple Pay on web checkout”
- “B”
- “Bea in PAY-12”
- “@You Can you check the bank details?”
- “Ken in CRIT-4”
- “@You Does the new palette work in dark mode?”
- “Bea via Codex in PAY-15”
- “@You The two totals differ by $20.”
- “Leen · 2m”
- “Leen invited you as a Member. You will see its Tasks, Projects and Documents.”
- “Join”
- “Ken · 9m”
- “Ken opened a link to a Task and asked to join as a Member.”
- “Approve”
- “Leen · 6m”
- “It is private. Leen would be able to read it and add comments.”
- “Allow”
- “Translate every checkout error and check that no language wraps badly”
- “Rewrite how a phone is added without changing what people see”
- “Remove unused icons”
- “Move the pairing page to the new design system without changing the protocol”
- “Needs you”
- “Done”
- “Working”
- “Idle”
- “Other terminals”
- “pnpm dev”
- “Local: http://localhost:5173”
- “~/repos/edgex-web”
- “pnpm dev:web”
- “pnpm test --watch”
- “~/repos/acme-app”
- “needs you”
- “New”
- “M12 5v14M5 12h14”
- “More for”
- “M5 12h.01M12 12h.01M19 12h.01”
- “M12 5h.01M12 12h.01M12 19h.01”
- “Search”
- “M11 4.500a6.500 6.500 0 1 0 0 13 6.500 6.500 0 1 0 0-13zM16 16l4 4”
- “M4 9h16M4 15.500h10”
- “M4 7h16M4 12h16M4 17h16”
- “Spaces and Settings”
- “, something needs you in another Space”
- “All Spaces”
- “, choose a Space”
- “No connection. This is from 2 minutes ago.”
- “MacBook Pro has not answered yet. This is from 2 hours ago.”
- “Your computers have not answered yet. Sigo keeps trying.”
- “vps-tokyo is offline. Its agents keep running.”
- “Nothing is running”
- “Say what to do, and an agent starts.”
- “Nothing runs in media”
- “Say what to do, and an agent starts there.”
- “Changes”
- “Files”
- “Rename…”
- “Close Space…”
- “Pin”
- “M12 17v5M9 10.760a2 2 0 0 1-1.110 1.790l-1.780.900A2 2 0 0 0 5 15.240V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.760a2 2 0 0 0-1.110-1.790l-1.780-.900A2 2 0 0 1 15 10.760V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z”
- “Mark as unread”
- “M12 7a5 5 0 1 0 0 10 5 5 0 1 0 0-10z”
- “Remind in 1 hour”
- “M12 3a9 9 0 1 0 0 18 9 9 0 1 0 0-18zM12 7v5l3 2”
- “Mute”
- “M8.700 3A6 6 0 0 1 18 8a21.300 21.300 0 0 0 .600 5M17 17H3s3-2 3-9a4.670 4.670 0 0 1 .300-1.700M10.300 21a1.940 1.940 0 0 0 3.400 0M2 2l20 20”
- “%, transparent)”
