<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · Bot home Materials (DeskBotMaterials)

- Source: [DeskBotMaterials.dc.html](../DeskBotMaterials.dc.html)
- Source hash: `sha256:78ae941c789683a0`
- Page title: Desktop · Bot home
- Group: Desktop / Web
- Preview size: 348 × 900
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `view` | enum | tasks / tasksEmpty / list / listNew / settings / settingsFix / settingsLevel / settingsLimits / rules / memory / skill / skillOfficial / skillUntrusted / import / importError / outside / outsideOffline / oneOutside / oneOutsideWorking / oneOutsideEnded / oneOutsideOffline | "tasks" |
| `bare` | data | — | — |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| view=tasks / tasksEmpty | web | implemented | 0 |
| view=list / listNew | web | implemented | 2 |
| view=rules / memory | web | implemented | 2 |
| view=skill / skillOfficial / skillUntrusted | web | implemented | 4 |
| view=import / importError | web | implemented | 1 |
| view=settings / settingsFix | web | partial | 2 |
| view=settingsLevel | web | partial | 0 |
| view=settingsLimits | web | partial | 0 |
| view=outside / outsideOffline / oneOutside / oneOutsideWorking / oneOutsideEnded / oneOutsideOffline | web | not-started | 0 |

State screenshots (run `pnpm design:render DeskBotMaterials` into `docs/design/export/DeskBotMaterials/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| view=tasks | dark | `DeskBotMaterials/view-tasks.dark.png` |
| view=tasks | light | `DeskBotMaterials/view-tasks.light.png` |
| view=tasksEmpty | dark | `DeskBotMaterials/view-tasksEmpty.dark.png` |
| view=tasksEmpty | light | `DeskBotMaterials/view-tasksEmpty.light.png` |
| view=list | dark | `DeskBotMaterials/view-list.dark.png` |
| view=list | light | `DeskBotMaterials/view-list.light.png` |
| view=listNew | dark | `DeskBotMaterials/view-listNew.dark.png` |
| view=listNew | light | `DeskBotMaterials/view-listNew.light.png` |
| view=rules | dark | `DeskBotMaterials/view-rules.dark.png` |
| view=rules | light | `DeskBotMaterials/view-rules.light.png` |
| view=memory | dark | `DeskBotMaterials/view-memory.dark.png` |
| view=memory | light | `DeskBotMaterials/view-memory.light.png` |
| view=skill | dark | `DeskBotMaterials/view-skill.dark.png` |
| view=skill | light | `DeskBotMaterials/view-skill.light.png` |
| view=skillOfficial | dark | `DeskBotMaterials/view-skillOfficial.dark.png` |
| view=skillOfficial | light | `DeskBotMaterials/view-skillOfficial.light.png` |
| view=skillUntrusted | dark | `DeskBotMaterials/view-skillUntrusted.dark.png` |
| view=skillUntrusted | light | `DeskBotMaterials/view-skillUntrusted.light.png` |
| view=import | dark | `DeskBotMaterials/view-import.dark.png` |
| view=import | light | `DeskBotMaterials/view-import.light.png` |
| view=importError | dark | `DeskBotMaterials/view-importError.dark.png` |
| view=importError | light | `DeskBotMaterials/view-importError.light.png` |
| view=settings | dark | `DeskBotMaterials/view-settings.dark.png` |
| view=settings | light | `DeskBotMaterials/view-settings.light.png` |
| view=settingsFix | dark | `DeskBotMaterials/view-settingsFix.dark.png` |
| view=settingsFix | light | `DeskBotMaterials/view-settingsFix.light.png` |
| view=settingsLevel | dark | `DeskBotMaterials/view-settingsLevel.dark.png` |
| view=settingsLevel | light | `DeskBotMaterials/view-settingsLevel.light.png` |
| view=settingsLimits | dark | `DeskBotMaterials/view-settingsLimits.dark.png` |
| view=settingsLimits | light | `DeskBotMaterials/view-settingsLimits.light.png` |
| view=outside | dark | `DeskBotMaterials/view-outside.dark.png` |
| view=outside | light | `DeskBotMaterials/view-outside.light.png` |
| view=outsideOffline | dark | `DeskBotMaterials/view-outsideOffline.dark.png` |
| view=outsideOffline | light | `DeskBotMaterials/view-outsideOffline.light.png` |
| view=oneOutside | dark | `DeskBotMaterials/view-oneOutside.dark.png` |
| view=oneOutside | light | `DeskBotMaterials/view-oneOutside.light.png` |
| view=oneOutsideWorking | dark | `DeskBotMaterials/view-oneOutsideWorking.dark.png` |
| view=oneOutsideWorking | light | `DeskBotMaterials/view-oneOutsideWorking.light.png` |
| view=oneOutsideEnded | dark | `DeskBotMaterials/view-oneOutsideEnded.dark.png` |
| view=oneOutsideEnded | light | `DeskBotMaterials/view-oneOutsideEnded.light.png` |
| view=oneOutsideOffline | dark | `DeskBotMaterials/view-oneOutsideOffline.dark.png` |
| view=oneOutsideOffline | light | `DeskBotMaterials/view-oneOutsideOffline.light.png` |

## Shared components

- **StateMark** (theme={{theme}}, state=working)
- **OutsideConversation** (theme={{theme}}, platform=desk, state={{talk}})

## Token

`--danger`, `--elevation-overlay`, `--elevation-rest`, `--fg`, `--fg-diff-added`, `--fg-diff-removed`, `--fg-disabled`, `--fg-muted`, `--fg-on-primary`, `--fg-subtle`, `--fill-faint`, `--fill-hover`, `--fill-primary`, `--fill-regular`, `--fill-selected`, `--fill-switch-`, `--fill-switch-thumb`, `--font-sans`, `--line`, `--line-focus`, `--line-well`, `--radius-capsule`, `--radius-card`, `--radius-row`, `--status-attention`, `--surface-float`, `--surface-ground`, `--surface-pane`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- aside aria-label=“{{label}}”
  - header
    - if `{{tabs}}`
      - div role=“tablist” aria-label=“Iris”
        - each `{{tabs}}` as `t`
          - button role=“tab” aria-selected=“{{t.on}}” type=“button” “{{t.name}}”
    - if `{{page}}`
      - button aria-label=“{{page.back}}” type=“button”
        - svg
      - h2 “{{page.title}}”
    - if `{{more}}`
      - button aria-label=“{{more}}” type=“button”
        - svg
  - if `{{sections}}`
    - each `{{sections}}` as `g`
      - section aria-label=“{{g.name}}”
        - h3 “{{g.name}}”
        - if `{{g.action}}`
          - button type=“button” “{{g.action}}”
        - if `{{g.about}}`
          - p “{{g.about}}”
        - each `{{g.rows}}` as `r`
          - “{{r.name}}”
          - if `{{r.sub}}` “{{r.sub}}”
          - if `{{r.diff}}`
            - “+{{r.diff.add}}”
            - “−{{r.diff.del}}”
          - if `{{r.value}}` “{{r.value}}”
          - if `{{r.menu}}`
            - svg
          - if `{{r.opens}}`
            - svg
          - if `{{r.needs}}`
            - span role=“img” aria-label=“Needs you”
          - if `{{r.needs}}`
            - button aria-label=“Details of {{r.name}}” type=“button”
              - svg
          - if `{{r.runs}}`
            - component **StateMark**
          - if `{{r.button}}`
            - button type=“button” “{{r.button}}”
          - if `{{r.toggle}}`
            - button role=“switch” aria-label=“{{r.name}}” aria-checked=“{{r.toggle.on}}” type=“button”
        - if `{{g.empty}}`
          - p “{{g.empty}}”
  - if `{{talk}}`
    - component **OutsideConversation**
  - if `{{empty}}`
    - p “No tasks yet”
    - p “Tell Iris what to do. Each thing it takes on shows up here.”
    - button type=“button” “Write to Iris”
  - if `{{doc}}`
    - p “{{doc.about}}”
    - div role=“textbox” aria-label=“{{page.title}}”
      - each `{{doc.parts}}` as `p`
        - h3 “{{p.name}}”
        - ul
          - each `{{p.lines}}` as `l`
            - li “{{l}}”
  - if `{{limits}}`
    - each `{{limits}}` as `g`
      - section aria-label=“{{g.name}}”
        - h3 “{{g.name}}”
        - ul
          - each `{{g.lines}}` as `l`
            - li “{{l}}”
  - if `{{levels}}`
    - div role=“menu” aria-label=“When an agent asks”
      - each `{{levels}}` as `l`
        - button role=“menuitemradio” aria-checked=“{{l.on}}” type=“button”
          - “{{l.name}}”
          - “{{l.about}}”
          - svg
  - if `{{skill}}`
    - if `{{skill.warning}}`
      - p “Read this before Iris uses it”
      - p “You added it from a file. A skill can make Iris run commands.”
    - each `{{skill.fields}}` as `f`
      - “{{f.name}}”
      - div role=“{{f.role}}” aria-label=“{{f.name}}” “{{f.text}}”
      - if `{{f.note}}` “{{f.note}}”
    - each `{{skill.lists}}` as `g`
      - section aria-label=“{{g.name}}”
        - h3 “{{g.name}}”
        - each `{{g.rows}}` as `r`
          - “{{r.name}}”
          - “{{r.value}}”
          - if `{{r.button}}`
            - button type=“button” “{{r.button}}”
    - if `{{skill.buttons}}`
      - each `{{skill.buttons}}` as `b`
        - button type=“button” “{{b.text}}”

## Copy

### Template

- “Iris”
- “+{{r.diff.add}}”
- “−{{r.diff.del}}”
- “Needs you”
- “Details of {{r.name}}”
- “No tasks yet”
- “Tell Iris what to do. Each thing it takes on shows up here.”
- “Write to Iris”
- “When an agent asks”
- “Read this before Iris uses it”
- “You added it from a file. A skill can make Iris run commands.”

### Script (default data and state-switched copy)

- “Tasks”
- “Materials”
- “Settings”
- “The payout export times out”
- “#eng (Telegram)”
- “Which test covers the Safari button?”
- “Payments (Telegram)”
- “Who looks at the checkout changes this week?”
- “Why did some receipts arrive twice after the webhook retry on Friday?”
- “Release notes for 0.2.0”
- “Dec 18”
- “Can we still support Safari 15?”
- “Ended · Checkout beta (Telegram)”
- “Dec 9”
- “Computer offline. These are the conversations this device has.”
- “Needs you”
- “Add an index to the orders table”
- “to review · 9m”
- “Working”
- “Make the checkout page open faster”
- “working · 12m”
- “Let two coupons work together”
- “Nobody working”
- “Remove the old payment code”
- “Done”
- “Fix Safari pay click”
- “accepted · 20m”
- “Show all 12”
- “Results”
- “r2 · 20m”
- “Show the end date of coupons”
- “r1 · 1d”
- “What Iris finishes shows up here.”
- “Outside conversations”
- “Show all 6”
- “What people ask Iris in a chat app shows up here.”
- “What Iris knows”
- “Rules”
- “Nothing yet. Write what it must and must not do.”
- “What it must and must not do”
- “Memory”
- “Iris writes down here what it learns”
- “Skills”
- “Team lint”
- “Added 2m ago, not used yet”
- “Review”
- “Issue to pull request”
- “Turn a Linear issue into a pull request”
- “Sentry fix”
- “Fix an error and open a pull request”
- “Pull request check”
- “Compare a pull request with its issue”
- “Release notes”
- “Draft them from what was merged”
- “Add…”
- “Model”
- “DeepSeek”
- “Key rejected. Iris can’t answer.”
- “Replace key”
- “Answers with”
- “DeepSeek Chat”
- “Working alone”
- “When an agent asks”
- “Answer for me”
- “What Sigo guarantees”
- “Always asks you first”
- “This conversation”
- “Iris remembers it”
- “Start fresh…”
- “Iris answers your agents for you. The agent keeps your access; Sigo does not sandbox it.”
- “Starts by itself”
- “Check Sentry for new errors”
- “Weekdays at 9:00”
- “Notify me about these”
- “Connected”
- “GitHub”
- “Linear”
- “Payments”
- “Sentry”
- “Slack”
- “Connect”
- “Computer”
- “Works on”
- “Cloud computer”
- “Iris reads these before every task.”
- “Its work”
- “Checkout and payments in acme-app”
- “Small pull requests, one per issue”
- “New checkout errors within a day”
- “Always”
- “Never push to main. Open a pull request.”
- “Ask before changing the database”
- “Run the checkout tests first”
- “How to talk to me”
- “Start with what you need from me”
- “Say when you are not sure”
- “Iris adds to this as it learns. You can change or remove anything.”
- “Use pnpm, never npm”
- “Checkout is in apps/checkout”
- “The payment tests fail now and then. Run them once more.”
- “Safari: react to the press, not the click”
- “Working with you”
- “Ask for reviews after 9:00”
- “Add pictures when something looks different”
- “What it does, and when to use it”
- “Draft release notes from what was merged since the last version, grouped by area.”
- “Iris reads this to decide when to use it.”
- “Steps”
- “Files”
- “Versions”
- “Version 3”
- “Version 2”
- “Restore”
- “Version 1”
- “Dec 2”
- “What it does”
- “Turn a Linear issue into a small pull request that is ready for review.”
- “Make my own copy”
- “Run the team lint rules before a pull request is opened.”
- “Remove”
- “Let Iris use it”
- “Skill file”
- “Paste it, or drop the file here.”
- “Name”
- “Type /team-lint in the conversation to use it.”
- “Cancel”
- “Add”
- “For example team-lint”
- “The file has no name. Write one here.”
- “Add a skill”
- “Back to Settings”
- “Back”
- “Back to Materials”
- “More for Iris”
- “More for”
- “Iris answers what it can judge and brings you the rest.”
- “Ask me everything”
- “Every question of an agent comes to you.”
- “Sigo makes sure”
- “Iris runs no command and writes no file itself.”
- “Only you answer a guardrail, at either level.”
- “Iris never allows an agent something from now on.”
- “Iris never stops a terminal you lent.”
- “Every answer Iris gives is listed in the conversation, with Correct.”
- “Sigo cannot make sure”
- “What an agent does with access it already has. It works as you, with your accounts. A guardrail sees only what the agent asks for.”
