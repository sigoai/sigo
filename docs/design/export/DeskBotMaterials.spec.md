<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · Bot home Materials (DeskBotMaterials)

- Source: [DeskBotMaterials.dc.html](../DeskBotMaterials.dc.html)
- Source hash: `sha256:e405e505e27820bf`
- Page title: Desktop · Bot home
- Group: Desktop / Web
- Preview size: 348 × 900
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `view` | enum | tasks / tasksEmpty / settings / settingsNew / routine / routineNew / rules / memory / skills / skill / skillUntrusted | "tasks" |
| `bare` | data | — | — |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| view=tasks / tasksEmpty | web | partial | 0 |
| view=rules / memory | web | partial | 0 |
| view=skill / skillUntrusted | web | partial | 0 |
| view=settings / settingsNew / routine / routineNew / skills | web | not-started | 0 |

State screenshots (run `pnpm design:render DeskBotMaterials` into `docs/design/export/DeskBotMaterials/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| view=tasks | dark | `DeskBotMaterials/view-tasks.dark.png` |
| view=tasks | light | `DeskBotMaterials/view-tasks.light.png` |
| view=tasksEmpty | dark | `DeskBotMaterials/view-tasksEmpty.dark.png` |
| view=tasksEmpty | light | `DeskBotMaterials/view-tasksEmpty.light.png` |
| view=rules | dark | `DeskBotMaterials/view-rules.dark.png` |
| view=rules | light | `DeskBotMaterials/view-rules.light.png` |
| view=memory | dark | `DeskBotMaterials/view-memory.dark.png` |
| view=memory | light | `DeskBotMaterials/view-memory.light.png` |
| view=skill | dark | `DeskBotMaterials/view-skill.dark.png` |
| view=skill | light | `DeskBotMaterials/view-skill.light.png` |
| view=skillUntrusted | dark | `DeskBotMaterials/view-skillUntrusted.dark.png` |
| view=skillUntrusted | light | `DeskBotMaterials/view-skillUntrusted.light.png` |
| view=settings | dark | `DeskBotMaterials/view-settings.dark.png` |
| view=settings | light | `DeskBotMaterials/view-settings.light.png` |
| view=settingsNew | dark | `DeskBotMaterials/view-settingsNew.dark.png` |
| view=settingsNew | light | `DeskBotMaterials/view-settingsNew.light.png` |
| view=routine | dark | `DeskBotMaterials/view-routine.dark.png` |
| view=routine | light | `DeskBotMaterials/view-routine.light.png` |
| view=routineNew | dark | `DeskBotMaterials/view-routineNew.dark.png` |
| view=routineNew | light | `DeskBotMaterials/view-routineNew.light.png` |
| view=skills | dark | `DeskBotMaterials/view-skills.dark.png` |
| view=skills | light | `DeskBotMaterials/view-skills.light.png` |

## Shared components

- **StateMark** (theme={{theme}}, state=working)

## Token

`--danger`, `--elevation-rest`, `--fg`, `--fg-diff-added`, `--fg-diff-removed`, `--fg-disabled`, `--fg-muted`, `--fg-on-primary`, `--fg-subtle`, `--fill-faint`, `--fill-hover`, `--fill-primary`, `--fill-regular`, `--fill-selected`, `--fill-switch-`, `--fill-switch-thumb`, `--font-sans`, `--line`, `--line-focus`, `--line-well`, `--radius-capsule`, `--radius-card`, `--radius-row`, `--status-attention`, `--surface-ground`, `--surface-pane`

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
    - if `{{add}}`
      - button type=“button” “Add…”
    - if `{{more}}`
      - button aria-label=“{{more}}” type=“button”
        - svg
  - if `{{sections}}`
    - each `{{sections}}` as `g`
      - section aria-label=“{{g.name}}”
        - if `{{g.name}}`
          - h3 “{{g.name}}”
          - if `{{g.action}}`
            - button type=“button” “{{g.action}}”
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
          - if `{{r.runs}}`
            - component **StateMark**
          - if `{{r.button}}`
            - button type=“button” “{{r.button}}”
          - if `{{r.toggle}}`
            - button role=“switch” aria-label=“{{r.name}}” aria-checked=“{{r.toggle.on}}” type=“button”
        - if `{{g.empty}}`
          - p “{{g.empty}}”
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
  - if `{{form}}`
    - if `{{form.warning}}`
      - p “Read this before Iris uses it”
      - p “You added it from a file. A skill can make Iris run commands.”
    - each `{{form.fields}}` as `f`
      - “{{f.name}}”
      - div role=“textbox” aria-label=“{{f.name}}” “{{f.text}}”
      - if `{{f.note}}` “{{f.note}}”
    - if `{{form.when}}`
      - “When”
      - button type=“button”
        - “{{form.when}}”
        - svg
    - if `{{form.lately}}`
      - section aria-label=“Lately”
        - h3 “Lately”
        - each `{{form.lately}}` as `r`
          - button type=“button”
            - “{{r.name}}”
            - “{{r.value}}”
    - if `{{form.buttons}}`
      - each `{{form.buttons}}` as `b`
        - button type=“button” “{{b.text}}”

## Copy

### Template

- “Iris”
- “Add…”
- “+{{r.diff.add}}”
- “−{{r.diff.del}}”
- “Needs you”
- “No tasks yet”
- “Tell Iris what to do. Each thing it takes on shows up here.”
- “Write to Iris”
- “Read this before Iris uses it”
- “You added it from a file. A skill can make Iris run commands.”
- “When”
- “Lately”

### Script (default data and state-switched copy)

- “Tasks”
- “Settings”
- “Needs you”
- “Add an index to the orders table”
- “SIDE-12 · 9m”
- “Working”
- “Make the checkout page open faster”
- “SIDE-13 · Claude Code”
- “Let two coupons work together”
- “SIDE-11 · Codex”
- “Planned”
- “Remove the old payment code”
- “SIDE-14”
- “Done”
- “Fix Safari pay click”
- “PAY-41 · 20m”
- “Show all 12”
- “Works with”
- “Codex”
- “Works on”
- “Cloud computer”
- “Routines”
- “Check Sentry for new errors”
- “Weekdays at 9:00”
- “Draft the release notes”
- “Fridays at 16:00”
- “Add…”
- “Tell Iris what to do and when, or add one here.”
- “What Iris knows”
- “Rules”
- “None yet”
- “Memory”
- “Empty”
- “Skills”
- “Takes Tasks from”
- “Side project”
- “Payments”
- “Agents it starts”
- “Answer their questions”
- “Permissions always come to you”
- “Team lint”
- “Added 2m ago, not used yet”
- “Review”
- “Issue to pull request”
- “Turn a Task into a pull request”
- “Sentry fix”
- “Fix an error and open a pull request”
- “Pull request check”
- “Compare a pull request with its Task”
- “Release notes”
- “Draft them from what was merged”
- “What it must and must not do.”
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
- “What to do”
- “Look at new Sentry errors in acme-app. Fix what is small, and make a Task for the rest.”
- “Today”
- “One new error, Codex is fixing it”
- “Yesterday”
- “Nothing new”
- “Wed”
- “Started late, at 14:30. The ChatGPT plan was used up.”
- “Start now”
- “Look at new Sentry errors and fix what is small”
- “Cancel”
- “Add”
- “When to use it”
- “Draft release notes from what was merged since the last version, grouped by area.”
- “Steps”
- “Run the team lint rules before a pull request is opened.”
- “Remove”
- “Let Iris use it”
- “New Routine”
- “Back to”
- “More for Iris”
- “More for”
