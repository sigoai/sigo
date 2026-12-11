<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · Bot session (DeskBotChat)

- Source: [DeskBotChat.dc.html](../DeskBotChat.dc.html)
- Source hash: `sha256:9441647d25701eb8`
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
| `panel` | enum | closed / tasks / library | "closed" |
| `env` | enum | online / localOffline / quotaExhausted | "online" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| platform=desktop, panel=closed / tasks / library, env=online | desktop | implemented | 0 |
| platform=desktop, panel=closed, env=localOffline / quotaExhausted | desktop | implemented | 0 |
| platform=web, panel=tasks, env=online | web | implemented | 0 |

State screenshots (run `pnpm design:render DeskBotChat` into `docs/design/export/DeskBotChat/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| platform=desktop, panel=closed, env=online | dark | `DeskBotChat/platform-desktop__panel-closed__env-online.dark.png` |
| platform=desktop, panel=closed, env=online | light | `DeskBotChat/platform-desktop__panel-closed__env-online.light.png` |
| platform=desktop, panel=tasks, env=online | dark | `DeskBotChat/platform-desktop__panel-tasks__env-online.dark.png` |
| platform=desktop, panel=tasks, env=online | light | `DeskBotChat/platform-desktop__panel-tasks__env-online.light.png` |
| platform=desktop, panel=library, env=online | dark | `DeskBotChat/platform-desktop__panel-library__env-online.dark.png` |
| platform=desktop, panel=library, env=online | light | `DeskBotChat/platform-desktop__panel-library__env-online.light.png` |
| platform=desktop, panel=closed, env=localOffline | dark | `DeskBotChat/platform-desktop__panel-closed__env-localOffline.dark.png` |
| platform=desktop, panel=closed, env=localOffline | light | `DeskBotChat/platform-desktop__panel-closed__env-localOffline.light.png` |
| platform=desktop, panel=closed, env=quotaExhausted | dark | `DeskBotChat/platform-desktop__panel-closed__env-quotaExhausted.dark.png` |
| platform=desktop, panel=closed, env=quotaExhausted | light | `DeskBotChat/platform-desktop__panel-closed__env-quotaExhausted.light.png` |
| platform=web, panel=tasks, env=online | dark | `DeskBotChat/platform-web__panel-tasks__env-online.dark.png` |
| platform=web, panel=tasks, env=online | light | `DeskBotChat/platform-web__panel-tasks__env-online.light.png` |

## Shared components

- **DeskShell** (theme={{theme}}, platform={{platform}}, bots={{shellBots}}, bot-selected=Iris)
- **BotDecisionCard** (theme={{theme}}, platform=desk, kind=delivery, state=open, preview=ready, task-id=ZIO-41)
- **BotDecisionCard** (theme={{theme}}, platform=desk, kind=guardrail, state=open)

## Token

`--accent`, `--elevation-rest`, `--elevation-sidebar`, `--fg`, `--fg-bot-1`, `--fg-muted`, `--fg-on-accent`, `--fg-on-primary`, `--fg-subtle`, `--fill-primary`, `--fill-regular`, `--fill-segment-on`, `--fill-strong`, `--font-mono`, `--font-sans`, `--line-hair`, `--radius-bubble`, `--radius-capsule`, `--radius-card`, `--radius-panel`, `--radius-tile`, `--status-active`, `--status-attention`, `--status-done`, `--status-idle`, `--surface-canvas`, `--surface-card`, `--surface-float`, `--surface-ground`, `--surface-vibrancy`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- component **DeskShell**
- main aria-label=“Iris session”
  - header
    - button aria-expanded=“{{panelOpen}}” type=“button”
      - svg
      - “Iris”
      - “{{pillNote}}”
    - button aria-label=“Home” aria-pressed=“{{panelOpen}}” type=“button”
      - svg
  - “Linear ENG-212: the pay button in Safari does nothing when clicked; please fix.”
  - p
    - “Got it, created task”
    - “ZIO-41”
    - “. Reproducing first, then fixing, and I will send the evidence with the fix.”
  - p “Fixed. Root cause: Safari click delay; switched to pointerup. The VoiceOver check has no automation, so please take a look.”
  - component **BotDecisionCard**
  - button aria-expanded=“false” type=“button”
    - “Worked 6m”
    - svg
  - p
    - “Also,”
    - “ZIO-43”
    - “index migration touches the production database, so your approval is needed under the guardrail:”
  - component **BotDecisionCard**
  - if `{{isOffline}}`
    - div role=“status”
      - “MacBook offline · 2 events queued; resumes when back online”
      - button type=“button” “Move to cloud”
  - if `{{isLocked}}`
    - section aria-label=“Iris paused”
      - svg
      - “Today’s cloud computer time is used up; Iris paused”
      - “New events are queued and resume at 8:00, or move Iris to this Mac now. History, tasks, delivery evidence and terminals stay viewable.”
      - button type=“button” “View plan”
      - button type=“button” “Move back to local”
  - if `{{hasInput}}`
    - button aria-label=“Add attachment” type=“button”
      - svg
    - label
      - “Message Iris”
      - textarea placeholder=“Assign work, ask a follow-up, or say a settings change”
    - button aria-label=“Hold to talk” type=“button”
      - svg
    - button aria-label=“Send” type=“button”
      - svg
  - if `{{hasPanel}}`
    - aside aria-label=“Iris home”
      - button aria-label=“Bot settings” type=“button”
        - svg
      - button aria-label=“Collapse home” type=“button”
        - svg
      - svg
      - h2 “Iris”
      - “{{homeStatus}}”
      - if `{{hasUsageHint}}` “12 min of cloud computer left today”
      - div role=“tablist” aria-label=“Home”
        - each `{{tabs}}` as `t`
          - button role=“tab” aria-selected=“{{t.selected}}” type=“button” “{{t.label}}”
      - if `{{isTasks}}`
        - each `{{taskGroups}}` as `g`
          - section aria-label=“{{g.label}}”
            - h3
              - “{{g.label}}”
              - “{{g.count}}”
            - each `{{g.items}}` as `i`
              - a
                - if `{{i.needs}}`
                  - svg
                - if `{{i.work}}`
                - if `{{i.wait}}`
                  - svg
                - if `{{i.plan}}`
                  - svg
                - “{{i.id}}”
                - “{{i.title}}”
                - if `{{i.hasTag}}` “{{i.tag}}”
        - a
          - svg
          - “Done 12”
          - svg
      - if `{{isLibrary}}`
        - section aria-label=“Delivery evidence”
          - h3 “Delivery evidence”
          - each `{{deliverables}}` as `d`
            - a
              - if `{{d.isPr}}`
                - svg
              - if `{{d.isShot}}`
                - svg
              - if `{{d.isPreview}}`
                - svg
              - “{{d.title}}”
              - “{{d.meta}}”
        - section aria-label=“Rules and memory”
          - h3 “Rules and memory”
          - each `{{docs}}` as `f`
            - a
              - svg
              - “{{f.name}}”
              - “{{f.meta}}”

## Copy

### Template

- “Iris session”
- “Iris”
- “Home”
- “Linear ENG-212: the pay button in Safari does nothing when clicked; please fix.”
- “Got it, created task”
- “ZIO-41”
- “. Reproducing first, then fixing, and I will send the evidence with the fix.”
- “Fixed. Root cause: Safari click delay; switched to pointerup. The VoiceOver check has no automation, so please take a look.”
- “Worked 6m”
- “Also,”
- “ZIO-43”
- “index migration touches the production database, so your approval is needed under the guardrail:”
- “MacBook offline · 2 events queued; resumes when back online”
- “Move to cloud”
- “Iris paused”
- “Today’s cloud computer time is used up; Iris paused”
- “New events are queued and resume at 8:00, or move Iris to this Mac now. History, tasks, delivery evidence and terminals stay viewable.”
- “View plan”
- “Move back to local”
- “Add attachment”
- “Message Iris”
- “Assign work, ask a follow-up, or say a settings change”
- “Hold to talk”
- “Send”
- “Iris home”
- “Bot settings”
- “Collapse home”
- “12 min of cloud computer left today”
- “Done 12”
- “Delivery evidence”
- “Rules and memory”

### Script (default data and state-switched copy)

- “M”
- “MacBook offline · 2 events queued”
- “Paused · cloud time used up today”
- “Local · offline”
- “Cloud computer · paused”
- “Cloud computer”
- “Tasks”
- “Library”
- “Needs you”
- “ZIO-41”
- “Fix Safari pay click”
- “To review”
- “ZIO-43”
- “Add index to orders table”
- “Guardrail”
- “In progress”
- “ZIO-45”
- “Checkout page first paint slow, 1.2s”
- “ZIO-40”
- “Coupon stacking rules”
- “Waiting CI”
- “Planned”
- “ZIO-46”
- “Retire legacy payment SDK”
- “PR #10812 fixes Safari pay click”
- “ZIO-41 · 18 min ago”
- “Live preview zio-41”
- “ZIO-41 · cloud computer”
- “QA screenshots (3), recording (1)”
- “PR #10806 coupon stacking”
- “ZIO-40 · yesterday”
- “SOUL.md”
- “Role and rules · you edited 3 days ago”
- “MEMORY.md”
- “Memory · Iris saved 2 notes today”
