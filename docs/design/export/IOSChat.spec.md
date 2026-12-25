<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# iOS · Chat view (IOSChat)

- Source: [IOSChat.dc.html](../IOSChat.dc.html)
- Source hash: `sha256:11f1655d6a58043b`
- Page title: Sigo iOS chat view
- Group: iOS
- Preview size: 390 × 844
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `platform` | enum | ios / android | "ios" |
| `state` | enum | question / longOptions / terminalOnly / notSent / answeredElsewhere / next / home / working / steps / plan / agents / queued / result / blocks / typing / mention / commands / commandsMore / commandsFilter / commandsLoading / commandsNone / commandsFailed / commandsRemote / codexCommands / codexSkills / image / attach / menu / older / loading / loadingLong / notStarted / unavailable / error / offline / largeText | "question" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| platform=ios, state=question / longOptions / terminalOnly | ios | partial | 0 |
| platform=ios, state=loading / notStarted / unavailable / error | ios | partial | 0 |
| platform=ios, state=working / steps / agents / blocks / older | ios | partial | 0 |
| platform=ios, state=typing / mention / commands / image | ios | partial | 0 |
| platform=ios, state=attach | ios | partial | 0 |
| platform=ios, state=menu | ios | partial | 0 |
| platform=ios, state=offline | ios | partial | 0 |
| platform=ios, state=notSent / next / home / answeredElsewhere / plan / queued / result / loadingLong / largeText | ios | not-started | 0 |
| platform=ios, state=commandsMore / commandsFilter / commandsLoading / commandsNone / commandsFailed / commandsRemote / codexCommands / codexSkills | ios | not-started | 0 |
| platform=android, state=question / longOptions / working / menu / offline | android | not-started | 0 |
| platform=android, state=result / next / notSent / largeText | android | not-started | 0 |
| platform=android, state=commands / commandsFilter / commandsFailed / codexSkills | android | not-started | 0 |

