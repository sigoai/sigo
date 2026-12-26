<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · Bot session (DeskBotChat)

- Source: [DeskBotChat.dc.html](../DeskBotChat.dc.html)
- Source hash: `sha256:977e35c02128826b`
- Page title: Desktop · Bot session
- Group: Desktop / Web
- Preview size: 1440 × 900
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `platform` | enum | desktop / web | "desktop" |
| `state` | enum | permission / question / helper / routine / working / delivery / offline / outOfTime / noAgent / notInstalled / signIn / limitReached / loading / loadingLong / notLoaded / updateNeeded / deleted | "permission" |
| `panel` | enum | closed / tasks / settings | "closed" |
| `width` | enum | wide / narrow | "wide" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| platform=desktop, panel=closed, state=offline / outOfTime | desktop | partial | 0 |
| platform=desktop, panel=closed, state=notInstalled / signIn / limitReached | desktop | partial | 0 |
| platform=desktop, panel=closed, state=notLoaded / updateNeeded / deleted | desktop | partial | 0 |
| platform=desktop, panel=closed, state=permission / question / helper / routine / working / delivery / noAgent / loading / loadingLong, width=wide | desktop | not-started | 0 |
| platform=desktop, panel=tasks / settings, state=permission, width=wide / narrow | desktop | not-started | 0 |
| platform=web, panel=closed, state=offline / outOfTime | web | partial | 0 |
| platform=web, panel=closed, state=notInstalled / signIn / limitReached | web | partial | 0 |
| platform=web, panel=closed, state=notLoaded / updateNeeded / deleted | web | implemented | 0 |
| platform=web, panel=closed, state=permission / question / helper / routine / working / delivery / noAgent / loading / loadingLong, width=wide | web | not-started | 0 |
| platform=web, panel=tasks / settings, state=permission, width=wide / narrow | web | not-started | 0 |

