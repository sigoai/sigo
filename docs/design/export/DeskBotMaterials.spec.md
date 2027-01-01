<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · Bot home Materials (DeskBotMaterials)

- Source: [DeskBotMaterials.dc.html](../DeskBotMaterials.dc.html)
- Source hash: `sha256:332353449d158af3`
- Page title: Desktop · Bot home
- Group: Desktop / Web
- Preview size: 348 × 900
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `view` | enum | tasks / tasksProjects / tasksDetails / tasksEmpty / task / taskDone / taskFiles / taskFilesAwaited / taskFilesGone / settings / settingsNew / settingsFix / settingsOn / settingsWith / asks / about / aboutNew / aboutWaits / model / limits / routines / routinesTrouble / routinesEmpty / skills / connectors / connectorsEmpty / connectorsMenu / connectorsOff / connectorsBroken / connectorsOffline / connectorsLoading / connectorsSlow / connectorsTurnedOff / connectorsReplaced / connectorsAdded / rules / memory / skill / skillOfficial / skillUntrusted / import / importError / outside / outsideOffline / oneOutside / oneOutsideWorking / oneOutsideEnded / oneOutsideOffline / oneOutsidePictures | "tasks" |
| `bare` | data | — | — |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| view=tasks / tasksEmpty | web | partial | 0 |
| view=tasksProjects | web | not-started | 0 |
| view=rules / memory | web | implemented | 1 |
| view=skill / skillOfficial / skillUntrusted | web | implemented | 4 |
| view=import / importError | web | implemented | 1 |
| view=settings / settingsFix | web | partial | 0 |
| view=connectorsEmpty / connectorsMenu / connectorsOff / connectorsBroken / connectorsOffline / connectorsLoading / connectorsSlow / connectorsTurnedOff / connectorsReplaced / connectorsAdded | web | partial | 3 |
| view=asks | web | partial | 0 |
| view=limits | web | partial | 0 |
| view=taskDone | web | not-started | 0 |
| view=outside / outsideOffline / oneOutside / oneOutsideWorking / oneOutsideEnded / oneOutsideOffline | web | partial | 0 |
| view=task / taskFiles / taskFilesAwaited / taskFilesGone / tasksDetails | web | partial | 0 |
| view=settingsNew / settingsOn / settingsWith | web | partial | 0 |
| view=model | web | partial | 0 |
| view=routines / routinesEmpty | web | partial | 0 |
| view=skills | web | partial | 0 |
| view=connectors | web | partial | 0 |
| view=routinesTrouble | web | not-started | 0 |
| view=oneOutsidePictures | desktop | partial | 0 |
| view=about / aboutNew / aboutWaits | web | partial | 0 |

