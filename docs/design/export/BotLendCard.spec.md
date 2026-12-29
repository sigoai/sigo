<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Component · Lent terminal card (BotLendCard)

- Source: [BotLendCard.dc.html](../BotLendCard.dc.html)
- Source hash: `sha256:7c5bc803d34b1e0d`
- Page title: Component · Lent terminal card
- Group: Shared components
- Preview size: 680 × 740
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `platform` | enum | desk / ios / android | "desk" |
| `state` | enum | candidates / candidateGone / candidatesNone / candidatesOffline / lent / lentElsewhere / reading / draft / draftWaits / given / edit / editConflict / takenBack / lost / taskOffline / handed / asks / nobody / handedOffline | "candidates" |
| `bare` | boolean | true / false | false |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| platform=desk, state=candidates / candidateGone / candidatesNone / candidatesOffline / lent / lentElsewhere / reading / draft / draftWaits / given / edit / editConflict / takenBack / lost / taskOffline / handed / asks / nobody / handedOffline | desktop | partial | 14 |
| platform=desk, state=candidates / candidateGone / candidatesNone / candidatesOffline / lent / lentElsewhere / reading / draft / draftWaits / given / edit / editConflict / takenBack / lost / taskOffline / handed / asks / nobody / handedOffline | web | partial | 14 |
| platform=ios, state=candidates / candidateGone / candidatesNone / candidatesOffline / lent / lentElsewhere / reading / draft / draftWaits / given / edit / editConflict / takenBack / lost / taskOffline / handed / asks / nobody / handedOffline | ios | partial | 2 |
| platform=android, state=candidates | android | partial | 0 |
| platform=desk, bare=true / false, state=candidates / candidateGone / candidatesNone / candidatesOffline | desktop | not-started | 0 |
| platform=ios, bare=true / false, state=candidates / candidateGone / candidatesNone / candidatesOffline | ios | not-started | 0 |
| platform=android, bare=true / false, state=candidates / candidateGone / candidatesNone / candidatesOffline | android | not-started | 0 |

