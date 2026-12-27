<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Component · Lend a terminal (LendDialog)

- Source: [LendDialog.dc.html](../LendDialog.dc.html)
- Source hash: `sha256:0ba5ce305f31eabe`
- Page title: Component · Lend a terminal
- Group: Shared components
- Preview size: 400 × 380
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `platform` | enum | desk / ios / android | "desk" |
| `state` | enum | confirm / severalBots / neverAsks / mayNotAsk / botNotReady / lending / notConfirmed / refused / offline / noConversation / conversationUnknown / agentTooNew / noBotHere / remoteMachine / alreadyLent | "confirm" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| platform=desk, state=confirm / severalBots / neverAsks / mayNotAsk / botNotReady / lending / notConfirmed / refused / offline / noConversation / conversationUnknown / agentTooNew / noBotHere / remoteMachine / alreadyLent | desktop | partial | 1 |
| platform=desk, state=confirm / severalBots / neverAsks / mayNotAsk / botNotReady / lending / notConfirmed / refused / offline / noConversation / conversationUnknown / agentTooNew / noBotHere / remoteMachine / alreadyLent | web | partial | 2 |
| platform=ios, state=confirm / severalBots / neverAsks / mayNotAsk / botNotReady / lending / notConfirmed / refused / offline / noConversation / conversationUnknown / agentTooNew / noBotHere / remoteMachine / alreadyLent | ios | partial | 2 |
| platform=android, state=confirm | android | partial | 0 |