State screenshots (run `pnpm design:render IOSChat` into `docs/design/export/IOSChat/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| platform=ios, state=question | dark | `IOSChat/platform-ios__state-question.dark.png` |
| platform=ios, state=question | light | `IOSChat/platform-ios__state-question.light.png` |
| platform=ios, state=longOptions | dark | `IOSChat/platform-ios__state-longOptions.dark.png` |
| platform=ios, state=longOptions | light | `IOSChat/platform-ios__state-longOptions.light.png` |
| platform=ios, state=terminalOnly | dark | `IOSChat/platform-ios__state-terminalOnly.dark.png` |
| platform=ios, state=terminalOnly | light | `IOSChat/platform-ios__state-terminalOnly.light.png` |
| platform=ios, state=loading | dark | `IOSChat/platform-ios__state-loading.dark.png` |
| platform=ios, state=loading | light | `IOSChat/platform-ios__state-loading.light.png` |
| platform=ios, state=notStarted | dark | `IOSChat/platform-ios__state-notStarted.dark.png` |
| platform=ios, state=notStarted | light | `IOSChat/platform-ios__state-notStarted.light.png` |
| platform=ios, state=unavailable | dark | `IOSChat/platform-ios__state-unavailable.dark.png` |
| platform=ios, state=unavailable | light | `IOSChat/platform-ios__state-unavailable.light.png` |
| platform=ios, state=error | dark | `IOSChat/platform-ios__state-error.dark.png` |
| platform=ios, state=error | light | `IOSChat/platform-ios__state-error.light.png` |
| platform=ios, state=working | dark | `IOSChat/platform-ios__state-working.dark.png` |
| platform=ios, state=working | light | `IOSChat/platform-ios__state-working.light.png` |
| platform=ios, state=steps | dark | `IOSChat/platform-ios__state-steps.dark.png` |
| platform=ios, state=steps | light | `IOSChat/platform-ios__state-steps.light.png` |
| platform=ios, state=agents | dark | `IOSChat/platform-ios__state-agents.dark.png` |
| platform=ios, state=agents | light | `IOSChat/platform-ios__state-agents.light.png` |
| platform=ios, state=blocks | dark | `IOSChat/platform-ios__state-blocks.dark.png` |
| platform=ios, state=blocks | light | `IOSChat/platform-ios__state-blocks.light.png` |
| platform=ios, state=older | dark | `IOSChat/platform-ios__state-older.dark.png` |
| platform=ios, state=older | light | `IOSChat/platform-ios__state-older.light.png` |
| platform=ios, state=typing | dark | `IOSChat/platform-ios__state-typing.dark.png` |
| platform=ios, state=typing | light | `IOSChat/platform-ios__state-typing.light.png` |
| platform=ios, state=mention | dark | `IOSChat/platform-ios__state-mention.dark.png` |
| platform=ios, state=mention | light | `IOSChat/platform-ios__state-mention.light.png` |
| platform=ios, state=commands | dark | `IOSChat/platform-ios__state-commands.dark.png` |
| platform=ios, state=commands | light | `IOSChat/platform-ios__state-commands.light.png` |
| platform=ios, state=image | dark | `IOSChat/platform-ios__state-image.dark.png` |
| platform=ios, state=image | light | `IOSChat/platform-ios__state-image.light.png` |
| platform=ios, state=attach | dark | `IOSChat/platform-ios__state-attach.dark.png` |
| platform=ios, state=attach | light | `IOSChat/platform-ios__state-attach.light.png` |
| platform=ios, state=menu | dark | `IOSChat/platform-ios__state-menu.dark.png` |
| platform=ios, state=menu | light | `IOSChat/platform-ios__state-menu.light.png` |
| platform=ios, state=offline | dark | `IOSChat/platform-ios__state-offline.dark.png` |
| platform=ios, state=offline | light | `IOSChat/platform-ios__state-offline.light.png` |
| platform=ios, state=notSent | dark | `IOSChat/platform-ios__state-notSent.dark.png` |
| platform=ios, state=notSent | light | `IOSChat/platform-ios__state-notSent.light.png` |
| platform=ios, state=next | dark | `IOSChat/platform-ios__state-next.dark.png` |
| platform=ios, state=next | light | `IOSChat/platform-ios__state-next.light.png` |
| platform=ios, state=home | dark | `IOSChat/platform-ios__state-home.dark.png` |
| platform=ios, state=home | light | `IOSChat/platform-ios__state-home.light.png` |
| platform=ios, state=answeredElsewhere | dark | `IOSChat/platform-ios__state-answeredElsewhere.dark.png` |
| platform=ios, state=answeredElsewhere | light | `IOSChat/platform-ios__state-answeredElsewhere.light.png` |
| platform=ios, state=plan | dark | `IOSChat/platform-ios__state-plan.dark.png` |
| platform=ios, state=plan | light | `IOSChat/platform-ios__state-plan.light.png` |
| platform=ios, state=queued | dark | `IOSChat/platform-ios__state-queued.dark.png` |
| platform=ios, state=queued | light | `IOSChat/platform-ios__state-queued.light.png` |
| platform=ios, state=result | dark | `IOSChat/platform-ios__state-result.dark.png` |
| platform=ios, state=result | light | `IOSChat/platform-ios__state-result.light.png` |
| platform=ios, state=loadingLong | dark | `IOSChat/platform-ios__state-loadingLong.dark.png` |
| platform=ios, state=loadingLong | light | `IOSChat/platform-ios__state-loadingLong.light.png` |
| platform=ios, state=largeText | dark | `IOSChat/platform-ios__state-largeText.dark.png` |
| platform=ios, state=largeText | light | `IOSChat/platform-ios__state-largeText.light.png` |
| platform=ios, state=commandsMore | dark | `IOSChat/platform-ios__state-commandsMore.dark.png` |
| platform=ios, state=commandsMore | light | `IOSChat/platform-ios__state-commandsMore.light.png` |
| platform=ios, state=commandsFilter | dark | `IOSChat/platform-ios__state-commandsFilter.dark.png` |
| platform=ios, state=commandsFilter | light | `IOSChat/platform-ios__state-commandsFilter.light.png` |
| platform=ios, state=commandsLoading | dark | `IOSChat/platform-ios__state-commandsLoading.dark.png` |
| platform=ios, state=commandsLoading | light | `IOSChat/platform-ios__state-commandsLoading.light.png` |
| platform=ios, state=commandsNone | dark | `IOSChat/platform-ios__state-commandsNone.dark.png` |
| platform=ios, state=commandsNone | light | `IOSChat/platform-ios__state-commandsNone.light.png` |
| platform=ios, state=commandsFailed | dark | `IOSChat/platform-ios__state-commandsFailed.dark.png` |
| platform=ios, state=commandsFailed | light | `IOSChat/platform-ios__state-commandsFailed.light.png` |
| platform=ios, state=commandsRemote | dark | `IOSChat/platform-ios__state-commandsRemote.dark.png` |
| platform=ios, state=commandsRemote | light | `IOSChat/platform-ios__state-commandsRemote.light.png` |
| platform=ios, state=codexCommands | dark | `IOSChat/platform-ios__state-codexCommands.dark.png` |
| platform=ios, state=codexCommands | light | `IOSChat/platform-ios__state-codexCommands.light.png` |
| platform=ios, state=codexSkills | dark | `IOSChat/platform-ios__state-codexSkills.dark.png` |
| platform=ios, state=codexSkills | light | `IOSChat/platform-ios__state-codexSkills.light.png` |
| platform=android, state=question | dark | `IOSChat/platform-android__state-question.dark.png` |
| platform=android, state=question | light | `IOSChat/platform-android__state-question.light.png` |
| platform=android, state=longOptions | dark | `IOSChat/platform-android__state-longOptions.dark.png` |
| platform=android, state=longOptions | light | `IOSChat/platform-android__state-longOptions.light.png` |
| platform=android, state=working | dark | `IOSChat/platform-android__state-working.dark.png` |
| platform=android, state=working | light | `IOSChat/platform-android__state-working.light.png` |
| platform=android, state=menu | dark | `IOSChat/platform-android__state-menu.dark.png` |
| platform=android, state=menu | light | `IOSChat/platform-android__state-menu.light.png` |
| platform=android, state=offline | dark | `IOSChat/platform-android__state-offline.dark.png` |
| platform=android, state=offline | light | `IOSChat/platform-android__state-offline.light.png` |
| platform=android, state=result | dark | `IOSChat/platform-android__state-result.dark.png` |
| platform=android, state=result | light | `IOSChat/platform-android__state-result.light.png` |
| platform=android, state=next | dark | `IOSChat/platform-android__state-next.dark.png` |
| platform=android, state=next | light | `IOSChat/platform-android__state-next.light.png` |
| platform=android, state=notSent | dark | `IOSChat/platform-android__state-notSent.dark.png` |
| platform=android, state=notSent | light | `IOSChat/platform-android__state-notSent.light.png` |
| platform=android, state=largeText | dark | `IOSChat/platform-android__state-largeText.dark.png` |
| platform=android, state=largeText | light | `IOSChat/platform-android__state-largeText.light.png` |
| platform=android, state=commands | dark | `IOSChat/platform-android__state-commands.dark.png` |
| platform=android, state=commands | light | `IOSChat/platform-android__state-commands.light.png` |
| platform=android, state=commandsFilter | dark | `IOSChat/platform-android__state-commandsFilter.dark.png` |
| platform=android, state=commandsFilter | light | `IOSChat/platform-android__state-commandsFilter.light.png` |
| platform=android, state=commandsFailed | dark | `IOSChat/platform-android__state-commandsFailed.dark.png` |
| platform=android, state=commandsFailed | light | `IOSChat/platform-android__state-commandsFailed.light.png` |
| platform=android, state=codexSkills | dark | `IOSChat/platform-android__state-codexSkills.dark.png` |
| platform=android, state=codexSkills | light | `IOSChat/platform-android__state-codexSkills.light.png` |

## Shared components

- **MarkIcon** (theme={{theme}}, platform={{platform}}, who={{who}}, size=24)
- **MarkIcon** (theme={{theme}}, platform={{platform}}, who=iris, size=24)
- **RequestCard** (platform={{platform}}, theme={{theme}}, request-mode={{request.mode}}, settled={{request.settled}}, question={{request.question}}, options={{request.options}}, text-scale={{request.scale}})

## Token

`--accent`, `--accent-dim`, `--danger`, `--elevation-overlay`, `--fg`, `--fg-diff-added`, `--fg-diff-removed`, `--fg-muted`, `--fg-on-accent-dim`, `--fg-on-primary`, `--fg-subtle`, `--fill-key-active`, `--fill-primary`, `--fill-regular`, `--fill-segment`, `--fill-segment-on`, `--fill-strong`, `--line`, `--line-control`, `--line-glass`, `--line-glass-highlight`, `--line-hair`, `--status-attention`, `--surface-card`, `--surface-glass`, `--surface-ground`, `--surface-grouped`, `--surface-modal`, `--surface-pane`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- header aria-label=“Navigation bar”
  - a aria-label=“Back to Home” → IOSInbox
    - if `{{ios}}`
      - svg
    - if `{{android}}`
      - svg
  - component **MarkIcon**
  - “{{name}}”
  - “{{place}}”
  - button aria-label=“More” aria-expanded=“{{menuOpen}}” type=“button”
    - if `{{ios}}`
      - svg
    - if `{{android}}`
      - svg
- if `{{isMenu}}`
  - div role=“menu” aria-label=“More”
    - div role=“group” aria-label=“View”
      - span role=“menuitemradio” aria-checked=“true”
        - svg
        - “Chat”
      - a role=“menuitemradio” aria-checked=“false” → IOSTerminal
        - svg
        - “Terminal”
    - a role=“menuitem” → IOSChanges
      - svg
      - “Changes”
      - “5 files”
    - a role=“menuitem” → IOSPaneMap
      - svg
      - “Other terminals”
      - “3”
    - div role=“separator”
    - button role=“menuitem” type=“button”
      - svg
      - “Copy link”
    - button role=“menuitem” type=“button”
      - svg
      - “Copy ID for an agent”
      - “t7”
- if `{{blocks}}`
  - main aria-label=“Conversation”
    - each `{{blocks}}` as `b`
      - if `{{b.when}}` “{{b.when}}”
      - if `{{b.loading}}`
        - div role=“status” aria-label=“Loading earlier messages”
          - svg
      - if `{{b.picture}}`
        - div role=“img” aria-label=“Picture you sent”
          - svg
      - if `{{b.user}}` “{{b.user}}”
      - if `{{b.asked}}`
        - p “{{b.asked}}”
      - if `{{b.waits}}`
        - “Waits for this turn to end”
        - button type=“button” “Take back”
      - if `{{b.heading}}`
        - h3 “{{b.heading}}”
      - if `{{b.text}}`
        - p
          - “{{b.text}}”
          - if `{{b.code}}`
            - code “{{b.code}}”
            - “{{b.rest}}”
      - if `{{b.list}}`
        - ul
          - each `{{b.list}}` as `i`
            - li “{{i}}”
      - if `{{b.calls}}`
        - button aria-expanded=“{{b.open}}” type=“button”
          - “{{b.calls}}”
          - if `{{b.closed}}`
            - svg
          - if `{{b.rows}}`
            - svg
      - if `{{b.rows}}`
        - each `{{b.rows}}` as `r`
          - button type=“button”
            - “{{r.verb}}”
            - “{{r.what}}”
            - “{{r.end}}”
          - if `{{r.output}}`
            - pre “{{r.output}}”
      - if `{{b.snippet}}`
        - “{{b.lang}}”
        - button type=“button” “Copy”
        - pre “{{b.snippet}}”
      - if `{{b.table}}`
        - div role=“table”
          - each `{{b.table}}` as `t`
            - div role=“row”
              - span role=“cell” “{{t.name}}”
              - span role=“cell” “{{t.one}}”
              - span role=“cell” “{{t.two}}”
      - if `{{b.live}}`
        - div role=“status”
          - svg
          - “{{b.live}}”
          - “{{b.time}}”
      - if `{{b.changes}}`
        - a aria-label=“2 files changed, 38 lines added, 12 removed. Show changes” → IOSChanges
          - “{{b.changes}}”
          - “+38”
          - “−12”
          - svg
- if `{{skeleton}}`
  - div role=“status” aria-label=“Loading the conversation”
    - each `{{skeleton}}` as `b`
- if `{{page}}`
  - div role=“status”
    - h1 “{{page.title}}”
    - p “{{page.text}}”
    - if `{{page.ideas}}`
      - div role=“group” aria-label=“Ideas”
        - each `{{page.ideas}}` as `i`
          - button type=“button” “{{i}}”
- if `{{jump}}`
  - button type=“button”
    - “3 new messages”
    - svg
- if `{{note}}`
  - section role=“status”
    - h2
      - “{{note.title}}”
      - if `{{note.busy}}`
        - svg
    - p “{{note.text}}”
    - if `{{note.buttons}}`
      - each `{{note.buttons}}` as `b`
        - button type=“button” “{{b.text}}”
- if `{{next}}`
  - a → IOSBotChat
    - component **MarkIcon**
    - “Next: Iris”
    - span role=“img” aria-label=“Needs you”
    - “Add an index to the orders table?”
    - svg
- if `{{home}}`
  - a → IOSInbox “Back to Home”
- if `{{beside}}`
  - section aria-label=“Working”
    - each `{{beside}}` as `r`
      - button aria-expanded=“{{r.open}}” type=“button”
        - “{{r.name}}”
        - “{{r.now}}”
        - svg
      - each `{{r.items}}` as `k`
        - if `{{k.done}}`
          - svg
        - if `{{k.runs}}`
          - svg
        - if `{{k.waits}}`
        - “{{k.text}}”
        - “{{k.note}}”
- if `{{request}}`
  - component **RequestCard**
- if `{{folded}}`
  - button aria-label=“Show the options” type=“button”
    - “{{folded}}”
    - svg
- if `{{finished}}`
  - div role=“group” aria-label=“Next step”
    - button type=“button” “Open a pull request”
    - button type=“button” “Explain it to me”
- if `{{page.buttons}}`
  - each `{{page.buttons}}` as `b`
    - button type=“button” “{{b.text}}”
- if `{{picks}}`
  - div role=“listbox” aria-label=“{{picksLabel}}”
    - each `{{picks}}` as `p`
      - div role=“option” aria-selected=“false”
        - “{{p.name}}”
        - “{{p.line}}”
- if `{{cmds}}`
  - div role=“listbox” aria-label=“{{cmds.label}}”
    - if `{{cmds.status}}`
      - if `{{cmds.busy}}`
        - svg
      - span role=“status” “{{cmds.status}}”
      - if `{{cmds.retry}}`
        - button type=“button” “Try again”
    - each `{{cmds.groups}}` as `g`
      - div role=“group” aria-label=“{{g.label}}”
        - if `{{g.name}}` “{{g.name}}”
        - each `{{g.items}}` as `c`
          - div role=“option” aria-label=“{{c.label}}” aria-selected=“false”
            - “{{c.name}}”
            - if `{{c.hint}}` “{{c.hint}}”
            - “{{c.source}}”
            - if `{{c.terminal}}`
              - svg role=“img” aria-label=“Opens in Terminal”
            - “{{c.line}}”
- if `{{field}}`
  - if `{{attach}}`
    - div role=“menu” aria-label=“Add”
      - button role=“menuitem” type=“button”
        - svg
        - “Photo library”
      - button role=“menuitem” type=“button”
        - svg
        - “Take a photo”
      - button role=“menuitem” type=“button”
        - svg
        - “Paste picture”
  - if `{{images}}`
    - div role=“group” aria-label=“Pictures”
      - div role=“img” aria-label=“Picture 1”
        - svg
        - button aria-label=“Remove picture 1” type=“button”
          - svg
      - div role=“img” aria-label=“Picture 2, being sent”
        - svg
        - button aria-label=“Remove picture 2” type=“button”
          - svg
  - if `{{tall}}`
    - div role=“textbox” aria-label=“{{fieldLabel}}” “{{draft}}”
  - button aria-label=“Add a picture” type=“button”
    - svg
  - span role=“textbox” aria-label=“{{fieldLabel}}” “{{line}}”
  - if `{{sends}}`
    - button aria-label=“Send” type=“button”
      - svg
  - if `{{stops}}`
    - button aria-label=“Stop” type=“button”
      - svg
- if `{{keyboard}}`
  - each `{{keyboard}}` as `r`
    - each `{{r.keys}}` as `k`
      - “{{k.label}}”
      - if `{{k.icon}}`
        - svg

## Copy

### Template

- “Navigation bar”
- “Back to Home”
- “More”
- “View”
- “Chat”
- “Terminal”
- “Changes”
- “5 files”
- “Other terminals”
- “3”
- “Copy link”
- “Copy ID for an agent”
- “t7”
- “Conversation”
- “Loading earlier messages”
- “Picture you sent”
- “Waits for this turn to end”
- “Take back”
- “Copy”
- “2 files changed, 38 lines added, 12 removed. Show changes”
- “+38”
- “−12”
- “Loading the conversation”
- “Ideas”
- “3 new messages”
- “Next: Iris”
- “Needs you”
- “Add an index to the orders table?”
- “Working”
- “Show the options”
- “Next step”
- “Open a pull request”
- “Explain it to me”
- “Try again”
- “Opens in Terminal”
- “Add”
- “Photo library”
- “Take a photo”
- “Paste picture”
- “Pictures”
- “Picture 1”
- “Remove picture 1”
- “Picture 2, being sent”
- “Remove picture 2”
- “Add a picture”
- “Send”
- “Stop”

### Script (default data and state-switched copy)

- “ABC”
- “English”
- “M12 19V5M6 11l6-6 6 6”
- “M19 6v6H6M10 7.500 5.500 12l4.500 4.500”
- “SIGO-13 wrap-up”
- “sigo · MacBook Pro”
- “Audit terminal shortcuts”
- “Computer slowdown check”
- “Metrics API”
- “service-api · vps-tokyo”
- “Claude Code”
- “sigo · gpu-box”
- “Review MR 769”
- “edgex-web · MacBook Pro”
- “Translate every checkout error and check that no language wraps badly”
- “Wrap up SIGO-13: merge what is left, run check, then tick acceptance.”
- “SIGO-22 is merged into feat/sigo-13 as”
- “. Now the reviews and the full check.”
- “Read 7 files, ran 6 commands”
- “All four sub-tickets are merged and check passes. Android was only tested up to the pairing page.”
- “Watching a terminal”
- “Taking control of it”
- “Typing with the keyboard on the screen”
- “Check every terminal shortcut against the keymap and fix what is wrong.”
- “I am comparing the menu, the settings page and the docs with”
- “Both reviews found nothing that blocks the merge. I am running the full check now.”
- “Running pnpm check”
- “Mark the Android items as unverified and move on to done?”
- “Mark as unverified”
- “Updating the ticket”
- “Review MR 769 and tell me what blocks the merge.”
- “Two things block it: the coupon path has no test, and one query runs once for every row.”
- “Read 9 files, ran 3 commands”
- “Why is this Mac so slow today?”
- “The processor is busy, but no app says why. I am looking one level deeper.”
- “Ran 5 commands”
- “The next command measures power per process. macOS asks for your password before it runs.”
- “Also add it to the changelog when you are done.”
- “One test fails. Fixing the shortcut and running it again.”
- “Ran 2 commands, edited 2 files”
- “Ran”
- “pnpm test keymap”
- “FAIL keymap.test.ts > split left expected "Cmd+Shift+D" to be "Cmd+D"”
- “Edited”
- “Reading the docs page”
- “3m 10s”
- “Read 9 files, edited 2 files, ran 4 commands”
- “Two wrong shortcuts are fixed: split left, and reopen closed tab. The other 44 already matched the keymap. Check passes.”
- “Make the shortcut list look like this.”
- “How a shortcut is written”
- “Action”
- “Before”
- “Now”
- “Split left”
- “⌘⇧D”
- “⌘D”
- “Reopen tab”
- “⌘⇧R”
- “⌘⇧T”
- “Today, 8:52”
- “Add an endpoint with the request count of each service.”
- “The endpoint is there. Running the tests of the api package now.”
- “Ran 1 command, edited 3 files”
- “All 14 languages are translated. Two English texts are also hard to read.”
- “Update the English text at the same time?”
- “Update it too”
- “Leave the English text”
- “What should we work on?”
- “Claude Code is ready in sigo, on the branch feat/sigo-13.”
- “Fix the failing check”
- “Explain this repo to me”
- “Write a test for my last change”
- “Chat cannot show this agent yet”
- “This version of Claude Code is newer than Sigo knows. In the terminal everything works.”
- “Open terminal”
- “This conversation did not load”
- “Claude Code goes on with its work. You can follow it in the terminal.”
- “Try again”
- “Still waiting for MacBook Pro”
- “It may be asleep or have a weak connection. The chat opens as soon as it replies.”
- “Back to Home”
- “vps-tokyo is offline”
- “Its agents keep running. Your message stays here until you can send it.”
- “Wait for Android. I will test it on a Pixel tonight: opening a terminal, turning the screen and typing.”
- “Use the same words as in @glos”
- “Compare it with the board, use $de”
- “Codex”
- “Antigravity”
- “Or answer in your own words”
- “Answer in the terminal first”
- “Message”
- “Make the list look like these”
- “Also count failed requests”
- “Failed”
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
- “Show the cost and time of this session”
- “Set the AI model for Claude Code”
- “Go back to an earlier conversation”
- “Review a pull request”
- “[pull request]”
- “Project”
- “Built-in”
- “Personal”
- “System”
- “Plugin”
- “Commands”
- “Plugins”
- “, opens in Terminal”
- “Matches”
- “Commands and skills”
- “/caveman:caveman”
- “Loading commands and skills”
- “No command or skill matches /dpl.”
- “Commands and skills did not load. Claude Code did not answer in time.”
- “Commands and skills are not listed on a remote machine yet. You can still type one.”
- “Skills”
- “$caveman:caveman”
- “Merge SIGO-19 to SIGO-22”
- “Review the code and the spec”
- “Run the full check”
- “Tick acceptance in SIGO-13”
- “Running the full check”
- “Explore: which screens have no Android test”
- “Review: read the pairing page again”
- “Files”
- “GLOSSARY.md”
