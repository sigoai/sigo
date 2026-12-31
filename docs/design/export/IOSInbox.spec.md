<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# iOS · Terminals (IOSInbox)

- Source: [IOSInbox.dc.html](../IOSInbox.dc.html)
- Source hash: `sha256:5e2d83e38efcced7`
- Page title: iOS · Terminals
- Group: iOS
- Preview size: 390 × 844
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
| state=open / idleOpen / calm / people / mentions / space / offline / spaceOffline / noConnection / updating / updatingLong / loading / waitingLong / empty / menu / swiped / answered / invitation / accessRequest / explainerRequest / askNotify / long, scroll=top | ios | partial | 0 |
| state=spaceMenu / spaceEmpty / outside, scroll=top | ios | partial | 1 |
| scroll=scrolled | ios | partial | 0 |

State screenshots (run `pnpm design:render IOSInbox` into `docs/design/export/IOSInbox/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| state=open, scroll=top | dark | `IOSInbox/state-open__scroll-top.dark.png` |
| state=open, scroll=top | light | `IOSInbox/state-open__scroll-top.light.png` |
| state=idleOpen, scroll=top | dark | `IOSInbox/state-idleOpen__scroll-top.dark.png` |
| state=idleOpen, scroll=top | light | `IOSInbox/state-idleOpen__scroll-top.light.png` |
| state=calm, scroll=top | dark | `IOSInbox/state-calm__scroll-top.dark.png` |
| state=calm, scroll=top | light | `IOSInbox/state-calm__scroll-top.light.png` |
| state=people, scroll=top | dark | `IOSInbox/state-people__scroll-top.dark.png` |
| state=people, scroll=top | light | `IOSInbox/state-people__scroll-top.light.png` |
| state=mentions, scroll=top | dark | `IOSInbox/state-mentions__scroll-top.dark.png` |
| state=mentions, scroll=top | light | `IOSInbox/state-mentions__scroll-top.light.png` |
| state=space, scroll=top | dark | `IOSInbox/state-space__scroll-top.dark.png` |
| state=space, scroll=top | light | `IOSInbox/state-space__scroll-top.light.png` |
| state=offline, scroll=top | dark | `IOSInbox/state-offline__scroll-top.dark.png` |
| state=offline, scroll=top | light | `IOSInbox/state-offline__scroll-top.light.png` |
| state=spaceOffline, scroll=top | dark | `IOSInbox/state-spaceOffline__scroll-top.dark.png` |
| state=spaceOffline, scroll=top | light | `IOSInbox/state-spaceOffline__scroll-top.light.png` |
| state=noConnection, scroll=top | dark | `IOSInbox/state-noConnection__scroll-top.dark.png` |
| state=noConnection, scroll=top | light | `IOSInbox/state-noConnection__scroll-top.light.png` |
| state=updating, scroll=top | dark | `IOSInbox/state-updating__scroll-top.dark.png` |
| state=updating, scroll=top | light | `IOSInbox/state-updating__scroll-top.light.png` |
| state=updatingLong, scroll=top | dark | `IOSInbox/state-updatingLong__scroll-top.dark.png` |
| state=updatingLong, scroll=top | light | `IOSInbox/state-updatingLong__scroll-top.light.png` |
| state=loading, scroll=top | dark | `IOSInbox/state-loading__scroll-top.dark.png` |
| state=loading, scroll=top | light | `IOSInbox/state-loading__scroll-top.light.png` |
| state=waitingLong, scroll=top | dark | `IOSInbox/state-waitingLong__scroll-top.dark.png` |
| state=waitingLong, scroll=top | light | `IOSInbox/state-waitingLong__scroll-top.light.png` |
| state=empty, scroll=top | dark | `IOSInbox/state-empty__scroll-top.dark.png` |
| state=empty, scroll=top | light | `IOSInbox/state-empty__scroll-top.light.png` |
| state=menu, scroll=top | dark | `IOSInbox/state-menu__scroll-top.dark.png` |
| state=menu, scroll=top | light | `IOSInbox/state-menu__scroll-top.light.png` |
| state=swiped, scroll=top | dark | `IOSInbox/state-swiped__scroll-top.dark.png` |
| state=swiped, scroll=top | light | `IOSInbox/state-swiped__scroll-top.light.png` |
| state=answered, scroll=top | dark | `IOSInbox/state-answered__scroll-top.dark.png` |
| state=answered, scroll=top | light | `IOSInbox/state-answered__scroll-top.light.png` |
| state=invitation, scroll=top | dark | `IOSInbox/state-invitation__scroll-top.dark.png` |
| state=invitation, scroll=top | light | `IOSInbox/state-invitation__scroll-top.light.png` |
| state=accessRequest, scroll=top | dark | `IOSInbox/state-accessRequest__scroll-top.dark.png` |
| state=accessRequest, scroll=top | light | `IOSInbox/state-accessRequest__scroll-top.light.png` |
| state=explainerRequest, scroll=top | dark | `IOSInbox/state-explainerRequest__scroll-top.dark.png` |
| state=explainerRequest, scroll=top | light | `IOSInbox/state-explainerRequest__scroll-top.light.png` |
| state=askNotify, scroll=top | dark | `IOSInbox/state-askNotify__scroll-top.dark.png` |
| state=askNotify, scroll=top | light | `IOSInbox/state-askNotify__scroll-top.light.png` |
| state=long, scroll=top | dark | `IOSInbox/state-long__scroll-top.dark.png` |
| state=long, scroll=top | light | `IOSInbox/state-long__scroll-top.light.png` |
| state=spaceMenu, scroll=top | dark | `IOSInbox/state-spaceMenu__scroll-top.dark.png` |
| state=spaceMenu, scroll=top | light | `IOSInbox/state-spaceMenu__scroll-top.light.png` |
| state=spaceEmpty, scroll=top | dark | `IOSInbox/state-spaceEmpty__scroll-top.dark.png` |
| state=spaceEmpty, scroll=top | light | `IOSInbox/state-spaceEmpty__scroll-top.light.png` |
| state=outside, scroll=top | dark | `IOSInbox/state-outside__scroll-top.dark.png` |
| state=outside, scroll=top | light | `IOSInbox/state-outside__scroll-top.light.png` |
| scroll=scrolled | dark | `IOSInbox/scroll-scrolled.dark.png` |
| scroll=scrolled | light | `IOSInbox/scroll-scrolled.light.png` |

## Shared components

- **PhoneTerminals** (theme={{theme}}, platform=ios, state={{state}}, scroll={{scroll}})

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
