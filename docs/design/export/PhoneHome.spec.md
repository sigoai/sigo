<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Component · PhoneHome phone Home (PhoneHome)

- Source: [PhoneHome.dc.html](../PhoneHome.dc.html)
- Source hash: `sha256:3c9aa11a67ae74c0`
- Page title: Component · Phone Home
- Group: Shared components
- Preview size: 390 × 1000
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `platform` | enum | ios / android | "ios" |
| `state` | enum | needsYou / longOptions / guardrail / terminalOnly / review / reviewOffline / reviewAnswered / reviewNotSent / nothingLeft / failure / answered / answeredElsewhere / notSent / invitation / accessRequest / explainerRequest / result / calm / offline / noConnection / swiped / long | "needsYou" |
| `handoff` | boolean | true / false | false |
| `lent` | data | — | — |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| platform=ios, state=review / reviewOffline / reviewAnswered / reviewNotSent / nothingLeft / failure, handoff=false | ios | partial | 1 |
| platform=ios, state=needsYou / longOptions / guardrail / terminalOnly / answered / answeredElsewhere / notSent / invitation / accessRequest / explainerRequest / result / calm / offline / noConnection / swiped / long, handoff=false | ios | not-started | 0 |
| platform=ios, handoff=true | ios | not-started | 0 |
| platform=android, state=review / reviewOffline / reviewAnswered / reviewNotSent / nothingLeft / failure, handoff=false | android | partial | 1 |
| platform=android, state=needsYou / longOptions / guardrail / terminalOnly / answered / answeredElsewhere / notSent / invitation / accessRequest / explainerRequest / result / calm / offline / noConnection / swiped / long, handoff=false | android | not-started | 0 |

