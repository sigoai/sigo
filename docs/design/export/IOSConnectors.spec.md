<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# iOS · Connectors (IOSConnectors)

- Source: [IOSConnectors.dc.html](../IOSConnectors.dc.html)
- Source hash: `sha256:a7d42bf2a1405a97`
- Page title: iOS · Connectors
- Group: iOS
- Preview size: 390 × 844
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `platform` | enum | ios / android | "ios" |
| `state` | enum | list / expired / changed / nothingOn / empty / long / loading / failed / offline / noConnection / turningOn / turnedOn / switched / turnOnFailed / turnedOff / manage / manageReadOnly / manageExpired / notSaved / review / reviewed / signIn / waiting / reconnected / cancelled / signInFailed / code / codeOpened / codeExpired / token | "list" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| platform=ios, state=list / expired / changed / nothingOn / empty / long / loading / failed / offline / noConnection / turningOn / turnedOn / switched / turnOnFailed / turnedOff / manage / manageReadOnly / manageExpired / notSaved / review / reviewed / waiting / reconnected / cancelled / signInFailed / code / codeExpired / token | ios | partial | 4 |
| platform=ios, state=signIn / codeOpened | ios | partial | 3 |
| platform=android, state=list / expired / turnedOn / offline / manage / review / code | android | partial | 3 |
| platform=android, state=signIn | android | partial | 3 |

