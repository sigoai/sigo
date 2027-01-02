<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · Explainer discussion (DeskExplainerDiscussion)

- Source: [DeskExplainerDiscussion.dc.html](../DeskExplainerDiscussion.dc.html)
- Source hash: `sha256:ecd097d4e1640665`
- Page title: Desktop · Explainer discussion
- Group: Desktop / Web
- Preview size: 1440 × 900
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "light" |
| `view` | enum | select-text / select-diagram / select-guest / ask / ask-new-agent / ask-waiting / ask-untrusted / comment / ask-about-comment / peek-ask / follow-ups / answered / waiting / failed / answer-for-comment / original-removed / comments / comment-thread / empty | "select-text" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| view=select-text / select-diagram / select-guest / ask / ask-new-agent / ask-waiting / ask-untrusted / comment / ask-about-comment / peek-ask / follow-ups / answered / waiting / failed / answer-for-comment / original-removed / comments / comment-thread / empty | desktop | partial | 0 |
| view=select-text / select-diagram / select-guest / ask / ask-new-agent / ask-waiting / ask-untrusted / comment / ask-about-comment / peek-ask / follow-ups / answered / waiting / failed / answer-for-comment / original-removed / comments / comment-thread / empty | web | partial | 0 |

State screenshots (run `pnpm design:render DeskExplainerDiscussion` into `docs/design/export/DeskExplainerDiscussion/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| view=select-text | dark | `DeskExplainerDiscussion/view-select-text.dark.png` |
| view=select-text | light | `DeskExplainerDiscussion/view-select-text.light.png` |
| view=select-diagram | dark | `DeskExplainerDiscussion/view-select-diagram.dark.png` |
| view=select-diagram | light | `DeskExplainerDiscussion/view-select-diagram.light.png` |
| view=select-guest | dark | `DeskExplainerDiscussion/view-select-guest.dark.png` |
| view=select-guest | light | `DeskExplainerDiscussion/view-select-guest.light.png` |
| view=ask | dark | `DeskExplainerDiscussion/view-ask.dark.png` |
| view=ask | light | `DeskExplainerDiscussion/view-ask.light.png` |
| view=ask-new-agent | dark | `DeskExplainerDiscussion/view-ask-new-agent.dark.png` |
| view=ask-new-agent | light | `DeskExplainerDiscussion/view-ask-new-agent.light.png` |
| view=ask-waiting | dark | `DeskExplainerDiscussion/view-ask-waiting.dark.png` |
| view=ask-waiting | light | `DeskExplainerDiscussion/view-ask-waiting.light.png` |
| view=ask-untrusted | dark | `DeskExplainerDiscussion/view-ask-untrusted.dark.png` |
| view=ask-untrusted | light | `DeskExplainerDiscussion/view-ask-untrusted.light.png` |
| view=comment | dark | `DeskExplainerDiscussion/view-comment.dark.png` |
| view=comment | light | `DeskExplainerDiscussion/view-comment.light.png` |
| view=ask-about-comment | dark | `DeskExplainerDiscussion/view-ask-about-comment.dark.png` |
| view=ask-about-comment | light | `DeskExplainerDiscussion/view-ask-about-comment.light.png` |
| view=peek-ask | dark | `DeskExplainerDiscussion/view-peek-ask.dark.png` |
| view=peek-ask | light | `DeskExplainerDiscussion/view-peek-ask.light.png` |
| view=follow-ups | dark | `DeskExplainerDiscussion/view-follow-ups.dark.png` |
| view=follow-ups | light | `DeskExplainerDiscussion/view-follow-ups.light.png` |
| view=answered | dark | `DeskExplainerDiscussion/view-answered.dark.png` |
| view=answered | light | `DeskExplainerDiscussion/view-answered.light.png` |
| view=waiting | dark | `DeskExplainerDiscussion/view-waiting.dark.png` |
| view=waiting | light | `DeskExplainerDiscussion/view-waiting.light.png` |
| view=failed | dark | `DeskExplainerDiscussion/view-failed.dark.png` |
| view=failed | light | `DeskExplainerDiscussion/view-failed.light.png` |
| view=answer-for-comment | dark | `DeskExplainerDiscussion/view-answer-for-comment.dark.png` |
| view=answer-for-comment | light | `DeskExplainerDiscussion/view-answer-for-comment.light.png` |
| view=original-removed | dark | `DeskExplainerDiscussion/view-original-removed.dark.png` |
| view=original-removed | light | `DeskExplainerDiscussion/view-original-removed.light.png` |
| view=comments | dark | `DeskExplainerDiscussion/view-comments.dark.png` |
| view=comments | light | `DeskExplainerDiscussion/view-comments.light.png` |
| view=comment-thread | dark | `DeskExplainerDiscussion/view-comment-thread.dark.png` |
| view=comment-thread | light | `DeskExplainerDiscussion/view-comment-thread.light.png` |
| view=empty | dark | `DeskExplainerDiscussion/view-empty.dark.png` |
| view=empty | light | `DeskExplainerDiscussion/view-empty.light.png` |

## Shared components

- **DeskExplainerReader** (theme={{theme}}, view={{readerView}}, mark={{mark}}, scroll={{scroll}}, rail={{rail}}, count={{count}}, audience={{audience}}, asking={{asking}}, away={{away}})
- **MarkIcon** (theme={{theme}}, platform=desk, who={{m.who}}, letter={{m.letter}}, size=20)
- **StateMark** (theme={{theme}}, state=working)

## Token

`--accent`, `--danger`, `--elevation-composer`, `--elevation-composer-focus`, `--elevation-modal`, `--elevation-overlay`, `--elevation-rest`, `--fg`, `--fg-disabled`, `--fg-muted`, `--fg-on-danger`, `--fg-on-popover`, `--fg-on-primary`, `--fg-subtle`, `--fill-faint`, `--fill-primary`, `--fill-regular`, `--fill-scrim`, `--fill-selected`, `--fill-strong`, `--fill-switch-off`, `--fill-switch-on`, `--fill-switch-thumb`, `--font-sans`, `--line`, `--line-overlay`, `--line-overlay-divider`, `--line-well`, `--radius-capsule`, `--radius-card`, `--radius-panel`, `--radius-row`, `--status-attention`, `--surface-canvas`, `--surface-float`, `--surface-ground`, `--surface-pane`, `--surface-popover`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- component **DeskExplainerReader**
- if `{{tools}}`
  - div role=“toolbar” aria-label=“Selection”
    - if `{{canAsk}}`
      - button type=“button” “Ask”
    - button type=“button” “Comment”
    - button type=“button” “Copy”
- if `{{composer}}`
  - section role=“dialog” aria-label=“{{composer.label}}”
    - div role=“textbox” aria-label=“{{composer.label}}” “{{composer.text}}”
    - if `{{composer.note}}`
      - p “{{composer.note}}”
    - if `{{composer.to}}`
      - button type=“button”
        - “{{composer.to}}”
        - svg
    - “{{composer.audience}}”
    - button aria-label=“Send” type=“button”
      - svg
- if `{{rail}}`
  - aside aria-label=“Discussion”
    - header
      - div role=“tablist” aria-label=“Discussion”
        - button role=“tab” aria-selected=“{{followUpsOn}}” type=“button”
          - “Your questions”
          - “{{followUpCount}}”
        - if `{{shared}}`
          - button role=“tab” aria-selected=“{{commentsOn}}” type=“button”
            - “Comments”
            - “{{commentCount}}”
      - button aria-label=“Close discussion” type=“button” title=“Close discussion”
        - svg
    - p “{{railHint}}”
    - each `{{threads}}` as `t`
      - section aria-label=“{{t.label}}”
        - if `{{t.choices}}`
          - span role=“img” aria-label=“Needs you”
        - “{{t.quote}}”
        - if `{{t.from}}` “{{t.from}}”
        - if `{{t.canResolve}}`
          - button aria-label=“Resolve” type=“button” title=“Resolve”
            - svg
        - each `{{t.messages}}` as `m`
          - component **MarkIcon**
          - “{{m.name}}”
          - “{{m.time}}”
          - “{{m.text}}”
        - if `{{t.working}}`
          - component **StateMark**
          - “{{t.working}}”
          - button type=“button” “Open”
        - if `{{t.waiting}}`
          - “{{t.waiting}}”
          - button type=“button” “Take back”
        - if `{{t.error}}`
          - “{{t.error}}”
          - button type=“button” “Try again”
        - if `{{t.choices}}`
          - each `{{t.choices}}` as `c`
            - button type=“button” “{{c}}”
        - if `{{t.actions}}`
          - each `{{t.actions}}` as `a`
            - button type=“button” “{{a}}”
        - if `{{t.reply}}` “{{t.reply}}”
    - if `{{railEmpty}}`
      - “Ask about any part”
      - p “Select text or a part of a diagram. The agent that wrote the page answers.”
    - if `{{resolved}}`
      - button type=“button”
        - “{{resolved}}”
        - svg

## Copy

### Template

- “Selection”
- “Ask”
- “Comment”
- “Copy”
- “Send”
- “Discussion”
- “Your questions”
- “Comments”
- “Close discussion”
- “Needs you”
- “Resolve”
- “Open”
- “Take back”
- “Try again”
- “Ask about any part”
- “Select text or a part of a diagram. The agent that wrote the page answers.”

### Script (default data and state-switched copy)

- “You”
- “Z”
- “Claude Code”
- “What happens if I type on both at once?”
- “Does this resize my window too when you pick up your phone?”
- “New agent on MacBook Pro”
- “The conversation that made this page is gone. A new agent starts with the page, its notes and your question.”
- “Claude Code on vps-tokyo”
- “vps-tokyo is offline. It gets your question when it is back, or you choose another computer.”
- “MacBook Pro does not know this browser yet. Approve it there, then send.”
- “Everyone in Payments can read this”
- “Mei asks: “”
- “” Answer it, and add it to the page if the page does not say.”
- “Only you see this”
- “Comment”
- “Ask about the selection”
- “About”
- “Only one device controls the terminal at a time”
- “Taking control from a phone resizes the terminal”
- “The last key wins. Each key takes control, so the width flips between your Mac and your phone until one of you stops. Nothing you typed is lost.”
- “Mac goes to sleep”
- “Can it wake the Mac?”
- “Only over the same network, and only if Wake for network access is on. Should the page explain how to turn it on?”
- “Add a short section”
- “Just a sentence”
- “Relay: Cannot read it”
- “How do you know it cannot?”
- “Reading relay/src/frame.rs”
- “Show on the page”
- “Reply”
- “So my Mac stays narrow until I touch it?”
- “Yes. It takes its width back on the first key you press there. I added that to the page.”
- “Waits until vps-tokyo is back”
- “The agent stopped before it answered”
- “Mei asks whether this resizes their window too.”
- “Only if they are looking at the same terminal. Their other windows keep their size.”
- “Post as your reply”
- “Taking control always resizes the terminal.”
- “Only in v3”
- “Always? Even from an iPad?”
- “No. An iPad in landscape is wide enough to keep the size. I rewrote this part.”
- “Open v3”
- “Mei”
- “Ask the agent…”
- “Reply to Mei”
- “About 40 ms round trip”
- “Ken”
- “Is this on hotel Wi-Fi or in the office?”
- “Office. I will add a range.”
- “Changed in v5”
- “Only if you are looking at the same terminal. Your other windows keep their size.”
- “You and Claude Code”
- “Sam”
- “Good to know, I saw this yesterday.”
- “Payments, public”
- “Only you”
- “xs-pop ed-tools”
- “Everyone in Payments can read and reply”
- “Only you see these”
