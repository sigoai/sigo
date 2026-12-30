<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# iOS · Chat view (IOSChat)

- Source: [IOSChat.dc.html](../IOSChat.dc.html)
- Source hash: `sha256:a06f2f84c1d3577d`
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
| `state` | enum | question / longOptions / many / several / longList / permission / panel / page / password / signIn / unsent / stopFailed / notSent / answeredElsewhere / next / home / working / steps / plan / agents / queued / result / blocks / typing / mention / commands / commandsMore / commandsFilter / commandsLoading / commandsNone / commandsFailed / codexCommands / codexSkills / image / attach / menu / settings / settingsModel / settingsEffort / older / loading / loadingLong / notStarted / unavailable / error / offline / largeText | "question" |
| `w` | data | — | — |
| `h` | data | — | — |
| `top` | data | — | — |
| `pane` | data | — | — |
| `fold` | data | — | — |
| `keys` | data | — | — |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| platform=ios, state=question / longOptions / many / several / permission / panel / password / signIn / answeredElsewhere | ios | partial | 0 |
| platform=ios, state=working / steps / blocks / result / typing / image | ios | partial | 1 |
| platform=ios, state=loading / loadingLong / notStarted / unavailable / error / offline | ios | partial | 0 |
| platform=ios, state=longList / page / unsent / stopFailed / notSent / home / plan / agents / queued / mention / commandsMore / older | ios | partial | 0 |
| platform=ios, state=attach | ios | partial | 0 |
| platform=ios, state=menu | ios | partial | 0 |
| platform=ios, state=settings / settingsModel / settingsEffort | ios | partial | 0 |
| platform=ios, state=next / largeText | ios | partial | 1 |
| platform=ios, state=commands / commandsFilter / commandsLoading / commandsNone / commandsFailed / codexCommands / codexSkills | ios | partial | 0 |
| platform=android, state=question / longOptions / working / menu / offline | android | partial | 0 |
| platform=android, state=result / next / notSent / largeText | android | partial | 2 |
| platform=android, state=many / several / longList / permission / panel / page / signIn / unsent / stopFailed / settings / settingsModel / settingsEffort / password | android | partial | 0 |
| platform=android, state=commands / commandsFilter / commandsFailed / codexSkills | android | partial | 0 |
| platform=android, state=answeredElsewhere / steps / blocks / typing / image / loading / notStarted / unavailable / error / home / plan / agents / queued / mention / commandsMore / older / commandsLoading / commandsNone / codexCommands | android | partial | 0 |
| platform=android, state=attach | android | partial | 0 |
| platform=android, state=loadingLong | android | partial | 0 |