State screenshots (run `pnpm design:render PhoneHome` into `docs/design/export/PhoneHome/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| platform=ios, state=review, handoff=false | dark | `PhoneHome/platform-ios__state-review__handoff-false.dark.png` |
| platform=ios, state=review, handoff=false | light | `PhoneHome/platform-ios__state-review__handoff-false.light.png` |
| platform=ios, state=reviewOffline, handoff=false | dark | `PhoneHome/platform-ios__state-reviewOffline__handoff-false.dark.png` |
| platform=ios, state=reviewOffline, handoff=false | light | `PhoneHome/platform-ios__state-reviewOffline__handoff-false.light.png` |
| platform=ios, state=reviewAnswered, handoff=false | dark | `PhoneHome/platform-ios__state-reviewAnswered__handoff-false.dark.png` |
| platform=ios, state=reviewAnswered, handoff=false | light | `PhoneHome/platform-ios__state-reviewAnswered__handoff-false.light.png` |
| platform=ios, state=reviewNotSent, handoff=false | dark | `PhoneHome/platform-ios__state-reviewNotSent__handoff-false.dark.png` |
| platform=ios, state=reviewNotSent, handoff=false | light | `PhoneHome/platform-ios__state-reviewNotSent__handoff-false.light.png` |
| platform=ios, state=nothingLeft, handoff=false | dark | `PhoneHome/platform-ios__state-nothingLeft__handoff-false.dark.png` |
| platform=ios, state=nothingLeft, handoff=false | light | `PhoneHome/platform-ios__state-nothingLeft__handoff-false.light.png` |
| platform=ios, state=failure, handoff=false | dark | `PhoneHome/platform-ios__state-failure__handoff-false.dark.png` |
| platform=ios, state=failure, handoff=false | light | `PhoneHome/platform-ios__state-failure__handoff-false.light.png` |
| platform=ios, state=needsYou, handoff=false | dark | `PhoneHome/platform-ios__state-needsYou__handoff-false.dark.png` |
| platform=ios, state=needsYou, handoff=false | light | `PhoneHome/platform-ios__state-needsYou__handoff-false.light.png` |
| platform=ios, state=longOptions, handoff=false | dark | `PhoneHome/platform-ios__state-longOptions__handoff-false.dark.png` |
| platform=ios, state=longOptions, handoff=false | light | `PhoneHome/platform-ios__state-longOptions__handoff-false.light.png` |
| platform=ios, state=guardrail, handoff=false | dark | `PhoneHome/platform-ios__state-guardrail__handoff-false.dark.png` |
| platform=ios, state=guardrail, handoff=false | light | `PhoneHome/platform-ios__state-guardrail__handoff-false.light.png` |
| platform=ios, state=terminalOnly, handoff=false | dark | `PhoneHome/platform-ios__state-terminalOnly__handoff-false.dark.png` |
| platform=ios, state=terminalOnly, handoff=false | light | `PhoneHome/platform-ios__state-terminalOnly__handoff-false.light.png` |
| platform=ios, state=answered, handoff=false | dark | `PhoneHome/platform-ios__state-answered__handoff-false.dark.png` |
| platform=ios, state=answered, handoff=false | light | `PhoneHome/platform-ios__state-answered__handoff-false.light.png` |
| platform=ios, state=answeredElsewhere, handoff=false | dark | `PhoneHome/platform-ios__state-answeredElsewhere__handoff-false.dark.png` |
| platform=ios, state=answeredElsewhere, handoff=false | light | `PhoneHome/platform-ios__state-answeredElsewhere__handoff-false.light.png` |
| platform=ios, state=notSent, handoff=false | dark | `PhoneHome/platform-ios__state-notSent__handoff-false.dark.png` |
| platform=ios, state=notSent, handoff=false | light | `PhoneHome/platform-ios__state-notSent__handoff-false.light.png` |
| platform=ios, state=invitation, handoff=false | dark | `PhoneHome/platform-ios__state-invitation__handoff-false.dark.png` |
| platform=ios, state=invitation, handoff=false | light | `PhoneHome/platform-ios__state-invitation__handoff-false.light.png` |
| platform=ios, state=accessRequest, handoff=false | dark | `PhoneHome/platform-ios__state-accessRequest__handoff-false.dark.png` |
| platform=ios, state=accessRequest, handoff=false | light | `PhoneHome/platform-ios__state-accessRequest__handoff-false.light.png` |
| platform=ios, state=explainerRequest, handoff=false | dark | `PhoneHome/platform-ios__state-explainerRequest__handoff-false.dark.png` |
| platform=ios, state=explainerRequest, handoff=false | light | `PhoneHome/platform-ios__state-explainerRequest__handoff-false.light.png` |
| platform=ios, state=result, handoff=false | dark | `PhoneHome/platform-ios__state-result__handoff-false.dark.png` |
| platform=ios, state=result, handoff=false | light | `PhoneHome/platform-ios__state-result__handoff-false.light.png` |
| platform=ios, state=calm, handoff=false | dark | `PhoneHome/platform-ios__state-calm__handoff-false.dark.png` |
| platform=ios, state=calm, handoff=false | light | `PhoneHome/platform-ios__state-calm__handoff-false.light.png` |
| platform=ios, state=offline, handoff=false | dark | `PhoneHome/platform-ios__state-offline__handoff-false.dark.png` |
| platform=ios, state=offline, handoff=false | light | `PhoneHome/platform-ios__state-offline__handoff-false.light.png` |
| platform=ios, state=noConnection, handoff=false | dark | `PhoneHome/platform-ios__state-noConnection__handoff-false.dark.png` |
| platform=ios, state=noConnection, handoff=false | light | `PhoneHome/platform-ios__state-noConnection__handoff-false.light.png` |
| platform=ios, state=swiped, handoff=false | dark | `PhoneHome/platform-ios__state-swiped__handoff-false.dark.png` |
| platform=ios, state=swiped, handoff=false | light | `PhoneHome/platform-ios__state-swiped__handoff-false.light.png` |
| platform=ios, state=long, handoff=false | dark | `PhoneHome/platform-ios__state-long__handoff-false.dark.png` |
| platform=ios, state=long, handoff=false | light | `PhoneHome/platform-ios__state-long__handoff-false.light.png` |
| platform=ios, handoff=true | dark | `PhoneHome/platform-ios__handoff-true.dark.png` |
| platform=ios, handoff=true | light | `PhoneHome/platform-ios__handoff-true.light.png` |
| platform=android, state=review, handoff=false | dark | `PhoneHome/platform-android__state-review__handoff-false.dark.png` |
| platform=android, state=review, handoff=false | light | `PhoneHome/platform-android__state-review__handoff-false.light.png` |
| platform=android, state=reviewOffline, handoff=false | dark | `PhoneHome/platform-android__state-reviewOffline__handoff-false.dark.png` |
| platform=android, state=reviewOffline, handoff=false | light | `PhoneHome/platform-android__state-reviewOffline__handoff-false.light.png` |
| platform=android, state=reviewAnswered, handoff=false | dark | `PhoneHome/platform-android__state-reviewAnswered__handoff-false.dark.png` |
| platform=android, state=reviewAnswered, handoff=false | light | `PhoneHome/platform-android__state-reviewAnswered__handoff-false.light.png` |
| platform=android, state=reviewNotSent, handoff=false | dark | `PhoneHome/platform-android__state-reviewNotSent__handoff-false.dark.png` |
| platform=android, state=reviewNotSent, handoff=false | light | `PhoneHome/platform-android__state-reviewNotSent__handoff-false.light.png` |
| platform=android, state=nothingLeft, handoff=false | dark | `PhoneHome/platform-android__state-nothingLeft__handoff-false.dark.png` |
| platform=android, state=nothingLeft, handoff=false | light | `PhoneHome/platform-android__state-nothingLeft__handoff-false.light.png` |
| platform=android, state=failure, handoff=false | dark | `PhoneHome/platform-android__state-failure__handoff-false.dark.png` |
| platform=android, state=failure, handoff=false | light | `PhoneHome/platform-android__state-failure__handoff-false.light.png` |
| platform=android, state=needsYou, handoff=false | dark | `PhoneHome/platform-android__state-needsYou__handoff-false.dark.png` |
| platform=android, state=needsYou, handoff=false | light | `PhoneHome/platform-android__state-needsYou__handoff-false.light.png` |
| platform=android, state=longOptions, handoff=false | dark | `PhoneHome/platform-android__state-longOptions__handoff-false.dark.png` |
| platform=android, state=longOptions, handoff=false | light | `PhoneHome/platform-android__state-longOptions__handoff-false.light.png` |
| platform=android, state=guardrail, handoff=false | dark | `PhoneHome/platform-android__state-guardrail__handoff-false.dark.png` |
| platform=android, state=guardrail, handoff=false | light | `PhoneHome/platform-android__state-guardrail__handoff-false.light.png` |
| platform=android, state=terminalOnly, handoff=false | dark | `PhoneHome/platform-android__state-terminalOnly__handoff-false.dark.png` |
| platform=android, state=terminalOnly, handoff=false | light | `PhoneHome/platform-android__state-terminalOnly__handoff-false.light.png` |
| platform=android, state=answered, handoff=false | dark | `PhoneHome/platform-android__state-answered__handoff-false.dark.png` |
| platform=android, state=answered, handoff=false | light | `PhoneHome/platform-android__state-answered__handoff-false.light.png` |
| platform=android, state=answeredElsewhere, handoff=false | dark | `PhoneHome/platform-android__state-answeredElsewhere__handoff-false.dark.png` |
| platform=android, state=answeredElsewhere, handoff=false | light | `PhoneHome/platform-android__state-answeredElsewhere__handoff-false.light.png` |
| platform=android, state=notSent, handoff=false | dark | `PhoneHome/platform-android__state-notSent__handoff-false.dark.png` |
| platform=android, state=notSent, handoff=false | light | `PhoneHome/platform-android__state-notSent__handoff-false.light.png` |
| platform=android, state=invitation, handoff=false | dark | `PhoneHome/platform-android__state-invitation__handoff-false.dark.png` |
| platform=android, state=invitation, handoff=false | light | `PhoneHome/platform-android__state-invitation__handoff-false.light.png` |
| platform=android, state=accessRequest, handoff=false | dark | `PhoneHome/platform-android__state-accessRequest__handoff-false.dark.png` |
| platform=android, state=accessRequest, handoff=false | light | `PhoneHome/platform-android__state-accessRequest__handoff-false.light.png` |
| platform=android, state=explainerRequest, handoff=false | dark | `PhoneHome/platform-android__state-explainerRequest__handoff-false.dark.png` |
| platform=android, state=explainerRequest, handoff=false | light | `PhoneHome/platform-android__state-explainerRequest__handoff-false.light.png` |
| platform=android, state=result, handoff=false | dark | `PhoneHome/platform-android__state-result__handoff-false.dark.png` |
| platform=android, state=result, handoff=false | light | `PhoneHome/platform-android__state-result__handoff-false.light.png` |
| platform=android, state=calm, handoff=false | dark | `PhoneHome/platform-android__state-calm__handoff-false.dark.png` |
| platform=android, state=calm, handoff=false | light | `PhoneHome/platform-android__state-calm__handoff-false.light.png` |
| platform=android, state=offline, handoff=false | dark | `PhoneHome/platform-android__state-offline__handoff-false.dark.png` |
| platform=android, state=offline, handoff=false | light | `PhoneHome/platform-android__state-offline__handoff-false.light.png` |
| platform=android, state=noConnection, handoff=false | dark | `PhoneHome/platform-android__state-noConnection__handoff-false.dark.png` |
| platform=android, state=noConnection, handoff=false | light | `PhoneHome/platform-android__state-noConnection__handoff-false.light.png` |
| platform=android, state=swiped, handoff=false | dark | `PhoneHome/platform-android__state-swiped__handoff-false.dark.png` |
| platform=android, state=swiped, handoff=false | light | `PhoneHome/platform-android__state-swiped__handoff-false.light.png` |
| platform=android, state=long, handoff=false | dark | `PhoneHome/platform-android__state-long__handoff-false.dark.png` |
| platform=android, state=long, handoff=false | light | `PhoneHome/platform-android__state-long__handoff-false.light.png` |

## Shared components

- **MarkIcon** (theme={{theme}}, platform={{platform}}, who={{card.who}}, letter={{card.letter}}, size=26)
- **ReviewCard** (theme={{theme}}, platform={{platform}}, place=home, state={{review}}, checks=unverified)
- **ReviewCard** (theme={{theme}}, platform={{platform}}, place=home, state=resolvedElsewhere, when=now)
- **BotDecisionCard** (theme={{theme}}, platform={{platform}}, place=home, kind=question, cause={{failure}}, state=open)
- **MarkIcon** (theme={{theme}}, platform={{platform}}, who={{r.who}}, letter={{r.letter}}, quiet={{r.off}}, size=24)
- **StateMark** (theme={{theme}}, platform={{platform}}, size=16, state=working)

## Token

`--accent`, `--danger`, `--fg`, `--fg-diff-added`, `--fg-diff-removed`, `--fg-muted`, `--fg-on-accent`, `--fg-on-primary`, `--fill-primary`, `--fill-strong`, `--line-hair`, `--status-attention`, `--surface-card`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- h1 “{{title}}”
- if `{{stale}}`
  - p role=“status” “{{stale}}”
- if `{{card}}`
  - article aria-label=“{{card.name}}”
    - header
      - component **MarkIcon**
      - “{{card.name}}”
      - if `{{card.guardrail}}`
        - “Guardrail”
        - “·”
      - “{{card.place}}”
      - “{{card.time}}”
    - h2 “{{card.ask}}”
    - p “{{card.about}}”
    - if `{{card.diff}}`
      - p
        - “{{card.diff.files}}”
        - “+{{card.diff.added}}”
        - “−{{card.diff.removed}}”
    - if `{{card.problem}}`
      - p role=“status” “{{card.problem}}”
    - if `{{card.settled}}`
      - p role=“status”
        - “{{card.settled}}”
        - “{{card.choice}}”
    - if `{{card.options}}`
      - div role=“group” aria-label=“Options”
        - each `{{card.options}}` as `o`
          - button type=“button” “{{o}}”
    - if `{{card.actions}}`
      - div role=“group” aria-label=“Actions”
        - each `{{card.actions}}` as `a`
          - button type=“button” “{{a.text}}”
    - if `{{card.quiet}}`
      - footer
        - each `{{card.quiet}}` as `q`
          - button type=“button” “{{q}}”
- if `{{review}}`
  - component **ReviewCard**
- if `{{note}}`
  - section aria-label=“{{note.title}}”
    - h2 “{{note.title}}”
    - p role=“status” “{{note.text}}”
    - button type=“button” “{{note.button}}”
- if `{{settled}}`
  - component **ReviewCard**
- if `{{failure}}`
  - component **BotDecisionCard**
- each `{{groups}}` as `g`
  - section aria-label=“{{g.label}}”
    - h2 “{{g.label}}”
    - each `{{g.rows}}` as `r`
      - if `{{r.swiped}}`
        - button type=“button” “Mark as read”
        - button type=“button” “Later”
      - button aria-label=“{{r.label}}” type=“button”
        - component **MarkIcon**
        - “{{r.name}}”
        - if `{{r.needs}}`
          - span role=“img” aria-label=“Needs you”
        - if `{{r.runs}}`
          - component **StateMark**
        - if `{{r.time}}` “{{r.time}}”
        - “{{r.line}}”

## Copy

### Template

- “Guardrail”
- “·”
- “+{{card.diff.added}}”
- “−{{card.diff.removed}}”
- “Options”
- “Actions”
- “Mark as read”
- “Later”
- “Needs you”

### Script (default data and state-switched copy)

- “SIGO-13 wrap-up”
- “sigo · MacBook Pro”
- “Mark the Android items as unverified and move on to done?”
- “All four sub-tickets are merged and check passes. Android was only tested up to the pairing page.”
- “Mark as unverified”
- “Wait for Android”
- “Iris”
- “Cloud computer”
- “Add an index to the orders table?”
- “Production writes need your approval.”
- “Review”
- “Later”
- “Computer slowdown check”
- “Reading powermetrics needs sudo.”
- “Open”
- “Audit terminal shortcuts”
- “Two wrong shortcuts are fixed”
- “Split left, and reopen closed tab. The other 44 already matched the keymap.”
- “Open a pull request”
- “Explain it to me”
- “Two shortcuts differ from the keymap. Which one is right?”
- “Split left, and reopen closed tab.”
- “Change the app to match the keymap, as the docs say”
- “Change the keymap to match the app, because people already use it”
- “Answered on MacBook Pro”
- “Not sent. MacBook Pro did not reply.”
- “L”
- “Leen”
- “Workspace”
- “Join Payments?”
- “Leen invited you as a Member. You will see its Tasks, Projects and Documents.”
- “Join”
- “Decline”
- “K”
- “Ken”
- “Design Crit”
- “Let Ken into Design Crit?”
- “Ken opened a link to a Task and asked to join as a Member.”
- “Approve”
- “Explainer”
- “Let Leen read “How a terminal reaches your phone”?”
- “It is private. Leen would be able to read it and add comments.”
- “Allow”
- “Needs you”
- “Working”
- “Done”
- “Two wrong shortcuts are fixed · +38 −12”
- “Review MR 769”
- “Reading src/routes/orders.ts”
- “Sentry on-call”
- “Tracing checkout error 8F21”
- “Metrics API”
- “vps-tokyo is offline · 12 min”
- “Running cargo test --package api”
- “Translate every checkout error and check that no language wraps badly”
- “Update the English text at the same time?”
- “Rewrite how a phone is added without changing what people see”
- “Keep the old code screen for one more release?”
- “Left open on MacBook Pro”
- “Next”
- “To look at”
- “Fix Safari pay click”
- “Not sent. Nothing is left to decide here.”
- “Close”
- “Nothing needs you”
- “thing needs you”
- “things need you”
- “No connection. This is from 2 minutes ago.”