State screenshots (run `pnpm design:render DeskBotMaterials` into `docs/design/export/DeskBotMaterials/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| view=tasks | dark | `DeskBotMaterials/view-tasks.dark.png` |
| view=tasks | light | `DeskBotMaterials/view-tasks.light.png` |
| view=tasksEmpty | dark | `DeskBotMaterials/view-tasksEmpty.dark.png` |
| view=tasksEmpty | light | `DeskBotMaterials/view-tasksEmpty.light.png` |
| view=tasksProjects | dark | `DeskBotMaterials/view-tasksProjects.dark.png` |
| view=tasksProjects | light | `DeskBotMaterials/view-tasksProjects.light.png` |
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
| view=connectorsEmpty | dark | `DeskBotMaterials/view-connectorsEmpty.dark.png` |
| view=connectorsEmpty | light | `DeskBotMaterials/view-connectorsEmpty.light.png` |
| view=connectorsMenu | dark | `DeskBotMaterials/view-connectorsMenu.dark.png` |
| view=connectorsMenu | light | `DeskBotMaterials/view-connectorsMenu.light.png` |
| view=connectorsOff | dark | `DeskBotMaterials/view-connectorsOff.dark.png` |
| view=connectorsOff | light | `DeskBotMaterials/view-connectorsOff.light.png` |
| view=connectorsBroken | dark | `DeskBotMaterials/view-connectorsBroken.dark.png` |
| view=connectorsBroken | light | `DeskBotMaterials/view-connectorsBroken.light.png` |
| view=connectorsOffline | dark | `DeskBotMaterials/view-connectorsOffline.dark.png` |
| view=connectorsOffline | light | `DeskBotMaterials/view-connectorsOffline.light.png` |
| view=connectorsLoading | dark | `DeskBotMaterials/view-connectorsLoading.dark.png` |
| view=connectorsLoading | light | `DeskBotMaterials/view-connectorsLoading.light.png` |
| view=connectorsSlow | dark | `DeskBotMaterials/view-connectorsSlow.dark.png` |
| view=connectorsSlow | light | `DeskBotMaterials/view-connectorsSlow.light.png` |
| view=connectorsTurnedOff | dark | `DeskBotMaterials/view-connectorsTurnedOff.dark.png` |
| view=connectorsTurnedOff | light | `DeskBotMaterials/view-connectorsTurnedOff.light.png` |
| view=connectorsReplaced | dark | `DeskBotMaterials/view-connectorsReplaced.dark.png` |
| view=connectorsReplaced | light | `DeskBotMaterials/view-connectorsReplaced.light.png` |
| view=connectorsAdded | dark | `DeskBotMaterials/view-connectorsAdded.dark.png` |
| view=connectorsAdded | light | `DeskBotMaterials/view-connectorsAdded.light.png` |
| view=asks | dark | `DeskBotMaterials/view-asks.dark.png` |
| view=asks | light | `DeskBotMaterials/view-asks.light.png` |
| view=limits | dark | `DeskBotMaterials/view-limits.dark.png` |
| view=limits | light | `DeskBotMaterials/view-limits.light.png` |
| view=taskDone | dark | `DeskBotMaterials/view-taskDone.dark.png` |
| view=taskDone | light | `DeskBotMaterials/view-taskDone.light.png` |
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
| view=task | dark | `DeskBotMaterials/view-task.dark.png` |
| view=task | light | `DeskBotMaterials/view-task.light.png` |
| view=taskFiles | dark | `DeskBotMaterials/view-taskFiles.dark.png` |
| view=taskFiles | light | `DeskBotMaterials/view-taskFiles.light.png` |
| view=taskFilesAwaited | dark | `DeskBotMaterials/view-taskFilesAwaited.dark.png` |
| view=taskFilesAwaited | light | `DeskBotMaterials/view-taskFilesAwaited.light.png` |
| view=taskFilesGone | dark | `DeskBotMaterials/view-taskFilesGone.dark.png` |
| view=taskFilesGone | light | `DeskBotMaterials/view-taskFilesGone.light.png` |
| view=tasksDetails | dark | `DeskBotMaterials/view-tasksDetails.dark.png` |
| view=tasksDetails | light | `DeskBotMaterials/view-tasksDetails.light.png` |
| view=settingsNew | dark | `DeskBotMaterials/view-settingsNew.dark.png` |
| view=settingsNew | light | `DeskBotMaterials/view-settingsNew.light.png` |
| view=settingsOn | dark | `DeskBotMaterials/view-settingsOn.dark.png` |
| view=settingsOn | light | `DeskBotMaterials/view-settingsOn.light.png` |
| view=settingsWith | dark | `DeskBotMaterials/view-settingsWith.dark.png` |
| view=settingsWith | light | `DeskBotMaterials/view-settingsWith.light.png` |
| view=model | dark | `DeskBotMaterials/view-model.dark.png` |
| view=model | light | `DeskBotMaterials/view-model.light.png` |
| view=routines | dark | `DeskBotMaterials/view-routines.dark.png` |
| view=routines | light | `DeskBotMaterials/view-routines.light.png` |
| view=routinesEmpty | dark | `DeskBotMaterials/view-routinesEmpty.dark.png` |
| view=routinesEmpty | light | `DeskBotMaterials/view-routinesEmpty.light.png` |
| view=skills | dark | `DeskBotMaterials/view-skills.dark.png` |
| view=skills | light | `DeskBotMaterials/view-skills.light.png` |
| view=connectors | dark | `DeskBotMaterials/view-connectors.dark.png` |
| view=connectors | light | `DeskBotMaterials/view-connectors.light.png` |
| view=routinesTrouble | dark | `DeskBotMaterials/view-routinesTrouble.dark.png` |
| view=routinesTrouble | light | `DeskBotMaterials/view-routinesTrouble.light.png` |
| view=oneOutsidePictures | dark | `DeskBotMaterials/view-oneOutsidePictures.dark.png` |
| view=oneOutsidePictures | light | `DeskBotMaterials/view-oneOutsidePictures.light.png` |
| view=about | dark | `DeskBotMaterials/view-about.dark.png` |
| view=about | light | `DeskBotMaterials/view-about.light.png` |
| view=aboutNew | dark | `DeskBotMaterials/view-aboutNew.dark.png` |
| view=aboutNew | light | `DeskBotMaterials/view-aboutNew.light.png` |
| view=aboutWaits | dark | `DeskBotMaterials/view-aboutWaits.dark.png` |
| view=aboutWaits | light | `DeskBotMaterials/view-aboutWaits.light.png` |

## Shared components

- **MarkIcon** (theme={{theme}}, platform=desk, who={{self.who}}, size=56)
- **ConnectorMark** (theme={{theme}}, of={{c.of}}, quiet={{c.quiet}}, size=16)
- **MarkIcon** (theme={{theme}}, platform=desk, who={{r.who}}, size=18)
- **ConnectorMark** (theme={{theme}}, of={{k}}, size=15)
- **StateMark** (theme={{theme}}, state=working)
- **MarkIcon** (theme={{theme}}, platform=desk, who={{p.who}}, letter={{p.letter}}, size=18)
- **StateMark** (theme={{theme}}, state=working)
- **OutsideConversation** (theme={{theme}}, platform=desk, state={{talk}})

## Token

`--danger`, `--elevation-overlay`, `--elevation-rest`, `--fg`, `--fg-diff-added`, `--fg-diff-removed`, `--fg-disabled`, `--fg-muted`, `--fg-on-popover`, `--fg-on-primary`, `--fg-on-tile-`, `--fg-subtle`, `--fill-faint`, `--fill-hover`, `--fill-primary`, `--fill-regular`, `--fill-selected`, `--fill-strong`, `--fill-switch-`, `--fill-switch-thumb`, `--font-sans`, `--line`, `--line-control`, `--line-focus`, `--line-hair`, `--line-overlay`, `--line-well`, `--radius-capsule`, `--radius-card`, `--radius-inner`, `--radius-panel`, `--radius-row`, `--radius-tile`, `--status-attention`, `--status-done`, `--surface-ground`, `--surface-pane`, `--surface-popover`, `--tile-`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- aside aria-label=“{{label}}”
  - header
    - if `{{tabs}}`
      - div role=“tablist” aria-label=“{{who}}”
        - each `{{tabs}}` as `b`
          - button role=“tab” aria-selected=“{{b.on}}” type=“button” “{{b.name}}”
    - if `{{page}}`
      - button aria-label=“{{page.back}}” type=“button”
        - svg
      - h2 “{{page.title}}”
    - if `{{add}}`
      - button type=“button” “Add…”
    - if `{{more}}`
      - button aria-label=“{{more}}” type=“button”
        - svg
    - button aria-label=“Close” type=“button”
      - svg
  - if `{{self}}`
    - button aria-label=“Change picture” type=“button”
      - component **MarkIcon**
    - button aria-label=“Rename {{who}}” type=“button” “{{who}}”
    - button type=“button” “{{self.text}}”
  - if `{{sections}}`
    - each `{{sections}}` as `g`
      - section aria-label=“{{g.name}}”
        - h3 “{{g.name}}”
        - if `{{g.action}}`
          - button type=“button” “{{g.action}}”
        - if `{{g.about}}`
          - p “{{g.about}}”
        - if `{{g.note}}`
          - div role=“status”
            - “{{g.note.title}}”
            - “{{g.note.body}}”
            - button type=“button” “Try again”
        - if `{{g.bars}}`
          - div aria-label=“Loading connectors”
            - each `{{g.bars}}` as `b`
        - each `{{g.links}}` as `c`
          - if `{{c.fold}}`
            - button aria-expanded=“{{c.fold.open}}” type=“button”
              - “Off”
              - “{{c.fold.count}}”
              - svg
          - if `{{c.of}}`
            - div role=“group” aria-label=“{{c.label}}”
              - component **ConnectorMark**
              - “{{c.name}}”
              - if `{{c.level}}`
                - button aria-label=“{{c.levelLabel}}” aria-expanded=“{{c.menuOpen}}” type=“button”
                  - “{{c.level}}”
                  - if `{{c.opens}}`
                    - svg
              - “{{c.account}}”
              - “·”
              - “{{c.state}}”
              - if `{{c.button}}`
                - button aria-label=“{{c.button}} {{c.name}}” type=“button” “{{c.button}}”
              - if `{{c.why}}` “{{c.why}}”
              - if `{{c.turnOn}}`
                - button aria-label=“Turn on {{c.name}}, {{c.account}}” type=“button” “Turn on”
              - if `{{c.menu}}`
                - div role=“menu” aria-label=“What Iris may do with {{c.name}}”
                  - each `{{c.menu}}` as `m`
                    - button role=“{{m.role}}” aria-checked=“{{m.on}}” type=“button”
                      - if `{{m.on}}`
                        - svg
                      - “{{m.name}}”
                      - if `{{m.sub}}` “{{m.sub}}”
        - each `{{g.rows}}` as `r`
          - if `{{r.lead}}`
            - if `{{r.tile}}`
              - svg
            - if `{{r.who}}`
              - component **MarkIcon**
            - if `{{r.next}}`
            - if `{{r.tick}}`
              - svg
          - “{{r.name}}”
          - if `{{r.sub}}` “{{r.sub}}”
          - if `{{r.diff}}`
            - “+{{r.diff.add}}”
            - “−{{r.diff.del}}”
          - if `{{r.value}}` “{{r.value}}”
          - if `{{r.marks}}`
            - span role=“img” aria-label=“{{r.marksLabel}}”
              - each `{{r.marks}}` as `k`
                - component **ConnectorMark**
          - if `{{r.menu}}`
            - svg
          - if `{{r.opens}}`
            - svg
          - if `{{r.needs}}`
            - span role=“img” aria-label=“Needs you”
          - if `{{r.details}}`
            - button aria-label=“Details of {{r.name}}” type=“button”
              - svg
          - if `{{r.runs}}`
            - component **StateMark**
          - if `{{r.button}}`
            - button type=“button” “{{r.button}}”
          - if `{{r.toggle}}`
            - button role=“switch” aria-label=“{{r.name}}” aria-checked=“{{r.toggle.on}}” type=“button”
        - if `{{g.after}}`
          - p “{{g.after}}”
        - if `{{g.empty}}`
          - p “{{g.empty}}”
  - if `{{task}}`
    - h3 “{{task.name}}”
    - p “{{task.about}}”
    - if `{{task.look}}`
      - button type=“button” “{{task.look}}”
    - section aria-label=“Done when”
      - h4 “Done when”
      - “{{task.count}}”
      - each `{{task.checks}}` as `c`
        - svg role=“img” aria-label=“{{c.label}}”
        - “{{c.text}}”
    - if `{{task.files}}`
      - section aria-label=“Files, only you see them”
        - h4 “Files”
        - “Only you”
        - each `{{task.files}}` as `f`
          - button aria-label=“{{f.label}}” type=“button”
            - svg
            - “{{f.name}}”
            - “{{f.fact}}”
            - if `{{f.saves}}`
              - svg
    - section aria-label=“What happened”
      - h4 “What happened”
      - div role=“textbox” aria-label=“{{task.tell}}” “{{task.tell}}”
      - each `{{task.steps}}` as `p`
        - component **MarkIcon**
        - if `{{p.on}}`
        - “{{p.text}}”
        - if `{{p.time}}` “{{p.time}}”
        - if `{{p.now}}`
          - component **StateMark**
        - if `{{p.said}}`
          - p “{{p.said}}”
    - button type=“button”
      - “{{task.page}}”
      - svg
  - if `{{asks}}`
    - div role=“radiogroup” aria-label=“Asks you”
      - each `{{asks.levels}}` as `v`
        - button role=“radio” aria-checked=“{{v.on}}” type=“button”
          - if `{{v.tick}}`
            - svg
          - “{{v.name}}”
          - “{{v.text}}”
    - section aria-label=“In any case”
      - h3 “Always asks you about”
      - ul
        - each `{{asks.always}}` as `l`
          - li “{{l}}”
    - p “{{asks.access}}”
    - button type=“button”
      - “What Sigo makes sure of”
      - svg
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
      - section
        - if `{{g.name}}`
          - h3 “{{g.name}}”
        - ul
          - each `{{g.lines}}` as `l`
            - li “{{l}}”
  - if `{{menu}}`
    - div role=“menu” aria-label=“{{menu.label}}”
      - each `{{menu.items}}` as `m`
        - button role=“{{m.role}}” aria-checked=“{{m.on}}” type=“button”
          - if `{{m.icon}}`
            - svg
          - “{{m.name}}”
          - “{{m.note}}”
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

- “Add…”
- “Close”
- “Change picture”
- “Rename {{who}}”
- “Try again”
- “Loading connectors”
- “Off”
- “·”
- “Turn on {{c.name}}, {{c.account}}”
- “Turn on”
- “What Iris may do with {{c.name}}”
- “+{{r.diff.add}}”
- “−{{r.diff.del}}”
- “Needs you”
- “Details of {{r.name}}”
- “Done when”
- “Files, only you see them”
- “Files”
- “Only you”
- “What happened”
- “Asks you”
- “In any case”
- “Always asks you about”
- “What Sigo makes sure of”
- “No tasks yet”
- “Tell Iris what to do. Each thing it takes on shows up here.”
- “Write to Iris”
- “Read this before Iris uses it”
- “You added it from a file. A skill can make Iris run commands.”

### Script (default data and state-switched copy)

- “Tasks”
- “About”
- “Settings”
- “Offline”
- “Sentry on-call”
- “Iris”
- “Computer offline”
- “Off”
- “Connected”
- “Sign-in expired”
- “Changed”
- “Undo”
- “Reconnect”
- “Review”
- “Its tools changed. Iris can’t use it until you review them.”
- “What Iris may do with”
- “Read and write”
- “Also makes changes. Asks you before it sends or deletes.”
- “Read only”
- “Looks things up. Can’t change anything.”
- “Use another account…”
- “Choose repositories…”
- “Turn off”
- “Only for Iris. The sign-in stays on MacBook Pro.”
- “Broken”
- “Replaced”
- “Sentry”
- “Linear”
- “Payments”
- “GitHub”
- “zio-314, only acme-app”
- “It takes the place of zio-314, which is off now.”
- “TurnedOff”
- “Menu”
- “Acme wiki”
- “Added”
- “Notion”
- “Payments wiki”
- “Loading”
- “Slow”
- “Empty”
- “Connectors”
- “With a connector, Iris can read and change things in services like GitHub and Linear.”
- “Mac mini is offline”
- “Wake it or turn it on. Then its connectors can be changed.”
- “Still waiting for MacBook Pro”
- “The sign-ins are kept there, so Sigo has to ask it.”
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
- “Now”
- “Add an index to the orders table”
- “Needs your answer”
- “Make the checkout page open faster”
- “Claude Code is finding what is slow”
- “Let two coupons work together”
- “Starts next”
- “Not started”
- “Remove the old payment code”
- “Done”
- “Fix Safari pay click”
- “Show the end date of coupons”
- “Show all 12”
- “Projects”
- “Payments v2”
- “M2.500 4.500h11v7h-11zM2.500 7h11”
- “Fix Safari pay click waits for your review”
- “Instant payouts”
- “M9 1.750L4 9h4l-1 5.250L12 7H8z”
- “Claude Code is checking the payout export”
- “Show all 11”
- “Where it runs”
- “Computer”
- “MacBook Pro”
- “Model”
- “Key rejected”
- “Replace key”
- “DeepSeek Chat”
- “How it works”
- “Asks you”
- “When unsure”
- “None”
- “GitHub, Linear, Sentry, Acme wiki”
- “Chat apps”
- “Telegram”
- “This Bot”
- “Pause”
- “Start fresh…”
- “Delete…”
- “Rules”
- “What you always want”
- “Memory”
- “What”
- “learned by itself”
- “Skills”
- “Team lint waits for you to read it”
- “What it can do step by step”
- “Routines”
- “What it does by itself”
- “Weekdays at 9:00”
- “Provider”
- “API key ••••4f2a · Ready”
- “DeepSeek”
- “Thinking”
- “Default”
- “Check Sentry for new errors”
- “Waits for a model”
- “Look into failed payouts”
- “Failed today, 8:52”
- “Tell me when CI fails”
- “Turned off, nothing to watch”
- “When another service calls it”
- “When CI fails in acme-app”
- “What Iris does at a set time, or when something happens.”
- “Notices”
- “Notify me about these”
- “Team lint”
- “Added 2m ago, not used yet”
- “Issue to pull request”
- “Turn a Linear issue into a pull request”
- “Sentry fix”
- “Fix an error and open a pull request”
- “Pull request check”
- “Compare a pull request with its issue”
- “Release notes”
- “Draft them from what was merged”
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
- “M20 6 9 17l-5-5”
- “While it is awake”
- “Cloud computer”
- “Codex”
- “Your plan”
- “API key”
- “Another model…”
- “Add provider…”
- “Met”
- “Not met”
- “M12 4a8 8 0 1 0 0 16 8 8 0 0 0 0-16”
- “Save”
- “On its way from MacBook Pro”
- “Removed by you”
- “See what it did”
- “Open terminal”
- “The pay button on the checkout page does not respond to clicks in Safari.”
- “Message Iris about this Task”
- “The pay window opens within 300 ms in Safari 17”
- “Chrome and Firefox behave as before”
- “It opens only once in Safari 16”
- “Waits for receipts-december.csv”
- “Iris gave it to Claude Code”
- “You asked Iris for it”
- “Z”
- “You accepted it”
- “Claude Code brought a result”
- “Claude Code is fixing Safari 16”
- “PR acceptance saw the pay window open twice in Safari 16”
- “Iris answered 3 requests”
- “Yes to pnpm test pay-safari. It only runs the tests of this Task.”
- “Claude Code made it work in Safari 17”
- “PAY-41 in Payments”
- “answers what it can judge and brings you the rest.”
- “Every time”
- “Every question of an agent comes to you.”
- “Merging into main”
- “Signing in, or a code for it”
- “Changing your live database”
- “answers your agents for you. The agent keeps your access; Sigo does not sandbox it.”
- “What Sigo makes sure of”
- “Add a skill”
- “Outside conversations”
- “Conversations”
- “Say what Iris is for”
- “Back to Tasks”
- “Back to Outside conversations”
- “Back to Skills”
- “Back to Asks you”
- “Back to About”
- “Back to Chat apps”
- “Back to Settings”
- “More for”
- “Iris runs no command and writes no file itself.”
- “Iris never allows an agent something from now on.”
- “Iris never stops a terminal you lent.”
- “Every answer Iris gives is listed in the conversation, with Correct.”
- “What Sigo cannot make sure of”
- “What an agent does with access it already has. It works as you, with your accounts. A guardrail sees only what the agent asks for.”
