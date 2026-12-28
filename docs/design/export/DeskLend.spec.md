<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · Lend a terminal (DeskLend)

- Source: [DeskLend.dc.html](../DeskLend.dc.html)
- Source hash: `sha256:ad7607e744bb5398`
- Page title: Desktop · Lend a terminal
- Group: Desktop / Web
- Preview size: 1440 × 900
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `platform` | enum | desktop / web | "desktop" |
| `state` | enum | rowMenu / titleMenu / confirm / neverAsks / cannot / justLent / lent / judging / needsYou / lentMenu / takenBack / offline / candidates / draft | "confirm" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| platform=desktop, state=rowMenu / titleMenu / confirm / neverAsks / cannot / justLent / lent / judging / needsYou / lentMenu / takenBack / offline / candidates / draft | desktop | partial | 0 |
| platform=web, state=rowMenu / titleMenu / confirm / neverAsks / cannot / justLent / lent / judging / needsYou / lentMenu / takenBack / offline / candidates / draft | web | partial | 0 |

State screenshots (run `pnpm design:render DeskLend` into `docs/design/export/DeskLend/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| platform=desktop, state=rowMenu | dark | `DeskLend/platform-desktop__state-rowMenu.dark.png` |
| platform=desktop, state=rowMenu | light | `DeskLend/platform-desktop__state-rowMenu.light.png` |
| platform=desktop, state=titleMenu | dark | `DeskLend/platform-desktop__state-titleMenu.dark.png` |
| platform=desktop, state=titleMenu | light | `DeskLend/platform-desktop__state-titleMenu.light.png` |
| platform=desktop, state=confirm | dark | `DeskLend/platform-desktop__state-confirm.dark.png` |
| platform=desktop, state=confirm | light | `DeskLend/platform-desktop__state-confirm.light.png` |
| platform=desktop, state=neverAsks | dark | `DeskLend/platform-desktop__state-neverAsks.dark.png` |
| platform=desktop, state=neverAsks | light | `DeskLend/platform-desktop__state-neverAsks.light.png` |
| platform=desktop, state=cannot | dark | `DeskLend/platform-desktop__state-cannot.dark.png` |
| platform=desktop, state=cannot | light | `DeskLend/platform-desktop__state-cannot.light.png` |
| platform=desktop, state=justLent | dark | `DeskLend/platform-desktop__state-justLent.dark.png` |
| platform=desktop, state=justLent | light | `DeskLend/platform-desktop__state-justLent.light.png` |
| platform=desktop, state=lent | dark | `DeskLend/platform-desktop__state-lent.dark.png` |
| platform=desktop, state=lent | light | `DeskLend/platform-desktop__state-lent.light.png` |
| platform=desktop, state=judging | dark | `DeskLend/platform-desktop__state-judging.dark.png` |
| platform=desktop, state=judging | light | `DeskLend/platform-desktop__state-judging.light.png` |
| platform=desktop, state=needsYou | dark | `DeskLend/platform-desktop__state-needsYou.dark.png` |
| platform=desktop, state=needsYou | light | `DeskLend/platform-desktop__state-needsYou.light.png` |
| platform=desktop, state=lentMenu | dark | `DeskLend/platform-desktop__state-lentMenu.dark.png` |
| platform=desktop, state=lentMenu | light | `DeskLend/platform-desktop__state-lentMenu.light.png` |
| platform=desktop, state=takenBack | dark | `DeskLend/platform-desktop__state-takenBack.dark.png` |
| platform=desktop, state=takenBack | light | `DeskLend/platform-desktop__state-takenBack.light.png` |
| platform=desktop, state=offline | dark | `DeskLend/platform-desktop__state-offline.dark.png` |
| platform=desktop, state=offline | light | `DeskLend/platform-desktop__state-offline.light.png` |
| platform=desktop, state=candidates | dark | `DeskLend/platform-desktop__state-candidates.dark.png` |
| platform=desktop, state=candidates | light | `DeskLend/platform-desktop__state-candidates.light.png` |
| platform=desktop, state=draft | dark | `DeskLend/platform-desktop__state-draft.dark.png` |
| platform=desktop, state=draft | light | `DeskLend/platform-desktop__state-draft.light.png` |
| platform=web, state=rowMenu | dark | `DeskLend/platform-web__state-rowMenu.dark.png` |
| platform=web, state=rowMenu | light | `DeskLend/platform-web__state-rowMenu.light.png` |
| platform=web, state=titleMenu | dark | `DeskLend/platform-web__state-titleMenu.dark.png` |
| platform=web, state=titleMenu | light | `DeskLend/platform-web__state-titleMenu.light.png` |
| platform=web, state=confirm | dark | `DeskLend/platform-web__state-confirm.dark.png` |
| platform=web, state=confirm | light | `DeskLend/platform-web__state-confirm.light.png` |
| platform=web, state=neverAsks | dark | `DeskLend/platform-web__state-neverAsks.dark.png` |
| platform=web, state=neverAsks | light | `DeskLend/platform-web__state-neverAsks.light.png` |
| platform=web, state=cannot | dark | `DeskLend/platform-web__state-cannot.dark.png` |
| platform=web, state=cannot | light | `DeskLend/platform-web__state-cannot.light.png` |
| platform=web, state=justLent | dark | `DeskLend/platform-web__state-justLent.dark.png` |
| platform=web, state=justLent | light | `DeskLend/platform-web__state-justLent.light.png` |
| platform=web, state=lent | dark | `DeskLend/platform-web__state-lent.dark.png` |
| platform=web, state=lent | light | `DeskLend/platform-web__state-lent.light.png` |
| platform=web, state=judging | dark | `DeskLend/platform-web__state-judging.dark.png` |
| platform=web, state=judging | light | `DeskLend/platform-web__state-judging.light.png` |
| platform=web, state=needsYou | dark | `DeskLend/platform-web__state-needsYou.dark.png` |
| platform=web, state=needsYou | light | `DeskLend/platform-web__state-needsYou.light.png` |
| platform=web, state=lentMenu | dark | `DeskLend/platform-web__state-lentMenu.dark.png` |
| platform=web, state=lentMenu | light | `DeskLend/platform-web__state-lentMenu.light.png` |
| platform=web, state=takenBack | dark | `DeskLend/platform-web__state-takenBack.dark.png` |
| platform=web, state=takenBack | light | `DeskLend/platform-web__state-takenBack.light.png` |
| platform=web, state=offline | dark | `DeskLend/platform-web__state-offline.dark.png` |
| platform=web, state=offline | light | `DeskLend/platform-web__state-offline.light.png` |
| platform=web, state=candidates | dark | `DeskLend/platform-web__state-candidates.dark.png` |
| platform=web, state=candidates | light | `DeskLend/platform-web__state-candidates.light.png` |
| platform=web, state=draft | dark | `DeskLend/platform-web__state-draft.dark.png` |
| platform=web, state=draft | light | `DeskLend/platform-web__state-draft.light.png` |

## Shared components

- **DeskShell** (theme={{theme}}, platform={{platform}}, bot-selected={{selected}}, pane-props={{paneProps}}, inbox={{inbox}}, toast={{toast}}, offline-machine={{offlineMachine}}, offline-for=offline for 2 minutes)
- **LendDialog** (theme={{theme}}, platform=desk, state={{dialog}})
- **MarkIcon** (theme={{theme}}, platform=desk, who=acceptance, size=18)
- **BotLendCard** (theme={{theme}}, platform=desk, state={{m.card}})
- **BotLendCard** (theme={{theme}}, platform=desk, state=candidates, bare={{ true }})
- **ChatComposer** (theme={{theme}}, bare={{ true }}, part=field, who=PR acceptance, state=idle, placeholder={{placeholder}})

## Token

`--elevation-composer`, `--fg`, `--fg-subtle`, `--fill-regular`, `--fill-scrim`, `--font-sans`, `--line`, `--line-hair`, `--radius-bubble`, `--radius-card`, `--radius-panel`, `--surface-float`, `--surface-ground`, `--surface-pane`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- component **DeskShell**
- if `{{dialog}}`
  - component **LendDialog**
- if `{{talk}}`
  - main aria-label=“PR acceptance”
    - header
      - component **MarkIcon**
      - h1 “PR acceptance”
      - “MacBook Pro”
    - “Today, 9:38”
    - each `{{talk}}` as `m`
      - if `{{m.mine}}` “{{m.mine}}”
      - if `{{m.bot}}`
        - p “{{m.bot}}”
      - if `{{m.card}}`
        - component **BotLendCard**
    - if `{{picks}}`
      - component **BotLendCard**
    - component **ChatComposer**

## Copy

### Template

- “PR acceptance”
- “MacBook Pro”
- “Today, 9:38”

### Script (default data and state-switched copy)

- “SIGO-13 wrap-up”
- “Take back”
- “Lend to a Bot (Offline)”
- “Lend to a Bot…”
- “> Finish the mobile sub-tickets and check them.”
- “SIGO-22 is merged”
- “pnpm check”
- “lint, types and 412 tests”
- “Computer offline”
- “This is how it looked 2 minutes ago. You can lend this terminal when MacBook Pro is back.”
- “PR acceptance is answering”
- “Lent to PR acceptance”
- “PR acceptance”
- “MacBook Pro”
- “PR acceptance looks after SIGO-13 wrap-up now”
- “Open conversation”
- “You took back SIGO-13 wrap-up. PR acceptance no longer types there.”
- “Keep an eye on the agent that finishes SIGO-13.”
- “I read the conversation. This is what I will check before I bring you the result. Change it if I got it wrong.”
- “Or answer in your own words”
- “Message PR acceptance”
