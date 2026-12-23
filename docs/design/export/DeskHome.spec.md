<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · Home (DeskHome)

- Source: [DeskHome.dc.html](../DeskHome.dc.html)
- Source hash: `sha256:6b21c1895f9ece50`
- Page title: Desktop · Home
- Group: Desktop / Web
- Preview size: 1440 × 900
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `state` | enum | needsYou / longOptions / guardrail / answered / answeredElsewhere / notSent / delivery / terminalOnly / writing / many / invitation / overQuota / accessRequest / transfer / explainerRequest / pastDue / result / update / calm / agents / target / offline / loading / firstUse / noAgent | "needsYou" |
| `width` | enum | wide / narrow | "wide" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| state=needsYou / longOptions / guardrail / answered / answeredElsewhere / notSent / terminalOnly / writing, width=wide | desktop | partial | 2 |
| state=delivery / many / invitation / overQuota / accessRequest / transfer / explainerRequest / pastDue, width=wide | desktop | not-started | 0 |
| state=result / calm / agents / target / offline / firstUse, width=wide | desktop | partial | 2 |
| state=update / loading / noAgent, width=wide | desktop | not-started | 0 |
| state=needsYou / calm, width=narrow | desktop | not-started | 0 |

State screenshots (run `pnpm design:render DeskHome` into `docs/design/export/DeskHome/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| state=needsYou, width=wide | dark | `DeskHome/state-needsYou__width-wide.dark.png` |
| state=needsYou, width=wide | light | `DeskHome/state-needsYou__width-wide.light.png` |
| state=longOptions, width=wide | dark | `DeskHome/state-longOptions__width-wide.dark.png` |
| state=longOptions, width=wide | light | `DeskHome/state-longOptions__width-wide.light.png` |
| state=guardrail, width=wide | dark | `DeskHome/state-guardrail__width-wide.dark.png` |
| state=guardrail, width=wide | light | `DeskHome/state-guardrail__width-wide.light.png` |
| state=answered, width=wide | dark | `DeskHome/state-answered__width-wide.dark.png` |
| state=answered, width=wide | light | `DeskHome/state-answered__width-wide.light.png` |
| state=answeredElsewhere, width=wide | dark | `DeskHome/state-answeredElsewhere__width-wide.dark.png` |
| state=answeredElsewhere, width=wide | light | `DeskHome/state-answeredElsewhere__width-wide.light.png` |
| state=notSent, width=wide | dark | `DeskHome/state-notSent__width-wide.dark.png` |
| state=notSent, width=wide | light | `DeskHome/state-notSent__width-wide.light.png` |
| state=terminalOnly, width=wide | dark | `DeskHome/state-terminalOnly__width-wide.dark.png` |
| state=terminalOnly, width=wide | light | `DeskHome/state-terminalOnly__width-wide.light.png` |
| state=writing, width=wide | dark | `DeskHome/state-writing__width-wide.dark.png` |
| state=writing, width=wide | light | `DeskHome/state-writing__width-wide.light.png` |
| state=delivery, width=wide | dark | `DeskHome/state-delivery__width-wide.dark.png` |
| state=delivery, width=wide | light | `DeskHome/state-delivery__width-wide.light.png` |
| state=many, width=wide | dark | `DeskHome/state-many__width-wide.dark.png` |
| state=many, width=wide | light | `DeskHome/state-many__width-wide.light.png` |
| state=invitation, width=wide | dark | `DeskHome/state-invitation__width-wide.dark.png` |
| state=invitation, width=wide | light | `DeskHome/state-invitation__width-wide.light.png` |
| state=overQuota, width=wide | dark | `DeskHome/state-overQuota__width-wide.dark.png` |
| state=overQuota, width=wide | light | `DeskHome/state-overQuota__width-wide.light.png` |
| state=accessRequest, width=wide | dark | `DeskHome/state-accessRequest__width-wide.dark.png` |
| state=accessRequest, width=wide | light | `DeskHome/state-accessRequest__width-wide.light.png` |
| state=transfer, width=wide | dark | `DeskHome/state-transfer__width-wide.dark.png` |
| state=transfer, width=wide | light | `DeskHome/state-transfer__width-wide.light.png` |
| state=explainerRequest, width=wide | dark | `DeskHome/state-explainerRequest__width-wide.dark.png` |
| state=explainerRequest, width=wide | light | `DeskHome/state-explainerRequest__width-wide.light.png` |
| state=pastDue, width=wide | dark | `DeskHome/state-pastDue__width-wide.dark.png` |
| state=pastDue, width=wide | light | `DeskHome/state-pastDue__width-wide.light.png` |
| state=result, width=wide | dark | `DeskHome/state-result__width-wide.dark.png` |
| state=result, width=wide | light | `DeskHome/state-result__width-wide.light.png` |
| state=calm, width=wide | dark | `DeskHome/state-calm__width-wide.dark.png` |
| state=calm, width=wide | light | `DeskHome/state-calm__width-wide.light.png` |
| state=agents, width=wide | dark | `DeskHome/state-agents__width-wide.dark.png` |
| state=agents, width=wide | light | `DeskHome/state-agents__width-wide.light.png` |
| state=target, width=wide | dark | `DeskHome/state-target__width-wide.dark.png` |
| state=target, width=wide | light | `DeskHome/state-target__width-wide.light.png` |
| state=offline, width=wide | dark | `DeskHome/state-offline__width-wide.dark.png` |
| state=offline, width=wide | light | `DeskHome/state-offline__width-wide.light.png` |
| state=firstUse, width=wide | dark | `DeskHome/state-firstUse__width-wide.dark.png` |
| state=firstUse, width=wide | light | `DeskHome/state-firstUse__width-wide.light.png` |
| state=update, width=wide | dark | `DeskHome/state-update__width-wide.dark.png` |
| state=update, width=wide | light | `DeskHome/state-update__width-wide.light.png` |
| state=loading, width=wide | dark | `DeskHome/state-loading__width-wide.dark.png` |
| state=loading, width=wide | light | `DeskHome/state-loading__width-wide.light.png` |
| state=noAgent, width=wide | dark | `DeskHome/state-noAgent__width-wide.dark.png` |
| state=noAgent, width=wide | light | `DeskHome/state-noAgent__width-wide.light.png` |
| state=needsYou, width=narrow | dark | `DeskHome/state-needsYou__width-narrow.dark.png` |
| state=needsYou, width=narrow | light | `DeskHome/state-needsYou__width-narrow.light.png` |
| state=calm, width=narrow | dark | `DeskHome/state-calm__width-narrow.dark.png` |
| state=calm, width=narrow | light | `DeskHome/state-calm__width-narrow.light.png` |

## Shared components

- **DeskShell** (theme={{theme}}, home=true, width={{width}}, bots={{bots}}, inbox={{inbox}}, offline-machine={{offlineMachine}}, work-empty={{workEmpty}}, toast={{toast}})

## Token

`--accent`, `--danger`, `--elevation-composer`, `--elevation-modal`, `--elevation-overlay`, `--elevation-rest`, `--fg`, `--fg-bot-1`, `--fg-bot-2`, `--fg-bot-3`, `--fg-bot-4`, `--fg-bot-5`, `--fg-diff-added`, `--fg-diff-removed`, `--fg-muted`, `--fg-on-popover`, `--fg-on-primary`, `--fg-subtle`, `--fg-terminal`, `--fill-faint`, `--fill-hover`, `--fill-primary`, `--fill-regular`, `--fill-selected`, `--fill-strong`, `--font-mono`, `--font-sans`, `--line`, `--line-focus`, `--line-hair`, `--line-overlay`, `--radius-capsule`, `--radius-card`, `--radius-inner`, `--radius-panel`, `--radius-row`, `--status-attention`, `--surface-float`, `--surface-ground`, `--surface-pane`, `--surface-popover`, `--surface-terminal`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- component **DeskShell**
- main aria-label=“Home”
  - h1 “{{title}}”
  - if `{{lead}}`
    - p “{{lead}}”
  - if `{{card}}`
    - each `{{under}}` as `u`
    - article aria-label=“{{card.name}}”
      - header
        - if `{{card.dots}}`
          - svg
        - if `{{card.img}}`
          - img
        - if `{{card.icon}}`
          - svg
        - if `{{card.letter}}` “{{card.letter}}”
        - “{{card.name}}”
        - if `{{card.guardrail}}`
          - svg
          - “Guardrail”
        - “{{card.place}}”
        - “{{card.time}}”
      - h2 “{{card.ask}}”
      - p “{{card.about}}”
      - if `{{card.command}}`
        - pre aria-label=“Will run” “{{card.command}}”
        - p “{{card.facts}}”
      - if `{{card.rows}}`
        - div role=“group” aria-label=“Options”
          - each `{{card.rows}}` as `o`
            - button type=“button”
              - “{{o.key}}”
              - “{{o.text}}”
      - if `{{card.problem}}`
        - p role=“status” “{{card.problem}}”
      - if `{{card.settled}}`
        - p role=“status”
          - “{{card.settled}}”
          - “{{card.settledWith}}”
      - if `{{card.open}}`
        - footer
          - span role=“group” aria-label=“{{card.group}}”
            - each `{{card.buttons}}` as `b`
              - button type=“button”
                - “{{b.text}}”
                - if `{{b.key}}` “{{b.key}}”
          - if `{{card.role}}`
            - button aria-label=“Role: {{card.role}}” type=“button”
              - “{{card.role}}”
              - svg
          - if `{{card.diff}}`
            - button aria-label=“View changes” type=“button”
              - “{{card.diff.files}}”
              - “+{{card.diff.added}}”
              - “−{{card.diff.removed}}”
          - each `{{card.quiet}}` as `q`
            - button type=“button” “{{q}}”
  - if `{{rest}}`
    - button aria-label=“Add image or file” type=“button”
      - svg
    - button aria-label=“What to work on” type=“button” “Hand something off, or paste a link”
    - button aria-label=“Runs in {{target}} on {{targetOn}}” aria-expanded=“{{targetOpen}}” type=“button”
      - if `{{targetIcon}}`
        - svg
      - “{{target}}”
      - “{{targetOn}}”
    - img title=“Claude Code”
    - button aria-label=“Start” type=“button” title=“Start”
      - svg
  - if `{{open}}`
    - label
      - “What to work on”
      - if `{{caret}}`
      - textarea placeholder=“Hand something off, or paste a link” “{{text}}”
    - button aria-label=“Add image or file” type=“button”
      - svg
    - button aria-label=“Runs in {{target}} on {{targetOn}}” aria-expanded=“{{targetOpen}}” type=“button”
      - if `{{targetIcon}}`
        - svg
      - “{{target}}”
      - “{{targetOn}}”
    - span role=“group” aria-label=“Agents”
      - each `{{agents}}` as `a`
        - button aria-label=“{{a.name}}” aria-pressed=“{{a.on}}” type=“button” title=“{{a.name}}”
          - img
    - “{{who}}”
    - button aria-label=“Start” type=“button” title=“Start”
      - svg
    - if `{{targetMenu}}`
      - div role=“menu” aria-label=“Where it runs”
        - each `{{targetMenu}}` as `t`
          - if `{{t.head}}`
            - svg
            - “{{t.head}}”
            - “{{t.note}}”
          - if `{{t.name}}`
            - button role=“menuitemradio” aria-checked=“{{t.on}}” type=“button”
              - “{{t.name}}”
              - if `{{t.checked}}`
                - svg
  - if `{{ideas}}`
    - each `{{ideas}}` as `i`
      - button type=“button” “{{i}}”
  - if `{{installs}}`
    - div role=“group” aria-label=“Agents”
      - each `{{installs}}` as `a`
        - img
        - “{{a.name}}”
        - “{{a.by}}”
        - button aria-label=“Install {{a.name}}” type=“button” “Install”
    - button type=“button” “Open a terminal instead”
  - if `{{running}}`
    - section aria-label=“In progress”
      - h2 “In progress”
      - each `{{running}}` as `r`
        - button type=“button”
          - if `{{r.dots}}`
            - svg
          - if `{{r.img}}`
            - img
          - if `{{r.icon}}`
            - svg
          - if `{{r.bone}}`
          - “{{r.name}}”
          - if `{{r.bone}}`
          - “{{r.line}}”
          - if `{{r.bone}}`
          - “{{r.place}}”
      - if `{{waitingFor}}`
        - div role=“status”
          - “{{waitingFor}}”
          - button type=“button” “Try again”
      - if `{{more}}`
        - button type=“button” “{{more}}”
  - if `{{answered}}`
    - div role=“status”
      - “Answered “Mark as unverified””
      - “SIGO-13 wrap-up”
      - button type=“button”
        - “Undo”
        - kbd “⌘Z”

## Copy

### Template

- “Home”
- “Guardrail”
- “Will run”
- “Options”
- “Role: {{card.role}}”
- “View changes”
- “+{{card.diff.added}}”
- “−{{card.diff.removed}}”
- “Add image or file”
- “What to work on”
- “Hand something off, or paste a link”
- “Runs in {{target}} on {{targetOn}}”
- “Claude Code”
- “Start”
- “Agents”
- “Where it runs”
- “Install {{a.name}}”
- “Install”
- “Open a terminal instead”
- “In progress”
- “Try again”
- “Answered “Mark as unverified””
- “SIGO-13 wrap-up”
- “Undo”
- “⌘Z”

### Script (default data and state-switched copy)

- “M”
- “Claude Code”
- “data:image/svg+xml;base64,PHN2ZyBoZWlnaHQ9IjFlbSIgc3R5bGU9ImZsZXg6bm9uZTtsaW5lLWhlaWdodDoxIiB2aWV3Qm94PSIwIDAgMjQgMjQiIHdpZHRoPSIxZW0iIHhtbG5zPSJodHRwOi8vd3d3LnczLm9yZy8yMDAwL3N2ZyI+PHRpdGxlPkNsYXVkZSBDb2RlPC90aXRsZT48cGF0aCBjbGlwLXJ1bGU9ImV2ZW5vZGQiIGQ9Ik0yMC45OTggMTAuOTQ5SDI0djMuMTAyaC0zdjMuMDI4aC0xLjQ4N1YyMEgxOHYtMi45MjFoLTEuNDg3VjIwSDE1di0yLjkyMUg5VjIwSDcuNDg4di0yLjkyMUg2VjIwSDQuNDg3di0yLjkyMUgzVjE0LjA1SDBWMTAuOTVoM1Y1aDE3Ljk5OHY1Ljk0OXpNNiAxMC45NDloMS40ODhWOC4xMDJINnYyLjg0N3ptMTAuNTEgMEgxOFY4LjEwMmgtMS40OXYyLjg0N3oiIGZpbGw9IiNEOTc3NTciIGZpbGwtcnVsZT0iZXZlbm9kZCI+PC9wYXRoPjwvc3ZnPg==”
- “Codex”
- “data:image/svg+xml;base64,PHN2ZyBoZWlnaHQ9IjFlbSIgc3R5bGU9ImZsZXg6bm9uZTtsaW5lLWhlaWdodDoxIiB2aWV3Qm94PSIyIDIgMjAgMjAiIHdpZHRoPSIxZW0iIHhtbG5zPSJodHRwOi8vd3d3LnczLm9yZy8yMDAwL3N2ZyI+PHRpdGxlPkNvZGV4PC90aXRsZT48cGF0aCBkPSJNOS4wNjQgMy4zNDRhNC41NzggNC41NzggMCAwMTIuMjg1LS4zMTJjMSAuMTE1IDEuODkxLjU0IDIuNjczIDEuMjc1LjAxLjAxLjAyNC4wMTcuMDM3LjAyMWEuMDkuMDkgMCAwMC4wNDMgMCA0LjU1IDQuNTUgMCAwMTMuMDQ2LjI3NWwuMDQ3LjAyMi4xMTYuMDU3YTQuNTgxIDQuNTgxIDAgMDEyLjE4OCAyLjM5OWMuMjA5LjUxLjMxMyAxLjA0MS4zMTUgMS41OTVhNC4yNCA0LjI0IDAgMDEtLjEzNCAxLjIyMy4xMjMuMTIzIDAgMDAuMDMuMTE1Yy41OTQuNjA3Ljk4OCAxLjMzIDEuMTgzIDIuMTcuMjg5IDEuNDI1LS4wMDcgMi43MS0uODg3IDMuODU0bC0uMTM2LjE2NmE0LjU0OCA0LjU0OCAwIDAxLTIuMjAxIDEuMzg4LjEyMy4xMjMgMCAwMC0uMDgxLjA3NmMtLjE5MS41NTEtLjM4MyAxLjAyMy0uNzQgMS40OTQtLjkgMS4xODctMi4yMjIgMS44NDYtMy43MTEgMS44MzgtMS4xODctLjAwNi0yLjIzOS0uNDQtMy4xNTctMS4zMDJhLjEwNy4xMDcgMCAwMC0uMTA1LS4wMjRjLS4zODguMTI1LS43OC4xNDMtMS4yMDQuMTM4YTQuNDQxIDQuNDQxIDAgMDEtMS45NDUtLjQ2NiA0LjU0NCA0LjU0NCAwIDAxLTEuNjEtMS4zMzVjLS4xNTItLjIwMi0uMzAzLS4zOTItLjQxNC0uNjE3YTUuODEgNS44MSAwIDAxLS4zNy0uOTYxIDQuNTgyIDQuNTgyIDAgMDEtLjAxNC0yLjI5OC4xMjQuMTI0IDAgMDAuMDA2LS4wNTYuMDg1LjA4NSAwIDAwLS4wMjctLjA0OCA0LjQ2NyA0LjQ2NyAwIDAxLTEuMDM0LTEuNjUxIDMuODk2IDMuODk2IDAgMDEtLjI1MS0xLjE5MiA1LjE4OSA1LjE4OSAwIDAxLjE0MS0xLjZjLjMzNy0xLjExMi45ODItMS45ODUgMS45MzMtMi42MTguMjEyLS4xNDEuNDEzLS4yNTEuNjAxLS4zMy4yMTUtLjA4OS40My0uMTY0LjY0Ni0uMjI3YS4wOTguMDk4IDAgMDAuMDY1LS4wNjYgNC41MSA0LjUxIDAgMDEuODI5LTEuNjE1IDQuNTM1IDQuNTM1IDAgMDExLjgzNy0xLjM4OHptMy40ODIgMTAuNTY1YS42MzcuNjM3IDAgMDAwIDEuMjcyaDMuNjM2YS42MzcuNjM3IDAgMTAwLTEuMjcyaC0zLjYzNnpNOC40NjIgOS4yM2EuNjM3LjYzNyAwIDAwLTEuMTA2LjYzMWwxLjI3MiAyLjIyNC0xLjI2NiAyLjEzNmEuNjM2LjYzNiAwIDEwMS4wOTUuNjQ5bDEuNDU0LTIuNDU1YS42MzYuNjM2IDAgMDAuMDA1LS42NEw4LjQ2MiA5LjIzeiIgZmlsbD0idXJsKCNsb2JlLWljb25zLWNvZGV4LV9SXzBfKSI+PC9wYXRoPjxkZWZzPjxsaW5lYXJHcmFkaWVudCBncmFkaWVudFVuaXRzPSJ1c2VyU3BhY2VPblVzZSIgaWQ9ImxvYmUtaWNvbnMtY29kZXgtX1JfMF8iIHgxPSIxMiIgeDI9IjEyIiB5MT0iMyIgeTI9IjIxIj48c3RvcCBzdG9wLWNvbG9yPSIjQjFBN0ZGIj48L3N0b3A+PHN0b3Agb2Zmc2V0PSIuNSIgc3RvcC1jb2xvcj0iIzdBOURGRiI+PC9zdG9wPjxzdG9wIG9mZnNldD0iMSIgc3RvcC1jb2xvcj0iIzM5NDFGRiI+PC9zdG9wPjwvbGluZWFyR3JhZGllbnQ+PC9kZWZzPjwvc3ZnPg==”
- “Antigravity”
- “data:image/svg+xml;base64,PHN2ZyBoZWlnaHQ9IjFlbSIgc3R5bGU9ImZsZXg6bm9uZTtsaW5lLWhlaWdodDoxIiB2aWV3Qm94PSIwIDAgMjQgMjQiIHdpZHRoPSIxZW0iIHhtbG5zPSJodHRwOi8vd3d3LnczLm9yZy8yMDAwL3N2ZyI+PHRpdGxlPkFudGlncmF2aXR5PC90aXRsZT48bWFzayBoZWlnaHQ9IjIzIiBpZD0ibG9iZS1pY29ucy1hbnRpZ3Jhdml0eS0wLV9SXzBfIiBtYXNrVW5pdHM9InVzZXJTcGFjZU9uVXNlIiB3aWR0aD0iMjQiIHg9IjAiIHk9IjEiPjxwYXRoIGQ9Ik0yMS43NTEgMjIuNjA3YzEuMzQgMS4wMDUgMy4zNS4zMzUgMS41MDgtMS41MDhDMTcuNzMgMTUuNzQgMTguOTA0IDEgMTIuMDM3IDEgNS4xNyAxIDYuMzQyIDE1Ljc0LjgxNSAyMS4xYy0yLjAxIDIuMDA5LjE2NyAyLjUxMSAxLjUwNyAxLjUwNiA1LjE5Mi0zLjUxNyA0Ljg1Ny05LjcxNCA5LjcxNS05LjcxNCA0Ljg1NyAwIDQuNTIyIDYuMTk3IDkuNzE0IDkuNzE1eiIgZmlsbD0iI2ZmZiI+PC9wYXRoPjwvbWFzaz48ZyBtYXNrPSJ1cmwoI2xvYmUtaWNvbnMtYW50aWdyYXZpdHktMC1fUl8wXykiPjxnIGZpbHRlcj0idXJsKCNsb2JlLWljb25zLWFudGlncmF2aXR5LTEtX1JfMF8pIj48cGF0aCBkPSJNLTEuMDE4LTMuOTkyYy0uNDA4IDMuNTkxIDIuNjg2IDYuODkgNi45MSA3LjM3IDQuMjI1LjQ4IDcuOTgtMi4wNDMgOC4zODctNS42MzMuNDA4LTMuNTktMi42ODYtNi44OS02LjkxLTcuMzctNC4yMjUtLjQ3OS03Ljk4IDIuMDQzLTguMzg3IDUuNjMzeiIgZmlsbD0iI0ZGRTQzMiI+PC9wYXRoPjwvZz48ZyBmaWx0ZXI9InVybCgjbG9iZS1pY29ucy1hbnRpZ3Jhdml0eS0yLV9SXzBfKSI+PHBhdGggZD0iTTE1LjI2OSA3Ljc0N2MxLjA1OCA0LjU1NyA1LjY5MSA3LjM3NCAxMC4zNDggNi4yOTMgNC42NTctMS4wODIgNy41NzUtNS42NTMgNi41MTYtMTAuMjEtMS4wNTgtNC41NTYtNS42OTEtNy4zNzQtMTAuMzQ4LTYuMjkyLTQuNjU3IDEuMDgyLTcuNTc1IDUuNjUzLTYuNTE2IDEwLjIxeiIgZmlsbD0iI0ZDNDEzRCI+PC9wYXRoPjwvZz48ZyBmaWx0ZXI9InVybCgjbG9iZS1pY29ucy1hbnRpZ3Jhdml0eS0zLV9SXzBfKSI+PHBhdGggZD0iTS0xMi40NDMgMTAuODA0YzEuMzM4IDQuNzAzIDcuMzYgNy4xMSAxMy40NTMgNS4zNzggNi4wOTItMS43MzMgOS45NDctNi45NSA4LjYxLTExLjY1MkM4LjI4Mi0uMTczIDIuMjYtMi41OC0zLjgzMy0uODQ4LTkuOTI1Ljg4NC0xMy43OCA2LjEtMTIuNDQzIDEwLjgwNHoiIGZpbGw9IiMwMEI5NUMiPjwvcGF0aD48L2c+PGcgZmlsdGVyPSJ1cmwoI2xvYmUtaWNvbnMtYW50aWdyYXZpdHktNC1fUl8wXykiPjxwYXRoIGQ9Ik0tMTIuNDQzIDEwLjgwNGMxLjMzOCA0LjcwMyA3LjM2IDcuMTEgMTMuNDUzIDUuMzc4IDYuMDkyLTEuNzMzIDkuOTQ3LTYuOTUgOC42MS0xMS42NTJDOC4yODItLjE3MyAyLjI2LTIuNTgtMy44MzMtLjg0OC05LjkyNS44ODQtMTMuNzggNi4xLTEyLjQ0MyAxMC44MDR6IiBmaWxsPSIjMDBCOTVDIj48L3BhdGg+PC9nPjxnIGZpbHRlcj0idXJsKCNsb2JlLWljb25zLWFudGlncmF2aXR5LTUtX1JfMF8pIj48cGF0aCBkPSJNLTcuNjA4IDE0LjcwM2MzLjM1MiAzLjQyNCA5LjEyNiAzLjIwOCAxMi44OTYtLjQ4MyAzLjc3LTMuNjkgNC4xMDgtOS40NTkuNzU2LTEyLjg4M0MyLjY5LTIuMDg3LTMuMDgzLTEuODcxLTYuODUzIDEuODJjLTMuNzcgMy42OS00LjEwOCA5LjQ1OC0uNzU1IDEyLjg4M3oiIGZpbGw9IiMwMEI5NUMiPjwvcGF0aD48L2c+PGcgZmlsdGVyPSJ1cmwoI2xvYmUtaWNvbnMtYW50aWdyYXZpdHktNi1fUl8wXykiPjxwYXRoIGQ9Ik05LjkzMiAyNy42MTdjMS4wNCA0LjQ4MiA1LjM4NCA3LjMwMyA5LjcgNi4zIDQuMzE2LTEuMDAyIDYuOTcxLTUuNDQ4IDUuOTMtOS45My0xLjA0LTQuNDgzLTUuMzg0LTcuMzA0LTkuNy02LjMwMS00LjMxNiAxLjAwMi02Ljk3MSA1LjQ0OC01LjkzIDkuOTN6IiBmaWxsPSIjMzE4NkZGIj48L3BhdGg+PC9nPjxnIGZpbHRlcj0idXJsKCNsb2JlLWljb25zLWFudGlncmF2aXR5LTctX1JfMF8pIj48cGF0aCBkPSJNMi41NzItOC4xODVDLjM5Mi0zLjMyOSAyLjc3OCAyLjQ3MiA3LjkgNC43NzFjNS4xMjIgMi4zIDExLjA0Mi4yMjcgMTMuMjIyLTQuNjMgMi4xOC00Ljg1NS0uMjA1LTEwLjY1Ni01LjMyNy0xMi45NTUtNS4xMjItMi4zLTExLjA0Mi0uMjI3LTEzLjIyMiA0LjYzeiIgZmlsbD0iI0ZCQkMwNCI+PC9wYXRoPjwvZz48ZyBmaWx0ZXI9InVybCgjbG9iZS1pY29ucy1hbnRpZ3Jhdml0eS04LV9SXzBfKSI+PHBhdGggZD0iTS0zLjI2NyAzOC42ODZjLTUuMjc3LTIuMDcyIDMuNzQyLTE5LjExNyA1Ljk4NC0yNC44MyAyLjI0My01LjcxMiA4LjM0LTguNjY0IDEzLjYxNi02LjU5MiA1LjI3OCAyLjA3MSAxMS41MzMgMTMuNDgyIDkuMjkgMTkuMTk1LTIuMjQyIDUuNzEzLTIzLjYxMyAxNC4yOTgtMjguODkgMTIuMjI3eiIgZmlsbD0iIzMxODZGRiI+PC9wYXRoPjwvZz48ZyBmaWx0ZXI9InVybCgjbG9iZS1pY29ucy1hbnRpZ3Jhdml0eS05LV9SXzBfKSI+PHBhdGggZD0iTTI4LjcxIDE3LjQ3MWMtMS40MTMgMS42NDktNS4xLjgwOC04LjIzNi0xLjg3OC0zLjEzNS0yLjY4Ny00LjUzMS02LjIwMS0zLjExOC03Ljg1IDEuNDEyLTEuNjQ5IDUuMS0uODA4IDguMjM1IDEuODc4czQuNTMyIDYuMiAzLjExOSA3Ljg1eiIgZmlsbD0iIzc0OUJGRiI+PC9wYXRoPjwvZz48ZyBmaWx0ZXI9InVybCgjbG9iZS1pY29ucy1hbnRpZ3Jhdml0eS0xMC1fUl8wXykiPjxwYXRoIGQ9Ik0xOC4xNjMgOS4wNzdjNS44MSAzLjkzIDEyLjUwMiA0LjE5IDE0Ljk0Ni41NzcgMi40NDMtMy42MTItLjI4Ny05LjcyNy02LjA5OC0xMy42NTgtNS44MS0zLjkzMS0xMi41MDItNC4xOS0xNC45NDYtLjU3Ny0yLjQ0MyAzLjYxMi4yODcgOS43MjcgNi4wOTggMTMuNjU4eiIgZmlsbD0iI0ZDNDEzRCI+PC9wYXRoPjwvZz48ZyBmaWx0ZXI9InVybCgjbG9iZS1pY29ucy1hbnRpZ3Jhdml0eS0xMS1fUl8wXykiPjxwYXRoIGQ9Ik0tLjkxNSAyLjY4NGMtMS40NCAzLjQ3My0uOTcgNi45NjcgMS4wNSA3LjgwNCAyLjAyLjgzNyA0LjgyNC0xLjMgNi4yNjQtNC43NzIgMS40NC0zLjQ3My45Ny02Ljk2Ny0xLjA1LTcuODA0LTIuMDItLjgzNy00LjgyNCAxLjMtNi4yNjQgNC43NzJ6IiBmaWxsPSIjRkZFRTQ4Ij48L3BhdGg+PC9nPjwvZz48ZGVmcz48ZmlsdGVyIGNvbG9yLWludGVycG9sYXRpb24tZmlsdGVycz0ic1JHQiIgZmlsdGVyVW5pdHM9InVzZXJTcGFjZU9uVXNlIiBoZWlnaHQ9IjE3LjU4NyIgaWQ9ImxvYmUtaWNvbnMtYW50aWdyYXZpdHktMS1fUl8wXyIgd2lkdGg9IjE5LjgzOCIgeD0iLTMuMjg4IiB5PSItMTEuOTE3Ij48ZmVGbG9vZCBmbG9vZC1vcGFjaXR5PSIwIiByZXN1bHQ9IkJhY2tncm91bmRJbWFnZUZpeCI+PC9mZUZsb29kPjxmZUJsZW5kIGluPSJTb3VyY2VHcmFwaGljIiBpbjI9IkJhY2tncm91bmRJbWFnZUZpeCIgcmVzdWx0PSJzaGFwZSI+PC9mZUJsZW5kPjxmZUdhdXNzaWFuQmx1ciByZXN1bHQ9ImVmZmVjdDFfZm9yZWdyb3VuZEJsdXJfOTc3XzExNSIgc3RkRGV2aWF0aW9uPSIxLjExNyI+PC9mZUdhdXNzaWFuQmx1cj48L2ZpbHRlcj48ZmlsdGVyIGNvbG9yLWludGVycG9sYXRpb24tZmlsdGVycz0ic1JHQiIgZmlsdGVyVW5pdHM9InVzZXJTcGFjZU9uVXNlIiBoZWlnaHQ9IjM4LjU2NSIgaWQ9ImxvYmUtaWNvbnMtYW50aWdyYXZpdHktMi1fUl8wXyIgd2lkdGg9IjM4LjkiIHg9IjQuMjUxIiB5PSItMTMuNDkzIj48ZmVGbG9vZCBmbG9vZC1vcGFjaXR5PSIwIiByZXN1bHQ9IkJhY2tncm91bmRJbWFnZUZpeCI+PC9mZUZsb29kPjxmZUJsZW5kIGluPSJTb3VyY2VHcmFwaGljIiBpbjI9IkJhY2tncm91bmRJbWFnZUZpeCIgcmVzdWx0PSJzaGFwZSI+PC9mZUJsZW5kPjxmZUdhdXNzaWFuQmx1ciByZXN1bHQ9ImVmZmVjdDFfZm9yZWdyb3VuZEJsdXJfOTc3XzExNSIgc3RkRGV2aWF0aW9uPSI1LjQiPjwvZmVHYXVzc2lhbkJsdXI+PC9maWx0ZXI+PGZpbHRlciBjb2xvci1pbnRlcnBvbGF0aW9uLWZpbHRlcnM9InNSR0IiIGZpbHRlclVuaXRzPSJ1c2VyU3BhY2VPblVzZSIgaGVpZ2h0PSIzNi41MTciIGlkPSJsb2JlLWljb25zLWFudGlncmF2aXR5LTMtX1JfMF8iIHdpZHRoPSI0MC45NTUiIHg9Ii0yMS44ODkiIHk9Ii0xMC41OTIiPjxmZUZsb29kIGZsb29kLW9wYWNpdHk9IjAiIHJlc3VsdD0iQmFja2dyb3VuZEltYWdlRml4Ij48L2ZlRmxvb2Q+PGZlQmxlbmQgaW49IlNvdXJjZUdyYXBoaWMiIGluMj0iQmFja2dyb3VuZEltYWdlRml4IiByZXN1bHQ9InNoYXBlIj48L2ZlQmxlbmQ+PGZlR2F1c3NpYW5CbHVyIHJlc3VsdD0iZWZmZWN0MV9mb3JlZ3JvdW5kQmx1cl85NzdfMTE1IiBzdGREZXZpYXRpb249IjQuNTkxIj48L2ZlR2F1c3NpYW5CbHVyPjwvZmlsdGVyPjxmaWx0ZXIgY29sb3ItaW50ZXJwb2xhdGlvbi1maWx0ZXJzPSJzUkdCIiBmaWx0ZXJVbml0cz0idXNlclNwYWNlT25Vc2UiIGhlaWdodD0iMzYuNTE3IiBpZD0ibG9iZS1pY29ucy1hbnRpZ3Jhdml0eS00LV9SXzBfIiB3aWR0aD0iNDAuOTU1IiB4PSItMjEuODg5IiB5PSItMTAuNTkyIj48ZmVGbG9vZCBmbG9vZC1vcGFjaXR5PSIwIiByZXN1bHQ9IkJhY2tncm91bmRJbWFnZUZpeCI+PC9mZUZsb29kPjxmZUJsZW5kIGluPSJTb3VyY2VHcmFwaGljIiBpbjI9IkJhY2tncm91bmRJbWFnZUZpeCIgcmVzdWx0PSJzaGFwZSI+PC9mZUJsZW5kPjxmZUdhdXNzaWFuQmx1ciByZXN1bHQ9ImVmZmVjdDFfZm9yZWdyb3VuZEJsdXJfOTc3XzExNSIgc3RkRGV2aWF0aW9uPSI0LjU5MSI+PC9mZUdhdXNzaWFuQmx1cj48L2ZpbHRlcj48ZmlsdGVyIGNvbG9yLWludGVycG9sYXRpb24tZmlsdGVycz0ic1JHQiIgZmlsdGVyVW5pdHM9InVzZXJTcGFjZU9uVXNlIiBoZWlnaHQ9IjM2LjU5NSIgaWQ9ImxvYmUtaWNvbnMtYW50aWdyYXZpdHktNS1fUl8wXyIgd2lkdGg9IjM2LjYzMiIgeD0iLTE5LjA5OSIgeT0iLTEwLjI3OCI+PGZlRmxvb2QgZmxvb2Qtb3BhY2l0eT0iMCIgcmVzdWx0PSJCYWNrZ3JvdW5kSW1hZ2VGaXgiPjwvZmVGbG9vZD48ZmVCbGVuZCBpbj0iU291cmNlR3JhcGhpYyIgaW4yPSJCYWNrZ3JvdW5kSW1hZ2VGaXgiIHJlc3VsdD0ic2hhcGUiPjwvZmVCbGVuZD48ZmVHYXVzc2lhbkJsdXIgcmVzdWx0PSJlZmZlY3QxX2ZvcmVncm91bmRCbHVyXzk3N18xMTUiIHN0ZERldmlhdGlvbj0iNC41OTEiPjwvZmVHYXVzc2lhbkJsdXI+PC9maWx0ZXI+PGZpbHRlciBjb2xvci1pbnRlcnBvbGF0aW9uLWZpbHRlcnM9InNSR0IiIGZpbHRlclVuaXRzPSJ1c2VyU3BhY2VPblVzZSIgaGVpZ2h0PSIzNC4wODciIGlkPSJsb2JlLWljb25zLWFudGlncmF2aXR5LTYtX1JfMF8iIHdpZHRoPSIzMy41MzMiIHg9Ii45ODEiIHk9IjguNzU4Ij48ZmVGbG9vZCBmbG9vZC1vcGFjaXR5PSIwIiByZXN1bHQ9IkJhY2tncm91bmRJbWFnZUZpeCI+PC9mZUZsb29kPjxmZUJsZW5kIGluPSJTb3VyY2VHcmFwaGljIiBpbjI9IkJhY2tncm91bmRJbWFnZUZpeCIgcmVzdWx0PSJzaGFwZSI+PC9mZUJsZW5kPjxmZUdhdXNzaWFuQmx1ciByZXN1bHQ9ImVmZmVjdDFfZm9yZWdyb3VuZEJsdXJfOTc3XzExNSIgc3RkRGV2aWF0aW9uPSI0LjM2MyI+PC9mZUdhdXNzaWFuQmx1cj48L2ZpbHRlcj48ZmlsdGVyIGNvbG9yLWludGVycG9sYXRpb24tZmlsdGVycz0ic1JHQiIgZmlsdGVyVW5pdHM9InVzZXJTcGFjZU9uVXNlIiBoZWlnaHQ9IjM1LjI3NiIgaWQ9ImxvYmUtaWNvbnMtYW50aWdyYXZpdHktNy1fUl8wXyIgd2lkdGg9IjM1Ljk3OCIgeD0iLTYuMTQzIiB5PSItMjEuNjU5Ij48ZmVGbG9vZCBmbG9vZC1vcGFjaXR5PSIwIiByZXN1bHQ9IkJhY2tncm91bmRJbWFnZUZpeCI+PC9mZUZsb29kPjxmZUJsZW5kIGluPSJTb3VyY2VHcmFwaGljIiBpbjI9IkJhY2tncm91bmRJbWFnZUZpeCIgcmVzdWx0PSJzaGFwZSI+PC9mZUJsZW5kPjxmZUdhdXNzaWFuQmx1ciByZXN1bHQ9ImVmZmVjdDFfZm9yZWdyb3VuZEJsdXJfOTc3XzExNSIgc3RkRGV2aWF0aW9uPSIzLjk1NCI+PC9mZUdhdXNzaWFuQmx1cj48L2ZpbHRlcj48ZmlsdGVyIGNvbG9yLWludGVycG9sYXRpb24tZmlsdGVycz0ic1JHQiIgZmlsdGVyVW5pdHM9InVzZXJTcGFjZU9uVXNlIiBoZWlnaHQ9IjQ2LjUyMyIgaWQ9ImxvYmUtaWNvbnMtYW50aWdyYXZpdHktOC1fUl8wXyIgd2lkdGg9IjQ1LjExNCIgeD0iLTExLjk2IiB5PSItLjQ2Ij48ZmVGbG9vZCBmbG9vZC1vcGFjaXR5PSIwIiByZXN1bHQ9IkJhY2tncm91bmRJbWFnZUZpeCI+PC9mZUZsb29kPjxmZUJsZW5kIGluPSJTb3VyY2VHcmFwaGljIiBpbjI9IkJhY2tncm91bmRJbWFnZUZpeCIgcmVzdWx0PSJzaGFwZSI+PC9mZUJsZW5kPjxmZUdhdXNzaWFuQmx1ciByZXN1bHQ9ImVmZmVjdDFfZm9yZWdyb3VuZEJsdXJfOTc3XzExNSIgc3RkRGV2aWF0aW9uPSIzLjUzMSI+PC9mZUdhdXNzaWFuQmx1cj48L2ZpbHRlcj48ZmlsdGVyIGNvbG9yLWludGVycG9sYXRpb24tZmlsdGVycz0ic1JHQiIgZmlsdGVyVW5pdHM9InVzZXJTcGFjZU9uVXNlIiBoZWlnaHQ9IjI0LjA1NCIgaWQ9ImxvYmUtaWNvbnMtYW50aWdyYXZpdHktOS1fUl8wXyIgd2lkdGg9IjI1LjA5NCIgeD0iMTAuNDg1IiB5PSIuNTgiPjxmZUZsb29kIGZsb29kLW9wYWNpdHk9IjAiIHJlc3VsdD0iQmFja2dyb3VuZEltYWdlRml4Ij48L2ZlRmxvb2Q+PGZlQmxlbmQgaW49IlNvdXJjZUdyYXBoaWMiIGluMj0iQmFja2dyb3VuZEltYWdlRml4IiByZXN1bHQ9InNoYXBlIj48L2ZlQmxlbmQ+PGZlR2F1c3NpYW5CbHVyIHJlc3VsdD0iZWZmZWN0MV9mb3JlZ3JvdW5kQmx1cl85NzdfMTE1IiBzdGREZXZpYXRpb249IjMuMTU5Ij48L2ZlR2F1c3NpYW5CbHVyPjwvZmlsdGVyPjxmaWx0ZXIgY29sb3ItaW50ZXJwb2xhdGlvbi1maWx0ZXJzPSJzUkdCIiBmaWx0ZXJVbml0cz0idXNlclNwYWNlT25Vc2UiIGhlaWdodD0iMzAuMDA3IiBpZD0ibG9iZS1pY29ucy1hbnRpZ3Jhdml0eS0xMC1fUl8wXyIgd2lkdGg9IjMzLjUwOCIgeD0iNS44MzMiIHk9Ii0xMi40NjciPjxmZUZsb29kIGZsb29kLW9wYWNpdHk9IjAiIHJlc3VsdD0iQmFja2dyb3VuZEltYWdlRml4Ij48L2ZlRmxvb2Q+PGZlQmxlbmQgaW49IlNvdXJjZUdyYXBoaWMiIGluMj0iQmFja2dyb3VuZEltYWdlRml4IiByZXN1bHQ9InNoYXBlIj48L2ZlQmxlbmQ+PGZlR2F1c3NpYW5CbHVyIHJlc3VsdD0iZWZmZWN0MV9mb3JlZ3JvdW5kQmx1cl85NzdfMTE1IiBzdGREZXZpYXRpb249IjIuNjY5Ij48L2ZlR2F1c3NpYW5CbHVyPjwvZmlsdGVyPjxmaWx0ZXIgY29sb3ItaW50ZXJwb2xhdGlvbi1maWx0ZXJzPSJzUkdCIiBmaWx0ZXJVbml0cz0idXNlclNwYWNlT25Vc2UiIGhlaWdodD0iMjYuMTUxIiBpZD0ibG9iZS1pY29ucy1hbnRpZ3Jhdml0eS0xMS1fUl8wXyIgd2lkdGg9IjIyLjE5NCIgeD0iLTguMzU1IiB5PSItOC44NzYiPjxmZUZsb29kIGZsb29kLW9wYWNpdHk9IjAiIHJlc3VsdD0iQmFja2dyb3VuZEltYWdlRml4Ij48L2ZlRmxvb2Q+PGZlQmxlbmQgaW49IlNvdXJjZUdyYXBoaWMiIGluMj0iQmFja2dyb3VuZEltYWdlRml4IiByZXN1bHQ9InNoYXBlIj48L2ZlQmxlbmQ+PGZlR2F1c3NpYW5CbHVyIHJlc3VsdD0iZWZmZWN0MV9mb3JlZ3JvdW5kQmx1cl85NzdfMTE1IiBzdGREZXZpYXRpb249IjMuMzAzIj48L2ZlR2F1c3NpYW5CbHVyPjwvZmlsdGVyPjwvZGVmcz48L3N2Zz4=”
- “Shell”
- “M5 5h14a1 1 0 0 1 1 1v10H4V6a1 1 0 0 1 1-1zM2 19h20”
- “M4 8h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2zM17.500 12.500h.01”
- “M4 4h16a1 1 0 0 1 1 1v5a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1zM4 13h16a1 1 0 0 1 1 1v5a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1v-5a1 1 0 0 1 1-1zM7 7.500h.01M7 16.500h.01”
- “SIGO-13 wrap-up”
- “sigo · MacBook Pro”
- “Mark the Android items as unverified and move on to done?”
- “All four sub-tickets are merged and check passes. Android was only tested up to the pairing page.”
- “Iris”
- “Cloud computer”
- “Add an index to the orders table?”
- “Production writes need your approval.”
- “psql "$PROD_DATABASE_URL" -f migrations/0312_orders_idx.sql”
- “Lock under 2 s expected · passed on staging”
- “Approve”
- “Decline with note…”
- “Mark as unverified”
- “Wait for Android”
- “Move the workspace sync contract to version 3 and migrate old data”
- “edgex-web · MacBook Pro”
- “The old records have no time zone. Read them as UTC, or as the time zone of the computer that wrote them?”
- “Read them as UTC”
- “Use the computer’s”
- “Answered on iPhone”
- “· Mark as unverified”
- “The Safari pay click is fixed”
- “Safari 17, Chrome and Firefox pass. VoiceOver needs your check.”
- “Review”
- “Later”
- “Audit terminal shortcuts”
- “Two shortcuts differ from the keymap. Which one is right?”
- “Change the app to match the keymap, as the docs say”
- “Change the keymap to match the app, because people already use it”
- “Computer slowdown check”
- “Waiting for an answer in the terminal”
- “Reading powermetrics needs sudo.”
- “Open”
- “Not sent. The Cloud computer did not answer.”
- “Leen”
- “Workspace”
- “Join Payments?”
- “Leen invited you as a Member. You will see its Tasks, Projects and Documents.”
- “Join”
- “Decline”
- “Free includes one shared Workspace, and you are already in Design Crit.”
- “Upgrade to join”
- “M4 6h16a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1zM3 10h18”
- “Sigo Pro”
- “Your plan”
- “Your card was declined”
- “Pro stays on until Dec 29. Then two Bots pause.”
- “Update payment”
- “Ken”
- “Design Crit”
- “Let Ken into Design Crit?”
- “Ken opened a link to a Task and asked to join.”
- “Member”
- “Ana”
- “Take over Design Crit?”
- “Ana wants you to be its Owner.”
- “Explainer”
- “Let Leen read “How a terminal reaches your phone”?”
- “It is private. Leen would be able to read it and add comments.”
- “Allow”
- “Two wrong shortcuts are fixed”
- “Split left, and reopen closed tab. The other 44 already matched the keymap.”
- “Open a pull request”
- “Explain it to me”
- “Leen is now the Owner of Side project”
- “It runs on Leen’s plan. You stay a Member and keep your access.”
- “Got it”
- “Options”
- “Actions”
- “MacBook Pro”
- “Mac mini”
- “Review MR 769”
- “Reading src/routes/orders.ts”
- “Sentry on-call”
- “Tracing checkout error 8F21”
- “Metrics API”
- “cargo test --package api”
- “vps-tokyo is offline”
- “Its agents keep running.”
- “Shorten the release notes and translate them for the store”
- “Writing docs/releases/0.2.0.md”
- “Mac Studio”
- “Nightly regression”
- “Make the sidebar remember which folders are open”
- “Which agent do you want to start with?”
- “What should we work on?”
- “things need you”
- “It works in your folders on this computer. You can add the others later.”
- “Anthropic”
- “OpenAI”
- “Google”
- “Mac mini and vps-tokyo have not answered yet.”
- “Three try it, you keep one”
- “Fix the failing check”
- “Explain this repo to me”
- “Try it with three agents”
