<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Component · ChatComposer chat composer (ChatComposer)

- Source: [ChatComposer.dc.html](../ChatComposer.dc.html)
- Source hash: `sha256:4d3c61dfd22551e7`
- Page title: Component · Chat message field
- Group: Shared components
- Preview size: 640 × 380
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `agent` | enum | claude / codex / agy | "claude" |
| `state` | enum | idle / typing / working / queue / notSent / image / imageWaiting / plus / mention / mentionBot / plusBot / command / commandMore / commandFilter / commandLoading / commandNone / commandFailed / skill / skillFilter / model / effort / permissions / settingFailed / limits / limitNear | "idle" |
| `bare` | data | — | — |
| `who` | data | — | — |
| `placeholder` | data | — | — |
| `off` | data | — | — |
| `text` | data | — | — |
| `part` | data | — | — |
| `ticked` | data | — | — |
| `attached` | data | — | — |
| `textSize` | data | — | — |
| `limit` | data | — | — |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| agent=claude, state=image / imageWaiting | web | partial | 0 |
| agent=claude, state=command / commandMore / commandFilter / commandLoading / commandNone / commandFailed | web | partial | 0 |
| agent=codex, state=command / commandMore / skill / skillFilter | web | partial | 0 |
| agent=claude, state=idle / working / limitNear | desktop | partial | 0 |
| agent=claude, state=typing / image / imageWaiting / notSent / queue | desktop | partial | 0 |
| agent=claude, state=command / commandFilter / commandLoading / commandNone / commandFailed | desktop | partial | 0 |
| agent=claude, state=commandMore | desktop | partial | 0 |
| agent=claude, state=mention / plus | desktop | partial | 0 |
| agent=claude, state=model / effort / settingFailed | desktop | partial | 0 |
| agent=claude, state=limits | desktop | partial | 0 |
| agent=codex, state=idle / model / effort | desktop | partial | 0 |
| agent=codex, state=command / commandFilter / skill / skillFilter | desktop | partial | 0 |
| agent=codex, state=commandMore | desktop | partial | 0 |
| agent=codex, state=permissions | desktop | not-started | 0 |
| agent=agy, state=idle / model / effort / limits | desktop | partial | 0 |
| agent=claude, state=plusBot | desktop | not-started | 0 |
| state=mentionBot | desktop | not-started | 0 |
| state=mentionBot | web | not-started | 0 |