State screenshots (run `pnpm design:render LendDialog` into `docs/design/export/LendDialog/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| platform=desk, state=confirm | dark | `LendDialog/platform-desk__state-confirm.dark.png` |
| platform=desk, state=confirm | light | `LendDialog/platform-desk__state-confirm.light.png` |
| platform=desk, state=severalBots | dark | `LendDialog/platform-desk__state-severalBots.dark.png` |
| platform=desk, state=severalBots | light | `LendDialog/platform-desk__state-severalBots.light.png` |
| platform=desk, state=neverAsks | dark | `LendDialog/platform-desk__state-neverAsks.dark.png` |
| platform=desk, state=neverAsks | light | `LendDialog/platform-desk__state-neverAsks.light.png` |
| platform=desk, state=mayNotAsk | dark | `LendDialog/platform-desk__state-mayNotAsk.dark.png` |
| platform=desk, state=mayNotAsk | light | `LendDialog/platform-desk__state-mayNotAsk.light.png` |
| platform=desk, state=botNotReady | dark | `LendDialog/platform-desk__state-botNotReady.dark.png` |
| platform=desk, state=botNotReady | light | `LendDialog/platform-desk__state-botNotReady.light.png` |
| platform=desk, state=lending | dark | `LendDialog/platform-desk__state-lending.dark.png` |
| platform=desk, state=lending | light | `LendDialog/platform-desk__state-lending.light.png` |
| platform=desk, state=notConfirmed | dark | `LendDialog/platform-desk__state-notConfirmed.dark.png` |
| platform=desk, state=notConfirmed | light | `LendDialog/platform-desk__state-notConfirmed.light.png` |
| platform=desk, state=refused | dark | `LendDialog/platform-desk__state-refused.dark.png` |
| platform=desk, state=refused | light | `LendDialog/platform-desk__state-refused.light.png` |
| platform=desk, state=offline | dark | `LendDialog/platform-desk__state-offline.dark.png` |
| platform=desk, state=offline | light | `LendDialog/platform-desk__state-offline.light.png` |
| platform=desk, state=noConversation | dark | `LendDialog/platform-desk__state-noConversation.dark.png` |
| platform=desk, state=noConversation | light | `LendDialog/platform-desk__state-noConversation.light.png` |
| platform=desk, state=conversationUnknown | dark | `LendDialog/platform-desk__state-conversationUnknown.dark.png` |
| platform=desk, state=conversationUnknown | light | `LendDialog/platform-desk__state-conversationUnknown.light.png` |
| platform=desk, state=agentTooNew | dark | `LendDialog/platform-desk__state-agentTooNew.dark.png` |
| platform=desk, state=agentTooNew | light | `LendDialog/platform-desk__state-agentTooNew.light.png` |
| platform=desk, state=noBotHere | dark | `LendDialog/platform-desk__state-noBotHere.dark.png` |
| platform=desk, state=noBotHere | light | `LendDialog/platform-desk__state-noBotHere.light.png` |
| platform=desk, state=remoteMachine | dark | `LendDialog/platform-desk__state-remoteMachine.dark.png` |
| platform=desk, state=remoteMachine | light | `LendDialog/platform-desk__state-remoteMachine.light.png` |
| platform=desk, state=alreadyLent | dark | `LendDialog/platform-desk__state-alreadyLent.dark.png` |
| platform=desk, state=alreadyLent | light | `LendDialog/platform-desk__state-alreadyLent.light.png` |
| platform=ios, state=confirm | dark | `LendDialog/platform-ios__state-confirm.dark.png` |
| platform=ios, state=confirm | light | `LendDialog/platform-ios__state-confirm.light.png` |
| platform=ios, state=severalBots | dark | `LendDialog/platform-ios__state-severalBots.dark.png` |
| platform=ios, state=severalBots | light | `LendDialog/platform-ios__state-severalBots.light.png` |
| platform=ios, state=neverAsks | dark | `LendDialog/platform-ios__state-neverAsks.dark.png` |
| platform=ios, state=neverAsks | light | `LendDialog/platform-ios__state-neverAsks.light.png` |
| platform=ios, state=mayNotAsk | dark | `LendDialog/platform-ios__state-mayNotAsk.dark.png` |
| platform=ios, state=mayNotAsk | light | `LendDialog/platform-ios__state-mayNotAsk.light.png` |
| platform=ios, state=botNotReady | dark | `LendDialog/platform-ios__state-botNotReady.dark.png` |
| platform=ios, state=botNotReady | light | `LendDialog/platform-ios__state-botNotReady.light.png` |
| platform=ios, state=lending | dark | `LendDialog/platform-ios__state-lending.dark.png` |
| platform=ios, state=lending | light | `LendDialog/platform-ios__state-lending.light.png` |
| platform=ios, state=notConfirmed | dark | `LendDialog/platform-ios__state-notConfirmed.dark.png` |
| platform=ios, state=notConfirmed | light | `LendDialog/platform-ios__state-notConfirmed.light.png` |
| platform=ios, state=refused | dark | `LendDialog/platform-ios__state-refused.dark.png` |
| platform=ios, state=refused | light | `LendDialog/platform-ios__state-refused.light.png` |
| platform=ios, state=offline | dark | `LendDialog/platform-ios__state-offline.dark.png` |
| platform=ios, state=offline | light | `LendDialog/platform-ios__state-offline.light.png` |
| platform=ios, state=noConversation | dark | `LendDialog/platform-ios__state-noConversation.dark.png` |
| platform=ios, state=noConversation | light | `LendDialog/platform-ios__state-noConversation.light.png` |
| platform=ios, state=conversationUnknown | dark | `LendDialog/platform-ios__state-conversationUnknown.dark.png` |
| platform=ios, state=conversationUnknown | light | `LendDialog/platform-ios__state-conversationUnknown.light.png` |
| platform=ios, state=agentTooNew | dark | `LendDialog/platform-ios__state-agentTooNew.dark.png` |
| platform=ios, state=agentTooNew | light | `LendDialog/platform-ios__state-agentTooNew.light.png` |
| platform=ios, state=noBotHere | dark | `LendDialog/platform-ios__state-noBotHere.dark.png` |
| platform=ios, state=noBotHere | light | `LendDialog/platform-ios__state-noBotHere.light.png` |
| platform=ios, state=remoteMachine | dark | `LendDialog/platform-ios__state-remoteMachine.dark.png` |
| platform=ios, state=remoteMachine | light | `LendDialog/platform-ios__state-remoteMachine.light.png` |
| platform=ios, state=alreadyLent | dark | `LendDialog/platform-ios__state-alreadyLent.dark.png` |
| platform=ios, state=alreadyLent | light | `LendDialog/platform-ios__state-alreadyLent.light.png` |
| platform=android, state=confirm | dark | `LendDialog/platform-android__state-confirm.dark.png` |
| platform=android, state=confirm | light | `LendDialog/platform-android__state-confirm.light.png` |

## Shared components

- **MarkIcon** (theme={{theme}}, platform={{platform}}, who={{b.who}}, size={{mark}})

## Token

`--danger`, `--elevation-modal`, `--fg`, `--fg-disabled`, `--fg-muted`, `--fg-on-primary`, `--fill-faint`, `--fill-primary`, `--fill-regular`, `--fill-selected`, `--fill-strong`, `--font-sans`, `--line`, `--radius-capsule`, `--radius-panel`, `--radius-row`, `--surface-float`, `--surface-modal`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- section role=“dialog” aria-label=“{{title}}” aria-modal=“true”
  - if `{{phone}}`
  - header
    - h2 “{{title}}”
    - if `{{phone}}`
      - button aria-label=“Close” type=“button”
        - svg
  - p “{{text}}”
  - if `{{bots}}`
    - div role=“radiogroup” aria-label=“Bot”
      - each `{{bots}}` as `b`
        - button role=“radio” aria-checked=“{{b.on}}” type=“button”
          - component **MarkIcon**
          - “{{b.name}}”
          - if `{{b.tick}}`
            - svg
  - if `{{note}}`
    - p role=“note” “{{note}}”
  - if `{{problem}}`
    - p role=“status” “{{problem}}”
  - footer
    - if `{{cancel}}`
      - button type=“button” “{{cancel}}”
    - if `{{action}}`
      - button type=“button”
        - “{{action}}”
        - if `{{keys}}` “⌘⏎”

## Copy

### Template

- “Close”
- “Bot”
- “⌘⏎”

### Script (default data and state-switched copy)

- “Lend SIGO-13 wrap-up?”
- “PR acceptance answers this agent for you. The agent keeps your access; Sigo does not sandbox it.”
- “Cancel”
- “Lend”
- “Close”
- “This agent does not ask before it acts, so guardrails will not see what it does.”
- “This agent may act without asking. Guardrails see only what it asks.”
- “PR acceptance has no working model right now, so everything this agent asks still comes to you.”
- “Lending…”
- “MacBook Pro did not confirm it. Check the connection and try again.”
- “Try again”
- “Not lent. Look at the terminal and try again.”
- “Computer offline. You can lend this terminal when MacBook Pro is back.”
- “Nothing to look after yet”
- “This agent has not been told what to do. Write to it first, then lend its terminal.”
- “Open terminal”
- “This terminal cannot be lent”
- “Sigo cannot tell which conversation is open here, because Codex was not started from Sigo. Start Codex in a new terminal and resume the conversation there.”
- “New terminal…”
- “This terminal cannot be lent yet”
- “Sigo cannot read this version of Claude Code. Update Sigo on MacBook Pro, then lend it.”
- “Update Sigo”
- “No Bot on vps-tokyo”
- “A Bot looks after terminals on its own computer only. Create one there, then lend this terminal to it.”
- “New Bot…”
- “It is on build-box, a Remote machine, where a Bot cannot read or answer agents yet. Start the agent on MacBook Pro to lend it.”
- “Already lent”
- “PR acceptance has looked after this terminal for 2 minutes. It was lent on iPhone.”
- “Take back”
- “PR acceptance”
- “Nova”
