<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# iOS · Bot session (IOSBotChat)

- Source: [IOSBotChat.dc.html](../IOSBotChat.dc.html)
- Source hash: `sha256:3078399efe50303f`
- Page title: iOS · Bot chat
- Group: iOS
- Preview size: 390 × 844
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `platform` | enum | ios / android | "ios" |
| `state` | enum | permission / notSent / question / helper / routine / delivery / deliveryEnd / answered / answeredElsewhere / working / typing / noAgent / signIn / limitReached / first / loading / loadingSlow / connecting / offline / failed / update / gone / menu / tasks / agent | "permission" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| platform=ios, state=answered / answeredElsewhere / tasks | ios | partial | 0 |
| platform=ios, state=loading / loadingSlow / connecting / offline / failed / update / gone | ios | partial | 0 |
| platform=ios, state=delivery / deliveryEnd | ios | partial | 0 |
| platform=ios, state=signIn / limitReached | ios | partial | 0 |
| platform=ios, state=permission / notSent / question / helper / routine / working / typing / noAgent / first / menu / agent | ios | not-started | 0 |
| platform=android, state=permission / delivery / question | android | not-started | 0 |

State screenshots (run `pnpm design:render IOSBotChat` into `docs/design/export/IOSBotChat/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| platform=ios, state=answered | dark | `IOSBotChat/platform-ios__state-answered.dark.png` |
| platform=ios, state=answered | light | `IOSBotChat/platform-ios__state-answered.light.png` |
| platform=ios, state=answeredElsewhere | dark | `IOSBotChat/platform-ios__state-answeredElsewhere.dark.png` |
| platform=ios, state=answeredElsewhere | light | `IOSBotChat/platform-ios__state-answeredElsewhere.light.png` |
| platform=ios, state=tasks | dark | `IOSBotChat/platform-ios__state-tasks.dark.png` |
| platform=ios, state=tasks | light | `IOSBotChat/platform-ios__state-tasks.light.png` |
| platform=ios, state=loading | dark | `IOSBotChat/platform-ios__state-loading.dark.png` |
| platform=ios, state=loading | light | `IOSBotChat/platform-ios__state-loading.light.png` |
| platform=ios, state=loadingSlow | dark | `IOSBotChat/platform-ios__state-loadingSlow.dark.png` |
| platform=ios, state=loadingSlow | light | `IOSBotChat/platform-ios__state-loadingSlow.light.png` |
| platform=ios, state=connecting | dark | `IOSBotChat/platform-ios__state-connecting.dark.png` |
| platform=ios, state=connecting | light | `IOSBotChat/platform-ios__state-connecting.light.png` |
| platform=ios, state=offline | dark | `IOSBotChat/platform-ios__state-offline.dark.png` |
| platform=ios, state=offline | light | `IOSBotChat/platform-ios__state-offline.light.png` |
| platform=ios, state=failed | dark | `IOSBotChat/platform-ios__state-failed.dark.png` |
| platform=ios, state=failed | light | `IOSBotChat/platform-ios__state-failed.light.png` |
| platform=ios, state=update | dark | `IOSBotChat/platform-ios__state-update.dark.png` |
| platform=ios, state=update | light | `IOSBotChat/platform-ios__state-update.light.png` |
| platform=ios, state=gone | dark | `IOSBotChat/platform-ios__state-gone.dark.png` |
| platform=ios, state=gone | light | `IOSBotChat/platform-ios__state-gone.light.png` |
| platform=ios, state=delivery | dark | `IOSBotChat/platform-ios__state-delivery.dark.png` |
| platform=ios, state=delivery | light | `IOSBotChat/platform-ios__state-delivery.light.png` |
| platform=ios, state=deliveryEnd | dark | `IOSBotChat/platform-ios__state-deliveryEnd.dark.png` |
| platform=ios, state=deliveryEnd | light | `IOSBotChat/platform-ios__state-deliveryEnd.light.png` |
| platform=ios, state=signIn | dark | `IOSBotChat/platform-ios__state-signIn.dark.png` |
| platform=ios, state=signIn | light | `IOSBotChat/platform-ios__state-signIn.light.png` |
| platform=ios, state=limitReached | dark | `IOSBotChat/platform-ios__state-limitReached.dark.png` |
| platform=ios, state=limitReached | light | `IOSBotChat/platform-ios__state-limitReached.light.png` |
| platform=ios, state=permission | dark | `IOSBotChat/platform-ios__state-permission.dark.png` |
| platform=ios, state=permission | light | `IOSBotChat/platform-ios__state-permission.light.png` |
| platform=ios, state=notSent | dark | `IOSBotChat/platform-ios__state-notSent.dark.png` |
| platform=ios, state=notSent | light | `IOSBotChat/platform-ios__state-notSent.light.png` |
| platform=ios, state=question | dark | `IOSBotChat/platform-ios__state-question.dark.png` |
| platform=ios, state=question | light | `IOSBotChat/platform-ios__state-question.light.png` |
| platform=ios, state=helper | dark | `IOSBotChat/platform-ios__state-helper.dark.png` |
| platform=ios, state=helper | light | `IOSBotChat/platform-ios__state-helper.light.png` |
| platform=ios, state=routine | dark | `IOSBotChat/platform-ios__state-routine.dark.png` |
| platform=ios, state=routine | light | `IOSBotChat/platform-ios__state-routine.light.png` |
| platform=ios, state=working | dark | `IOSBotChat/platform-ios__state-working.dark.png` |
| platform=ios, state=working | light | `IOSBotChat/platform-ios__state-working.light.png` |
| platform=ios, state=typing | dark | `IOSBotChat/platform-ios__state-typing.dark.png` |
| platform=ios, state=typing | light | `IOSBotChat/platform-ios__state-typing.light.png` |
| platform=ios, state=noAgent | dark | `IOSBotChat/platform-ios__state-noAgent.dark.png` |
| platform=ios, state=noAgent | light | `IOSBotChat/platform-ios__state-noAgent.light.png` |
| platform=ios, state=first | dark | `IOSBotChat/platform-ios__state-first.dark.png` |
| platform=ios, state=first | light | `IOSBotChat/platform-ios__state-first.light.png` |
| platform=ios, state=menu | dark | `IOSBotChat/platform-ios__state-menu.dark.png` |
| platform=ios, state=menu | light | `IOSBotChat/platform-ios__state-menu.light.png` |
| platform=ios, state=agent | dark | `IOSBotChat/platform-ios__state-agent.dark.png` |
| platform=ios, state=agent | light | `IOSBotChat/platform-ios__state-agent.light.png` |
| platform=android, state=permission | dark | `IOSBotChat/platform-android__state-permission.dark.png` |
| platform=android, state=permission | light | `IOSBotChat/platform-android__state-permission.light.png` |
| platform=android, state=delivery | dark | `IOSBotChat/platform-android__state-delivery.dark.png` |
| platform=android, state=delivery | light | `IOSBotChat/platform-android__state-delivery.light.png` |
| platform=android, state=question | dark | `IOSBotChat/platform-android__state-question.dark.png` |
| platform=android, state=question | light | `IOSBotChat/platform-android__state-question.light.png` |

## Shared components

- **BotDecisionCard** (theme={{theme}}, platform={{platform}}, state={{m.card}})
- **MarkIcon** (theme={{theme}}, platform={{platform}}, who={{h.who}}, size=20)
- **RequestCard** (platform={{platform}}, theme={{theme}}, request-mode={{request.mode}}, settled={{request.settled}}, asks={{request.asks}}, question={{request.question}}, about={{request.about}}, command={{request.command}}, options={{request.options}})
- **MarkIcon** (theme={{theme}}, platform={{platform}}, who=iris, size=24)
- **MarkIcon** (theme={{theme}}, platform={{platform}}, who={{r.who}}, size=24)

## Token

`--accent`, `--danger`, `--elevation-overlay`, `--fg`, `--fg-muted`, `--fg-on-primary`, `--fg-subtle`, `--fill-faint`, `--fill-primary`, `--fill-regular`, `--fill-scrim`, `--fill-strong`, `--line-glass`, `--line-glass-highlight`, `--line-hair`, `--status-attention`, `--surface-card`, `--surface-glass`, `--surface-grouped`, `--surface-modal`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- main aria-label=“Chat with Iris”
  - if `{{thread}}`
    - each `{{thread}}` as `m`
      - if `{{m.when}}`
        - p “{{m.when}}”
      - if `{{m.mine}}`
        - p “{{m.mine}}”
      - if `{{m.iris}}`
        - p “{{m.iris}}”
      - if `{{m.card}}`
        - component **BotDecisionCard**
      - if `{{m.working}}`
        - p role=“status” “{{m.working}}”
  - if `{{loading}}`
    - div role=“status” aria-label=“Loading”
      - each `{{bars}}` as `b`
  - if `{{composer}}`
    - if `{{connecting}}`
      - p role=“status” “{{connecting}}”
    - if `{{helpers}}`
      - div role=“group” aria-label=“Helpers”
        - each `{{helpers}}` as `h`
          - button type=“button”
            - component **MarkIcon**
            - “{{h.task}}”
            - “{{h.time}}”
    - if `{{fix}}`
      - section role=“status” aria-label=“{{fix.title}}”
        - h2 “{{fix.title}}”
        - p “{{fix.text}}”
        - each `{{fix.buttons}}` as `b`
          - button type=“button” “{{b.text}}”
    - if `{{request}}`
      - component **RequestCard**
    - if `{{line}}`
    - button aria-label=“Add a picture” type=“button”
      - svg
    - span role=“textbox” aria-label=“Message Iris” “{{draft}}”
    - if `{{stops}}`
      - button aria-label=“Stop” type=“button”
        - svg
    - if `{{sends}}`
      - button aria-label=“Send” type=“button”
        - svg
  - header aria-label=“Navigation bar”
    - a aria-label=“Back” → IOSInbox
      - if `{{ios}}`
        - svg
      - if `{{android}}`
        - svg
    - component **MarkIcon**
    - h1 “Iris”
    - span role=“status” “{{place}}”
    - button aria-label=“More” aria-expanded=“{{menu}}” type=“button”
      - if `{{ios}}`
        - svg
      - if `{{android}}`
        - svg
  - if `{{message}}`
    - h2 “{{message.title}}”
    - p “{{message.text}}”
    - if `{{message.action}}`
      - button type=“button” “{{message.action}}”
  - if `{{menu}}`
    - div role=“menu” aria-label=“More”
      - each `{{menuItems}}` as `i`
        - button role=“menuitem” type=“button”
          - svg
          - “{{i.name}}”
          - “{{i.value}}”
  - if `{{sheet}}`
    - section role=“dialog” aria-label=“{{sheet.title}}” aria-modal=“true”
      - header
        - h2 “{{sheet.title}}”
        - button aria-label=“Close” type=“button”
          - svg
      - if `{{sheet.text}}`
        - p “{{sheet.text}}”
      - each `{{sheet.groups}}` as `g`
        - if `{{g.label}}`
          - h3 “{{g.label}}”
        - each `{{g.rows}}` as `r`
          - button type=“button”
            - if `{{r.who}}`
              - component **MarkIcon**
            - if `{{r.d}}`
              - svg
            - “{{r.name}}”
            - if `{{r.line}}` “{{r.line}}”
            - if `{{r.needs}}`
              - span role=“img” aria-label=“Needs you”
            - if `{{r.runs}}`
              - svg
            - if `{{r.time}}` “{{r.time}}”
            - if `{{r.on}}`
              - svg
      - if `{{sheet.action}}`
        - button type=“button” “{{sheet.action}}”

## Copy

### Template

- “Chat with Iris”
- “Loading”
- “Helpers”
- “Add a picture”
- “Message Iris”
- “Stop”
- “Send”
- “Navigation bar”
- “Back”
- “Iris”
- “More”
- “Close”
- “Needs you”

### Script (default data and state-switched copy)

- “The orders page takes a second to open. Can you find out why?”
- “It reads the whole orders table every time. An index fixes that: on staging it went from 1.2 s to 90 ms.”
- “Write the release notes for 0.2.0 from what was merged.”
- “Allow this command?”
- “Yes, proceed”
- “Adding the index”
- “People can’t pay in Safari. Can you look?”
- “I found it. Safari holds the click back until the payment window is ready.”
- “Now make the checkout page open faster.”
- “Claude Code measures it in its own worktree. I will tell you when there is something to decide.”
- “Today, 9:00 · Check Sentry for new errors”
- “One new error since yesterday: 7C04, when a cart has no address. It is small, so Codex is fixing it.”
- “Reading 14 merged pull requests”
- “Add an index to the orders table”
- “psql "$PROD_DATABASE_URL" -f migrations/0312_orders_idx.sql”
- “Yes, and do not ask again for commands that start with psql”
- “No, and tell Codex what to do differently”
- “Fix only Safari this time, or both?”
- “Only Safari”
- “Both”
- “Claude Code · Make the checkout page open faster”
- “Add a tool that measures how fast a page opens”
- “pnpm add -D web-vitals”
- “Yes”
- “Yes, and do not ask again for pnpm add”
- “No”
- “Fix error 7C04”
- “Iris needs an agent to work with”
- “Sign in with a Claude, ChatGPT or Google plan you already have.”
- “Choose an agent”
- “Codex signed you out”
- “Iris goes on as soon as you sign in again.”
- “Sign in”
- “Use another agent”
- “Your ChatGPT plan is used up until 14:30”
- “Iris goes on then by itself.”
- “Tasks”
- “Needs you”
- “Working”
- “Release notes for 0.2.0”
- “Done”
- “Fix the Safari pay click”
- “You accepted it”
- “Retire the old payment SDK”
- “Dec 18”
- “Works with”
- “It keeps what it knows and its Routines when you change this.”
- “Codex”
- “Your ChatGPT plan”
- “Claude Code”
- “Your Claude plan”
- “Antigravity”
- “Sign in with your Google plan”
- “What should Iris do?”
- “Tell it here. It works on its own and asks you when it needs a decision.”
- “This is taking longer than usual”
- “Waiting for Cloud computer to answer.”
- “Try again”
- “The chat could not be loaded”
- “The Cloud computer did not answer. Iris is not affected.”
- “Update Sigo to read this chat”
- “Iris already uses a newer version than this phone.”
- “Open App Store”
- “Open Google Play”
- “Iris was deleted”
- “That happened on another of your devices.”
- “See your Bots”
- “No connection”
- “Cloud computer”
- “Connecting to Cloud computer…”
- “Leave out the test changes”
- “Kept until you are back”
- “Or answer in your own words”
- “Message Iris”
- “M9 6h11M9 12h11M9 18h11M4 6h.010M4 12h.010M4 18h.010”
- “M12 8V4H8M6 8h12a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2zM2 14h2M20 14h2M15 13v2M9 13v2”
- “Open terminal”
- “m5 7 5 5-5 5M12.500 18H19”
- “Pause Iris”
- “M8 5v14M16 5v14”
