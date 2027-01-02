<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Component · BotMessage a message of the owner and what became of it (BotMessage)

- Source: [BotMessage.dc.html](../BotMessage.dc.html)
- Source hash: `sha256:59b9084e467e7a12`
- Page title: Component · Bot message
- Group: Shared components
- Preview size: 680 × 190
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `platform` | enum | desk / ios / android | "desk" |
| `state` | enum | sent / seen / next / limit / signIn / model / paused / offline / noConnection / time / turn / turns / room / earlier / earlierPointed / editing / canceled / notSent / noAnswer | "limit" |
| `width` | enum | wide / narrow | "wide" |
| `words` | data | — | — |
| `device` | data | — | — |
| `computer` | data | — | — |
| `bare` | data | — | — |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| platform=desk, width=wide, state=sent / seen / next / notSent / noAnswer | desktop | partial | 0 |
| platform=desk, width=wide, state=turns | desktop | partial | 0 |
| platform=desk, width=wide, state=turn | desktop | not-started | 1 |
| platform=desk, width=wide, state=limit / signIn / model / paused | desktop | partial | 0 |
| platform=desk, width=wide, state=offline / noConnection / time / room / earlier / earlierPointed / editing / canceled | desktop | partial | 0 |
| platform=desk, width=wide, state=sent / seen / next / notSent / noAnswer | web | partial | 0 |
| platform=desk, width=wide, state=turns | web | partial | 0 |
| platform=desk, width=wide, state=turn | web | not-started | 1 |
| platform=desk, width=wide, state=limit / signIn / model / paused | web | partial | 0 |
| platform=desk, width=wide, state=offline / noConnection / time / room / earlier / earlierPointed / editing / canceled | web | partial | 0 |
| platform=ios, width=wide, state=sent / seen / next / notSent / noAnswer | ios | partial | 0 |
| platform=ios, width=wide, state=turns | ios | partial | 0 |
| platform=ios, width=wide, state=turn | ios | not-started | 1 |
| platform=ios, width=wide, state=limit / signIn / model / paused | ios | partial | 0 |
| platform=ios, width=wide, state=offline / noConnection / time / room / earlier / editing / canceled | ios | partial | 0 |
| platform=android, width=wide, state=sent / seen / next / notSent / noAnswer | android | partial | 0 |
| platform=android, width=wide, state=turns | android | partial | 0 |
| platform=android, width=wide, state=turn | android | not-started | 1 |
| platform=android, width=wide, state=limit / signIn / model / paused | android | partial | 0 |
| platform=android, width=wide, state=offline / noConnection / time / room / earlier / editing / canceled | android | partial | 0 |
| platform=desk, width=narrow, state=notSent | desktop | partial | 0 |
| platform=desk, width=narrow, state=turn | desktop | not-started | 1 |
| platform=desk, width=narrow, state=limit | desktop | partial | 0 |
| platform=desk, width=narrow, state=offline | desktop | partial | 0 |
| platform=desk, width=narrow, state=notSent | web | partial | 0 |
| platform=desk, width=narrow, state=turn | web | not-started | 1 |
| platform=desk, width=narrow, state=limit | web | partial | 0 |
| platform=desk, width=narrow, state=offline | web | partial | 0 |

