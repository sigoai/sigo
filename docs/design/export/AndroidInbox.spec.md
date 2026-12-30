<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Android · Terminals (AndroidInbox)

- Source: [AndroidInbox.dc.html](../AndroidInbox.dc.html)
- Source hash: `sha256:945dfd3115b185dc`
- Page title: Android · Terminals
- Group: iPad / Android
- Preview size: 412 × 915
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `state` | enum | open / idleOpen / calm / people / mentions / space / spaceMenu / spaceEmpty / outside / offline / spaceOffline / noConnection / updating / updatingLong / loading / waitingLong / empty / menu / swiped / answered / invitation / accessRequest / explainerRequest / askNotify / long | "open" |
| `scroll` | enum | top / scrolled | "top" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| state=open / idleOpen / calm / people / mentions / space / spaceMenu / spaceEmpty / outside / offline / spaceOffline / noConnection / updating / updatingLong / loading / waitingLong / empty / menu / swiped / answered / invitation / accessRequest / explainerRequest / askNotify / long, scroll=top | android | partial | 1 |
| scroll=scrolled | android | partial | 0 |

State screenshots (run `pnpm design:render AndroidInbox` into `docs/design/export/AndroidInbox/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| state=open, scroll=top | dark | `AndroidInbox/state-open__scroll-top.dark.png` |
| state=open, scroll=top | light | `AndroidInbox/state-open__scroll-top.light.png` |
| state=idleOpen, scroll=top | dark | `AndroidInbox/state-idleOpen__scroll-top.dark.png` |
| state=idleOpen, scroll=top | light | `AndroidInbox/state-idleOpen__scroll-top.light.png` |
| state=calm, scroll=top | dark | `AndroidInbox/state-calm__scroll-top.dark.png` |
| state=calm, scroll=top | light | `AndroidInbox/state-calm__scroll-top.light.png` |
| state=people, scroll=top | dark | `AndroidInbox/state-people__scroll-top.dark.png` |
| state=people, scroll=top | light | `AndroidInbox/state-people__scroll-top.light.png` |
| state=mentions, scroll=top | dark | `AndroidInbox/state-mentions__scroll-top.dark.png` |
| state=mentions, scroll=top | light | `AndroidInbox/state-mentions__scroll-top.light.png` |
| state=space, scroll=top | dark | `AndroidInbox/state-space__scroll-top.dark.png` |
| state=space, scroll=top | light | `AndroidInbox/state-space__scroll-top.light.png` |
| state=spaceMenu, scroll=top | dark | `AndroidInbox/state-spaceMenu__scroll-top.dark.png` |
| state=spaceMenu, scroll=top | light | `AndroidInbox/state-spaceMenu__scroll-top.light.png` |
| state=spaceEmpty, scroll=top | dark | `AndroidInbox/state-spaceEmpty__scroll-top.dark.png` |
| state=spaceEmpty, scroll=top | light | `AndroidInbox/state-spaceEmpty__scroll-top.light.png` |
| state=outside, scroll=top | dark | `AndroidInbox/state-outside__scroll-top.dark.png` |
| state=outside, scroll=top | light | `AndroidInbox/state-outside__scroll-top.light.png` |
| state=offline, scroll=top | dark | `AndroidInbox/state-offline__scroll-top.dark.png` |
| state=offline, scroll=top | light | `AndroidInbox/state-offline__scroll-top.light.png` |
| state=spaceOffline, scroll=top | dark | `AndroidInbox/state-spaceOffline__scroll-top.dark.png` |
| state=spaceOffline, scroll=top | light | `AndroidInbox/state-spaceOffline__scroll-top.light.png` |
| state=noConnection, scroll=top | dark | `AndroidInbox/state-noConnection__scroll-top.dark.png` |
| state=noConnection, scroll=top | light | `AndroidInbox/state-noConnection__scroll-top.light.png` |
| state=updating, scroll=top | dark | `AndroidInbox/state-updating__scroll-top.dark.png` |
| state=updating, scroll=top | light | `AndroidInbox/state-updating__scroll-top.light.png` |
| state=updatingLong, scroll=top | dark | `AndroidInbox/state-updatingLong__scroll-top.dark.png` |
| state=updatingLong, scroll=top | light | `AndroidInbox/state-updatingLong__scroll-top.light.png` |
| state=loading, scroll=top | dark | `AndroidInbox/state-loading__scroll-top.dark.png` |
| state=loading, scroll=top | light | `AndroidInbox/state-loading__scroll-top.light.png` |
| state=waitingLong, scroll=top | dark | `AndroidInbox/state-waitingLong__scroll-top.dark.png` |
| state=waitingLong, scroll=top | light | `AndroidInbox/state-waitingLong__scroll-top.light.png` |
| state=empty, scroll=top | dark | `AndroidInbox/state-empty__scroll-top.dark.png` |
| state=empty, scroll=top | light | `AndroidInbox/state-empty__scroll-top.light.png` |
| state=menu, scroll=top | dark | `AndroidInbox/state-menu__scroll-top.dark.png` |
| state=menu, scroll=top | light | `AndroidInbox/state-menu__scroll-top.light.png` |
| state=swiped, scroll=top | dark | `AndroidInbox/state-swiped__scroll-top.dark.png` |
| state=swiped, scroll=top | light | `AndroidInbox/state-swiped__scroll-top.light.png` |
| state=answered, scroll=top | dark | `AndroidInbox/state-answered__scroll-top.dark.png` |
| state=answered, scroll=top | light | `AndroidInbox/state-answered__scroll-top.light.png` |
| state=invitation, scroll=top | dark | `AndroidInbox/state-invitation__scroll-top.dark.png` |
| state=invitation, scroll=top | light | `AndroidInbox/state-invitation__scroll-top.light.png` |
| state=accessRequest, scroll=top | dark | `AndroidInbox/state-accessRequest__scroll-top.dark.png` |
| state=accessRequest, scroll=top | light | `AndroidInbox/state-accessRequest__scroll-top.light.png` |
| state=explainerRequest, scroll=top | dark | `AndroidInbox/state-explainerRequest__scroll-top.dark.png` |
| state=explainerRequest, scroll=top | light | `AndroidInbox/state-explainerRequest__scroll-top.light.png` |
| state=askNotify, scroll=top | dark | `AndroidInbox/state-askNotify__scroll-top.dark.png` |
| state=askNotify, scroll=top | light | `AndroidInbox/state-askNotify__scroll-top.light.png` |
| state=long, scroll=top | dark | `AndroidInbox/state-long__scroll-top.dark.png` |
| state=long, scroll=top | light | `AndroidInbox/state-long__scroll-top.light.png` |
| scroll=scrolled | dark | `AndroidInbox/scroll-scrolled.dark.png` |
| scroll=scrolled | light | `AndroidInbox/scroll-scrolled.light.png` |

## Shared components

- **PhoneTerminals** (theme={{theme}}, platform=android, state={{state}}, scroll={{scroll}})

## Token

`--surface-canvas`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- component **PhoneTerminals**

## Copy

### Template

The template has no copy.

### Script (default data and state-switched copy)

The script has no copy.