State screenshots (run `pnpm design:render ChatComposer` into `docs/design/export/ChatComposer/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| agent=claude, state=image | dark | `ChatComposer/agent-claude__state-image.dark.png` |
| agent=claude, state=image | light | `ChatComposer/agent-claude__state-image.light.png` |
| agent=claude, state=imageWaiting | dark | `ChatComposer/agent-claude__state-imageWaiting.dark.png` |
| agent=claude, state=imageWaiting | light | `ChatComposer/agent-claude__state-imageWaiting.light.png` |
| agent=claude, state=command | dark | `ChatComposer/agent-claude__state-command.dark.png` |
| agent=claude, state=command | light | `ChatComposer/agent-claude__state-command.light.png` |
| agent=claude, state=commandMore | dark | `ChatComposer/agent-claude__state-commandMore.dark.png` |
| agent=claude, state=commandMore | light | `ChatComposer/agent-claude__state-commandMore.light.png` |
| agent=claude, state=commandFilter | dark | `ChatComposer/agent-claude__state-commandFilter.dark.png` |
| agent=claude, state=commandFilter | light | `ChatComposer/agent-claude__state-commandFilter.light.png` |
| agent=claude, state=commandLoading | dark | `ChatComposer/agent-claude__state-commandLoading.dark.png` |
| agent=claude, state=commandLoading | light | `ChatComposer/agent-claude__state-commandLoading.light.png` |
| agent=claude, state=commandNone | dark | `ChatComposer/agent-claude__state-commandNone.dark.png` |
| agent=claude, state=commandNone | light | `ChatComposer/agent-claude__state-commandNone.light.png` |
| agent=claude, state=commandFailed | dark | `ChatComposer/agent-claude__state-commandFailed.dark.png` |
| agent=claude, state=commandFailed | light | `ChatComposer/agent-claude__state-commandFailed.light.png` |
| agent=codex, state=command | dark | `ChatComposer/agent-codex__state-command.dark.png` |
| agent=codex, state=command | light | `ChatComposer/agent-codex__state-command.light.png` |
| agent=codex, state=commandMore | dark | `ChatComposer/agent-codex__state-commandMore.dark.png` |
| agent=codex, state=commandMore | light | `ChatComposer/agent-codex__state-commandMore.light.png` |
| agent=codex, state=skill | dark | `ChatComposer/agent-codex__state-skill.dark.png` |
| agent=codex, state=skill | light | `ChatComposer/agent-codex__state-skill.light.png` |
| agent=codex, state=skillFilter | dark | `ChatComposer/agent-codex__state-skillFilter.dark.png` |
| agent=codex, state=skillFilter | light | `ChatComposer/agent-codex__state-skillFilter.light.png` |
| agent=claude, state=idle | dark | `ChatComposer/agent-claude__state-idle.dark.png` |
| agent=claude, state=idle | light | `ChatComposer/agent-claude__state-idle.light.png` |
| agent=claude, state=working | dark | `ChatComposer/agent-claude__state-working.dark.png` |
| agent=claude, state=working | light | `ChatComposer/agent-claude__state-working.light.png` |
| agent=claude, state=limitNear | dark | `ChatComposer/agent-claude__state-limitNear.dark.png` |
| agent=claude, state=limitNear | light | `ChatComposer/agent-claude__state-limitNear.light.png` |
| agent=claude, state=typing | dark | `ChatComposer/agent-claude__state-typing.dark.png` |
| agent=claude, state=typing | light | `ChatComposer/agent-claude__state-typing.light.png` |
| agent=claude, state=notSent | dark | `ChatComposer/agent-claude__state-notSent.dark.png` |
| agent=claude, state=notSent | light | `ChatComposer/agent-claude__state-notSent.light.png` |
| agent=claude, state=queue | dark | `ChatComposer/agent-claude__state-queue.dark.png` |
| agent=claude, state=queue | light | `ChatComposer/agent-claude__state-queue.light.png` |
| agent=claude, state=mention | dark | `ChatComposer/agent-claude__state-mention.dark.png` |
| agent=claude, state=mention | light | `ChatComposer/agent-claude__state-mention.light.png` |
| agent=claude, state=plus | dark | `ChatComposer/agent-claude__state-plus.dark.png` |
| agent=claude, state=plus | light | `ChatComposer/agent-claude__state-plus.light.png` |
| agent=claude, state=model | dark | `ChatComposer/agent-claude__state-model.dark.png` |
| agent=claude, state=model | light | `ChatComposer/agent-claude__state-model.light.png` |
| agent=claude, state=effort | dark | `ChatComposer/agent-claude__state-effort.dark.png` |
| agent=claude, state=effort | light | `ChatComposer/agent-claude__state-effort.light.png` |
| agent=claude, state=settingFailed | dark | `ChatComposer/agent-claude__state-settingFailed.dark.png` |
| agent=claude, state=settingFailed | light | `ChatComposer/agent-claude__state-settingFailed.light.png` |
| agent=claude, state=limits | dark | `ChatComposer/agent-claude__state-limits.dark.png` |
| agent=claude, state=limits | light | `ChatComposer/agent-claude__state-limits.light.png` |
| agent=codex, state=idle | dark | `ChatComposer/agent-codex__state-idle.dark.png` |
| agent=codex, state=idle | light | `ChatComposer/agent-codex__state-idle.light.png` |
| agent=codex, state=model | dark | `ChatComposer/agent-codex__state-model.dark.png` |
| agent=codex, state=model | light | `ChatComposer/agent-codex__state-model.light.png` |
| agent=codex, state=effort | dark | `ChatComposer/agent-codex__state-effort.dark.png` |
| agent=codex, state=effort | light | `ChatComposer/agent-codex__state-effort.light.png` |
| agent=codex, state=commandFilter | dark | `ChatComposer/agent-codex__state-commandFilter.dark.png` |
| agent=codex, state=commandFilter | light | `ChatComposer/agent-codex__state-commandFilter.light.png` |
| agent=codex, state=permissions | dark | `ChatComposer/agent-codex__state-permissions.dark.png` |
| agent=codex, state=permissions | light | `ChatComposer/agent-codex__state-permissions.light.png` |
| agent=agy, state=idle | dark | `ChatComposer/agent-agy__state-idle.dark.png` |
| agent=agy, state=idle | light | `ChatComposer/agent-agy__state-idle.light.png` |
| agent=agy, state=model | dark | `ChatComposer/agent-agy__state-model.dark.png` |
| agent=agy, state=model | light | `ChatComposer/agent-agy__state-model.light.png` |
| agent=agy, state=effort | dark | `ChatComposer/agent-agy__state-effort.dark.png` |
| agent=agy, state=effort | light | `ChatComposer/agent-agy__state-effort.light.png` |
| agent=agy, state=limits | dark | `ChatComposer/agent-agy__state-limits.dark.png` |
| agent=agy, state=limits | light | `ChatComposer/agent-agy__state-limits.light.png` |
| agent=claude, state=plusBot | dark | `ChatComposer/agent-claude__state-plusBot.dark.png` |
| agent=claude, state=plusBot | light | `ChatComposer/agent-claude__state-plusBot.light.png` |
| state=mentionBot | dark | `ChatComposer/state-mentionBot.dark.png` |
| state=mentionBot | light | `ChatComposer/state-mentionBot.light.png` |

## Shared components

- **MarkIcon** (theme={{theme}}, platform=desk, who={{m.who}}, size=16, quiet={{m.quiet}})
- **ChatLimits** (platform=desk, theme={{theme}}, bare={{ true }}, reading={{limits.reading}}, closed={{limits.closed}})

## Token

`--accent`, `--danger`, `--elevation-composer`, `--elevation-overlay`, `--elevation-rest`, `--fg`, `--fg-muted`, `--fg-on-popover`, `--fg-on-primary`, `--fg-subtle`, `--fill-hover`, `--fill-primary`, `--fill-regular`, `--fill-strong`, `--font-mono`, `--font-sans`, `--line`, `--line-overlay`, `--line-overlay-divider`, `--radius-capsule`, `--radius-card`, `--radius-inner`, `--radius-panel`, `--radius-row`, `--surface-float`, `--surface-ground`, `--surface-pane`, `--surface-popover`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- if `{{menu}}`
  - div role=“{{menu.role}}” aria-label=“{{menu.label}}”
    - if `{{menu.title}}` “{{menu.title}}”
    - each `{{menu.items}}` as `m`
      - div role=“{{menu.itemRole}}” aria-checked=“{{m.checked}}” aria-selected=“{{m.on}}”
        - if `{{m.icon}}`
          - svg
        - if `{{m.who}}`
          - component **MarkIcon**
        - “{{m.name}}”
        - “{{m.note}}”
        - if `{{m.check}}`
          - svg
    - if `{{menu.foot}}` “{{menu.foot}}”
- if `{{picker}}`
  - div role=“listbox” aria-label=“{{picker.label}}”
    - if `{{picker.status}}`
      - span role=“status” “{{picker.status}}”
      - if `{{picker.retry}}`
        - button type=“button” “Try again”
    - each `{{picker.groups}}` as `g`
      - div role=“group” aria-label=“{{g.label}}”
        - if `{{g.name}}` “{{g.name}}”
        - each `{{g.items}}` as `m`
          - div role=“option” aria-label=“{{m.label}}” aria-selected=“{{m.on}}” title=“{{m.note}}”
            - “{{m.name}}”
            - if `{{m.hint}}` “{{m.hint}}”
            - “{{m.source}}”
            - “{{m.note}}”
    - if `{{picker.thumb}}`
- if `{{hasField}}`
  - if `{{images}}`
    - div role=“group” aria-label=“2 images”
      - each `{{images}}` as `i`
        - button aria-label=“{{i.label}}” type=“button”
          - svg
        - if `{{i.busy}}` “⠹”
        - button aria-label=“Remove {{i.label}}” type=“button”
          - svg
  - button aria-label=“Add image or file” aria-expanded=“{{plusOpen}}” type=“button”
    - svg
  - if `{{empty}}`
    - label
      - “Message {{agentName}}”
      - textarea placeholder=“{{placeholder}}”
  - if `{{parts}}`
    - div role=“textbox” aria-label=“Message {{agentName}}”
      - each `{{parts}}` as `p` “{{p.text}}”
  - if `{{canStop}}`
    - button aria-label=“Stop {{agentName}}” type=“button” title=“Stop (esc)”
      - svg
  - if `{{canSend}}`
    - button aria-label=“{{sendLabel}}” type=“button” title=“Send (⏎)”
      - “{{sendText}}”
      - svg
- if `{{hasRow}}`
  - each `{{settings}}` as `c`
    - button aria-label=“{{c.setting}}: {{c.label}}” aria-expanded=“{{c.open}}” type=“button” title=“{{c.setting}}”
      - “{{c.label}}”
      - svg
  - span role=“status” “{{note}}”
  - if `{{limits}}`
    - component **ChatLimits**

## Copy

### Template

- “Try again”
- “2 images”
- “⠹”
- “Remove {{i.label}}”
- “Add image or file”
- “Message {{agentName}}”
- “Stop {{agentName}}”
- “Stop (esc)”
- “Send (⏎)”
- “{{c.setting}}: {{c.label}}”

### Script (default data and state-switched copy)

- “Codex”
- “Antigravity”
- “Claude Code”
- “M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8zM14 3v5h5”
- “Add to the message”
- “Add image…”
- “M5 4h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2zM3 16l5-5 5 5 3-3 5 5”
- “Add file”
- “Add file…”
- “Files matching keymap”
- “Bots and Tasks”
- “PR acceptance”
- “Tries pull requests before you see them”
- “Sentry on-call”
- “Mac mini is offline”
- “Make the checkout page open faster”
- “Let two coupons work together”
- “Model”
- “GPT-6.2-Sol”
- “Fast, go-to model for coding and everyday work”
- “GPT-6.2-Astra”
- “Most capable for complex coding and professional work”
- “GPT-6.1 Terra”
- “Efficient, and strong at pictures and computer use”
- “GPT-6-Luna”
- “Fast and affordable for easier tasks”
- “Gemini 4 Neon”
- “Gemini 4 Carbon”
- “Opus 5.6”
- “Default (recommended)”
- “Opus 5.6 · For complex work and everyday tasks”
- “For complex work and everyday tasks”
- “Fable 5.2”
- “For your toughest challenges”
- “Sonnet 5.6”
- “Most efficient for simpler tasks”
- “Haiku 5.5”
- “Fastest for quick answers”
- “More models…”
- “Only for this conversation. Changes when”
- “is done with this turn.”
- “Effort”
- “Fast responses with lighter reasoning”
- “Balances speed and reasoning depth”
- “Greater reasoning depth for complex problems”
- “Extra high reasoning depth for complex problems”
- “Maximum reasoning depth for the hardest problems”
- “High”
- “Low”
- “Quick, with minimal overhead”
- “Medium”
- “Balanced, with standard testing”
- “Comprehensive, with extensive testing”
- “Extra high”
- “Deeper reasoning than high”
- “Max”
- “Deepest reasoning”
- “Only for this conversation.”
- “Permissions”
- “Default”
- “Read Only”
- “Reads files in this folder. Asks before it changes a file or uses the internet.”
- “Reads and changes files in this folder and runs commands. Asks before it uses the internet or changes other files.”
- “Full Access”
- “Changes files anywhere and uses the internet without asking.”
- “Ship the current branch to staging, then to production”
- “Create or edit a design board”
- “[board]”
- “Compare the built screen with its board”
- “Check a change on a phone”
- “[device]”
- “Research a question across many sources”
- “[question]”
- “Create or update a skill”
- “Explain it in plain words”
- “[topic]”
- “caveman:caveman”
- “Answer in fewer words, in caveman mode”
- “[level]”
- “caveman:caveman-review”
- “Review a change in one line per finding”
- “summarize conversation to prevent hitting the context limit”
- “show git diff (including untracked files)”
- “choose what model and reasoning effort to use”
- “start a new chat during a conversation”
- “choose what Codex is allowed to do”
- “review my current changes and find issues”
- “Start a new conversation”
- “Clear the history but keep a summary”
- “[instructions]”
- “Set the AI model for Claude Code”
- “Go back to an earlier conversation”
- “Review a pull request”
- “[pull request]”
- “Show the version, the account and what is connected”
- “Project”
- “Built-in”
- “Personal”
- “System”
- “Plugin”
- “Commands”
- “Plugins”
- “Matches”
- “Commands and skills”
- “Loading commands and skills”
- “No command or skill matches /dpl.”
- “Commands and skills did not load.”
- “did not answer in time.”
- “Skills”
- “$caveman:caveman”
- “Keep the app as it is and change the keymap. Then run check again, and tell me which shortcuts people have to learn anew, so I can write it in the release notes.”
- “Also add it to the changelog when you are done.”
- “The hint is cut off in”
- “, see the pictures”
- “Compare the menu with @keymap”
- “Try the new build in Safari 16, @”
- “Compare it with the board, use $de”
- “Default permissions”
- “Uploading 1 image”
- “Uploading 1 image. It is sent when that is done.”
- “Sent when”
- “is done with this turn”
- “Not sent. MacBook Pro did not reply.”
- “Message”
- “Picture 1”
- “Picture 2”
- “Send”