State screenshots (run `pnpm design:render BotMessage` into `docs/design/export/BotMessage/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| platform=desk, state=sent, width=wide | dark | `BotMessage/platform-desk__state-sent__width-wide.dark.png` |
| platform=desk, state=sent, width=wide | light | `BotMessage/platform-desk__state-sent__width-wide.light.png` |
| platform=desk, state=seen, width=wide | dark | `BotMessage/platform-desk__state-seen__width-wide.dark.png` |
| platform=desk, state=seen, width=wide | light | `BotMessage/platform-desk__state-seen__width-wide.light.png` |
| platform=desk, state=next, width=wide | dark | `BotMessage/platform-desk__state-next__width-wide.dark.png` |
| platform=desk, state=next, width=wide | light | `BotMessage/platform-desk__state-next__width-wide.light.png` |
| platform=desk, state=notSent, width=wide | dark | `BotMessage/platform-desk__state-notSent__width-wide.dark.png` |
| platform=desk, state=notSent, width=wide | light | `BotMessage/platform-desk__state-notSent__width-wide.light.png` |
| platform=desk, state=noAnswer, width=wide | dark | `BotMessage/platform-desk__state-noAnswer__width-wide.dark.png` |
| platform=desk, state=noAnswer, width=wide | light | `BotMessage/platform-desk__state-noAnswer__width-wide.light.png` |
| platform=desk, state=turns, width=wide | dark | `BotMessage/platform-desk__state-turns__width-wide.dark.png` |
| platform=desk, state=turns, width=wide | light | `BotMessage/platform-desk__state-turns__width-wide.light.png` |
| platform=desk, state=turn, width=wide | dark | `BotMessage/platform-desk__state-turn__width-wide.dark.png` |
| platform=desk, state=turn, width=wide | light | `BotMessage/platform-desk__state-turn__width-wide.light.png` |
| platform=desk, state=limit, width=wide | dark | `BotMessage/platform-desk__state-limit__width-wide.dark.png` |
| platform=desk, state=limit, width=wide | light | `BotMessage/platform-desk__state-limit__width-wide.light.png` |
| platform=desk, state=signIn, width=wide | dark | `BotMessage/platform-desk__state-signIn__width-wide.dark.png` |
| platform=desk, state=signIn, width=wide | light | `BotMessage/platform-desk__state-signIn__width-wide.light.png` |
| platform=desk, state=model, width=wide | dark | `BotMessage/platform-desk__state-model__width-wide.dark.png` |
| platform=desk, state=model, width=wide | light | `BotMessage/platform-desk__state-model__width-wide.light.png` |
| platform=desk, state=paused, width=wide | dark | `BotMessage/platform-desk__state-paused__width-wide.dark.png` |
| platform=desk, state=paused, width=wide | light | `BotMessage/platform-desk__state-paused__width-wide.light.png` |
| platform=desk, state=offline, width=wide | dark | `BotMessage/platform-desk__state-offline__width-wide.dark.png` |
| platform=desk, state=offline, width=wide | light | `BotMessage/platform-desk__state-offline__width-wide.light.png` |
| platform=desk, state=noConnection, width=wide | dark | `BotMessage/platform-desk__state-noConnection__width-wide.dark.png` |
| platform=desk, state=noConnection, width=wide | light | `BotMessage/platform-desk__state-noConnection__width-wide.light.png` |
| platform=desk, state=time, width=wide | dark | `BotMessage/platform-desk__state-time__width-wide.dark.png` |
| platform=desk, state=time, width=wide | light | `BotMessage/platform-desk__state-time__width-wide.light.png` |
| platform=desk, state=room, width=wide | dark | `BotMessage/platform-desk__state-room__width-wide.dark.png` |
| platform=desk, state=room, width=wide | light | `BotMessage/platform-desk__state-room__width-wide.light.png` |
| platform=desk, state=earlier, width=wide | dark | `BotMessage/platform-desk__state-earlier__width-wide.dark.png` |
| platform=desk, state=earlier, width=wide | light | `BotMessage/platform-desk__state-earlier__width-wide.light.png` |
| platform=desk, state=earlierPointed, width=wide | dark | `BotMessage/platform-desk__state-earlierPointed__width-wide.dark.png` |
| platform=desk, state=earlierPointed, width=wide | light | `BotMessage/platform-desk__state-earlierPointed__width-wide.light.png` |
| platform=desk, state=editing, width=wide | dark | `BotMessage/platform-desk__state-editing__width-wide.dark.png` |
| platform=desk, state=editing, width=wide | light | `BotMessage/platform-desk__state-editing__width-wide.light.png` |
| platform=desk, state=canceled, width=wide | dark | `BotMessage/platform-desk__state-canceled__width-wide.dark.png` |
| platform=desk, state=canceled, width=wide | light | `BotMessage/platform-desk__state-canceled__width-wide.light.png` |
| platform=ios, state=sent, width=wide | dark | `BotMessage/platform-ios__state-sent__width-wide.dark.png` |
| platform=ios, state=sent, width=wide | light | `BotMessage/platform-ios__state-sent__width-wide.light.png` |
| platform=ios, state=seen, width=wide | dark | `BotMessage/platform-ios__state-seen__width-wide.dark.png` |
| platform=ios, state=seen, width=wide | light | `BotMessage/platform-ios__state-seen__width-wide.light.png` |
| platform=ios, state=next, width=wide | dark | `BotMessage/platform-ios__state-next__width-wide.dark.png` |
| platform=ios, state=next, width=wide | light | `BotMessage/platform-ios__state-next__width-wide.light.png` |
| platform=ios, state=notSent, width=wide | dark | `BotMessage/platform-ios__state-notSent__width-wide.dark.png` |
| platform=ios, state=notSent, width=wide | light | `BotMessage/platform-ios__state-notSent__width-wide.light.png` |
| platform=ios, state=noAnswer, width=wide | dark | `BotMessage/platform-ios__state-noAnswer__width-wide.dark.png` |
| platform=ios, state=noAnswer, width=wide | light | `BotMessage/platform-ios__state-noAnswer__width-wide.light.png` |
| platform=ios, state=turns, width=wide | dark | `BotMessage/platform-ios__state-turns__width-wide.dark.png` |
| platform=ios, state=turns, width=wide | light | `BotMessage/platform-ios__state-turns__width-wide.light.png` |
| platform=ios, state=turn, width=wide | dark | `BotMessage/platform-ios__state-turn__width-wide.dark.png` |
| platform=ios, state=turn, width=wide | light | `BotMessage/platform-ios__state-turn__width-wide.light.png` |
| platform=ios, state=limit, width=wide | dark | `BotMessage/platform-ios__state-limit__width-wide.dark.png` |
| platform=ios, state=limit, width=wide | light | `BotMessage/platform-ios__state-limit__width-wide.light.png` |
| platform=ios, state=signIn, width=wide | dark | `BotMessage/platform-ios__state-signIn__width-wide.dark.png` |
| platform=ios, state=signIn, width=wide | light | `BotMessage/platform-ios__state-signIn__width-wide.light.png` |
| platform=ios, state=model, width=wide | dark | `BotMessage/platform-ios__state-model__width-wide.dark.png` |
| platform=ios, state=model, width=wide | light | `BotMessage/platform-ios__state-model__width-wide.light.png` |
| platform=ios, state=paused, width=wide | dark | `BotMessage/platform-ios__state-paused__width-wide.dark.png` |
| platform=ios, state=paused, width=wide | light | `BotMessage/platform-ios__state-paused__width-wide.light.png` |
| platform=ios, state=offline, width=wide | dark | `BotMessage/platform-ios__state-offline__width-wide.dark.png` |
| platform=ios, state=offline, width=wide | light | `BotMessage/platform-ios__state-offline__width-wide.light.png` |
| platform=ios, state=noConnection, width=wide | dark | `BotMessage/platform-ios__state-noConnection__width-wide.dark.png` |
| platform=ios, state=noConnection, width=wide | light | `BotMessage/platform-ios__state-noConnection__width-wide.light.png` |
| platform=ios, state=time, width=wide | dark | `BotMessage/platform-ios__state-time__width-wide.dark.png` |
| platform=ios, state=time, width=wide | light | `BotMessage/platform-ios__state-time__width-wide.light.png` |
| platform=ios, state=room, width=wide | dark | `BotMessage/platform-ios__state-room__width-wide.dark.png` |
| platform=ios, state=room, width=wide | light | `BotMessage/platform-ios__state-room__width-wide.light.png` |
| platform=ios, state=earlier, width=wide | dark | `BotMessage/platform-ios__state-earlier__width-wide.dark.png` |
| platform=ios, state=earlier, width=wide | light | `BotMessage/platform-ios__state-earlier__width-wide.light.png` |
| platform=ios, state=editing, width=wide | dark | `BotMessage/platform-ios__state-editing__width-wide.dark.png` |
| platform=ios, state=editing, width=wide | light | `BotMessage/platform-ios__state-editing__width-wide.light.png` |
| platform=ios, state=canceled, width=wide | dark | `BotMessage/platform-ios__state-canceled__width-wide.dark.png` |
| platform=ios, state=canceled, width=wide | light | `BotMessage/platform-ios__state-canceled__width-wide.light.png` |
| platform=android, state=sent, width=wide | dark | `BotMessage/platform-android__state-sent__width-wide.dark.png` |
| platform=android, state=sent, width=wide | light | `BotMessage/platform-android__state-sent__width-wide.light.png` |
| platform=android, state=seen, width=wide | dark | `BotMessage/platform-android__state-seen__width-wide.dark.png` |
| platform=android, state=seen, width=wide | light | `BotMessage/platform-android__state-seen__width-wide.light.png` |
| platform=android, state=next, width=wide | dark | `BotMessage/platform-android__state-next__width-wide.dark.png` |
| platform=android, state=next, width=wide | light | `BotMessage/platform-android__state-next__width-wide.light.png` |
| platform=android, state=notSent, width=wide | dark | `BotMessage/platform-android__state-notSent__width-wide.dark.png` |
| platform=android, state=notSent, width=wide | light | `BotMessage/platform-android__state-notSent__width-wide.light.png` |
| platform=android, state=noAnswer, width=wide | dark | `BotMessage/platform-android__state-noAnswer__width-wide.dark.png` |
| platform=android, state=noAnswer, width=wide | light | `BotMessage/platform-android__state-noAnswer__width-wide.light.png` |
| platform=android, state=turns, width=wide | dark | `BotMessage/platform-android__state-turns__width-wide.dark.png` |
| platform=android, state=turns, width=wide | light | `BotMessage/platform-android__state-turns__width-wide.light.png` |
| platform=android, state=turn, width=wide | dark | `BotMessage/platform-android__state-turn__width-wide.dark.png` |
| platform=android, state=turn, width=wide | light | `BotMessage/platform-android__state-turn__width-wide.light.png` |
| platform=android, state=limit, width=wide | dark | `BotMessage/platform-android__state-limit__width-wide.dark.png` |
| platform=android, state=limit, width=wide | light | `BotMessage/platform-android__state-limit__width-wide.light.png` |
| platform=android, state=signIn, width=wide | dark | `BotMessage/platform-android__state-signIn__width-wide.dark.png` |
| platform=android, state=signIn, width=wide | light | `BotMessage/platform-android__state-signIn__width-wide.light.png` |
| platform=android, state=model, width=wide | dark | `BotMessage/platform-android__state-model__width-wide.dark.png` |
| platform=android, state=model, width=wide | light | `BotMessage/platform-android__state-model__width-wide.light.png` |
| platform=android, state=paused, width=wide | dark | `BotMessage/platform-android__state-paused__width-wide.dark.png` |
| platform=android, state=paused, width=wide | light | `BotMessage/platform-android__state-paused__width-wide.light.png` |
| platform=android, state=offline, width=wide | dark | `BotMessage/platform-android__state-offline__width-wide.dark.png` |
| platform=android, state=offline, width=wide | light | `BotMessage/platform-android__state-offline__width-wide.light.png` |
| platform=android, state=noConnection, width=wide | dark | `BotMessage/platform-android__state-noConnection__width-wide.dark.png` |
| platform=android, state=noConnection, width=wide | light | `BotMessage/platform-android__state-noConnection__width-wide.light.png` |
| platform=android, state=time, width=wide | dark | `BotMessage/platform-android__state-time__width-wide.dark.png` |
| platform=android, state=time, width=wide | light | `BotMessage/platform-android__state-time__width-wide.light.png` |
| platform=android, state=room, width=wide | dark | `BotMessage/platform-android__state-room__width-wide.dark.png` |
| platform=android, state=room, width=wide | light | `BotMessage/platform-android__state-room__width-wide.light.png` |
| platform=android, state=earlier, width=wide | dark | `BotMessage/platform-android__state-earlier__width-wide.dark.png` |
| platform=android, state=earlier, width=wide | light | `BotMessage/platform-android__state-earlier__width-wide.light.png` |
| platform=android, state=editing, width=wide | dark | `BotMessage/platform-android__state-editing__width-wide.dark.png` |
| platform=android, state=editing, width=wide | light | `BotMessage/platform-android__state-editing__width-wide.light.png` |
| platform=android, state=canceled, width=wide | dark | `BotMessage/platform-android__state-canceled__width-wide.dark.png` |
| platform=android, state=canceled, width=wide | light | `BotMessage/platform-android__state-canceled__width-wide.light.png` |
| platform=desk, state=notSent, width=narrow | dark | `BotMessage/platform-desk__state-notSent__width-narrow.dark.png` |
| platform=desk, state=notSent, width=narrow | light | `BotMessage/platform-desk__state-notSent__width-narrow.light.png` |
| platform=desk, state=turn, width=narrow | dark | `BotMessage/platform-desk__state-turn__width-narrow.dark.png` |
| platform=desk, state=turn, width=narrow | light | `BotMessage/platform-desk__state-turn__width-narrow.light.png` |
| platform=desk, state=limit, width=narrow | dark | `BotMessage/platform-desk__state-limit__width-narrow.dark.png` |
| platform=desk, state=limit, width=narrow | light | `BotMessage/platform-desk__state-limit__width-narrow.light.png` |
| platform=desk, state=offline, width=narrow | dark | `BotMessage/platform-desk__state-offline__width-narrow.dark.png` |
| platform=desk, state=offline, width=narrow | light | `BotMessage/platform-desk__state-offline__width-narrow.light.png` |

## Shared components

Does not reference shared components.

## Token

`--danger`, `--fg`, `--fg-muted`, `--fg-on-primary`, `--fill-hover`, `--font-sans`, `--line-control`, `--radius-bubble`, `--radius-row`, `--surface-canvas`, `--surface-pane`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- if `{{canceled}}`
  - p role=“status”
    - “Canceled”
    - button aria-label=“Undo: send it after all” type=“button” “Undo”
- if `{{words}}`
  - if `{{aside}}`
    - each `{{aside}}` as `a`
      - button type=“button” “{{a.text}}”
  - “{{words}}”
- if `{{line}}`
  - div role=“status”
    - if `{{wrong}}` “{{wrong}}”
    - “{{line}}”
    - if `{{where}}`
      - button type=“button” “{{where}}”
    - if `{{actions}}`
      - each `{{actions}}` as `a`
        - button type=“button” “{{a.text}}”

## Copy

### Template

- “Canceled”
- “Undo: send it after all”
- “Undo”

### Script (default data and state-switched copy)

- “on this iPhone”
- “on this phone”
- “on this Mac”
- “Mac mini”
- “Kept”
- “and sent while”
- “Iris”
- “Sigo”
- “is open.”
- “Edit”
- “Cancel”
- “Use another model”
- “Seen”
- “Iris answers this next”
- “Waits for your Codex plan, back at 14:30”
- “Waits until you sign in to Codex”
- “Waits until Iris has a model”
- “Waits until you resume Iris”
- “Waits for”
- “Waits for a connection.”
- “Waits for the Cloud computer.”
- “Waits for its turn. Iris is busy in”
- “Double receipts on Friday”
- “Waits for its turn. Iris is busy in three other conversations.”
- “Waits until there is room”
- “MacBook Pro is out of space.”
- “Try again”
- “Not sent.”
- “DeepSeek did not reply.”
- “No answer.”
- “Write the release notes for 0.2.0 from what was merged.”