State screenshots (run `pnpm design:render BotLendCard` into `docs/design/export/BotLendCard/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| platform=desk, state=candidates | dark | `BotLendCard/platform-desk__state-candidates.dark.png` |
| platform=desk, state=candidates | light | `BotLendCard/platform-desk__state-candidates.light.png` |
| platform=desk, state=candidateGone | dark | `BotLendCard/platform-desk__state-candidateGone.dark.png` |
| platform=desk, state=candidateGone | light | `BotLendCard/platform-desk__state-candidateGone.light.png` |
| platform=desk, state=candidatesNone | dark | `BotLendCard/platform-desk__state-candidatesNone.dark.png` |
| platform=desk, state=candidatesNone | light | `BotLendCard/platform-desk__state-candidatesNone.light.png` |
| platform=desk, state=candidatesOffline | dark | `BotLendCard/platform-desk__state-candidatesOffline.dark.png` |
| platform=desk, state=candidatesOffline | light | `BotLendCard/platform-desk__state-candidatesOffline.light.png` |
| platform=desk, state=lent | dark | `BotLendCard/platform-desk__state-lent.dark.png` |
| platform=desk, state=lent | light | `BotLendCard/platform-desk__state-lent.light.png` |
| platform=desk, state=lentElsewhere | dark | `BotLendCard/platform-desk__state-lentElsewhere.dark.png` |
| platform=desk, state=lentElsewhere | light | `BotLendCard/platform-desk__state-lentElsewhere.light.png` |
| platform=desk, state=reading | dark | `BotLendCard/platform-desk__state-reading.dark.png` |
| platform=desk, state=reading | light | `BotLendCard/platform-desk__state-reading.light.png` |
| platform=desk, state=draft | dark | `BotLendCard/platform-desk__state-draft.dark.png` |
| platform=desk, state=draft | light | `BotLendCard/platform-desk__state-draft.light.png` |
| platform=desk, state=draftWaits | dark | `BotLendCard/platform-desk__state-draftWaits.dark.png` |
| platform=desk, state=draftWaits | light | `BotLendCard/platform-desk__state-draftWaits.light.png` |
| platform=desk, state=given | dark | `BotLendCard/platform-desk__state-given.dark.png` |
| platform=desk, state=given | light | `BotLendCard/platform-desk__state-given.light.png` |
| platform=desk, state=edit | dark | `BotLendCard/platform-desk__state-edit.dark.png` |
| platform=desk, state=edit | light | `BotLendCard/platform-desk__state-edit.light.png` |
| platform=desk, state=editConflict | dark | `BotLendCard/platform-desk__state-editConflict.dark.png` |
| platform=desk, state=editConflict | light | `BotLendCard/platform-desk__state-editConflict.light.png` |
| platform=desk, state=takenBack | dark | `BotLendCard/platform-desk__state-takenBack.dark.png` |
| platform=desk, state=takenBack | light | `BotLendCard/platform-desk__state-takenBack.light.png` |
| platform=desk, state=lost | dark | `BotLendCard/platform-desk__state-lost.dark.png` |
| platform=desk, state=lost | light | `BotLendCard/platform-desk__state-lost.light.png` |
| platform=desk, state=taskOffline | dark | `BotLendCard/platform-desk__state-taskOffline.dark.png` |
| platform=desk, state=taskOffline | light | `BotLendCard/platform-desk__state-taskOffline.light.png` |
| platform=desk, state=handed | dark | `BotLendCard/platform-desk__state-handed.dark.png` |
| platform=desk, state=handed | light | `BotLendCard/platform-desk__state-handed.light.png` |
| platform=desk, state=asks | dark | `BotLendCard/platform-desk__state-asks.dark.png` |
| platform=desk, state=asks | light | `BotLendCard/platform-desk__state-asks.light.png` |
| platform=desk, state=nobody | dark | `BotLendCard/platform-desk__state-nobody.dark.png` |
| platform=desk, state=nobody | light | `BotLendCard/platform-desk__state-nobody.light.png` |
| platform=desk, state=handedOffline | dark | `BotLendCard/platform-desk__state-handedOffline.dark.png` |
| platform=desk, state=handedOffline | light | `BotLendCard/platform-desk__state-handedOffline.light.png` |
| platform=ios, state=candidates | dark | `BotLendCard/platform-ios__state-candidates.dark.png` |
| platform=ios, state=candidates | light | `BotLendCard/platform-ios__state-candidates.light.png` |
| platform=ios, state=candidateGone | dark | `BotLendCard/platform-ios__state-candidateGone.dark.png` |
| platform=ios, state=candidateGone | light | `BotLendCard/platform-ios__state-candidateGone.light.png` |
| platform=ios, state=candidatesNone | dark | `BotLendCard/platform-ios__state-candidatesNone.dark.png` |
| platform=ios, state=candidatesNone | light | `BotLendCard/platform-ios__state-candidatesNone.light.png` |
| platform=ios, state=candidatesOffline | dark | `BotLendCard/platform-ios__state-candidatesOffline.dark.png` |
| platform=ios, state=candidatesOffline | light | `BotLendCard/platform-ios__state-candidatesOffline.light.png` |
| platform=ios, state=lent | dark | `BotLendCard/platform-ios__state-lent.dark.png` |
| platform=ios, state=lent | light | `BotLendCard/platform-ios__state-lent.light.png` |
| platform=ios, state=lentElsewhere | dark | `BotLendCard/platform-ios__state-lentElsewhere.dark.png` |
| platform=ios, state=lentElsewhere | light | `BotLendCard/platform-ios__state-lentElsewhere.light.png` |
| platform=ios, state=reading | dark | `BotLendCard/platform-ios__state-reading.dark.png` |
| platform=ios, state=reading | light | `BotLendCard/platform-ios__state-reading.light.png` |
| platform=ios, state=draft | dark | `BotLendCard/platform-ios__state-draft.dark.png` |
| platform=ios, state=draft | light | `BotLendCard/platform-ios__state-draft.light.png` |
| platform=ios, state=draftWaits | dark | `BotLendCard/platform-ios__state-draftWaits.dark.png` |
| platform=ios, state=draftWaits | light | `BotLendCard/platform-ios__state-draftWaits.light.png` |
| platform=ios, state=given | dark | `BotLendCard/platform-ios__state-given.dark.png` |
| platform=ios, state=given | light | `BotLendCard/platform-ios__state-given.light.png` |
| platform=ios, state=edit | dark | `BotLendCard/platform-ios__state-edit.dark.png` |
| platform=ios, state=edit | light | `BotLendCard/platform-ios__state-edit.light.png` |
| platform=ios, state=editConflict | dark | `BotLendCard/platform-ios__state-editConflict.dark.png` |
| platform=ios, state=editConflict | light | `BotLendCard/platform-ios__state-editConflict.light.png` |
| platform=ios, state=takenBack | dark | `BotLendCard/platform-ios__state-takenBack.dark.png` |
| platform=ios, state=takenBack | light | `BotLendCard/platform-ios__state-takenBack.light.png` |
| platform=ios, state=lost | dark | `BotLendCard/platform-ios__state-lost.dark.png` |
| platform=ios, state=lost | light | `BotLendCard/platform-ios__state-lost.light.png` |
| platform=ios, state=taskOffline | dark | `BotLendCard/platform-ios__state-taskOffline.dark.png` |
| platform=ios, state=taskOffline | light | `BotLendCard/platform-ios__state-taskOffline.light.png` |
| platform=ios, state=handed | dark | `BotLendCard/platform-ios__state-handed.dark.png` |
| platform=ios, state=handed | light | `BotLendCard/platform-ios__state-handed.light.png` |
| platform=ios, state=asks | dark | `BotLendCard/platform-ios__state-asks.dark.png` |
| platform=ios, state=asks | light | `BotLendCard/platform-ios__state-asks.light.png` |
| platform=ios, state=nobody | dark | `BotLendCard/platform-ios__state-nobody.dark.png` |
| platform=ios, state=nobody | light | `BotLendCard/platform-ios__state-nobody.light.png` |
| platform=ios, state=handedOffline | dark | `BotLendCard/platform-ios__state-handedOffline.dark.png` |
| platform=ios, state=handedOffline | light | `BotLendCard/platform-ios__state-handedOffline.light.png` |
| platform=android, state=candidates | dark | `BotLendCard/platform-android__state-candidates.dark.png` |
| platform=android, state=candidates | light | `BotLendCard/platform-android__state-candidates.light.png` |
| platform=desk, state=candidates, bare=true | dark | `BotLendCard/platform-desk__state-candidates__bare-true.dark.png` |
| platform=desk, state=candidates, bare=true | light | `BotLendCard/platform-desk__state-candidates__bare-true.light.png` |
| platform=desk, state=candidates, bare=false | dark | `BotLendCard/platform-desk__state-candidates__bare-false.dark.png` |
| platform=desk, state=candidates, bare=false | light | `BotLendCard/platform-desk__state-candidates__bare-false.light.png` |
| platform=desk, state=candidateGone, bare=true | dark | `BotLendCard/platform-desk__state-candidateGone__bare-true.dark.png` |
| platform=desk, state=candidateGone, bare=true | light | `BotLendCard/platform-desk__state-candidateGone__bare-true.light.png` |
| platform=desk, state=candidateGone, bare=false | dark | `BotLendCard/platform-desk__state-candidateGone__bare-false.dark.png` |
| platform=desk, state=candidateGone, bare=false | light | `BotLendCard/platform-desk__state-candidateGone__bare-false.light.png` |
| platform=desk, state=candidatesNone, bare=true | dark | `BotLendCard/platform-desk__state-candidatesNone__bare-true.dark.png` |
| platform=desk, state=candidatesNone, bare=true | light | `BotLendCard/platform-desk__state-candidatesNone__bare-true.light.png` |
| platform=desk, state=candidatesNone, bare=false | dark | `BotLendCard/platform-desk__state-candidatesNone__bare-false.dark.png` |
| platform=desk, state=candidatesNone, bare=false | light | `BotLendCard/platform-desk__state-candidatesNone__bare-false.light.png` |
| platform=desk, state=candidatesOffline, bare=true | dark | `BotLendCard/platform-desk__state-candidatesOffline__bare-true.dark.png` |
| platform=desk, state=candidatesOffline, bare=true | light | `BotLendCard/platform-desk__state-candidatesOffline__bare-true.light.png` |
| platform=desk, state=candidatesOffline, bare=false | dark | `BotLendCard/platform-desk__state-candidatesOffline__bare-false.dark.png` |
| platform=desk, state=candidatesOffline, bare=false | light | `BotLendCard/platform-desk__state-candidatesOffline__bare-false.light.png` |
| platform=ios, state=candidates, bare=true | dark | `BotLendCard/platform-ios__state-candidates__bare-true.dark.png` |
| platform=ios, state=candidates, bare=true | light | `BotLendCard/platform-ios__state-candidates__bare-true.light.png` |
| platform=ios, state=candidates, bare=false | dark | `BotLendCard/platform-ios__state-candidates__bare-false.dark.png` |
| platform=ios, state=candidates, bare=false | light | `BotLendCard/platform-ios__state-candidates__bare-false.light.png` |
| platform=ios, state=candidateGone, bare=true | dark | `BotLendCard/platform-ios__state-candidateGone__bare-true.dark.png` |
| platform=ios, state=candidateGone, bare=true | light | `BotLendCard/platform-ios__state-candidateGone__bare-true.light.png` |
| platform=ios, state=candidateGone, bare=false | dark | `BotLendCard/platform-ios__state-candidateGone__bare-false.dark.png` |
| platform=ios, state=candidateGone, bare=false | light | `BotLendCard/platform-ios__state-candidateGone__bare-false.light.png` |
| platform=ios, state=candidatesNone, bare=true | dark | `BotLendCard/platform-ios__state-candidatesNone__bare-true.dark.png` |
| platform=ios, state=candidatesNone, bare=true | light | `BotLendCard/platform-ios__state-candidatesNone__bare-true.light.png` |
| platform=ios, state=candidatesNone, bare=false | dark | `BotLendCard/platform-ios__state-candidatesNone__bare-false.dark.png` |
| platform=ios, state=candidatesNone, bare=false | light | `BotLendCard/platform-ios__state-candidatesNone__bare-false.light.png` |
| platform=ios, state=candidatesOffline, bare=true | dark | `BotLendCard/platform-ios__state-candidatesOffline__bare-true.dark.png` |
| platform=ios, state=candidatesOffline, bare=true | light | `BotLendCard/platform-ios__state-candidatesOffline__bare-true.light.png` |
| platform=ios, state=candidatesOffline, bare=false | dark | `BotLendCard/platform-ios__state-candidatesOffline__bare-false.dark.png` |
| platform=ios, state=candidatesOffline, bare=false | light | `BotLendCard/platform-ios__state-candidatesOffline__bare-false.light.png` |
| platform=android, state=candidates, bare=true | dark | `BotLendCard/platform-android__state-candidates__bare-true.dark.png` |
| platform=android, state=candidates, bare=true | light | `BotLendCard/platform-android__state-candidates__bare-true.light.png` |
| platform=android, state=candidates, bare=false | dark | `BotLendCard/platform-android__state-candidates__bare-false.dark.png` |
| platform=android, state=candidates, bare=false | light | `BotLendCard/platform-android__state-candidates__bare-false.light.png` |
| platform=android, state=candidateGone, bare=true | dark | `BotLendCard/platform-android__state-candidateGone__bare-true.dark.png` |
| platform=android, state=candidateGone, bare=true | light | `BotLendCard/platform-android__state-candidateGone__bare-true.light.png` |
| platform=android, state=candidateGone, bare=false | dark | `BotLendCard/platform-android__state-candidateGone__bare-false.dark.png` |
| platform=android, state=candidateGone, bare=false | light | `BotLendCard/platform-android__state-candidateGone__bare-false.light.png` |
| platform=android, state=candidatesNone, bare=true | dark | `BotLendCard/platform-android__state-candidatesNone__bare-true.dark.png` |
| platform=android, state=candidatesNone, bare=true | light | `BotLendCard/platform-android__state-candidatesNone__bare-true.light.png` |
| platform=android, state=candidatesNone, bare=false | dark | `BotLendCard/platform-android__state-candidatesNone__bare-false.dark.png` |
| platform=android, state=candidatesNone, bare=false | light | `BotLendCard/platform-android__state-candidatesNone__bare-false.light.png` |
| platform=android, state=candidatesOffline, bare=true | dark | `BotLendCard/platform-android__state-candidatesOffline__bare-true.dark.png` |
| platform=android, state=candidatesOffline, bare=true | light | `BotLendCard/platform-android__state-candidatesOffline__bare-true.light.png` |
| platform=android, state=candidatesOffline, bare=false | dark | `BotLendCard/platform-android__state-candidatesOffline__bare-false.dark.png` |
| platform=android, state=candidatesOffline, bare=false | light | `BotLendCard/platform-android__state-candidatesOffline__bare-false.light.png` |

## Shared components

- **MarkIcon** (theme={{theme}}, platform={{platform}}, who={{r.who}}, size={{mark}})
- **MarkIcon** (theme={{theme}}, platform={{platform}}, who={{r.who}}, size={{mark}})

## Token

`--danger`, `--elevation-composer`, `--elevation-overlay`, `--fg`, `--fg-disabled`, `--fg-muted`, `--fg-on-primary`, `--fg-subtle`, `--fill-faint`, `--fill-primary`, `--fill-regular`, `--fill-strong`, `--font-sans`, `--line-glass`, `--line-hair`, `--radius-capsule`, `--radius-card`, `--radius-panel`, `--radius-row`, `--surface-card`, `--surface-float`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- section aria-label=“{{label}}”
  - if `{{line}}`
    - p
      - “{{line.result}}”
      - “{{line.title}}”
      - “{{line.note}}”
  - if `{{pick}}`
    - h3 “{{pick.title}}”
    - p “{{pick.about}}”
    - if `{{pick.rows}}`
      - ul
        - each `{{pick.rows}}` as `r`
          - if `{{r.whole}}`
            - li
              - button aria-label=“Lend {{r.name}}” type=“button”
                - component **MarkIcon**
                - “{{r.name}}”
                - “{{r.place}}”
                - if `{{r.warn}}` “{{r.warn}}”
                - if `{{r.problem}}`
                  - span role=“status” “{{r.problem}}”
          - if `{{r.own}}`
            - li
              - component **MarkIcon**
              - “{{r.name}}”
              - “{{r.place}}”
              - if `{{r.warn}}` “{{r.warn}}”
              - if `{{r.problem}}`
                - span role=“status” “{{r.problem}}”
              - button aria-label=“Lend {{r.name}}” type=“button” “Lend”
    - if `{{pick.others}}`
      - p “{{pick.others}}”
  - if `{{task}}`
    - header
      - “{{task.what}}”
      - “{{task.time}}”
      - if `{{task.close}}`
        - button aria-label=“Close” type=“button”
          - svg
    - if `{{task.reading}}`
      - p role=“status” “{{task.reading}}”
    - if `{{task.shown}}`
      - h3 “{{task.title}}”
      - p “{{task.about}}”
      - h4 “Done when”
      - ul
        - each `{{task.checks}}` as `c`
          - li
            - svg
            - “{{c}}”
    - if `{{task.edit}}`
      - label
        - “Task”
        - textarea “{{task.title}}”
      - label
        - “What to do”
        - textarea “{{task.about}}”
      - “Done when”
      - each `{{task.checks}}` as `c`
        - textarea aria-label=“Thing to check” “{{c}}”
        - button aria-label=“Remove {{c}}” type=“button”
          - svg
      - button type=“button” “Add a line”
    - if `{{task.says}}`
      - p role=“status” “{{task.says}}”
  - if `{{offline}}`
    - div role=“status”
      - p “Computer offline”
      - p “{{offline}}”
  - if `{{problem}}`
    - p role=“status” “{{problem}}”
  - if `{{hasFoot}}`
    - footer
      - each `{{buttons}}` as `b`
        - button type=“button” “{{b.text}}”
      - if `{{quiet}}`
        - button type=“button” “{{quiet}}”

## Copy

### Template

- “Lend {{r.name}}”
- “Lend”
- “Close”
- “Done when”
- “Task”
- “What to do”
- “Thing to check”
- “Remove {{c}}”
- “Add a line”
- “Computer offline”

### Script (default data and state-switched copy)

- “Does not ask before it acts, so guardrails will not see what it does.”
- “No terminal here can be lent”
- “No agent that can be lent is at work on MacBook Pro. Start one and lend it, or tell PR acceptance what to do and it starts one itself.”
- “Which terminal should PR acceptance look after?”
- “PR acceptance answers that agent for you. The agent keeps your access; Sigo does not sandbox it.”
- “SIGO-13 wrap-up”
- “sigo · Needs you”
- “Review MR 769”
- “edgex-web · Working”
- “Audit terminal shortcuts”
- “sigo · Done”
- “Not lent. This terminal has ended.”
- “Metrics API cannot be lent here. It is on vps-tokyo, and PR acceptance looks after terminals on MacBook Pro only.”
- “Working”
- “Needs you”
- “Nobody working”
- “Task for SIGO-13 wrap-up”
- “Reading the conversation”
- “Finish the mobile sub-tickets of SIGO-13”
- “Check the four merged sub-tickets and write down what was not tested.”
- “SIGO-19 to SIGO-22 are merged”
- “pnpm check passes”
- “The Android items are marked as unverified”
- “PR acceptance already answers this agent.”
- “The agent gets this when it next waits for a message. Until then it goes on with what it does.”
- “Your text is in the message field of the terminal. The agent gets this Task after you send or clear it.”
- “The agent got this 2 minutes ago.”
- “You took the terminal back. The agent is still working on this Task.”
- “The agent at work does not get what you change here. It counts from the next time that an agent starts on this Task.”
- “Nobody works on this Task now. Tell PR acceptance what to do next, or cancel it.”
- “The agent in this terminal has ended, so nobody works on this Task now. Lend it a terminal again, or cancel it.”
- “New terminal…”
- “Take back”
- “Save mine”
- “Save”
- “Show the other”
- “Cancel”
- “Tell PR acceptance what to do…”
- “Edit”
- “Cancel Task…”
- “Lend again…”
- “None of these”
- “Not now”
- “Show in chat”
- “Open terminal”
- “Lent SIGO-13 wrap-up”
- “Lent”
- “on iPhone · 2m”
- “You can lend a terminal when MacBook Pro is back.”
- “You can change or cancel this when MacBook Pro is back.”
- “You can change this or take the terminal back when MacBook Pro is back.”
- “This Task was changed on iPhone meanwhile. Your text is still here.”
- “px 0”
- “px 0 0”