State screenshots (run `pnpm design:render DeskBotChat` into `docs/design/export/DeskBotChat/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| platform=desktop, state=offline, panel=closed | dark | `DeskBotChat/platform-desktop__state-offline__panel-closed.dark.png` |
| platform=desktop, state=offline, panel=closed | light | `DeskBotChat/platform-desktop__state-offline__panel-closed.light.png` |
| platform=desktop, state=outOfTime, panel=closed | dark | `DeskBotChat/platform-desktop__state-outOfTime__panel-closed.dark.png` |
| platform=desktop, state=outOfTime, panel=closed | light | `DeskBotChat/platform-desktop__state-outOfTime__panel-closed.light.png` |
| platform=desktop, state=notInstalled, panel=closed | dark | `DeskBotChat/platform-desktop__state-notInstalled__panel-closed.dark.png` |
| platform=desktop, state=notInstalled, panel=closed | light | `DeskBotChat/platform-desktop__state-notInstalled__panel-closed.light.png` |
| platform=desktop, state=signIn, panel=closed | dark | `DeskBotChat/platform-desktop__state-signIn__panel-closed.dark.png` |
| platform=desktop, state=signIn, panel=closed | light | `DeskBotChat/platform-desktop__state-signIn__panel-closed.light.png` |
| platform=desktop, state=limitReached, panel=closed | dark | `DeskBotChat/platform-desktop__state-limitReached__panel-closed.dark.png` |
| platform=desktop, state=limitReached, panel=closed | light | `DeskBotChat/platform-desktop__state-limitReached__panel-closed.light.png` |
| platform=desktop, state=notLoaded, panel=closed | dark | `DeskBotChat/platform-desktop__state-notLoaded__panel-closed.dark.png` |
| platform=desktop, state=notLoaded, panel=closed | light | `DeskBotChat/platform-desktop__state-notLoaded__panel-closed.light.png` |
| platform=desktop, state=updateNeeded, panel=closed | dark | `DeskBotChat/platform-desktop__state-updateNeeded__panel-closed.dark.png` |
| platform=desktop, state=updateNeeded, panel=closed | light | `DeskBotChat/platform-desktop__state-updateNeeded__panel-closed.light.png` |
| platform=desktop, state=deleted, panel=closed | dark | `DeskBotChat/platform-desktop__state-deleted__panel-closed.dark.png` |
| platform=desktop, state=deleted, panel=closed | light | `DeskBotChat/platform-desktop__state-deleted__panel-closed.light.png` |
| platform=desktop, state=permission, panel=closed, width=wide | dark | `DeskBotChat/platform-desktop__state-permission__panel-closed__width-wide.dark.png` |
| platform=desktop, state=permission, panel=closed, width=wide | light | `DeskBotChat/platform-desktop__state-permission__panel-closed__width-wide.light.png` |
| platform=desktop, state=question, panel=closed, width=wide | dark | `DeskBotChat/platform-desktop__state-question__panel-closed__width-wide.dark.png` |
| platform=desktop, state=question, panel=closed, width=wide | light | `DeskBotChat/platform-desktop__state-question__panel-closed__width-wide.light.png` |
| platform=desktop, state=helper, panel=closed, width=wide | dark | `DeskBotChat/platform-desktop__state-helper__panel-closed__width-wide.dark.png` |
| platform=desktop, state=helper, panel=closed, width=wide | light | `DeskBotChat/platform-desktop__state-helper__panel-closed__width-wide.light.png` |
| platform=desktop, state=routine, panel=closed, width=wide | dark | `DeskBotChat/platform-desktop__state-routine__panel-closed__width-wide.dark.png` |
| platform=desktop, state=routine, panel=closed, width=wide | light | `DeskBotChat/platform-desktop__state-routine__panel-closed__width-wide.light.png` |
| platform=desktop, state=working, panel=closed, width=wide | dark | `DeskBotChat/platform-desktop__state-working__panel-closed__width-wide.dark.png` |
| platform=desktop, state=working, panel=closed, width=wide | light | `DeskBotChat/platform-desktop__state-working__panel-closed__width-wide.light.png` |
| platform=desktop, state=delivery, panel=closed, width=wide | dark | `DeskBotChat/platform-desktop__state-delivery__panel-closed__width-wide.dark.png` |
| platform=desktop, state=delivery, panel=closed, width=wide | light | `DeskBotChat/platform-desktop__state-delivery__panel-closed__width-wide.light.png` |
| platform=desktop, state=noAgent, panel=closed, width=wide | dark | `DeskBotChat/platform-desktop__state-noAgent__panel-closed__width-wide.dark.png` |
| platform=desktop, state=noAgent, panel=closed, width=wide | light | `DeskBotChat/platform-desktop__state-noAgent__panel-closed__width-wide.light.png` |
| platform=desktop, state=loading, panel=closed, width=wide | dark | `DeskBotChat/platform-desktop__state-loading__panel-closed__width-wide.dark.png` |
| platform=desktop, state=loading, panel=closed, width=wide | light | `DeskBotChat/platform-desktop__state-loading__panel-closed__width-wide.light.png` |
| platform=desktop, state=loadingLong, panel=closed, width=wide | dark | `DeskBotChat/platform-desktop__state-loadingLong__panel-closed__width-wide.dark.png` |
| platform=desktop, state=loadingLong, panel=closed, width=wide | light | `DeskBotChat/platform-desktop__state-loadingLong__panel-closed__width-wide.light.png` |
| platform=desktop, state=permission, panel=tasks, width=wide | dark | `DeskBotChat/platform-desktop__state-permission__panel-tasks__width-wide.dark.png` |
| platform=desktop, state=permission, panel=tasks, width=wide | light | `DeskBotChat/platform-desktop__state-permission__panel-tasks__width-wide.light.png` |
| platform=desktop, state=permission, panel=tasks, width=narrow | dark | `DeskBotChat/platform-desktop__state-permission__panel-tasks__width-narrow.dark.png` |
| platform=desktop, state=permission, panel=tasks, width=narrow | light | `DeskBotChat/platform-desktop__state-permission__panel-tasks__width-narrow.light.png` |
| platform=desktop, state=permission, panel=settings, width=wide | dark | `DeskBotChat/platform-desktop__state-permission__panel-settings__width-wide.dark.png` |
| platform=desktop, state=permission, panel=settings, width=wide | light | `DeskBotChat/platform-desktop__state-permission__panel-settings__width-wide.light.png` |
| platform=desktop, state=permission, panel=settings, width=narrow | dark | `DeskBotChat/platform-desktop__state-permission__panel-settings__width-narrow.dark.png` |
| platform=desktop, state=permission, panel=settings, width=narrow | light | `DeskBotChat/platform-desktop__state-permission__panel-settings__width-narrow.light.png` |
| platform=web, state=offline, panel=closed | dark | `DeskBotChat/platform-web__state-offline__panel-closed.dark.png` |
| platform=web, state=offline, panel=closed | light | `DeskBotChat/platform-web__state-offline__panel-closed.light.png` |
| platform=web, state=outOfTime, panel=closed | dark | `DeskBotChat/platform-web__state-outOfTime__panel-closed.dark.png` |
| platform=web, state=outOfTime, panel=closed | light | `DeskBotChat/platform-web__state-outOfTime__panel-closed.light.png` |
| platform=web, state=notInstalled, panel=closed | dark | `DeskBotChat/platform-web__state-notInstalled__panel-closed.dark.png` |
| platform=web, state=notInstalled, panel=closed | light | `DeskBotChat/platform-web__state-notInstalled__panel-closed.light.png` |
| platform=web, state=signIn, panel=closed | dark | `DeskBotChat/platform-web__state-signIn__panel-closed.dark.png` |
| platform=web, state=signIn, panel=closed | light | `DeskBotChat/platform-web__state-signIn__panel-closed.light.png` |
| platform=web, state=limitReached, panel=closed | dark | `DeskBotChat/platform-web__state-limitReached__panel-closed.dark.png` |
| platform=web, state=limitReached, panel=closed | light | `DeskBotChat/platform-web__state-limitReached__panel-closed.light.png` |
| platform=web, state=notLoaded, panel=closed | dark | `DeskBotChat/platform-web__state-notLoaded__panel-closed.dark.png` |
| platform=web, state=notLoaded, panel=closed | light | `DeskBotChat/platform-web__state-notLoaded__panel-closed.light.png` |
| platform=web, state=updateNeeded, panel=closed | dark | `DeskBotChat/platform-web__state-updateNeeded__panel-closed.dark.png` |
| platform=web, state=updateNeeded, panel=closed | light | `DeskBotChat/platform-web__state-updateNeeded__panel-closed.light.png` |
| platform=web, state=deleted, panel=closed | dark | `DeskBotChat/platform-web__state-deleted__panel-closed.dark.png` |
| platform=web, state=deleted, panel=closed | light | `DeskBotChat/platform-web__state-deleted__panel-closed.light.png` |
| platform=web, state=permission, panel=closed, width=wide | dark | `DeskBotChat/platform-web__state-permission__panel-closed__width-wide.dark.png` |
| platform=web, state=permission, panel=closed, width=wide | light | `DeskBotChat/platform-web__state-permission__panel-closed__width-wide.light.png` |
| platform=web, state=question, panel=closed, width=wide | dark | `DeskBotChat/platform-web__state-question__panel-closed__width-wide.dark.png` |
| platform=web, state=question, panel=closed, width=wide | light | `DeskBotChat/platform-web__state-question__panel-closed__width-wide.light.png` |
| platform=web, state=helper, panel=closed, width=wide | dark | `DeskBotChat/platform-web__state-helper__panel-closed__width-wide.dark.png` |
| platform=web, state=helper, panel=closed, width=wide | light | `DeskBotChat/platform-web__state-helper__panel-closed__width-wide.light.png` |
| platform=web, state=routine, panel=closed, width=wide | dark | `DeskBotChat/platform-web__state-routine__panel-closed__width-wide.dark.png` |
| platform=web, state=routine, panel=closed, width=wide | light | `DeskBotChat/platform-web__state-routine__panel-closed__width-wide.light.png` |
| platform=web, state=working, panel=closed, width=wide | dark | `DeskBotChat/platform-web__state-working__panel-closed__width-wide.dark.png` |
| platform=web, state=working, panel=closed, width=wide | light | `DeskBotChat/platform-web__state-working__panel-closed__width-wide.light.png` |
| platform=web, state=delivery, panel=closed, width=wide | dark | `DeskBotChat/platform-web__state-delivery__panel-closed__width-wide.dark.png` |
| platform=web, state=delivery, panel=closed, width=wide | light | `DeskBotChat/platform-web__state-delivery__panel-closed__width-wide.light.png` |
| platform=web, state=noAgent, panel=closed, width=wide | dark | `DeskBotChat/platform-web__state-noAgent__panel-closed__width-wide.dark.png` |
| platform=web, state=noAgent, panel=closed, width=wide | light | `DeskBotChat/platform-web__state-noAgent__panel-closed__width-wide.light.png` |
| platform=web, state=loading, panel=closed, width=wide | dark | `DeskBotChat/platform-web__state-loading__panel-closed__width-wide.dark.png` |
| platform=web, state=loading, panel=closed, width=wide | light | `DeskBotChat/platform-web__state-loading__panel-closed__width-wide.light.png` |
| platform=web, state=loadingLong, panel=closed, width=wide | dark | `DeskBotChat/platform-web__state-loadingLong__panel-closed__width-wide.dark.png` |
| platform=web, state=loadingLong, panel=closed, width=wide | light | `DeskBotChat/platform-web__state-loadingLong__panel-closed__width-wide.light.png` |
| platform=web, state=permission, panel=tasks, width=wide | dark | `DeskBotChat/platform-web__state-permission__panel-tasks__width-wide.dark.png` |
| platform=web, state=permission, panel=tasks, width=wide | light | `DeskBotChat/platform-web__state-permission__panel-tasks__width-wide.light.png` |
| platform=web, state=permission, panel=tasks, width=narrow | dark | `DeskBotChat/platform-web__state-permission__panel-tasks__width-narrow.dark.png` |
| platform=web, state=permission, panel=tasks, width=narrow | light | `DeskBotChat/platform-web__state-permission__panel-tasks__width-narrow.light.png` |
| platform=web, state=permission, panel=settings, width=wide | dark | `DeskBotChat/platform-web__state-permission__panel-settings__width-wide.dark.png` |
| platform=web, state=permission, panel=settings, width=wide | light | `DeskBotChat/platform-web__state-permission__panel-settings__width-wide.light.png` |
| platform=web, state=permission, panel=settings, width=narrow | dark | `DeskBotChat/platform-web__state-permission__panel-settings__width-narrow.dark.png` |
| platform=web, state=permission, panel=settings, width=narrow | light | `DeskBotChat/platform-web__state-permission__panel-settings__width-narrow.light.png` |

## Shared components

- **DeskShell** (width={{width}}, theme={{theme}}, platform={{platform}}, bots={{shellBots}}, bot-selected={{bot.name}}, offline-machine={{offlineMachine}}, inbox={{inbox}})
- **MarkIcon** (theme={{theme}}, platform=desk, who={{bot.who}}, size=18, quiet={{bot.quiet}})
- **ChatToolRow** (theme={{theme}}, kind=group, bare={{ true }}, words={{talk.work}})
- **BotDecisionCard** (theme={{theme}}, platform=desk, state=resolved, when=20m)
- **BotDecisionCard** (theme={{theme}}, platform=desk, state=open, focused={{talk.focused}})
- **MarkIcon** (theme={{theme}}, platform=desk, who={{h.who}}, size=16)
- **ModelNeededCard** (theme={{theme}}, kind={{agent}})
- **RequestCard** (platform=desk, theme={{theme}}, request-mode={{request.mode}}, asks={{request.asks}}, question={{request.question}}, about={{request.about}}, command={{request.command}}, options={{request.options}})
- **ChatComposer** (theme={{theme}}, bare={{ true }}, part=field, who={{bot.name}}, state={{field.state}}, text={{field.text}}, placeholder={{field.placeholder}}, off={{field.off}})
- **DeskBotMaterials** (theme={{theme}}, view={{home}}, bare={{ true }})

## Token

`--elevation-composer`, `--elevation-modal`, `--elevation-overlay`, `--fg`, `--fg-muted`, `--fg-on-primary`, `--fg-subtle`, `--fill-faint`, `--fill-hover`, `--fill-primary`, `--fill-regular`, `--fill-selected`, `--font-sans`, `--line`, `--line-hair`, `--line-overlay`, `--radius-bubble`, `--radius-capsule`, `--radius-card`, `--radius-panel`, `--radius-row`, `--surface-float`, `--surface-ground`, `--surface-pane`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- component **DeskShell**
- main aria-label=“{{bot.name}}”
  - header
    - component **MarkIcon**
    - h1 “{{bot.name}}”
    - “{{bot.place}}”
    - button aria-label=“{{panelLabel}}” aria-pressed=“{{panelOpen}}” type=“button” title=“{{panelLabel}} ⌥⌘B”
      - svg
  - if `{{talk}}`
    - p
      - “{{talk.when}}”
      - if `{{talk.why}}`
        - button type=“button” “{{talk.why}}”
    - if `{{talk.ask}}` “{{talk.ask}}”
    - p “{{talk.first}}”
    - component **ChatToolRow**
    - if `{{talk.settled}}`
      - component **BotDecisionCard**
    - if `{{talk.again}}` “{{talk.again}}”
    - if `{{talk.then}}`
      - p “{{talk.then}}”
    - if `{{talk.result}}`
      - component **BotDecisionCard**
    - if `{{talk.now}}`
      - div role=“status”
        - “{{talk.now}}”
        - “2m”
  - if `{{loading}}`
    - div aria-label=“Loading the conversation”
  - if `{{page}}`
    - div role=“status”
      - p “{{page.title}}”
      - p “{{page.body}}”
      - button type=“button” “{{page.button}}”
  - if `{{dock}}`
    - if `{{helpers}}`
      - section aria-label=“Helpers”
        - each `{{helpers}}` as `h`
          - button type=“button”
            - component **MarkIcon**
            - “{{h.task}}”
            - “{{h.time}}”
    - if `{{agent}}`
      - component **ModelNeededCard**
    - if `{{block}}`
      - section role=“status” aria-label=“{{block.title}}”
        - p “{{block.title}}”
        - p “{{block.body}}”
        - each `{{block.buttons}}` as `b`
          - button type=“button” “{{b.text}}”
    - if `{{request}}`
      - component **RequestCard**
    - if `{{line}}`
    - component **ChatComposer**
- if `{{veil}}`
- if `{{home}}`
  - component **DeskBotMaterials**

## Copy

### Template

- “{{panelLabel}} ⌥⌘B”
- “2m”
- “Loading the conversation”
- “Helpers”

### Script (default data and state-switched copy)

- “Sentry on-call”
- “Mac mini · offline”
- “Iris”
- “Cloud computer”
- “Today, 8:58”
- “People can’t pay in Safari. Can you look?”
- “I found it. Safari holds the click back until the payment window is ready.”
- “Read 12 files, edited 6 files, ran 9 commands”
- “The orders page takes a second to open. Can you find out why?”
- “It reads the whole orders table every time. An index fixes that: on staging it went from 1.2 s to 90 ms.”
- “Now make the checkout page open faster.”
- “Claude Code measures it in its own worktree. I will tell you when there is something to decide.”
- “Today, 9:00”
- “Check Sentry for new errors”
- “One new error since yesterday: 7C04, when a cart has no address. It is small, so Codex is fixing it.”
- “Read 4 files, ran 3 commands”
- “Reading what Claude Code measured”
- “Today, 8:31”
- “Watch checkout errors and fix what you can.”
- “I look every hour. Error 8F21 is new since this morning, and I am tracing it.”
- “Read 18 files, ran 6 commands”
- “It happens when a coupon is removed twice. I am writing a test for that first.”
- “Allow this command?”
- “Add an index to the orders table”
- “psql "$PROD_DATABASE_URL" -f migrations/0312_orders_idx.sql”
- “Yes, proceed”
- “Yes, and do not ask again for commands that start with psql”
- “No, and tell Codex what to do differently”
- “Fix only Safari this time, or both?”
- “Only Safari”
- “Both”
- “Chrome gets a Task of its own.”
- “Chrome fails now and then on the same page. This takes until tomorrow.”
- “Claude Code · Make the checkout page open faster”
- “Add a tool that measures how fast a page opens”
- “pnpm add -D web-vitals”
- “Yes”
- “Yes, and do not ask again for pnpm add”
- “No”
- “Make the checkout page open faster”
- “Let two coupons work together”
- “Fix error 7C04”
- “Mac mini is offline”
- “Sentry on-call goes on by itself when it is back.”
- “Move to the cloud…”
- “Today’s Cloud computer time is used up”
- “Iris goes on tomorrow at 8:00 by itself, or right now on this Mac.”
- “Move to this Mac”
- “See plans”
- “Still waiting for the Cloud computer”
- “It was asleep and is starting. This takes up to a minute.”
- “Try again”
- “This conversation did not load”
- “The Cloud computer did not reply. Iris may still be working.”
- “Update Sigo to talk to Iris”
- “The Cloud computer already has a newer version. Nothing is lost.”
- “Update Sigo”
- “Iris was deleted”
- “It was deleted on iPhone, together with this conversation. Its pull requests are still on GitHub.”
- “Close”
- “Mac mini”
- “Fix only Safari, or both?”
- “The Safari pay click is fixed”
- “Look at the coupon tests too”
- “Add the index in the evening, not now”
- “Or answer in your own words”
- “Hide Bot home”
- “Show Bot home”
