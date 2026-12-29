<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# iOS · Lend a terminal (IOSLend)

- Source: [IOSLend.dc.html](../IOSLend.dc.html)
- Source hash: `sha256:50454adb2c790668`
- Page title: iOS · Lend a terminal
- Group: iOS
- Preview size: 390 × 844
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `platform` | enum | ios / android | "ios" |
| `state` | enum | rowMenu / terminalMenu / confirm / neverAsks / cannot / offline / lent / lentMenu / judging / candidates / draft / edit / draftOffline | "confirm" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| platform=ios, state=rowMenu / terminalMenu / confirm / neverAsks / cannot / offline / lent / lentMenu / judging / candidates / draft / edit / draftOffline | ios | partial | 0 |
| platform=android, state=rowMenu / confirm / lent / candidates / draft | android | partial | 0 |
| platform=android, state=terminalMenu / neverAsks / cannot / offline / lentMenu / judging / edit / draftOffline | android | not-started | 0 |

State screenshots (run `pnpm design:render IOSLend` into `docs/design/export/IOSLend/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| platform=ios, state=rowMenu | dark | `IOSLend/platform-ios__state-rowMenu.dark.png` |
| platform=ios, state=rowMenu | light | `IOSLend/platform-ios__state-rowMenu.light.png` |
| platform=ios, state=terminalMenu | dark | `IOSLend/platform-ios__state-terminalMenu.dark.png` |
| platform=ios, state=terminalMenu | light | `IOSLend/platform-ios__state-terminalMenu.light.png` |
| platform=ios, state=confirm | dark | `IOSLend/platform-ios__state-confirm.dark.png` |
| platform=ios, state=confirm | light | `IOSLend/platform-ios__state-confirm.light.png` |
| platform=ios, state=neverAsks | dark | `IOSLend/platform-ios__state-neverAsks.dark.png` |
| platform=ios, state=neverAsks | light | `IOSLend/platform-ios__state-neverAsks.light.png` |
| platform=ios, state=cannot | dark | `IOSLend/platform-ios__state-cannot.dark.png` |
| platform=ios, state=cannot | light | `IOSLend/platform-ios__state-cannot.light.png` |
| platform=ios, state=offline | dark | `IOSLend/platform-ios__state-offline.dark.png` |
| platform=ios, state=offline | light | `IOSLend/platform-ios__state-offline.light.png` |
| platform=ios, state=lent | dark | `IOSLend/platform-ios__state-lent.dark.png` |
| platform=ios, state=lent | light | `IOSLend/platform-ios__state-lent.light.png` |
| platform=ios, state=lentMenu | dark | `IOSLend/platform-ios__state-lentMenu.dark.png` |
| platform=ios, state=lentMenu | light | `IOSLend/platform-ios__state-lentMenu.light.png` |
| platform=ios, state=judging | dark | `IOSLend/platform-ios__state-judging.dark.png` |
| platform=ios, state=judging | light | `IOSLend/platform-ios__state-judging.light.png` |
| platform=ios, state=candidates | dark | `IOSLend/platform-ios__state-candidates.dark.png` |
| platform=ios, state=candidates | light | `IOSLend/platform-ios__state-candidates.light.png` |
| platform=ios, state=draft | dark | `IOSLend/platform-ios__state-draft.dark.png` |
| platform=ios, state=draft | light | `IOSLend/platform-ios__state-draft.light.png` |
| platform=ios, state=edit | dark | `IOSLend/platform-ios__state-edit.dark.png` |
| platform=ios, state=edit | light | `IOSLend/platform-ios__state-edit.light.png` |
| platform=ios, state=draftOffline | dark | `IOSLend/platform-ios__state-draftOffline.dark.png` |
| platform=ios, state=draftOffline | light | `IOSLend/platform-ios__state-draftOffline.light.png` |
| platform=android, state=rowMenu | dark | `IOSLend/platform-android__state-rowMenu.dark.png` |
| platform=android, state=rowMenu | light | `IOSLend/platform-android__state-rowMenu.light.png` |
| platform=android, state=confirm | dark | `IOSLend/platform-android__state-confirm.dark.png` |
| platform=android, state=confirm | light | `IOSLend/platform-android__state-confirm.light.png` |
| platform=android, state=lent | dark | `IOSLend/platform-android__state-lent.dark.png` |
| platform=android, state=lent | light | `IOSLend/platform-android__state-lent.light.png` |
| platform=android, state=candidates | dark | `IOSLend/platform-android__state-candidates.dark.png` |
| platform=android, state=candidates | light | `IOSLend/platform-android__state-candidates.light.png` |
| platform=android, state=draft | dark | `IOSLend/platform-android__state-draft.dark.png` |
| platform=android, state=draft | light | `IOSLend/platform-android__state-draft.light.png` |
| platform=android, state=terminalMenu | dark | `IOSLend/platform-android__state-terminalMenu.dark.png` |
| platform=android, state=terminalMenu | light | `IOSLend/platform-android__state-terminalMenu.light.png` |
| platform=android, state=neverAsks | dark | `IOSLend/platform-android__state-neverAsks.dark.png` |
| platform=android, state=neverAsks | light | `IOSLend/platform-android__state-neverAsks.light.png` |
| platform=android, state=cannot | dark | `IOSLend/platform-android__state-cannot.dark.png` |
| platform=android, state=cannot | light | `IOSLend/platform-android__state-cannot.light.png` |
| platform=android, state=offline | dark | `IOSLend/platform-android__state-offline.dark.png` |
| platform=android, state=offline | light | `IOSLend/platform-android__state-offline.light.png` |
| platform=android, state=lentMenu | dark | `IOSLend/platform-android__state-lentMenu.dark.png` |
| platform=android, state=lentMenu | light | `IOSLend/platform-android__state-lentMenu.light.png` |
| platform=android, state=judging | dark | `IOSLend/platform-android__state-judging.dark.png` |
| platform=android, state=judging | light | `IOSLend/platform-android__state-judging.light.png` |
| platform=android, state=edit | dark | `IOSLend/platform-android__state-edit.dark.png` |
| platform=android, state=edit | light | `IOSLend/platform-android__state-edit.light.png` |
| platform=android, state=draftOffline | dark | `IOSLend/platform-android__state-draftOffline.dark.png` |
| platform=android, state=draftOffline | light | `IOSLend/platform-android__state-draftOffline.light.png` |

## Shared components

- **IOSQuickReply** (theme={{theme}}, platform={{platform}}, state={{quick.state}}, lend={{quick.item}})
- **IOSTerminal** (theme={{theme}}, platform={{platform}}, state={{terminal.state}}, lend-item={{terminal.item}}, lent-to={{terminal.lentTo}})
- **PhoneTerminals** (h=844, theme={{theme}}, platform={{platform}}, state=calm, lent={{lentLine}})
- **BotLendCard** (theme={{theme}}, platform={{platform}}, state={{m.card}})
- **BotLendCard** (bare={{ true }}, theme={{theme}}, platform={{platform}}, state=candidates)
- **MarkIcon** (theme={{theme}}, platform={{platform}}, who=acceptance, size=28)
- **LendDialog** (theme={{theme}}, platform={{platform}}, state={{sheet}})

## Token

`--elevation-overlay`, `--fg`, `--fg-muted`, `--fill-scrim`, `--fill-strong`, `--line-glass`, `--line-hair`, `--surface-canvas`, `--surface-card`, `--surface-modal`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- main aria-label=“Lend a terminal”
  - if `{{quick}}`
    - component **IOSQuickReply**
  - if `{{terminal}}`
    - component **IOSTerminal**
  - if `{{lentLine}}`
    - component **PhoneTerminals**
  - if `{{talk}}`
    - each `{{talk}}` as `m`
      - if `{{m.mine}}`
        - p “{{m.mine}}”
      - if `{{m.card}}`
        - component **BotLendCard**
    - if `{{picks}}`
      - component **BotLendCard**
    - button aria-label=“Add a picture” type=“button”
      - svg
    - span role=“textbox” aria-label=“Message PR acceptance” “{{placeholder}}”
    - button aria-label=“Dictate” type=“button”
      - svg
    - header aria-label=“Navigation bar”
      - a aria-label=“Back” → IOSBotsList
        - svg
      - component **MarkIcon**
      - h1 “PR acceptance”
      - span role=“status” “{{place}}”
      - button aria-label=“More” type=“button”
        - svg
  - if `{{sheet}}`
    - component **LendDialog**

## Copy

### Template

- “Lend a terminal”
- “Add a picture”
- “Message PR acceptance”
- “Dictate”
- “Navigation bar”
- “Back”
- “PR acceptance”
- “More”

### Script (default data and state-switched copy)

- “Keep an eye on the agent that finishes SIGO-13.”
- “Lend to a Bot…”
- “Take back”
- “PR acceptance”
- “PR acceptance is answering”
- “Computer offline”
- “MacBook Pro”
- “Or answer in your own words”
- “Message PR acceptance”
- “M15 5l-7 7 7 7”
- “M19 12H5M11.500 5.500 5 12l6.500 6.500”
- “M3 6.600a1.400 1.400 0 1 0 0 2.800a1.400 1.400 0 1 0 0-2.800M8 6.600a1.400 1.400 0 1 0 0 2.800a1.400 1.400 0 1 0 0-2.800M13 6.600a1.400 1.400 0 1 0 0 2.800a1.400 1.400 0 1 0 0-2.800”
- “M8 1.600a1.400 1.400 0 1 0 0 2.800a1.400 1.400 0 1 0 0-2.800M8 6.600a1.400 1.400 0 1 0 0 2.800a1.400 1.400 0 1 0 0-2.800M8 11.600a1.400 1.400 0 1 0 0 2.800a1.400 1.400 0 1 0 0-2.800”