State screenshots (run `pnpm design:render IOSConnectors` into `docs/design/export/IOSConnectors/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| platform=ios, state=list | dark | `IOSConnectors/platform-ios__state-list.dark.png` |
| platform=ios, state=list | light | `IOSConnectors/platform-ios__state-list.light.png` |
| platform=ios, state=expired | dark | `IOSConnectors/platform-ios__state-expired.dark.png` |
| platform=ios, state=expired | light | `IOSConnectors/platform-ios__state-expired.light.png` |
| platform=ios, state=changed | dark | `IOSConnectors/platform-ios__state-changed.dark.png` |
| platform=ios, state=changed | light | `IOSConnectors/platform-ios__state-changed.light.png` |
| platform=ios, state=nothingOn | dark | `IOSConnectors/platform-ios__state-nothingOn.dark.png` |
| platform=ios, state=nothingOn | light | `IOSConnectors/platform-ios__state-nothingOn.light.png` |
| platform=ios, state=empty | dark | `IOSConnectors/platform-ios__state-empty.dark.png` |
| platform=ios, state=empty | light | `IOSConnectors/platform-ios__state-empty.light.png` |
| platform=ios, state=long | dark | `IOSConnectors/platform-ios__state-long.dark.png` |
| platform=ios, state=long | light | `IOSConnectors/platform-ios__state-long.light.png` |
| platform=ios, state=loading | dark | `IOSConnectors/platform-ios__state-loading.dark.png` |
| platform=ios, state=loading | light | `IOSConnectors/platform-ios__state-loading.light.png` |
| platform=ios, state=failed | dark | `IOSConnectors/platform-ios__state-failed.dark.png` |
| platform=ios, state=failed | light | `IOSConnectors/platform-ios__state-failed.light.png` |
| platform=ios, state=offline | dark | `IOSConnectors/platform-ios__state-offline.dark.png` |
| platform=ios, state=offline | light | `IOSConnectors/platform-ios__state-offline.light.png` |
| platform=ios, state=noConnection | dark | `IOSConnectors/platform-ios__state-noConnection.dark.png` |
| platform=ios, state=noConnection | light | `IOSConnectors/platform-ios__state-noConnection.light.png` |
| platform=ios, state=turningOn | dark | `IOSConnectors/platform-ios__state-turningOn.dark.png` |
| platform=ios, state=turningOn | light | `IOSConnectors/platform-ios__state-turningOn.light.png` |
| platform=ios, state=turnedOn | dark | `IOSConnectors/platform-ios__state-turnedOn.dark.png` |
| platform=ios, state=turnedOn | light | `IOSConnectors/platform-ios__state-turnedOn.light.png` |
| platform=ios, state=switched | dark | `IOSConnectors/platform-ios__state-switched.dark.png` |
| platform=ios, state=switched | light | `IOSConnectors/platform-ios__state-switched.light.png` |
| platform=ios, state=turnOnFailed | dark | `IOSConnectors/platform-ios__state-turnOnFailed.dark.png` |
| platform=ios, state=turnOnFailed | light | `IOSConnectors/platform-ios__state-turnOnFailed.light.png` |
| platform=ios, state=turnedOff | dark | `IOSConnectors/platform-ios__state-turnedOff.dark.png` |
| platform=ios, state=turnedOff | light | `IOSConnectors/platform-ios__state-turnedOff.light.png` |
| platform=ios, state=manage | dark | `IOSConnectors/platform-ios__state-manage.dark.png` |
| platform=ios, state=manage | light | `IOSConnectors/platform-ios__state-manage.light.png` |
| platform=ios, state=manageReadOnly | dark | `IOSConnectors/platform-ios__state-manageReadOnly.dark.png` |
| platform=ios, state=manageReadOnly | light | `IOSConnectors/platform-ios__state-manageReadOnly.light.png` |
| platform=ios, state=manageExpired | dark | `IOSConnectors/platform-ios__state-manageExpired.dark.png` |
| platform=ios, state=manageExpired | light | `IOSConnectors/platform-ios__state-manageExpired.light.png` |
| platform=ios, state=notSaved | dark | `IOSConnectors/platform-ios__state-notSaved.dark.png` |
| platform=ios, state=notSaved | light | `IOSConnectors/platform-ios__state-notSaved.light.png` |
| platform=ios, state=review | dark | `IOSConnectors/platform-ios__state-review.dark.png` |
| platform=ios, state=review | light | `IOSConnectors/platform-ios__state-review.light.png` |
| platform=ios, state=reviewed | dark | `IOSConnectors/platform-ios__state-reviewed.dark.png` |
| platform=ios, state=reviewed | light | `IOSConnectors/platform-ios__state-reviewed.light.png` |
| platform=ios, state=waiting | dark | `IOSConnectors/platform-ios__state-waiting.dark.png` |
| platform=ios, state=waiting | light | `IOSConnectors/platform-ios__state-waiting.light.png` |
| platform=ios, state=reconnected | dark | `IOSConnectors/platform-ios__state-reconnected.dark.png` |
| platform=ios, state=reconnected | light | `IOSConnectors/platform-ios__state-reconnected.light.png` |
| platform=ios, state=cancelled | dark | `IOSConnectors/platform-ios__state-cancelled.dark.png` |
| platform=ios, state=cancelled | light | `IOSConnectors/platform-ios__state-cancelled.light.png` |
| platform=ios, state=signInFailed | dark | `IOSConnectors/platform-ios__state-signInFailed.dark.png` |
| platform=ios, state=signInFailed | light | `IOSConnectors/platform-ios__state-signInFailed.light.png` |
| platform=ios, state=code | dark | `IOSConnectors/platform-ios__state-code.dark.png` |
| platform=ios, state=code | light | `IOSConnectors/platform-ios__state-code.light.png` |
| platform=ios, state=codeExpired | dark | `IOSConnectors/platform-ios__state-codeExpired.dark.png` |
| platform=ios, state=codeExpired | light | `IOSConnectors/platform-ios__state-codeExpired.light.png` |
| platform=ios, state=token | dark | `IOSConnectors/platform-ios__state-token.dark.png` |
| platform=ios, state=token | light | `IOSConnectors/platform-ios__state-token.light.png` |
| platform=ios, state=signIn | dark | `IOSConnectors/platform-ios__state-signIn.dark.png` |
| platform=ios, state=signIn | light | `IOSConnectors/platform-ios__state-signIn.light.png` |
| platform=ios, state=codeOpened | dark | `IOSConnectors/platform-ios__state-codeOpened.dark.png` |
| platform=ios, state=codeOpened | light | `IOSConnectors/platform-ios__state-codeOpened.light.png` |
| platform=android, state=list | dark | `IOSConnectors/platform-android__state-list.dark.png` |
| platform=android, state=list | light | `IOSConnectors/platform-android__state-list.light.png` |
| platform=android, state=expired | dark | `IOSConnectors/platform-android__state-expired.dark.png` |
| platform=android, state=expired | light | `IOSConnectors/platform-android__state-expired.light.png` |
| platform=android, state=turnedOn | dark | `IOSConnectors/platform-android__state-turnedOn.dark.png` |
| platform=android, state=turnedOn | light | `IOSConnectors/platform-android__state-turnedOn.light.png` |
| platform=android, state=offline | dark | `IOSConnectors/platform-android__state-offline.dark.png` |
| platform=android, state=offline | light | `IOSConnectors/platform-android__state-offline.light.png` |
| platform=android, state=manage | dark | `IOSConnectors/platform-android__state-manage.dark.png` |
| platform=android, state=manage | light | `IOSConnectors/platform-android__state-manage.light.png` |
| platform=android, state=review | dark | `IOSConnectors/platform-android__state-review.dark.png` |
| platform=android, state=review | light | `IOSConnectors/platform-android__state-review.light.png` |
| platform=android, state=code | dark | `IOSConnectors/platform-android__state-code.dark.png` |
| platform=android, state=code | light | `IOSConnectors/platform-android__state-code.light.png` |
| platform=android, state=signIn | dark | `IOSConnectors/platform-android__state-signIn.dark.png` |
| platform=android, state=signIn | light | `IOSConnectors/platform-android__state-signIn.light.png` |

## Shared components

- **IOSBotChat** (theme={{theme}}, platform={{platform}}, state={{behind}}, bot={{bot}})
- **ConnectorMark** (theme={{theme}}, platform={{platform}}, of={{r.of}}, quiet={{quiet}}, size=24)
- **ConnectorMark** (theme={{theme}}, platform={{platform}}, of=linear, size=44)

## Token

`--accent`, `--danger`, `--elevation-overlay`, `--fg`, `--fg-disabled`, `--fg-muted`, `--fg-on-primary`, `--fill-faint`, `--fill-primary`, `--fill-regular`, `--fill-scrim`, `--fill-strong`, `--line-hair`, `--surface-card`, `--surface-grouped`, `--surface-modal`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- component **IOSBotChat**
- section role=“dialog” aria-label=“{{title}}” aria-modal=“true”
  - header
    - if `{{back}}`
      - button aria-label=“{{backTo}}” type=“button”
        - svg
    - h1 “{{title}}”
    - button aria-label=“Close” type=“button”
      - svg
  - if `{{lead}}`
    - p role=“{{leadRole}}” “{{lead}}”
  - if `{{note}}`
    - section role=“status” aria-label=“{{note.title}}”
      - h2 “{{note.title}}”
      - p “{{note.text}}”
      - button type=“button” “Try again”
  - if `{{loading}}`
    - div role=“status” aria-label=“Loading”
      - each `{{bones}}` as `b`
  - each `{{groups}}` as `g`
    - section aria-label=“{{g.name}}”
      - if `{{g.label}}`
        - h2 “{{g.label}}”
      - each `{{g.rows}}` as `r`
        - component **ConnectorMark**
        - button type=“button”
          - “{{r.name}}”
          - if `{{r.right}}` “{{r.right}}”
          - “{{r.account}}”
          - if `{{r.level}}`
            - “·”
            - “{{r.level}}”
          - if `{{r.problem}}` “{{r.problem}}”
          - if `{{r.opens}}`
            - svg
        - if `{{r.action}}`
          - button aria-label=“{{r.action}} {{r.name}}, {{r.line}}” type=“button” “{{r.action}}”
  - if `{{foot}}`
    - p “{{foot}}”
  - if `{{facts}}`
    - each `{{facts}}` as `f`
      - “{{f.label}}”
      - “{{f.text}}”
  - if `{{levels}}`
    - h2 “{{levelsLabel}}”
    - div role=“radiogroup”
      - each `{{levels}}` as `l`
        - button role=“radio” aria-checked=“{{l.on}}” type=“button”
          - “{{l.name}}”
          - “{{l.line}}”
          - if `{{l.on}}`
            - svg
  - if `{{changes}}`
    - ul
      - each `{{changes}}` as `c`
        - li
          - “{{c.name}}”
          - “{{c.kind}}”
          - if `{{c.was}}` “Before: {{c.was}}”
          - if `{{c.now}}`
            - if `{{c.was}}` “Now:”
            - “{{c.now}}”
  - if `{{code}}`
    - p aria-label=“Code {{code}}” “{{code}}”
  - if `{{field}}`
    - label
      - “{{field}}”
      - “Paste your token”
      - button type=“button” “Paste”
  - if `{{help}}`
    - p role=“status”
      - if `{{trouble}}` “{{trouble}}”
      - “{{help}}”
  - if `{{buttons}}`
    - each `{{buttons}}` as `b`
      - button type=“button” “{{b.text}}”
  - if `{{after}}`
    - p “{{after}}”
  - if `{{notice}}`
    - div role=“status”
      - “{{notice}}”
      - if `{{undo}}`
        - button type=“button” “Undo”
- if `{{browser}}`
  - section role=“dialog” aria-label=“Sign in to Linear” aria-modal=“true”
    - header
      - button aria-label=“Close” type=“button”
        - svg
      - svg role=“img” aria-label=“Secure”
      - “linear.app”
      - button aria-label=“Reload” type=“button”
        - svg
    - div role=“img” aria-label=“Linear’s own sign-in page”
      - component **ConnectorMark**

## Copy

### Template

- “Close”
- “Try again”
- “Loading”
- “·”
- “{{r.action}} {{r.name}}, {{r.line}}”
- “Before: {{c.was}}”
- “Now:”
- “Code {{code}}”
- “Paste your token”
- “Paste”
- “Undo”
- “Sign in to Linear”
- “Secure”
- “linear.app”
- “Reload”
- “Linear’s own sign-in page”

### Script (default data and state-switched copy)

- “Sentry on-call”
- “Iris”
- “Mac mini”
- “MacBook Pro”
- “Read and write”
- “Read only”
- “Connected”
- “GitHub”
- “Linear”
- “Payments”
- “Sentry”
- “Turn on”
- “Sign-in expired”
- “Reconnect”
- “Changed”
- “Review”
- “zio-314, only acme-app”
- “Notion”
- “Payments wiki”
- “Acme wiki”
- “Turning on…”
- “Not turned on.”
- “did not reply.”
- “Customer data warehouse of the billing team”
- “Computer offline”
- “On”
- “Off”
- “Account”
- “Status”
- “Also makes changes. Asks you before it sends or deletes.”
- “Looks things up. Can’t change anything.”
- “Iris uses none of them yet. Turn on what it needs.”
- “Iris has no connectors yet. With one it can read and change things in services like GitHub and Linear.”
- “did not answer.”
- “is not affected.”
- “Sentry on-call can’t use it until you allow the change. The words are the server’s own.”
- “Sign in as Payments again in your browser. Sigo goes on by itself.”
- “The sign-in was cancelled. Nothing was changed.”
- “Linear did not finish the sign-in. Nothing was changed.”
- “Enter this code on GitHub.”
- “Enter this code on GitHub. Sigo goes on by itself.”
- “The code was not entered in time. Nothing was changed.”
- “GitHub no longer accepts the token that was pasted before.”
- “Connectors could not be loaded”
- “Acme wiki changed its tools”
- “Reconnect Linear”
- “Linear is not connected”
- “Reconnect GitHub”
- “Mac mini is offline”
- “Wake it or turn it on. Its connectors can be changed when it is back.”
- “No connection”
- “Connectors can be changed when this phone is back online.”
- “Notion is on for Iris.”
- “Iris uses GitHub as zio-314, only acme-app, now.”
- “Linear is off for Iris.”
- “Linear is connected again.”
- “Sentry on-call can use Acme wiki again.”
- “Turn off”
- “Try again”
- “Allow the change”
- “Open Linear again”
- “Cancel”
- “Copy and open GitHub”
- “Use a token instead”
- “Open GitHub again”
- “Get a new code”
- “MacBook Pro did not reply. Iris can still read and write.”
- “Waiting for Linear…”
- “The code works for 15 minutes.”
- “Waiting for GitHub…”
- “It stays on MacBook Pro. What the token may see, Iris may see.”
- “Connectors”
- “Back to Connectors”
- “Back to Settings”
- “What”
- “can use on”
- “To connect a new service, open Sigo on your computer or on the web.”
- “What Iris can do there”
- “Replace the text of a page.”
- “Replace the text of a page and email everyone who follows it.”
- “New”
- “Send a link to a page to someone by email.”
- “Removed”
- “WDJB-MJHT”
- “Token”
- “Not saved.”
- “Only Iris stops using it.”
- “Only for Iris. You can turn it on again without signing in.”
- “Sentry on-call asks you each time before it uses these.”
