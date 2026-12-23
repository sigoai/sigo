<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# iOS · Hand something off (IOSCompose)

- Source: [IOSCompose.dc.html](../IOSCompose.dc.html)
- Source hash: `sha256:3330c2af425bbb48`
- Page title: Phone · Hand something off
- Group: iOS
- Preview size: 390 × 844
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `platform` | enum | ios / android | "ios" |
| `state` | enum | empty / written / target / agents / dictating / starting / offline / noConnection / notSent / reply / replyNotSent / replyAnswered | "empty" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| platform=android, state=empty / written / target / agents / notSent | android | not-started | 0 |
| platform=ios, state=empty / written / target / agents / dictating / starting / offline / noConnection / notSent / reply / replyNotSent / replyAnswered | ios | not-started | 0 |

State screenshots (run `pnpm design:render IOSCompose` into `docs/design/export/IOSCompose/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| platform=android, state=empty | dark | `IOSCompose/platform-android__state-empty.dark.png` |
| platform=android, state=empty | light | `IOSCompose/platform-android__state-empty.light.png` |
| platform=android, state=written | dark | `IOSCompose/platform-android__state-written.dark.png` |
| platform=android, state=written | light | `IOSCompose/platform-android__state-written.light.png` |
| platform=android, state=target | dark | `IOSCompose/platform-android__state-target.dark.png` |
| platform=android, state=target | light | `IOSCompose/platform-android__state-target.light.png` |
| platform=android, state=agents | dark | `IOSCompose/platform-android__state-agents.dark.png` |
| platform=android, state=agents | light | `IOSCompose/platform-android__state-agents.light.png` |
| platform=android, state=notSent | dark | `IOSCompose/platform-android__state-notSent.dark.png` |
| platform=android, state=notSent | light | `IOSCompose/platform-android__state-notSent.light.png` |
| platform=ios, state=empty | dark | `IOSCompose/platform-ios__state-empty.dark.png` |
| platform=ios, state=empty | light | `IOSCompose/platform-ios__state-empty.light.png` |
| platform=ios, state=written | dark | `IOSCompose/platform-ios__state-written.dark.png` |
| platform=ios, state=written | light | `IOSCompose/platform-ios__state-written.light.png` |
| platform=ios, state=target | dark | `IOSCompose/platform-ios__state-target.dark.png` |
| platform=ios, state=target | light | `IOSCompose/platform-ios__state-target.light.png` |
| platform=ios, state=agents | dark | `IOSCompose/platform-ios__state-agents.dark.png` |
| platform=ios, state=agents | light | `IOSCompose/platform-ios__state-agents.light.png` |
| platform=ios, state=dictating | dark | `IOSCompose/platform-ios__state-dictating.dark.png` |
| platform=ios, state=dictating | light | `IOSCompose/platform-ios__state-dictating.light.png` |
| platform=ios, state=starting | dark | `IOSCompose/platform-ios__state-starting.dark.png` |
| platform=ios, state=starting | light | `IOSCompose/platform-ios__state-starting.light.png` |
| platform=ios, state=offline | dark | `IOSCompose/platform-ios__state-offline.dark.png` |
| platform=ios, state=offline | light | `IOSCompose/platform-ios__state-offline.light.png` |
| platform=ios, state=noConnection | dark | `IOSCompose/platform-ios__state-noConnection.dark.png` |
| platform=ios, state=noConnection | light | `IOSCompose/platform-ios__state-noConnection.light.png` |
| platform=ios, state=notSent | dark | `IOSCompose/platform-ios__state-notSent.dark.png` |
| platform=ios, state=notSent | light | `IOSCompose/platform-ios__state-notSent.light.png` |
| platform=ios, state=reply | dark | `IOSCompose/platform-ios__state-reply.dark.png` |
| platform=ios, state=reply | light | `IOSCompose/platform-ios__state-reply.light.png` |
| platform=ios, state=replyNotSent | dark | `IOSCompose/platform-ios__state-replyNotSent.dark.png` |
| platform=ios, state=replyNotSent | light | `IOSCompose/platform-ios__state-replyNotSent.light.png` |
| platform=ios, state=replyAnswered | dark | `IOSCompose/platform-ios__state-replyAnswered.dark.png` |
| platform=ios, state=replyAnswered | light | `IOSCompose/platform-ios__state-replyAnswered.light.png` |

## Shared components

- **MarkIcon** (theme={{theme}}, platform={{platform}}, who={{a.who}}, letter=, quiet={{a.quiet}}, size=24)

## Token

`--accent`, `--accent-dim`, `--danger`, `--fg`, `--fg-disabled`, `--fg-muted`, `--fg-on-accent-dim`, `--fg-on-primary`, `--fg-subtle`, `--fill-key-active`, `--fill-primary`, `--fill-regular`, `--fill-scrim`, `--fill-strong`, `--line-control`, `--line-hair`, `--line-overlay-divider`, `--surface-canvas`, `--surface-card`, `--surface-grouped`, `--surface-modal`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- section role=“dialog” aria-label=“{{title}}” aria-modal=“true”
  - header
    - h1 “{{title}}”
    - if `{{place}}` “{{place}}”
    - button aria-label=“Close” type=“button”
      - svg
  - if `{{targets}}`
    - div role=“radiogroup” aria-label=“Where it runs”
      - each `{{targets}}` as `c`
        - h2
          - svg
          - “{{c.name}}”
          - “{{c.note}}”
        - each `{{c.spaces}}` as `p`
          - button role=“radio” aria-checked=“{{p.on}}” type=“button”
            - “{{p.name}}”
            - if `{{p.checked}}`
              - svg
  - if `{{writing}}`
    - if `{{quote}}`
      - if `{{settled}}`
        - span role=“status” “{{settled}}”
      - “{{quote}}”
    - label
      - “What to work on”
      - “{{text}}”
      - “{{heard}}”
      - “{{placeholder}}”
    - if `{{photo}}`
      - span role=“img” aria-label=“Screenshot”
        - button aria-label=“Remove screenshot” type=“button”
          - svg
    - if `{{ideas}}`
      - each `{{ideas}}` as `i`
        - button type=“button” “{{i}}”
    - if `{{aim}}`
      - button aria-label=“Runs in {{aim.space}} on {{aim.on}}” type=“button”
        - svg
        - “{{aim.space}}”
        - “{{aim.on}}”
        - svg
      - span role=“group” aria-label=“Agents”
        - each `{{agents}}` as `a`
          - button aria-label=“{{a.name}}” aria-pressed=“{{a.on}}” type=“button”
            - component **MarkIcon**
      - “{{who}}”
    - if `{{problem}}`
      - div role=“status”
        - “{{problem}}”
        - if `{{instead}}`
          - button type=“button” “{{instead}}”
    - if `{{dictating}}`
      - span role=“status” aria-label=“Listening, 14 seconds”
        - “0:14”
        - each `{{wave}}` as `w`
    - if `{{tools}}`
      - button aria-label=“Add photo or file” type=“button”
        - svg
      - button aria-label=“Dictate” type=“button”
        - svg
    - button type=“button”
      - if `{{busy}}` “⠹”
      - “{{send}}”
    - each `{{kb.rows}}` as `r`
      - each `{{r.keys}}` as `k` “{{k.label}}”

## Copy

### Template

- “Close”
- “Where it runs”
- “What to work on”
- “Screenshot”
- “Remove screenshot”
- “Runs in {{aim.space}} on {{aim.on}}”
- “Agents”
- “Listening, 14 seconds”
- “0:14”
- “Add photo or file”
- “Dictate”
- “⠹”

### Script (default data and state-switched copy)

- “M5 5h14a1 1 0 0 1 1 1v10H4V6a1 1 0 0 1 1-1zM2 19h20”
- “M4 8h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2zM17.500 12.500h.01”
- “M4 4h16a1 1 0 0 1 1 1v5a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1zM4 13h16a1 1 0 0 1 1 1v5a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1v-5a1 1 0 0 1 1-1zM7 7.500h.01M7 16.500h.01”
- “Make the sidebar remember which folders are open”
- “Don’t move on yet. I’ll test these three on my Pixel tonight: 1. The terminal keeps its size when I only watch 2. Input suggestions are picked before anything is sent 3. The back gesture does not close the terminal”
- “Make the sidebar remember”
- “. It closes them every time I switch Spaces, like in this screenshot.”
- “Starting…”
- “Try again”
- “Done”
- “Send”
- “Start 3 agents”
- “Start”
- “MacBook Pro”
- “Mac mini”
- “Where it runs”
- “SIGO-13 wrap-up”
- “Hand something off”
- “sigo · MacBook Pro”
- “Describe it, or paste a link”
- “which folders are open”
- “What you wrote goes out as a new message.”
- “Mark the Android items as unverified and move on to done?”
- “Answered on MacBook Pro: Mark as unverified”
- “Fix the failing check”
- “Explain this repo to me”
- “Try it with three agents”
- “Claude Code”
- “Codex”
- “Antigravity”
- “Three try it, you keep one”
- “vps-tokyo is offline.”
- “No connection. What you wrote is saved.”
- “Not sent. MacBook Pro did not reply.”
- “Use MacBook Pro”