State screenshots (run `pnpm design:render IOSChat` into `docs/design/export/IOSChat/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| platform=ios, state=question | dark | `IOSChat/platform-ios__state-question.dark.png` |
| platform=ios, state=question | light | `IOSChat/platform-ios__state-question.light.png` |
| platform=ios, state=longOptions | dark | `IOSChat/platform-ios__state-longOptions.dark.png` |
| platform=ios, state=longOptions | light | `IOSChat/platform-ios__state-longOptions.light.png` |
| platform=ios, state=many | dark | `IOSChat/platform-ios__state-many.dark.png` |
| platform=ios, state=many | light | `IOSChat/platform-ios__state-many.light.png` |
| platform=ios, state=several | dark | `IOSChat/platform-ios__state-several.dark.png` |
| platform=ios, state=several | light | `IOSChat/platform-ios__state-several.light.png` |
| platform=ios, state=permission | dark | `IOSChat/platform-ios__state-permission.dark.png` |
| platform=ios, state=permission | light | `IOSChat/platform-ios__state-permission.light.png` |
| platform=ios, state=panel | dark | `IOSChat/platform-ios__state-panel.dark.png` |
| platform=ios, state=panel | light | `IOSChat/platform-ios__state-panel.light.png` |
| platform=ios, state=password | dark | `IOSChat/platform-ios__state-password.dark.png` |
| platform=ios, state=password | light | `IOSChat/platform-ios__state-password.light.png` |
| platform=ios, state=signIn | dark | `IOSChat/platform-ios__state-signIn.dark.png` |
| platform=ios, state=signIn | light | `IOSChat/platform-ios__state-signIn.light.png` |
| platform=ios, state=answeredElsewhere | dark | `IOSChat/platform-ios__state-answeredElsewhere.dark.png` |
| platform=ios, state=answeredElsewhere | light | `IOSChat/platform-ios__state-answeredElsewhere.light.png` |
| platform=ios, state=working | dark | `IOSChat/platform-ios__state-working.dark.png` |
| platform=ios, state=working | light | `IOSChat/platform-ios__state-working.light.png` |
| platform=ios, state=steps | dark | `IOSChat/platform-ios__state-steps.dark.png` |
| platform=ios, state=steps | light | `IOSChat/platform-ios__state-steps.light.png` |
| platform=ios, state=blocks | dark | `IOSChat/platform-ios__state-blocks.dark.png` |
| platform=ios, state=blocks | light | `IOSChat/platform-ios__state-blocks.light.png` |
| platform=ios, state=result | dark | `IOSChat/platform-ios__state-result.dark.png` |
| platform=ios, state=result | light | `IOSChat/platform-ios__state-result.light.png` |
| platform=ios, state=typing | dark | `IOSChat/platform-ios__state-typing.dark.png` |
| platform=ios, state=typing | light | `IOSChat/platform-ios__state-typing.light.png` |
| platform=ios, state=image | dark | `IOSChat/platform-ios__state-image.dark.png` |
| platform=ios, state=image | light | `IOSChat/platform-ios__state-image.light.png` |
| platform=ios, state=loading | dark | `IOSChat/platform-ios__state-loading.dark.png` |
| platform=ios, state=loading | light | `IOSChat/platform-ios__state-loading.light.png` |
| platform=ios, state=loadingLong | dark | `IOSChat/platform-ios__state-loadingLong.dark.png` |
| platform=ios, state=loadingLong | light | `IOSChat/platform-ios__state-loadingLong.light.png` |
| platform=ios, state=notStarted | dark | `IOSChat/platform-ios__state-notStarted.dark.png` |
| platform=ios, state=notStarted | light | `IOSChat/platform-ios__state-notStarted.light.png` |
| platform=ios, state=unavailable | dark | `IOSChat/platform-ios__state-unavailable.dark.png` |
| platform=ios, state=unavailable | light | `IOSChat/platform-ios__state-unavailable.light.png` |
| platform=ios, state=error | dark | `IOSChat/platform-ios__state-error.dark.png` |
| platform=ios, state=error | light | `IOSChat/platform-ios__state-error.light.png` |
| platform=ios, state=offline | dark | `IOSChat/platform-ios__state-offline.dark.png` |
| platform=ios, state=offline | light | `IOSChat/platform-ios__state-offline.light.png` |
| platform=ios, state=longList | dark | `IOSChat/platform-ios__state-longList.dark.png` |
| platform=ios, state=longList | light | `IOSChat/platform-ios__state-longList.light.png` |
| platform=ios, state=page | dark | `IOSChat/platform-ios__state-page.dark.png` |
| platform=ios, state=page | light | `IOSChat/platform-ios__state-page.light.png` |
| platform=ios, state=unsent | dark | `IOSChat/platform-ios__state-unsent.dark.png` |
| platform=ios, state=unsent | light | `IOSChat/platform-ios__state-unsent.light.png` |
| platform=ios, state=stopFailed | dark | `IOSChat/platform-ios__state-stopFailed.dark.png` |
| platform=ios, state=stopFailed | light | `IOSChat/platform-ios__state-stopFailed.light.png` |
| platform=ios, state=notSent | dark | `IOSChat/platform-ios__state-notSent.dark.png` |
| platform=ios, state=notSent | light | `IOSChat/platform-ios__state-notSent.light.png` |
| platform=ios, state=home | dark | `IOSChat/platform-ios__state-home.dark.png` |
| platform=ios, state=home | light | `IOSChat/platform-ios__state-home.light.png` |
| platform=ios, state=plan | dark | `IOSChat/platform-ios__state-plan.dark.png` |
| platform=ios, state=plan | light | `IOSChat/platform-ios__state-plan.light.png` |
| platform=ios, state=agents | dark | `IOSChat/platform-ios__state-agents.dark.png` |
| platform=ios, state=agents | light | `IOSChat/platform-ios__state-agents.light.png` |
| platform=ios, state=queued | dark | `IOSChat/platform-ios__state-queued.dark.png` |
| platform=ios, state=queued | light | `IOSChat/platform-ios__state-queued.light.png` |
| platform=ios, state=mention | dark | `IOSChat/platform-ios__state-mention.dark.png` |
| platform=ios, state=mention | light | `IOSChat/platform-ios__state-mention.light.png` |
| platform=ios, state=commandsMore | dark | `IOSChat/platform-ios__state-commandsMore.dark.png` |
| platform=ios, state=commandsMore | light | `IOSChat/platform-ios__state-commandsMore.light.png` |
| platform=ios, state=older | dark | `IOSChat/platform-ios__state-older.dark.png` |
| platform=ios, state=older | light | `IOSChat/platform-ios__state-older.light.png` |
| platform=ios, state=attach | dark | `IOSChat/platform-ios__state-attach.dark.png` |
| platform=ios, state=attach | light | `IOSChat/platform-ios__state-attach.light.png` |
| platform=ios, state=menu | dark | `IOSChat/platform-ios__state-menu.dark.png` |
| platform=ios, state=menu | light | `IOSChat/platform-ios__state-menu.light.png` |
| platform=ios, state=settings | dark | `IOSChat/platform-ios__state-settings.dark.png` |
| platform=ios, state=settings | light | `IOSChat/platform-ios__state-settings.light.png` |
| platform=ios, state=settingsModel | dark | `IOSChat/platform-ios__state-settingsModel.dark.png` |
| platform=ios, state=settingsModel | light | `IOSChat/platform-ios__state-settingsModel.light.png` |
| platform=ios, state=settingsEffort | dark | `IOSChat/platform-ios__state-settingsEffort.dark.png` |
| platform=ios, state=settingsEffort | light | `IOSChat/platform-ios__state-settingsEffort.light.png` |
| platform=ios, state=next | dark | `IOSChat/platform-ios__state-next.dark.png` |
| platform=ios, state=next | light | `IOSChat/platform-ios__state-next.light.png` |
| platform=ios, state=largeText | dark | `IOSChat/platform-ios__state-largeText.dark.png` |
| platform=ios, state=largeText | light | `IOSChat/platform-ios__state-largeText.light.png` |
| platform=ios, state=commands | dark | `IOSChat/platform-ios__state-commands.dark.png` |
| platform=ios, state=commands | light | `IOSChat/platform-ios__state-commands.light.png` |
| platform=ios, state=commandsFilter | dark | `IOSChat/platform-ios__state-commandsFilter.dark.png` |
| platform=ios, state=commandsFilter | light | `IOSChat/platform-ios__state-commandsFilter.light.png` |
| platform=ios, state=commandsLoading | dark | `IOSChat/platform-ios__state-commandsLoading.dark.png` |
| platform=ios, state=commandsLoading | light | `IOSChat/platform-ios__state-commandsLoading.light.png` |
| platform=ios, state=commandsNone | dark | `IOSChat/platform-ios__state-commandsNone.dark.png` |
| platform=ios, state=commandsNone | light | `IOSChat/platform-ios__state-commandsNone.light.png` |
| platform=ios, state=commandsFailed | dark | `IOSChat/platform-ios__state-commandsFailed.dark.png` |
| platform=ios, state=commandsFailed | light | `IOSChat/platform-ios__state-commandsFailed.light.png` |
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
| platform=android, state=many | dark | `IOSChat/platform-android__state-many.dark.png` |
| platform=android, state=many | light | `IOSChat/platform-android__state-many.light.png` |
| platform=android, state=several | dark | `IOSChat/platform-android__state-several.dark.png` |
| platform=android, state=several | light | `IOSChat/platform-android__state-several.light.png` |
| platform=android, state=longList | dark | `IOSChat/platform-android__state-longList.dark.png` |
| platform=android, state=longList | light | `IOSChat/platform-android__state-longList.light.png` |
| platform=android, state=permission | dark | `IOSChat/platform-android__state-permission.dark.png` |
| platform=android, state=permission | light | `IOSChat/platform-android__state-permission.light.png` |
| platform=android, state=panel | dark | `IOSChat/platform-android__state-panel.dark.png` |
| platform=android, state=panel | light | `IOSChat/platform-android__state-panel.light.png` |
| platform=android, state=page | dark | `IOSChat/platform-android__state-page.dark.png` |
| platform=android, state=page | light | `IOSChat/platform-android__state-page.light.png` |
| platform=android, state=signIn | dark | `IOSChat/platform-android__state-signIn.dark.png` |
| platform=android, state=signIn | light | `IOSChat/platform-android__state-signIn.light.png` |
| platform=android, state=unsent | dark | `IOSChat/platform-android__state-unsent.dark.png` |
| platform=android, state=unsent | light | `IOSChat/platform-android__state-unsent.light.png` |
| platform=android, state=stopFailed | dark | `IOSChat/platform-android__state-stopFailed.dark.png` |
| platform=android, state=stopFailed | light | `IOSChat/platform-android__state-stopFailed.light.png` |
| platform=android, state=settings | dark | `IOSChat/platform-android__state-settings.dark.png` |
| platform=android, state=settings | light | `IOSChat/platform-android__state-settings.light.png` |
| platform=android, state=settingsModel | dark | `IOSChat/platform-android__state-settingsModel.dark.png` |
| platform=android, state=settingsModel | light | `IOSChat/platform-android__state-settingsModel.light.png` |
| platform=android, state=settingsEffort | dark | `IOSChat/platform-android__state-settingsEffort.dark.png` |
| platform=android, state=settingsEffort | light | `IOSChat/platform-android__state-settingsEffort.light.png` |
| platform=android, state=password | dark | `IOSChat/platform-android__state-password.dark.png` |
| platform=android, state=password | light | `IOSChat/platform-android__state-password.light.png` |
| platform=android, state=commands | dark | `IOSChat/platform-android__state-commands.dark.png` |
| platform=android, state=commands | light | `IOSChat/platform-android__state-commands.light.png` |
| platform=android, state=commandsFilter | dark | `IOSChat/platform-android__state-commandsFilter.dark.png` |
| platform=android, state=commandsFilter | light | `IOSChat/platform-android__state-commandsFilter.light.png` |
| platform=android, state=commandsFailed | dark | `IOSChat/platform-android__state-commandsFailed.dark.png` |
| platform=android, state=commandsFailed | light | `IOSChat/platform-android__state-commandsFailed.light.png` |
| platform=android, state=codexSkills | dark | `IOSChat/platform-android__state-codexSkills.dark.png` |
| platform=android, state=codexSkills | light | `IOSChat/platform-android__state-codexSkills.light.png` |
| platform=android, state=answeredElsewhere | dark | `IOSChat/platform-android__state-answeredElsewhere.dark.png` |
| platform=android, state=answeredElsewhere | light | `IOSChat/platform-android__state-answeredElsewhere.light.png` |
| platform=android, state=steps | dark | `IOSChat/platform-android__state-steps.dark.png` |
| platform=android, state=steps | light | `IOSChat/platform-android__state-steps.light.png` |
| platform=android, state=blocks | dark | `IOSChat/platform-android__state-blocks.dark.png` |
| platform=android, state=blocks | light | `IOSChat/platform-android__state-blocks.light.png` |
| platform=android, state=typing | dark | `IOSChat/platform-android__state-typing.dark.png` |
| platform=android, state=typing | light | `IOSChat/platform-android__state-typing.light.png` |
| platform=android, state=image | dark | `IOSChat/platform-android__state-image.dark.png` |
| platform=android, state=image | light | `IOSChat/platform-android__state-image.light.png` |
| platform=android, state=loading | dark | `IOSChat/platform-android__state-loading.dark.png` |
| platform=android, state=loading | light | `IOSChat/platform-android__state-loading.light.png` |
| platform=android, state=notStarted | dark | `IOSChat/platform-android__state-notStarted.dark.png` |
| platform=android, state=notStarted | light | `IOSChat/platform-android__state-notStarted.light.png` |
| platform=android, state=unavailable | dark | `IOSChat/platform-android__state-unavailable.dark.png` |
| platform=android, state=unavailable | light | `IOSChat/platform-android__state-unavailable.light.png` |
| platform=android, state=error | dark | `IOSChat/platform-android__state-error.dark.png` |
| platform=android, state=error | light | `IOSChat/platform-android__state-error.light.png` |
| platform=android, state=home | dark | `IOSChat/platform-android__state-home.dark.png` |
| platform=android, state=home | light | `IOSChat/platform-android__state-home.light.png` |
| platform=android, state=plan | dark | `IOSChat/platform-android__state-plan.dark.png` |
| platform=android, state=plan | light | `IOSChat/platform-android__state-plan.light.png` |
| platform=android, state=agents | dark | `IOSChat/platform-android__state-agents.dark.png` |
| platform=android, state=agents | light | `IOSChat/platform-android__state-agents.light.png` |
| platform=android, state=queued | dark | `IOSChat/platform-android__state-queued.dark.png` |
| platform=android, state=queued | light | `IOSChat/platform-android__state-queued.light.png` |
| platform=android, state=mention | dark | `IOSChat/platform-android__state-mention.dark.png` |
| platform=android, state=mention | light | `IOSChat/platform-android__state-mention.light.png` |
| platform=android, state=commandsMore | dark | `IOSChat/platform-android__state-commandsMore.dark.png` |
| platform=android, state=commandsMore | light | `IOSChat/platform-android__state-commandsMore.light.png` |
| platform=android, state=older | dark | `IOSChat/platform-android__state-older.dark.png` |
| platform=android, state=older | light | `IOSChat/platform-android__state-older.light.png` |
| platform=android, state=commandsLoading | dark | `IOSChat/platform-android__state-commandsLoading.dark.png` |
| platform=android, state=commandsLoading | light | `IOSChat/platform-android__state-commandsLoading.light.png` |
| platform=android, state=commandsNone | dark | `IOSChat/platform-android__state-commandsNone.dark.png` |
| platform=android, state=commandsNone | light | `IOSChat/platform-android__state-commandsNone.light.png` |
| platform=android, state=codexCommands | dark | `IOSChat/platform-android__state-codexCommands.dark.png` |
| platform=android, state=codexCommands | light | `IOSChat/platform-android__state-codexCommands.light.png` |
| platform=android, state=attach | dark | `IOSChat/platform-android__state-attach.dark.png` |
| platform=android, state=attach | light | `IOSChat/platform-android__state-attach.light.png` |
| platform=android, state=loadingLong | dark | `IOSChat/platform-android__state-loadingLong.dark.png` |
| platform=android, state=loadingLong | light | `IOSChat/platform-android__state-loadingLong.light.png` |

## Shared components

- **MarkIcon** (theme={{theme}}, platform={{platform}}, who={{who}}, size=28)
- **ChatPanel** (platform={{platform}}, theme={{theme}}, panel=whole, title={{whole.title}})
- **MarkIcon** (theme={{theme}}, platform={{platform}}, who=iris, size=30)
- **TabLight** (theme={{theme}}, count=62)
- **RequestCard** (platform={{platform}}, theme={{theme}}, request-mode={{request.mode}}, settled={{request.settled}}, question={{request.question}}, options={{request.options}}, keys={{keys}}, text-scale={{request.scale}})
- **ChatPanel** (platform={{platform}}, theme={{theme}}, panel={{panel}})
- **ChatLimits** (platform={{platform}}, theme={{theme}}, bare={{ true }}, reading={{sheet.limits}})

## Token

`--accent`, `--accent-dim`, `--danger`, `--elevation-overlay`, `--fg`, `--fg-diff-added`, `--fg-diff-removed`, `--fg-muted`, `--fg-on-accent-dim`, `--fg-on-primary`, `--fg-subtle`, `--fill-key`, `--fill-key-active`, `--fill-primary`, `--fill-regular`, `--fill-scrim`, `--fill-segment`, `--fill-segment-on`, `--fill-strong`, `--line`, `--line-control`, `--line-glass`, `--line-hair`, `--status-attention`, `--surface-canvas`, `--surface-card`, `--surface-card-plain`, `--surface-ground`, `--surface-modal`, `--surface-pane`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- header aria-label=“Navigation bar”
  - if `{{back}}`
    - a aria-label=“Back to Terminals” → IOSInbox
      - if `{{ios}}`
        - svg
      - if `{{android}}`
        - svg
  - if `{{listButton}}`
    - button aria-label=“{{listButton}}” type=“button”
      - svg
      - if `{{listWaits}}`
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
    - button role=“menuitem” type=“button”
      - svg
      - “Model and limits”
      - “Opus 5.6 · High”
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
        - div role=“status” “Loading earlier messages”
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
          - “{{b.live}}”
          - “{{b.time}}”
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
- if `{{whole}}`
  - component **ChatPanel**
- if `{{jump}}`
  - button type=“button”
    - “3 new messages”
    - svg
- if `{{next}}`
  - a aria-label=“Next, 2 left. Iris: Add an index to the orders table?” → IOSBotChat
    - component **MarkIcon**
    - “Next, 2 left”
    - “Add an index to the orders table?”
    - svg
- if `{{home}}`
  - a → IOSInbox “Back to Terminals”
- if `{{finished}}`
  - section aria-label=“Result”
    - h2 “Two wrong shortcuts are fixed”
    - p “Split left and Reopen closed tab now match the keymap.”
    - div role=“img” aria-label=“Screenshot of the two shortcuts”
      - each `{{shot}}` as `k`
        - “{{k.name}}”
        - “{{k.keys}}”
    - a aria-label=“2 files changed, 38 lines added, 12 removed. Show changes” → IOSChanges
      - “2 files changed”
      - “+38”
      - “−12”
      - svg
    - div role=“group” aria-label=“Next step”
      - button type=“button” “Change something…”
      - button type=“button” “Looks good”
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
            - “{{c.line}}”
- if `{{waits}}`
  - component **TabLight**
- if `{{speaks}}`
  - if `{{note}}`
    - section role=“status”
      - h2 “{{note.title}}”
      - p “{{note.text}}”
      - if `{{note.buttons}}`
        - each `{{note.buttons}}` as `b`
          - button type=“button” “{{b.text}}”
  - if `{{beside}}`
    - section aria-label=“Working”
      - each `{{beside}}` as `r`
        - button aria-expanded=“{{r.open}}” type=“button”
          - if `{{r.runs}}`
          - “{{r.name}}”
          - if `{{r.count}}` “{{r.count}}”
          - svg
        - each `{{r.items}}` as `k`
          - if `{{k.done}}`
            - svg role=“img” aria-label=“Done”
          - if `{{k.runs}}`
            - span role=“img” aria-label=“Working”
          - if `{{k.waits}}`
          - “{{k.text}}”
          - “{{k.note}}”
  - if `{{request}}`
    - component **RequestCard**
  - if `{{panel}}`
    - component **ChatPanel**
  - if `{{folded}}`
    - button aria-label=“Show the options” type=“button”
      - “{{folded}}”
      - svg
  - if `{{divider}}`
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
    - button aria-label=“{{sendLabel}}” type=“button”
      - “{{sendText}}”
      - svg
  - if `{{dictates}}`
    - button aria-label=“Dictate” type=“button”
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
- if `{{sheet}}`
  - section role=“dialog” aria-label=“{{sheet.title}}” aria-modal=“true”
    - header
      - if `{{sheet.back}}`
        - button aria-label=“Back” type=“button”
          - svg
      - h2 “{{sheet.title}}”
      - button aria-label=“Close” type=“button”
        - svg
    - div role=“{{sheet.role}}” aria-label=“{{sheet.title}}”
      - each `{{sheet.rows}}` as `o`
        - button role=“{{o.role}}” aria-checked=“{{o.checked}}” type=“button”
          - “{{o.name}}”
          - if `{{o.line}}` “{{o.line}}”
          - “{{o.value}}”
          - if `{{o.opens}}`
            - svg
          - if `{{o.on}}`
            - svg
    - p “{{sheet.note}}”
    - if `{{sheet.limits}}`
      - component **ChatLimits**

## Copy

### Template

- “Navigation bar”
- “Back to Terminals”
- “More”
- “View”
- “Chat”
- “Terminal”
- “Changes”
- “5 files”
- “Model and limits”
- “Opus 5.6 · High”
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
- “Loading the conversation”
- “Ideas”
- “3 new messages”
- “Next, 2 left. Iris: Add an index to the orders table?”
- “Next, 2 left”
- “Add an index to the orders table?”
- “Result”
- “Two wrong shortcuts are fixed”
- “Split left and Reopen closed tab now match the keymap.”
- “Screenshot of the two shortcuts”
- “2 files changed, 38 lines added, 12 removed. Show changes”
- “2 files changed”
- “+38”
- “−12”
- “Next step”
- “Change something…”
- “Looks good”
- “Try again”
- “Working”
- “Done”
- “Show the options”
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
- “Dictate”
- “Stop”
- “Back”
- “Close”

### Script (default data and state-switched copy)

- “ABC”
- “English”
- “M12 19V5M6 11l6-6 6 6”
- “M19 6v6H6M10 7.500 5.500 12l4.500 4.500”
- “SIGO-13 wrap-up”
- “Audit terminal shortcuts”
- “Translate checkout errors”
- “Computer slowdown check”
- “Metrics API”
- “Claude Code”
- “Review MR 769”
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
- “Translate every checkout error and check that no language wraps badly.”
- “All 14 languages are translated. Now I open the checkout in each of them.”
- “All four sub-tickets are merged and check passes.”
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
- “The other 44 already matched the keymap. Check passes.”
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
- “Still waiting for MacBook Pro”
- “It may be asleep or have a weak connection. The chat opens as soon as it replies.”
- “Back to Terminals”
- “The terminal has text that was not sent”
- ““also run the tests on Android””
- “Send mine instead”
- “Edit that text”
- “This conversation did not load”
- “Until it does, you see what the terminal shows.”
- “Try again”
- “vps-tokyo is offline”
- “Its agents keep running. Your message stays here until you can send it.”
- “Wait for Android. I will test it on a Pixel tonight: opening a terminal, turning the screen and typing.”
- “Use the same words as in @glos”
- “Compare it with the board, use $de”
- “Codex”
- “Antigravity”
- “Or your own words”
- “Or answer in your own words”
- “Type into this screen”
- “Try "fix lint errors"”
- “Message”
- “Make the list look like these”
- “Also count failed requests”
- “Also add it to the changelog when you are done”
- “Failed”
- “Model”
- “Opus 5.6”
- “Effort”
- “High”
- “Only for this conversation.”
- “Default (recommended)”
- “Opus 5.6 · For complex work and everyday tasks”
- “For complex work and everyday tasks”
- “Fable 5.2”
- “For your toughest challenges”
- “Sonnet 5.6”
- “Most efficient for simpler tasks”
- “Haiku 5.5”
- “Fastest for quick answers”
- “More models”
- “Only for this conversation. While”
- “works, it changes at the end of the turn.”
- “Low”
- “Quick, with minimal overhead”
- “Medium”
- “Balanced, with standard testing”
- “Comprehensive, with extensive testing”
- “Extra high”
- “Deeper reasoning than high”
- “Max”
- “Deepest reasoning”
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
- “/caveman:caveman”
- “Loading commands and skills”
- “No command or skill matches /dpl.”
- “Commands and skills did not load. Claude Code did not answer in time.”
- “Skills”
- “$caveman:caveman”
- “Hide the list”
- “Show the list, 2 more need you”
- “Plan”
- “Running the full check”
- “Merge SIGO-19 to SIGO-22”
- “Review the code and the spec”
- “Run the full check”
- “Tick acceptance in SIGO-13”
- “Explore: which screens have no Android test”
- “Review: read the pairing page again”
- “Files”
- “GLOSSARY.md”
- “Send”
- “Reopen closed tab”
