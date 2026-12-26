<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Android · Home (AndroidInbox)

- Source: [AndroidInbox.dc.html](../AndroidInbox.dc.html)
- Source hash: `sha256:bfa263ec8caf7ade`
- Page title: Android · Home
- Group: iPad / Android
- Preview size: 412 × 915
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `state` | enum | needsYou / longOptions / permission / terminalOnly / delivery / answered / answeredElsewhere / notSent / invitation / accessRequest / explainerRequest / result / calm / offline / noConnection / swiped / menu / long | "needsYou" |
| `handoff` | boolean | true / false | false |
| `scroll` | enum | top / scrolled | "top" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| state=needsYou / longOptions / permission / terminalOnly / delivery / answered / answeredElsewhere / notSent / invitation / accessRequest / explainerRequest / result / calm / offline / noConnection / swiped / menu / long, handoff=false, scroll=top | android | not-started | 0 |
| scroll=scrolled | android | not-started | 0 |
| handoff=true | android | not-started | 0 |

State screenshots (run `pnpm design:render AndroidInbox` into `docs/design/export/AndroidInbox/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| state=needsYou, handoff=false, scroll=top | dark | `AndroidInbox/state-needsYou__handoff-false__scroll-top.dark.png` |
| state=needsYou, handoff=false, scroll=top | light | `AndroidInbox/state-needsYou__handoff-false__scroll-top.light.png` |
| state=longOptions, handoff=false, scroll=top | dark | `AndroidInbox/state-longOptions__handoff-false__scroll-top.dark.png` |
| state=longOptions, handoff=false, scroll=top | light | `AndroidInbox/state-longOptions__handoff-false__scroll-top.light.png` |
| state=permission, handoff=false, scroll=top | dark | `AndroidInbox/state-permission__handoff-false__scroll-top.dark.png` |
| state=permission, handoff=false, scroll=top | light | `AndroidInbox/state-permission__handoff-false__scroll-top.light.png` |
| state=terminalOnly, handoff=false, scroll=top | dark | `AndroidInbox/state-terminalOnly__handoff-false__scroll-top.dark.png` |
| state=terminalOnly, handoff=false, scroll=top | light | `AndroidInbox/state-terminalOnly__handoff-false__scroll-top.light.png` |
| state=delivery, handoff=false, scroll=top | dark | `AndroidInbox/state-delivery__handoff-false__scroll-top.dark.png` |
| state=delivery, handoff=false, scroll=top | light | `AndroidInbox/state-delivery__handoff-false__scroll-top.light.png` |
| state=answered, handoff=false, scroll=top | dark | `AndroidInbox/state-answered__handoff-false__scroll-top.dark.png` |
| state=answered, handoff=false, scroll=top | light | `AndroidInbox/state-answered__handoff-false__scroll-top.light.png` |
| state=answeredElsewhere, handoff=false, scroll=top | dark | `AndroidInbox/state-answeredElsewhere__handoff-false__scroll-top.dark.png` |
| state=answeredElsewhere, handoff=false, scroll=top | light | `AndroidInbox/state-answeredElsewhere__handoff-false__scroll-top.light.png` |
| state=notSent, handoff=false, scroll=top | dark | `AndroidInbox/state-notSent__handoff-false__scroll-top.dark.png` |
| state=notSent, handoff=false, scroll=top | light | `AndroidInbox/state-notSent__handoff-false__scroll-top.light.png` |
| state=invitation, handoff=false, scroll=top | dark | `AndroidInbox/state-invitation__handoff-false__scroll-top.dark.png` |
| state=invitation, handoff=false, scroll=top | light | `AndroidInbox/state-invitation__handoff-false__scroll-top.light.png` |
| state=accessRequest, handoff=false, scroll=top | dark | `AndroidInbox/state-accessRequest__handoff-false__scroll-top.dark.png` |
| state=accessRequest, handoff=false, scroll=top | light | `AndroidInbox/state-accessRequest__handoff-false__scroll-top.light.png` |
| state=explainerRequest, handoff=false, scroll=top | dark | `AndroidInbox/state-explainerRequest__handoff-false__scroll-top.dark.png` |
| state=explainerRequest, handoff=false, scroll=top | light | `AndroidInbox/state-explainerRequest__handoff-false__scroll-top.light.png` |
| state=result, handoff=false, scroll=top | dark | `AndroidInbox/state-result__handoff-false__scroll-top.dark.png` |
| state=result, handoff=false, scroll=top | light | `AndroidInbox/state-result__handoff-false__scroll-top.light.png` |
| state=calm, handoff=false, scroll=top | dark | `AndroidInbox/state-calm__handoff-false__scroll-top.dark.png` |
| state=calm, handoff=false, scroll=top | light | `AndroidInbox/state-calm__handoff-false__scroll-top.light.png` |
| state=offline, handoff=false, scroll=top | dark | `AndroidInbox/state-offline__handoff-false__scroll-top.dark.png` |
| state=offline, handoff=false, scroll=top | light | `AndroidInbox/state-offline__handoff-false__scroll-top.light.png` |
| state=noConnection, handoff=false, scroll=top | dark | `AndroidInbox/state-noConnection__handoff-false__scroll-top.dark.png` |
| state=noConnection, handoff=false, scroll=top | light | `AndroidInbox/state-noConnection__handoff-false__scroll-top.light.png` |
| state=swiped, handoff=false, scroll=top | dark | `AndroidInbox/state-swiped__handoff-false__scroll-top.dark.png` |
| state=swiped, handoff=false, scroll=top | light | `AndroidInbox/state-swiped__handoff-false__scroll-top.light.png` |
| state=menu, handoff=false, scroll=top | dark | `AndroidInbox/state-menu__handoff-false__scroll-top.dark.png` |
| state=menu, handoff=false, scroll=top | light | `AndroidInbox/state-menu__handoff-false__scroll-top.light.png` |
| state=long, handoff=false, scroll=top | dark | `AndroidInbox/state-long__handoff-false__scroll-top.dark.png` |
| state=long, handoff=false, scroll=top | light | `AndroidInbox/state-long__handoff-false__scroll-top.light.png` |
| scroll=scrolled | dark | `AndroidInbox/scroll-scrolled.dark.png` |
| scroll=scrolled | light | `AndroidInbox/scroll-scrolled.light.png` |
| handoff=true | dark | `AndroidInbox/handoff-true.dark.png` |
| handoff=true | light | `AndroidInbox/handoff-true.light.png` |

## Shared components

- **PhoneHome** (theme={{theme}}, platform=android, state={{home}}, handoff={{handoff}})
- **PhoneTabs** (theme={{theme}}, platform=android, tab=home, badge={{badge}})
- **MarkIcon** (theme={{theme}}, platform=android, who=claude, size=24)

## Token

`--elevation-overlay`, `--fg`, `--fg-muted`, `--fill-scrim`, `--fill-strong`, `--surface-canvas`, `--surface-card`, `--surface-modal`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- main aria-label=“Home”
  - component **PhoneHome**
- if `{{scrolled}}`
- header aria-label=“Home app bar”
  - if `{{scrolled}}` “{{shortTitle}}”
  - button aria-label=“Search” type=“button”
    - svg
  - button aria-label=“Settings” type=“button”
    - svg
- if `{{answered}}`
  - div role=“status”
    - “Answered “Mark as unverified””
    - “SIGO-13 wrap-up”
    - button type=“button” “Undo”
- component **PhoneTabs**
- if `{{menu}}`
  - article aria-label=“Audit terminal shortcuts”
    - component **MarkIcon**
    - “Audit terminal shortcuts”
    - “Two wrong shortcuts are fixed”
  - div role=“menu” aria-label=“Actions for Audit terminal shortcuts”
    - each `{{menuItems}}` as `m`
      - button role=“menuitem” type=“button”
        - svg
        - “{{m.label}}”

## Copy

### Template

- “Home”
- “Home app bar”
- “Search”
- “Settings”
- “Answered “Mark as unverified””
- “SIGO-13 wrap-up”
- “Undo”
- “Audit terminal shortcuts”
- “Two wrong shortcuts are fixed”
- “Actions for Audit terminal shortcuts”

### Script (default data and state-switched copy)

- “need you”
- “Home”
- “Pin”
- “M12 17v5M9 10.760a2 2 0 0 1-1.110 1.790l-1.780.900A2 2 0 0 0 5 15.240V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.760a2 2 0 0 0-1.110-1.790l-1.780-.900A2 2 0 0 1 15 10.760V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z”
- “Mark as unread”
- “M12 7a5 5 0 1 0 0 10 5 5 0 1 0 0-10z”
- “Remind in 1 hour”
- “M12 3a9 9 0 1 0 0 18 9 9 0 1 0 0-18zM12 7v5l3 2”
- “Mute”
- “M8.700 3A6 6 0 0 1 18 8a21.300 21.300 0 0 0 .600 5M17 17H3s3-2 3-9a4.670 4.670 0 0 1 .300-1.700M10.300 21a1.940 1.940 0 0 0 3.400 0M2 2l20 20”
