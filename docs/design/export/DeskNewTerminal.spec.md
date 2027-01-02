<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · New terminal (DeskNewTerminal)

- Source: [DeskNewTerminal.dc.html](../DeskNewTerminal.dc.html)
- Source hash: `sha256:ead004924286680e`
- Page title: Desktop · New terminal
- Group: Desktop / Web
- Preview size: 1440 × 900
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `state` | enum | ready / where / options / notInstalled / starting / failed | "ready" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| state=ready / where / options / notInstalled / starting / failed | desktop | partial | 2 |

State screenshots (run `pnpm design:render DeskNewTerminal` into `docs/design/export/DeskNewTerminal/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| state=ready | dark | `DeskNewTerminal/state-ready.dark.png` |
| state=ready | light | `DeskNewTerminal/state-ready.light.png` |
| state=where | dark | `DeskNewTerminal/state-where.dark.png` |
| state=where | light | `DeskNewTerminal/state-where.light.png` |
| state=options | dark | `DeskNewTerminal/state-options.dark.png` |
| state=options | light | `DeskNewTerminal/state-options.light.png` |
| state=notInstalled | dark | `DeskNewTerminal/state-notInstalled.dark.png` |
| state=notInstalled | light | `DeskNewTerminal/state-notInstalled.light.png` |
| state=starting | dark | `DeskNewTerminal/state-starting.dark.png` |
| state=starting | light | `DeskNewTerminal/state-starting.light.png` |
| state=failed | dark | `DeskNewTerminal/state-failed.dark.png` |
| state=failed | light | `DeskNewTerminal/state-failed.light.png` |

## Shared components

- **DeskShell** (theme={{theme}})
- **MarkIcon** (theme={{theme}}, platform=desk, who={{a.who}}, size=20, quiet={{a.off}})

## Token

`--danger`, `--elevation-modal`, `--elevation-overlay`, `--fg`, `--fg-disabled`, `--fg-muted`, `--fg-on-danger`, `--fg-on-popover`, `--fg-on-primary`, `--fg-subtle`, `--fill-faint`, `--fill-hover`, `--fill-primary`, `--fill-regular`, `--fill-scrim`, `--fill-selected`, `--fill-strong`, `--font-mono`, `--font-sans`, `--line`, `--line-focus`, `--line-overlay`, `--line-overlay-divider`, `--line-well`, `--radius-capsule`, `--radius-card`, `--radius-inner`, `--radius-panel`, `--radius-row`, `--surface-float`, `--surface-ground`, `--surface-popover`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- component **DeskShell**
- section role=“dialog” aria-label=“New terminal” aria-modal=“true”
  - h2 “New terminal”
  - “Start”
  - div role=“radiogroup”
    - each `{{agents}}` as `a`
      - button role=“radio” aria-checked=“{{a.on}}” type=“button”
        - component **MarkIcon**
        - “{{a.name}}”
  - if `{{missing}}`
    - p “{{missing}}”
  - “Where”
  - button aria-expanded=“{{whereOpen}}” type=“button”
    - svg
    - “{{space}}”
    - “{{on}}”
    - svg
  - if `{{problem}}`
    - p role=“alert” “{{problem}}”
  - if `{{menu}}`
    - div role=“menu” aria-label=“Where it runs”
      - each `{{menu}}` as `m`
        - if `{{m.head}}`
          - svg
          - “{{m.head}}”
          - “{{m.note}}”
        - if `{{m.sep}}`
          - div role=“separator”
        - if `{{m.name}}`
          - button role=“{{m.role}}” aria-checked=“{{m.checked}}” type=“button”
            - if `{{m.icon}}`
              - svg
            - “{{m.name}}”
            - if `{{m.isChecked}}`
              - svg
  - button aria-expanded=“{{hasOptions}}” type=“button”
    - svg
    - “Options”
  - if `{{hasOptions}}`
    - label “Name”
    - input placeholder=“{{namePlaceholder}}”
    - label “Command”
    - input
    - “Show it”
    - div role=“radiogroup”
      - button role=“radio” aria-checked=“true” type=“button” “On its own”
      - button role=“radio” aria-checked=“false” type=“button” “Split right”
      - button role=“radio” aria-checked=“false” type=“button” “Split down”
  - footer
    - button type=“button” “Cancel”
    - button type=“button”
      - if `{{busy}}`
        - svg
      - “{{go}}”
      - if `{{key}}` “{{key}}”

## Copy

### Template

- “New terminal”
- “Start”
- “Where”
- “Where it runs”
- “Options”
- “Name”
- “Command”
- “Show it”
- “On its own”
- “Split right”
- “Split down”
- “Cancel”

### Script (default data and state-switched copy)

- “M5 12h14M12 5v14”
- “M5 5h14a1 1 0 0 1 1 1v10H4V6a1 1 0 0 1 1-1zM2 19h20”
- “M4 8h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2zM17.500 12.500h.01”
- “M4 4h16a1 1 0 0 1 1 1v5a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1zM4 13h16a1 1 0 0 1 1 1v5a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1v-5a1 1 0 0 1 1-1zM7 7.500h.01M7 16.500h.01”
- “M6 3v12M18 9a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM6 21a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM15 6a9 9 0 0 0-9 9M18 15v6M21 18h-6”
- “m6 9 6 6 6-6”
- “m9 6 6 6-6 6”
- “Claude Code”
- “Codex”
- “OpenCode”
- “Antigravity”
- “Pi”
- “No agent”
- “item head”
- “MacBook Pro”
- “Mac mini”
- “Offline”
- “New worktree of sigo…”
- “Codex is not installed on Mac mini.”
- “The folder of media is no longer on Mac mini. Choose another place.”
- “Claude Code names it itself”
- “Starting…”
- “Start Claude Code”
- “btn primary”
