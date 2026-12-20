<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Component · DeskShell desktop shell (DeskShell)

- Source: [DeskShell.dc.html](../DeskShell.dc.html)
- Source hash: `sha256:8d2a5e4a8a29f646`
- Page title: Component · Desktop shell
- Group: Shared components
- Preview size: 1440 × 900
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `focus` | enum | claude / zsh / dev | "claude" |
| `claudeView` | enum | terminal / chat / changes | "terminal" |
| `requestMode` | enum | options / terminal | "options" |
| `platform` | enum | desktop / web | "desktop" |
| `fullScreen` | boolean | true / false | false |
| `sidebarCollapsed` | boolean | true / false | false |
| `tabCreateOpen` | boolean | true / false | false |
| `scratchRunning` | data | — | — |
| `bots` | enum | signedOut / empty / populated / localOffline / quotaExhausted | "populated" |
| `workspaces` | enum | off / solo / shared | "solo" |
| `workspacesActive` | data | — | — |
| `botSelected` | data | — | — |
| `botAdd` | data | — | — |
| `panes` | data | — | — |
| `viewer` | data | — | — |
| `filesToggle` | data | — | — |
| `offlineMachine` | data | — | — |
| `offlineFor` | data | — | — |
| `dimMain` | data | — | — |
| `workEmpty` | data | — | — |
| `workNotice` | data | — | — |
| `grid` | data | — | — |
| `diffStats` | data | — | — |
| `inbox` | data | — | — |
| `explainerEntry` | data | — | — |
| `paneProps` | data | — | — |
| `toast` | data | — | — |
| `computerNotice` | data | — | — |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| focus=claude / zsh / dev, claudeView=terminal, requestMode=options / terminal, bots=signedOut, platform=desktop, fullScreen=false, sidebarCollapsed=false / true | desktop | partial | 1 |
| platform=desktop, fullScreen=true, sidebarCollapsed=false / true | desktop | implemented | 0 |
| platform=desktop | desktop | partial | 2 |
| claudeView=chat, platform=desktop | desktop | not-started | 0 |
| focus=claude / zsh / dev, claudeView=terminal, requestMode=options / terminal, bots=signedOut, platform=web, sidebarCollapsed=false / true | web | partial | 0 |
| platform=web | web | partial | 1 |
| platform=web, focus=claude, claudeView=terminal, requestMode=options, sidebarCollapsed=false, bots=signedOut | web | partial | 2 |
| claudeView=chat, platform=web | web | not-started | 0 |
| claudeView=changes, platform=desktop | desktop | not-started | 0 |
| claudeView=changes, platform=web | web | not-started | 0 |
| tabCreateOpen=true / false, platform=web | web | implemented | 0 |
| tabCreateOpen=true / false, platform=desktop | desktop | implemented | 0 |
| tabCreateOpen=true, platform=web | web | implemented | 0 |
| bots=empty / populated / localOffline / quotaExhausted, platform=desktop, workspaces=off | desktop | partial | 0 |
| bots=empty / populated / localOffline / quotaExhausted, platform=web, workspaces=off | web | partial | 0 |
| workspaces=solo / shared, bots=populated, platform=desktop | desktop | not-started | 0 |
| workspaces=solo / shared, bots=populated, platform=web | web | not-started | 0 |
| bots=signedOut, platform=desktop | desktop | implemented | 0 |

State screenshots (run `pnpm design:render DeskShell` into `docs/design/export/DeskShell/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| focus=claude, claudeView=terminal, requestMode=options, platform=desktop, fullScreen=false, sidebarCollapsed=false, bots=signedOut | dark | `DeskShell/focus-claude__claudeView-terminal__requestMode-options__platform-desktop__fullScreen-false__sidebarCollapsed-false__bots-signedOut.dark.png` |
| focus=claude, claudeView=terminal, requestMode=options, platform=desktop, fullScreen=false, sidebarCollapsed=false, bots=signedOut | light | `DeskShell/focus-claude__claudeView-terminal__requestMode-options__platform-desktop__fullScreen-false__sidebarCollapsed-false__bots-signedOut.light.png` |
| focus=claude, claudeView=terminal, requestMode=options, platform=desktop, fullScreen=false, sidebarCollapsed=true, bots=signedOut | dark | `DeskShell/focus-claude__claudeView-terminal__requestMode-options__platform-desktop__fullScreen-false__sidebarCollapsed-true__bots-signedOut.dark.png` |
| focus=claude, claudeView=terminal, requestMode=options, platform=desktop, fullScreen=false, sidebarCollapsed=true, bots=signedOut | light | `DeskShell/focus-claude__claudeView-terminal__requestMode-options__platform-desktop__fullScreen-false__sidebarCollapsed-true__bots-signedOut.light.png` |
| focus=claude, claudeView=terminal, requestMode=terminal, platform=desktop, fullScreen=false, sidebarCollapsed=false, bots=signedOut | dark | `DeskShell/focus-claude__claudeView-terminal__requestMode-terminal__platform-desktop__fullScreen-false__sidebarCollapsed-false__bots-signedOut.dark.png` |
| focus=claude, claudeView=terminal, requestMode=terminal, platform=desktop, fullScreen=false, sidebarCollapsed=false, bots=signedOut | light | `DeskShell/focus-claude__claudeView-terminal__requestMode-terminal__platform-desktop__fullScreen-false__sidebarCollapsed-false__bots-signedOut.light.png` |
| focus=claude, claudeView=terminal, requestMode=terminal, platform=desktop, fullScreen=false, sidebarCollapsed=true, bots=signedOut | dark | `DeskShell/focus-claude__claudeView-terminal__requestMode-terminal__platform-desktop__fullScreen-false__sidebarCollapsed-true__bots-signedOut.dark.png` |
| focus=claude, claudeView=terminal, requestMode=terminal, platform=desktop, fullScreen=false, sidebarCollapsed=true, bots=signedOut | light | `DeskShell/focus-claude__claudeView-terminal__requestMode-terminal__platform-desktop__fullScreen-false__sidebarCollapsed-true__bots-signedOut.light.png` |
| focus=zsh, claudeView=terminal, requestMode=options, platform=desktop, fullScreen=false, sidebarCollapsed=false, bots=signedOut | dark | `DeskShell/focus-zsh__claudeView-terminal__requestMode-options__platform-desktop__fullScreen-false__sidebarCollapsed-false__bots-signedOut.dark.png` |
| focus=zsh, claudeView=terminal, requestMode=options, platform=desktop, fullScreen=false, sidebarCollapsed=false, bots=signedOut | light | `DeskShell/focus-zsh__claudeView-terminal__requestMode-options__platform-desktop__fullScreen-false__sidebarCollapsed-false__bots-signedOut.light.png` |
| focus=zsh, claudeView=terminal, requestMode=options, platform=desktop, fullScreen=false, sidebarCollapsed=true, bots=signedOut | dark | `DeskShell/focus-zsh__claudeView-terminal__requestMode-options__platform-desktop__fullScreen-false__sidebarCollapsed-true__bots-signedOut.dark.png` |
| focus=zsh, claudeView=terminal, requestMode=options, platform=desktop, fullScreen=false, sidebarCollapsed=true, bots=signedOut | light | `DeskShell/focus-zsh__claudeView-terminal__requestMode-options__platform-desktop__fullScreen-false__sidebarCollapsed-true__bots-signedOut.light.png` |
| focus=zsh, claudeView=terminal, requestMode=terminal, platform=desktop, fullScreen=false, sidebarCollapsed=false, bots=signedOut | dark | `DeskShell/focus-zsh__claudeView-terminal__requestMode-terminal__platform-desktop__fullScreen-false__sidebarCollapsed-false__bots-signedOut.dark.png` |
| focus=zsh, claudeView=terminal, requestMode=terminal, platform=desktop, fullScreen=false, sidebarCollapsed=false, bots=signedOut | light | `DeskShell/focus-zsh__claudeView-terminal__requestMode-terminal__platform-desktop__fullScreen-false__sidebarCollapsed-false__bots-signedOut.light.png` |
| focus=zsh, claudeView=terminal, requestMode=terminal, platform=desktop, fullScreen=false, sidebarCollapsed=true, bots=signedOut | dark | `DeskShell/focus-zsh__claudeView-terminal__requestMode-terminal__platform-desktop__fullScreen-false__sidebarCollapsed-true__bots-signedOut.dark.png` |
| focus=zsh, claudeView=terminal, requestMode=terminal, platform=desktop, fullScreen=false, sidebarCollapsed=true, bots=signedOut | light | `DeskShell/focus-zsh__claudeView-terminal__requestMode-terminal__platform-desktop__fullScreen-false__sidebarCollapsed-true__bots-signedOut.light.png` |
| focus=dev, claudeView=terminal, requestMode=options, platform=desktop, fullScreen=false, sidebarCollapsed=false, bots=signedOut | dark | `DeskShell/focus-dev__claudeView-terminal__requestMode-options__platform-desktop__fullScreen-false__sidebarCollapsed-false__bots-signedOut.dark.png` |
| focus=dev, claudeView=terminal, requestMode=options, platform=desktop, fullScreen=false, sidebarCollapsed=false, bots=signedOut | light | `DeskShell/focus-dev__claudeView-terminal__requestMode-options__platform-desktop__fullScreen-false__sidebarCollapsed-false__bots-signedOut.light.png` |
| focus=dev, claudeView=terminal, requestMode=options, platform=desktop, fullScreen=false, sidebarCollapsed=true, bots=signedOut | dark | `DeskShell/focus-dev__claudeView-terminal__requestMode-options__platform-desktop__fullScreen-false__sidebarCollapsed-true__bots-signedOut.dark.png` |
| focus=dev, claudeView=terminal, requestMode=options, platform=desktop, fullScreen=false, sidebarCollapsed=true, bots=signedOut | light | `DeskShell/focus-dev__claudeView-terminal__requestMode-options__platform-desktop__fullScreen-false__sidebarCollapsed-true__bots-signedOut.light.png` |
| focus=dev, claudeView=terminal, requestMode=terminal, platform=desktop, fullScreen=false, sidebarCollapsed=false, bots=signedOut | dark | `DeskShell/focus-dev__claudeView-terminal__requestMode-terminal__platform-desktop__fullScreen-false__sidebarCollapsed-false__bots-signedOut.dark.png` |
| focus=dev, claudeView=terminal, requestMode=terminal, platform=desktop, fullScreen=false, sidebarCollapsed=false, bots=signedOut | light | `DeskShell/focus-dev__claudeView-terminal__requestMode-terminal__platform-desktop__fullScreen-false__sidebarCollapsed-false__bots-signedOut.light.png` |
| focus=dev, claudeView=terminal, requestMode=terminal, platform=desktop, fullScreen=false, sidebarCollapsed=true, bots=signedOut | dark | `DeskShell/focus-dev__claudeView-terminal__requestMode-terminal__platform-desktop__fullScreen-false__sidebarCollapsed-true__bots-signedOut.dark.png` |
| focus=dev, claudeView=terminal, requestMode=terminal, platform=desktop, fullScreen=false, sidebarCollapsed=true, bots=signedOut | light | `DeskShell/focus-dev__claudeView-terminal__requestMode-terminal__platform-desktop__fullScreen-false__sidebarCollapsed-true__bots-signedOut.light.png` |
| platform=desktop, fullScreen=true, sidebarCollapsed=false | dark | `DeskShell/platform-desktop__fullScreen-true__sidebarCollapsed-false.dark.png` |
| platform=desktop, fullScreen=true, sidebarCollapsed=false | light | `DeskShell/platform-desktop__fullScreen-true__sidebarCollapsed-false.light.png` |
| platform=desktop, fullScreen=true, sidebarCollapsed=true | dark | `DeskShell/platform-desktop__fullScreen-true__sidebarCollapsed-true.dark.png` |
| platform=desktop, fullScreen=true, sidebarCollapsed=true | light | `DeskShell/platform-desktop__fullScreen-true__sidebarCollapsed-true.light.png` |
| platform=desktop | dark | `DeskShell/platform-desktop.dark.png` |
| platform=desktop | light | `DeskShell/platform-desktop.light.png` |
| claudeView=chat, platform=desktop | dark | `DeskShell/claudeView-chat__platform-desktop.dark.png` |
| claudeView=chat, platform=desktop | light | `DeskShell/claudeView-chat__platform-desktop.light.png` |
| focus=claude, claudeView=terminal, requestMode=options, platform=web, sidebarCollapsed=false, bots=signedOut | dark | `DeskShell/focus-claude__claudeView-terminal__requestMode-options__platform-web__sidebarCollapsed-false__bots-signedOut.dark.png` |
| focus=claude, claudeView=terminal, requestMode=options, platform=web, sidebarCollapsed=false, bots=signedOut | light | `DeskShell/focus-claude__claudeView-terminal__requestMode-options__platform-web__sidebarCollapsed-false__bots-signedOut.light.png` |
| focus=claude, claudeView=terminal, requestMode=options, platform=web, sidebarCollapsed=true, bots=signedOut | dark | `DeskShell/focus-claude__claudeView-terminal__requestMode-options__platform-web__sidebarCollapsed-true__bots-signedOut.dark.png` |
| focus=claude, claudeView=terminal, requestMode=options, platform=web, sidebarCollapsed=true, bots=signedOut | light | `DeskShell/focus-claude__claudeView-terminal__requestMode-options__platform-web__sidebarCollapsed-true__bots-signedOut.light.png` |
| focus=claude, claudeView=terminal, requestMode=terminal, platform=web, sidebarCollapsed=false, bots=signedOut | dark | `DeskShell/focus-claude__claudeView-terminal__requestMode-terminal__platform-web__sidebarCollapsed-false__bots-signedOut.dark.png` |
| focus=claude, claudeView=terminal, requestMode=terminal, platform=web, sidebarCollapsed=false, bots=signedOut | light | `DeskShell/focus-claude__claudeView-terminal__requestMode-terminal__platform-web__sidebarCollapsed-false__bots-signedOut.light.png` |
| focus=claude, claudeView=terminal, requestMode=terminal, platform=web, sidebarCollapsed=true, bots=signedOut | dark | `DeskShell/focus-claude__claudeView-terminal__requestMode-terminal__platform-web__sidebarCollapsed-true__bots-signedOut.dark.png` |
| focus=claude, claudeView=terminal, requestMode=terminal, platform=web, sidebarCollapsed=true, bots=signedOut | light | `DeskShell/focus-claude__claudeView-terminal__requestMode-terminal__platform-web__sidebarCollapsed-true__bots-signedOut.light.png` |
| focus=zsh, claudeView=terminal, requestMode=options, platform=web, sidebarCollapsed=false, bots=signedOut | dark | `DeskShell/focus-zsh__claudeView-terminal__requestMode-options__platform-web__sidebarCollapsed-false__bots-signedOut.dark.png` |
| focus=zsh, claudeView=terminal, requestMode=options, platform=web, sidebarCollapsed=false, bots=signedOut | light | `DeskShell/focus-zsh__claudeView-terminal__requestMode-options__platform-web__sidebarCollapsed-false__bots-signedOut.light.png` |
| focus=zsh, claudeView=terminal, requestMode=options, platform=web, sidebarCollapsed=true, bots=signedOut | dark | `DeskShell/focus-zsh__claudeView-terminal__requestMode-options__platform-web__sidebarCollapsed-true__bots-signedOut.dark.png` |
| focus=zsh, claudeView=terminal, requestMode=options, platform=web, sidebarCollapsed=true, bots=signedOut | light | `DeskShell/focus-zsh__claudeView-terminal__requestMode-options__platform-web__sidebarCollapsed-true__bots-signedOut.light.png` |
| focus=zsh, claudeView=terminal, requestMode=terminal, platform=web, sidebarCollapsed=false, bots=signedOut | dark | `DeskShell/focus-zsh__claudeView-terminal__requestMode-terminal__platform-web__sidebarCollapsed-false__bots-signedOut.dark.png` |
| focus=zsh, claudeView=terminal, requestMode=terminal, platform=web, sidebarCollapsed=false, bots=signedOut | light | `DeskShell/focus-zsh__claudeView-terminal__requestMode-terminal__platform-web__sidebarCollapsed-false__bots-signedOut.light.png` |
| focus=zsh, claudeView=terminal, requestMode=terminal, platform=web, sidebarCollapsed=true, bots=signedOut | dark | `DeskShell/focus-zsh__claudeView-terminal__requestMode-terminal__platform-web__sidebarCollapsed-true__bots-signedOut.dark.png` |
| focus=zsh, claudeView=terminal, requestMode=terminal, platform=web, sidebarCollapsed=true, bots=signedOut | light | `DeskShell/focus-zsh__claudeView-terminal__requestMode-terminal__platform-web__sidebarCollapsed-true__bots-signedOut.light.png` |
| focus=dev, claudeView=terminal, requestMode=options, platform=web, sidebarCollapsed=false, bots=signedOut | dark | `DeskShell/focus-dev__claudeView-terminal__requestMode-options__platform-web__sidebarCollapsed-false__bots-signedOut.dark.png` |
| focus=dev, claudeView=terminal, requestMode=options, platform=web, sidebarCollapsed=false, bots=signedOut | light | `DeskShell/focus-dev__claudeView-terminal__requestMode-options__platform-web__sidebarCollapsed-false__bots-signedOut.light.png` |
| focus=dev, claudeView=terminal, requestMode=options, platform=web, sidebarCollapsed=true, bots=signedOut | dark | `DeskShell/focus-dev__claudeView-terminal__requestMode-options__platform-web__sidebarCollapsed-true__bots-signedOut.dark.png` |
| focus=dev, claudeView=terminal, requestMode=options, platform=web, sidebarCollapsed=true, bots=signedOut | light | `DeskShell/focus-dev__claudeView-terminal__requestMode-options__platform-web__sidebarCollapsed-true__bots-signedOut.light.png` |
| focus=dev, claudeView=terminal, requestMode=terminal, platform=web, sidebarCollapsed=false, bots=signedOut | dark | `DeskShell/focus-dev__claudeView-terminal__requestMode-terminal__platform-web__sidebarCollapsed-false__bots-signedOut.dark.png` |
| focus=dev, claudeView=terminal, requestMode=terminal, platform=web, sidebarCollapsed=false, bots=signedOut | light | `DeskShell/focus-dev__claudeView-terminal__requestMode-terminal__platform-web__sidebarCollapsed-false__bots-signedOut.light.png` |
| focus=dev, claudeView=terminal, requestMode=terminal, platform=web, sidebarCollapsed=true, bots=signedOut | dark | `DeskShell/focus-dev__claudeView-terminal__requestMode-terminal__platform-web__sidebarCollapsed-true__bots-signedOut.dark.png` |
| focus=dev, claudeView=terminal, requestMode=terminal, platform=web, sidebarCollapsed=true, bots=signedOut | light | `DeskShell/focus-dev__claudeView-terminal__requestMode-terminal__platform-web__sidebarCollapsed-true__bots-signedOut.light.png` |
| platform=web | dark | `DeskShell/platform-web.dark.png` |
| platform=web | light | `DeskShell/platform-web.light.png` |
| claudeView=chat, platform=web | dark | `DeskShell/claudeView-chat__platform-web.dark.png` |
| claudeView=chat, platform=web | light | `DeskShell/claudeView-chat__platform-web.light.png` |
| claudeView=changes, platform=desktop | dark | `DeskShell/claudeView-changes__platform-desktop.dark.png` |
| claudeView=changes, platform=desktop | light | `DeskShell/claudeView-changes__platform-desktop.light.png` |
| claudeView=changes, platform=web | dark | `DeskShell/claudeView-changes__platform-web.dark.png` |
| claudeView=changes, platform=web | light | `DeskShell/claudeView-changes__platform-web.light.png` |
| platform=web, tabCreateOpen=true | dark | `DeskShell/platform-web__tabCreateOpen-true.dark.png` |
| platform=web, tabCreateOpen=true | light | `DeskShell/platform-web__tabCreateOpen-true.light.png` |
| platform=web, tabCreateOpen=false | dark | `DeskShell/platform-web__tabCreateOpen-false.dark.png` |
| platform=web, tabCreateOpen=false | light | `DeskShell/platform-web__tabCreateOpen-false.light.png` |
| platform=desktop, tabCreateOpen=true | dark | `DeskShell/platform-desktop__tabCreateOpen-true.dark.png` |
| platform=desktop, tabCreateOpen=true | light | `DeskShell/platform-desktop__tabCreateOpen-true.light.png` |
| platform=desktop, tabCreateOpen=false | dark | `DeskShell/platform-desktop__tabCreateOpen-false.dark.png` |
| platform=desktop, tabCreateOpen=false | light | `DeskShell/platform-desktop__tabCreateOpen-false.light.png` |
| platform=desktop, bots=empty, workspaces=off | dark | `DeskShell/platform-desktop__bots-empty__workspaces-off.dark.png` |
| platform=desktop, bots=empty, workspaces=off | light | `DeskShell/platform-desktop__bots-empty__workspaces-off.light.png` |
| platform=desktop, bots=populated, workspaces=off | dark | `DeskShell/platform-desktop__bots-populated__workspaces-off.dark.png` |
| platform=desktop, bots=populated, workspaces=off | light | `DeskShell/platform-desktop__bots-populated__workspaces-off.light.png` |
| platform=desktop, bots=localOffline, workspaces=off | dark | `DeskShell/platform-desktop__bots-localOffline__workspaces-off.dark.png` |
| platform=desktop, bots=localOffline, workspaces=off | light | `DeskShell/platform-desktop__bots-localOffline__workspaces-off.light.png` |
| platform=desktop, bots=quotaExhausted, workspaces=off | dark | `DeskShell/platform-desktop__bots-quotaExhausted__workspaces-off.dark.png` |
| platform=desktop, bots=quotaExhausted, workspaces=off | light | `DeskShell/platform-desktop__bots-quotaExhausted__workspaces-off.light.png` |
| platform=web, bots=empty, workspaces=off | dark | `DeskShell/platform-web__bots-empty__workspaces-off.dark.png` |
| platform=web, bots=empty, workspaces=off | light | `DeskShell/platform-web__bots-empty__workspaces-off.light.png` |
| platform=web, bots=populated, workspaces=off | dark | `DeskShell/platform-web__bots-populated__workspaces-off.dark.png` |
| platform=web, bots=populated, workspaces=off | light | `DeskShell/platform-web__bots-populated__workspaces-off.light.png` |
| platform=web, bots=localOffline, workspaces=off | dark | `DeskShell/platform-web__bots-localOffline__workspaces-off.dark.png` |
| platform=web, bots=localOffline, workspaces=off | light | `DeskShell/platform-web__bots-localOffline__workspaces-off.light.png` |
| platform=web, bots=quotaExhausted, workspaces=off | dark | `DeskShell/platform-web__bots-quotaExhausted__workspaces-off.dark.png` |
| platform=web, bots=quotaExhausted, workspaces=off | light | `DeskShell/platform-web__bots-quotaExhausted__workspaces-off.light.png` |
| platform=desktop, bots=populated, workspaces=solo | dark | `DeskShell/platform-desktop__bots-populated__workspaces-solo.dark.png` |
| platform=desktop, bots=populated, workspaces=solo | light | `DeskShell/platform-desktop__bots-populated__workspaces-solo.light.png` |
| platform=desktop, bots=populated, workspaces=shared | dark | `DeskShell/platform-desktop__bots-populated__workspaces-shared.dark.png` |
| platform=desktop, bots=populated, workspaces=shared | light | `DeskShell/platform-desktop__bots-populated__workspaces-shared.light.png` |
| platform=web, bots=populated, workspaces=solo | dark | `DeskShell/platform-web__bots-populated__workspaces-solo.dark.png` |
| platform=web, bots=populated, workspaces=solo | light | `DeskShell/platform-web__bots-populated__workspaces-solo.light.png` |
| platform=web, bots=populated, workspaces=shared | dark | `DeskShell/platform-web__bots-populated__workspaces-shared.dark.png` |
| platform=web, bots=populated, workspaces=shared | light | `DeskShell/platform-web__bots-populated__workspaces-shared.light.png` |
| platform=desktop, bots=signedOut | dark | `DeskShell/platform-desktop__bots-signedOut.dark.png` |
| platform=desktop, bots=signedOut | light | `DeskShell/platform-desktop__bots-signedOut.light.png` |

## Shared components

- **PaneCard** (theme={{theme}}, title={{p.title}}, meta={{p.meta}}, status={{p.status}}, focused={{p.focused}}, solo={{p.solo}}, view={{p.view}}, chat-available={{p.chatAvailable}}, request-mode={{requestMode}}, lines={{p.lines}}, footer={{p.footer}}, note={{p.note}}, pty-size={{p.ptySize}}, notice={{p.notice}}, fit-cols={{p.fitCols}}, exit={{p.exit}}, offline={{p.offline}}, summary={{p.summary}}, diff-stat={{p.diffStat}}, changes={{p.changes}}, changes-state={{p.changesState}}, menu={{p.menu}}, terminal-id={{p.terminalId}}, renaming={{p.renaming}}, drop={{p.drop}}, transfer={{p.transfer}}, marks={{p.marks}}, interrupted={{p.interrupted}}, on-focus={{p.onFocus}}, on-view={{p.onView}})

## Token

`--accent`, `--danger`, `--elevation-lift`, `--elevation-overlay`, `--elevation-rest`, `--fg`, `--fg-bot-1`, `--fg-bot-2`, `--fg-bot-3`, `--fg-bot-4`, `--fg-bot-5`, `--fg-muted`, `--fg-on-accent`, `--fg-on-popover`, `--fg-subtle`, `--fill-hover`, `--fill-regular`, `--fill-selected`, `--fill-strong`, `--font-mono`, `--font-sans`, `--line`, `--line-hair`, `--line-overlay`, `--line-overlay-divider`, `--radius-capsule`, `--radius-card`, `--radius-inner`, `--radius-row`, `--status-active`, `--status-attention`, `--status-done`, `--surface-card`, `--surface-float`, `--surface-ground`, `--surface-popover`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- if `{{showTrafficLights}}`
- button aria-label=“{{sidebarToggleLabel}}” aria-pressed=“{{sidebarOpen}}” type=“button” title=“{{sidebarToggleTooltip}}”
  - svg
- if `{{sidebarOpen}}`
  - aside
    - button aria-label=“New terminal” type=“button” title=“New terminal”
      - svg
    - button aria-label=“Jump to terminal or Space” type=“button”
      - svg
      - “Search”
      - “⌘K”
    - nav aria-label=“{{navLabel}}”
      - section aria-label=“Bots”
        - button aria-expanded=“{{botsSec.expanded}}” type=“button” “Bots”
        - a aria-label=“New Bot” title=“New Bot”
          - svg
        - if `{{botsSec.open}}`
          - if `{{botsEmpty}}`
            - a → DeskBotNew
              - svg
              - “New Bot”
          - if `{{signedOutBots}}`
            - a → DeskDevices
              - svg
              - “Sign in to create Bots”
          - each `{{bots}}` as `b`
            - a aria-label=“{{b.label}}” aria-current=“{{b.current}}” title=“{{b.last}}” → DeskBotChat
              - svg
              - “{{b.name}}”
              - if `{{b.isPaused}}`
                - svg role=“img” aria-label=“Paused”
              - if `{{b.isOffline}}`
                - span role=“img” aria-label=“Computer offline”
              - if `{{b.hasCount}}`
                - span aria-label=“{{b.countLabel}}” “{{b.count}}”
              - if `{{b.showTime}}` “{{b.time}}”
          - if `{{hasPausedBots}}`
            - button aria-expanded=“{{pausedBotsExpanded}}” type=“button”
              - svg
              - “{{pausedBotsLabel}}”
      - section aria-label=“Spaces”
        - button aria-expanded=“{{spacesSec.expanded}}” type=“button” “Spaces”
        - button aria-label=“Filter by computer” type=“button” title=“All computers”
          - svg
        - if `{{spacesSec.open}}`
          - each `{{machines}}` as `m`
            - section aria-label=“{{m.name}}”
              - div role=“button” aria-expanded=“true”
                - svg
                - “{{m.name}}”
                - if `{{m.offline}}` “{{m.offlineFor}}”
                - svg
              - each `{{m.spaces}}` as `s`
                - a aria-current=“{{s.current}}” title=“{{s.tip}}”
                  - svg
                  - “{{s.name}}”
                  - “{{s.branch}}”
                - each `{{s.worktrees}}` as `w`
                  - a title=“{{w.branch}}”
                    - svg
                    - “{{w.label}}”
      - section aria-label=“Inbox”
        - button aria-expanded=“{{inboxSec.expanded}}” type=“button”
          - “Inbox”
          - if `{{inboxBadgeShown}}`
            - span aria-label=“{{inboxBadgeLabel}}” “{{inboxBadge}}”
        - button type=“button” title=“Next needs you” “Next”
        - if `{{inboxSec.open}}`
          - each `{{groups}}` as `g`
            - section
              - button aria-expanded=“{{g.expanded}}” type=“button”
                - “{{g.label}}”
                - “{{g.count}}”
              - each `{{g.items}}` as `a`
                - a title=“{{a.tip}}”
                  - span role=“img” aria-label=“{{a.agentName}}” title=“{{a.agentName}}”
                    - if `{{a.isBot}}`
                      - svg
                    - if `{{a.isColorAgent}}`
                      - img
                    - if `{{a.isTaskGlyph}}`
                      - svg
                    - if `{{a.isShellAgent}}`
                      - svg
                  - “{{a.space}}”
                  - “{{a.title}}”
                  - if `{{a.pinned}}`
                    - svg role=“img” aria-label=“Pinned”
                  - “{{a.time}}”
                  - if `{{a.unread}}` “Unread”
                  - if `{{a.hasTrail}}` “{{a.trail}}”
                  - if `{{a.hasStatus}}`
                    - if `{{a.isNeeds}}`
                    - if `{{a.isWork}}`
                      - svg
                    - if `{{a.isDone}}`
                - if `{{a.hasMenu}}`
                  - div role=“menu” aria-label=“{{a.title}} actions”
                    - each `{{rowMenu}}` as `rm`
                      - if `{{rm.sepBefore}}`
                        - div role=“separator”
                      - button role=“menuitem” type=“button”
                        - if `{{rm.isPin}}`
                          - svg
                        - if `{{rm.isRead}}`
                          - svg
                        - if `{{rm.isUnread}}`
                          - svg
                        - if `{{rm.isSnooze}}`
                          - svg
                        - if `{{rm.isMute}}`
                          - svg
                        - “{{rm.label}}”
                        - “{{rm.note}}”
                - each `{{a.helpers}}` as `h`
                  - a aria-current=“{{h.current}}”
                    - span role=“img” aria-label=“{{h.agentName}}” title=“{{h.agentName}}”
                      - img
                    - “{{h.title}}”
                    - “{{h.time}}”
                    - if `{{h.hasStatus}}`
                      - if `{{h.isNeeds}}`
                      - if `{{h.isWork}}`
                        - svg
                      - if `{{h.isDone}}`
      - if `{{explainerEntry}}`
        - a aria-current=“{{explainerCurrent}}” → DeskExplainerList
          - svg
          - “Explainers”
          - if `{{explainerUnread}}`
            - span role=“img” aria-label=“Unread Explainers”
    - if `{{hasAccount}}`
      - div role=“group” aria-label=“Labs”
        - if `{{hasWorkspacesEntry}}`
          - a aria-label=“Workspaces” aria-current=“{{workspacesCurrent}}” → DeskTaskList
            - svg
      - a aria-label=“Add phone” → DeskAddPhone
        - svg
      - a aria-label=“Settings” → DeskDevices
        - svg
        - if `{{computerNotice}}`
          - span role=“img” aria-label=“This computer needs attention”
    - if `{{noAccount}}`
      - a → DeskDevices
        - svg
        - “Add phone”
      - a aria-label=“Account and devices” → DeskDevices
        - svg
      - button aria-label=“Settings” type=“button”
        - svg
        - if `{{computerNotice}}`
          - span role=“img” aria-label=“This computer needs attention”
- main
  - header
    - if `{{sidebarCollapsed}}`
      - svg
      - “sigo”
    - div role=“tablist” aria-label=“sigo tabs”
      - each `{{tabs}}` as `t`
        - div role=“tab” aria-selected=“{{t.selected}}” title=“{{t.tip}}”
          - if `{{t.img}}`
            - img
          - if `{{t.isShell}}`
            - svg
          - “{{t.name}}”
          - if `{{t.closable}}`
            - button aria-label=“Close {{t.name}}” type=“button”
              - svg
    - button aria-label=“Create” aria-expanded=“{{tabCreateExpanded}}” type=“button” title=“Create”
      - svg
    - if `{{tabCreateOpen}}`
      - div role=“menu” aria-label=“Create”
        - button role=“menuitem” type=“button”
          - svg
          - “Terminal”
          - if `{{isDesktop}}` “⌘T”
        - button role=“menuitem” type=“button”
          - svg
          - if `{{scratchRunning}}`
            - span aria-label=“Foreground process active”
          - “New Scratch Terminal”
          - “{{scratchShortcut}}”
        - div role=“separator”
        - div role=“group” aria-label=“Start an agent”
          - “Start an agent”
          - each `{{tabCreateAgents}}` as `agent`
            - button role=“menuitem” type=“button”
              - if `{{agent.img}}`
                - img
              - if `{{agent.isOpenCode}}`
                - svg
              - “{{agent.name}}”
              - if `{{agent.disabled}}` “Not installed”
        - div role=“separator”
        - button role=“menuitem” type=“button”
          - svg
          - “New Space”
        - button role=“menuitem” type=“button”
          - svg
          - “New worktree...”
        - button role=“menuitem” type=“button”
          - svg
          - “Open worktree...”
    - if `{{hasViewer}}`
      - svg
      - “{{viewer}}”
    - if `{{hasFilesToggle}}`
      - button aria-label=“Show files” aria-pressed=“false” type=“button” title=“Files ⌘⇧E”
        - svg
  - each `{{panes}}` as `p`
    - component **PaneCard**
  - if `{{hasWorkEmpty}}`
    - section aria-label=“{{workEmpty.title}}”
      - h2 “{{workEmpty.title}}”
      - p “{{workEmpty.detail}}”
      - button type=“button” “{{workEmpty.primary}}”
      - if `{{workEmpty.hasSecondary}}`
        - button type=“button” “{{workEmpty.secondary}}”
  - if `{{hasNeutralWorkNotice}}`
    - div role=“status” “{{workNotice.title}}”
  - if `{{hasWorkNotice}}`
    - div role=“alert”
      - svg
      - “{{workNotice.title}}”
      - “{{workNotice.detail}}”
      - “{{workNotice.countdown}}”
      - “{{workNotice.note}}”
      - button type=“button” “{{workNotice.primary}}”
      - if `{{hasWorkNoticeSecondary}}`
        - button type=“button” “{{workNotice.secondary}}”
      - if `{{hasWorkNoticeFooter}}`
        - each `{{workNoticeHint}}` as `h` “{{h.t}}”
        - a “{{workNotice.link}}”
  - if `{{hasToast}}`
    - div role=“status”
      - “{{toast.text}}”
      - if `{{hasToastDetail}}` “{{toast.detail}}”
      - if `{{hasToastAction}}`
        - button type=“button”
          - “{{toast.action}}”
          - kbd “{{toast.kbd}}”
      - button aria-label=“Dismiss notice” type=“button”
        - svg

## Copy

### Template

- “New terminal”
- “Jump to terminal or Space”
- “Search”
- “⌘K”
- “Bots”
- “New Bot”
- “Sign in to create Bots”
- “Paused”
- “Computer offline”
- “Spaces”
- “Filter by computer”
- “All computers”
- “Inbox”
- “Next needs you”
- “Next”
- “Pinned”
- “Unread”
- “{{a.title}} actions”
- “Explainers”
- “Unread Explainers”
- “Labs”
- “Workspaces”
- “Add phone”
- “Settings”
- “This computer needs attention”
- “Account and devices”
- “sigo”
- “sigo tabs”
- “Close {{t.name}}”
- “Create”
- “Terminal”
- “⌘T”
- “Foreground process active”
- “New Scratch Terminal”
- “Start an agent”
- “Not installed”
- “New Space”
- “New worktree...”
- “Open worktree...”
- “Show files”
- “Files ⌘⇧E”
- “Dismiss notice”

### Script (default data and state-switched copy)

- “M”
- “items need you”
- “Iris”
- “#43 guardrail awaiting approval”
- “Sentry on-call”
- “Checking Sentry #88213”
- “PR acceptance”
- “MacBook offline · 2 queued”
- “Dependency check”
- “Paused”
- “MacBook offline · 1 queued”
- “Paused · cloud time used up today”
- “PR #10806 verified, all good”
- “Collapse paused”
- “Claude Code”
- “data:image/svg+xml;base64,PHN2ZyBoZWlnaHQ9IjFlbSIgc3R5bGU9ImZsZXg6bm9uZTtsaW5lLWhlaWdodDoxIiB2aWV3Qm94PSIwIDAgMjQgMjQiIHdpZHRoPSIxZW0iIHhtbG5zPSJodHRwOi8vd3d3LnczLm9yZy8yMDAwL3N2ZyI+PHRpdGxlPkNsYXVkZSBDb2RlPC90aXRsZT48cGF0aCBjbGlwLXJ1bGU9ImV2ZW5vZGQiIGQ9Ik0yMC45OTggMTAuOTQ5SDI0djMuMTAyaC0zdjMuMDI4aC0xLjQ4N1YyMEgxOHYtMi45MjFoLTEuNDg3VjIwSDE1di0yLjkyMUg5VjIwSDcuNDg4di0yLjkyMUg2VjIwSDQuNDg3di0yLjkyMUgzVjE0LjA1SDBWMTAuOTVoM1Y1aDE3Ljk5OHY1Ljk0OXpNNiAxMC45NDloMS40ODhWOC4xMDJINnYyLjg0N3ptMTAuNTEgMEgxOFY4LjEwMmgtMS40OXYyLjg0N3oiIGZpbGw9IiNEOTc3NTciIGZpbGwtcnVsZT0iZXZlbm9kZCI+PC9wYXRoPjwvc3ZnPg==”
- “Codex”
- “data:image/svg+xml;base64,PHN2ZyBoZWlnaHQ9IjFlbSIgc3R5bGU9ImZsZXg6bm9uZTtsaW5lLWhlaWdodDoxIiB2aWV3Qm94PSIyIDIgMjAgMjAiIHdpZHRoPSIxZW0iIHhtbG5zPSJodHRwOi8vd3d3LnczLm9yZy8yMDAwL3N2ZyI+PHRpdGxlPkNvZGV4PC90aXRsZT48cGF0aCBkPSJNOS4wNjQgMy4zNDRhNC41NzggNC41NzggMCAwMTIuMjg1LS4zMTJjMSAuMTE1IDEuODkxLjU0IDIuNjczIDEuMjc1LjAxLjAxLjAyNC4wMTcuMDM3LjAyMWEuMDkuMDkgMCAwMC4wNDMgMCA0LjU1IDQuNTUgMCAwMTMuMDQ2LjI3NWwuMDQ3LjAyMi4xMTYuMDU3YTQuNTgxIDQuNTgxIDAgMDEyLjE4OCAyLjM5OWMuMjA5LjUxLjMxMyAxLjA0MS4zMTUgMS41OTVhNC4yNCA0LjI0IDAgMDEtLjEzNCAxLjIyMy4xMjMuMTIzIDAgMDAuMDMuMTE1Yy41OTQuNjA3Ljk4OCAxLjMzIDEuMTgzIDIuMTcuMjg5IDEuNDI1LS4wMDcgMi43MS0uODg3IDMuODU0bC0uMTM2LjE2NmE0LjU0OCA0LjU0OCAwIDAxLTIuMjAxIDEuMzg4LjEyMy4xMjMgMCAwMC0uMDgxLjA3NmMtLjE5MS41NTEtLjM4MyAxLjAyMy0uNzQgMS40OTQtLjkgMS4xODctMi4yMjIgMS44NDYtMy43MTEgMS44MzgtMS4xODctLjAwNi0yLjIzOS0uNDQtMy4xNTctMS4zMDJhLjEwNy4xMDcgMCAwMC0uMTA1LS4wMjRjLS4zODguMTI1LS43OC4xNDMtMS4yMDQuMTM4YTQuNDQxIDQuNDQxIDAgMDEtMS45NDUtLjQ2NiA0LjU0NCA0LjU0NCAwIDAxLTEuNjEtMS4zMzVjLS4xNTItLjIwMi0uMzAzLS4zOTItLjQxNC0uNjE3YTUuODEgNS44MSAwIDAxLS4zNy0uOTYxIDQuNTgyIDQuNTgyIDAgMDEtLjAxNC0yLjI5OC4xMjQuMTI0IDAgMDAuMDA2LS4wNTYuMDg1LjA4NSAwIDAwLS4wMjctLjA0OCA0LjQ2NyA0LjQ2NyAwIDAxLTEuMDM0LTEuNjUxIDMuODk2IDMuODk2IDAgMDEtLjI1MS0xLjE5MiA1LjE4OSA1LjE4OSAwIDAxLjE0MS0xLjZjLjMzNy0xLjExMi45ODItMS45ODUgMS45MzMtMi42MTguMjEyLS4xNDEuNDEzLS4yNTEuNjAxLS4zMy4yMTUtLjA4OS40My0uMTY0LjY0Ni0uMjI3YS4wOTguMDk4IDAgMDAuMDY1LS4wNjYgNC41MSA0LjUxIDAgMDEuODI5LTEuNjE1IDQuNTM1IDQuNTM1IDAgMDExLjgzNy0xLjM4OHptMy40ODIgMTAuNTY1YS42MzcuNjM3IDAgMDAwIDEuMjcyaDMuNjM2YS42MzcuNjM3IDAgMTAwLTEuMjcyaC0zLjYzNnpNOC40NjIgOS4yM2EuNjM3LjYzNyAwIDAwLTEuMTA2LjYzMWwxLjI3MiAyLjIyNC0xLjI2NiAyLjEzNmEuNjM2LjYzNiAwIDEwMS4wOTUuNjQ5bDEuNDU0LTIuNDU1YS42MzYuNjM2IDAgMDAuMDA1LS42NEw4LjQ2MiA5LjIzeiIgZmlsbD0idXJsKCNsb2JlLWljb25zLWNvZGV4LV9SXzBfKSI+PC9wYXRoPjxkZWZzPjxsaW5lYXJHcmFkaWVudCBncmFkaWVudFVuaXRzPSJ1c2VyU3BhY2VPblVzZSIgaWQ9ImxvYmUtaWNvbnMtY29kZXgtX1JfMF8iIHgxPSIxMiIgeDI9IjEyIiB5MT0iMyIgeTI9IjIxIj48c3RvcCBzdG9wLWNvbG9yPSIjQjFBN0ZGIj48L3N0b3A+PHN0b3Agb2Zmc2V0PSIuNSIgc3RvcC1jb2xvcj0iIzdBOURGRiI+PC9zdG9wPjxzdG9wIG9mZnNldD0iMSIgc3RvcC1jb2xvcj0iIzM5NDFGRiI+PC9zdG9wPjwvbGluZWFyR3JhZGllbnQ+PC9kZWZzPjwvc3ZnPg==”
- “Antigravity”
- “data:image/svg+xml;base64,PHN2ZyBoZWlnaHQ9IjFlbSIgc3R5bGU9ImZsZXg6bm9uZTtsaW5lLWhlaWdodDoxIiB2aWV3Qm94PSIwIDAgMjQgMjQiIHdpZHRoPSIxZW0iIHhtbG5zPSJodHRwOi8vd3d3LnczLm9yZy8yMDAwL3N2ZyI+PHRpdGxlPkFudGlncmF2aXR5PC90aXRsZT48bWFzayBoZWlnaHQ9IjIzIiBpZD0ibG9iZS1pY29ucy1hbnRpZ3Jhdml0eS0wLV9SXzBfIiBtYXNrVW5pdHM9InVzZXJTcGFjZU9uVXNlIiB3aWR0aD0iMjQiIHg9IjAiIHk9IjEiPjxwYXRoIGQ9Ik0yMS43NTEgMjIuNjA3YzEuMzQgMS4wMDUgMy4zNS4zMzUgMS41MDgtMS41MDhDMTcuNzMgMTUuNzQgMTguOTA0IDEgMTIuMDM3IDEgNS4xNyAxIDYuMzQyIDE1Ljc0LjgxNSAyMS4xYy0yLjAxIDIuMDA5LjE2NyAyLjUxMSAxLjUwNyAxLjUwNiA1LjE5Mi0zLjUxNyA0Ljg1Ny05LjcxNCA5LjcxNS05LjcxNCA0Ljg1NyAwIDQuNTIyIDYuMTk3IDkuNzE0IDkuNzE1eiIgZmlsbD0iI2ZmZiI+PC9wYXRoPjwvbWFzaz48ZyBtYXNrPSJ1cmwoI2xvYmUtaWNvbnMtYW50aWdyYXZpdHktMC1fUl8wXykiPjxnIGZpbHRlcj0idXJsKCNsb2JlLWljb25zLWFudGlncmF2aXR5LTEtX1JfMF8pIj48cGF0aCBkPSJNLTEuMDE4LTMuOTkyYy0uNDA4IDMuNTkxIDIuNjg2IDYuODkgNi45MSA3LjM3IDQuMjI1LjQ4IDcuOTgtMi4wNDMgOC4zODctNS42MzMuNDA4LTMuNTktMi42ODYtNi44OS02LjkxLTcuMzctNC4yMjUtLjQ3OS03Ljk4IDIuMDQzLTguMzg3IDUuNjMzeiIgZmlsbD0iI0ZGRTQzMiI+PC9wYXRoPjwvZz48ZyBmaWx0ZXI9InVybCgjbG9iZS1pY29ucy1hbnRpZ3Jhdml0eS0yLV9SXzBfKSI+PHBhdGggZD0iTTE1LjI2OSA3Ljc0N2MxLjA1OCA0LjU1NyA1LjY5MSA3LjM3NCAxMC4zNDggNi4yOTMgNC42NTctMS4wODIgNy41NzUtNS42NTMgNi41MTYtMTAuMjEtMS4wNTgtNC41NTYtNS42OTEtNy4zNzQtMTAuMzQ4LTYuMjkyLTQuNjU3IDEuMDgyLTcuNTc1IDUuNjUzLTYuNTE2IDEwLjIxeiIgZmlsbD0iI0ZDNDEzRCI+PC9wYXRoPjwvZz48ZyBmaWx0ZXI9InVybCgjbG9iZS1pY29ucy1hbnRpZ3Jhdml0eS0zLV9SXzBfKSI+PHBhdGggZD0iTS0xMi40NDMgMTAuODA0YzEuMzM4IDQuNzAzIDcuMzYgNy4xMSAxMy40NTMgNS4zNzggNi4wOTItMS43MzMgOS45NDctNi45NSA4LjYxLTExLjY1MkM4LjI4Mi0uMTczIDIuMjYtMi41OC0zLjgzMy0uODQ4LTkuOTI1Ljg4NC0xMy43OCA2LjEtMTIuNDQzIDEwLjgwNHoiIGZpbGw9IiMwMEI5NUMiPjwvcGF0aD48L2c+PGcgZmlsdGVyPSJ1cmwoI2xvYmUtaWNvbnMtYW50aWdyYXZpdHktNC1fUl8wXykiPjxwYXRoIGQ9Ik0tMTIuNDQzIDEwLjgwNGMxLjMzOCA0LjcwMyA3LjM2IDcuMTEgMTMuNDUzIDUuMzc4IDYuMDkyLTEuNzMzIDkuOTQ3LTYuOTUgOC42MS0xMS42NTJDOC4yODItLjE3MyAyLjI2LTIuNTgtMy44MzMtLjg0OC05LjkyNS44ODQtMTMuNzggNi4xLTEyLjQ0MyAxMC44MDR6IiBmaWxsPSIjMDBCOTVDIj48L3BhdGg+PC9nPjxnIGZpbHRlcj0idXJsKCNsb2JlLWljb25zLWFudGlncmF2aXR5LTUtX1JfMF8pIj48cGF0aCBkPSJNLTcuNjA4IDE0LjcwM2MzLjM1MiAzLjQyNCA5LjEyNiAzLjIwOCAxMi44OTYtLjQ4MyAzLjc3LTMuNjkgNC4xMDgtOS40NTkuNzU2LTEyLjg4M0MyLjY5LTIuMDg3LTMuMDgzLTEuODcxLTYuODUzIDEuODJjLTMuNzcgMy42OS00LjEwOCA5LjQ1OC0uNzU1IDEyLjg4M3oiIGZpbGw9IiMwMEI5NUMiPjwvcGF0aD48L2c+PGcgZmlsdGVyPSJ1cmwoI2xvYmUtaWNvbnMtYW50aWdyYXZpdHktNi1fUl8wXykiPjxwYXRoIGQ9Ik05LjkzMiAyNy42MTdjMS4wNCA0LjQ4MiA1LjM4NCA3LjMwMyA5LjcgNi4zIDQuMzE2LTEuMDAyIDYuOTcxLTUuNDQ4IDUuOTMtOS45My0xLjA0LTQuNDgzLTUuMzg0LTcuMzA0LTkuNy02LjMwMS00LjMxNiAxLjAwMi02Ljk3MSA1LjQ0OC01LjkzIDkuOTN6IiBmaWxsPSIjMzE4NkZGIj48L3BhdGg+PC9nPjxnIGZpbHRlcj0idXJsKCNsb2JlLWljb25zLWFudGlncmF2aXR5LTctX1JfMF8pIj48cGF0aCBkPSJNMi41NzItOC4xODVDLjM5Mi0zLjMyOSAyLjc3OCAyLjQ3MiA3LjkgNC43NzFjNS4xMjIgMi4zIDExLjA0Mi4yMjcgMTMuMjIyLTQuNjMgMi4xOC00Ljg1NS0uMjA1LTEwLjY1Ni01LjMyNy0xMi45NTUtNS4xMjItMi4zLTExLjA0Mi0uMjI3LTEzLjIyMiA0LjYzeiIgZmlsbD0iI0ZCQkMwNCI+PC9wYXRoPjwvZz48ZyBmaWx0ZXI9InVybCgjbG9iZS1pY29ucy1hbnRpZ3Jhdml0eS04LV9SXzBfKSI+PHBhdGggZD0iTS0zLjI2NyAzOC42ODZjLTUuMjc3LTIuMDcyIDMuNzQyLTE5LjExNyA1Ljk4NC0yNC44MyAyLjI0My01LjcxMiA4LjM0LTguNjY0IDEzLjYxNi02LjU5MiA1LjI3OCAyLjA3MSAxMS41MzMgMTMuNDgyIDkuMjkgMTkuMTk1LTIuMjQyIDUuNzEzLTIzLjYxMyAxNC4yOTgtMjguODkgMTIuMjI3eiIgZmlsbD0iIzMxODZGRiI+PC9wYXRoPjwvZz48ZyBmaWx0ZXI9InVybCgjbG9iZS1pY29ucy1hbnRpZ3Jhdml0eS05LV9SXzBfKSI+PHBhdGggZD0iTTI4LjcxIDE3LjQ3MWMtMS40MTMgMS42NDktNS4xLjgwOC04LjIzNi0xLjg3OC0zLjEzNS0yLjY4Ny00LjUzMS02LjIwMS0zLjExOC03Ljg1IDEuNDEyLTEuNjQ5IDUuMS0uODA4IDguMjM1IDEuODc4czQuNTMyIDYuMiAzLjExOSA3Ljg1eiIgZmlsbD0iIzc0OUJGRiI+PC9wYXRoPjwvZz48ZyBmaWx0ZXI9InVybCgjbG9iZS1pY29ucy1hbnRpZ3Jhdml0eS0xMC1fUl8wXykiPjxwYXRoIGQ9Ik0xOC4xNjMgOS4wNzdjNS44MSAzLjkzIDEyLjUwMiA0LjE5IDE0Ljk0Ni41NzcgMi40NDMtMy42MTItLjI4Ny05LjcyNy02LjA5OC0xMy42NTgtNS44MS0zLjkzMS0xMi41MDItNC4xOS0xNC45NDYtLjU3Ny0yLjQ0MyAzLjYxMi4yODcgOS43MjcgNi4wOTggMTMuNjU4eiIgZmlsbD0iI0ZDNDEzRCI+PC9wYXRoPjwvZz48ZyBmaWx0ZXI9InVybCgjbG9iZS1pY29ucy1hbnRpZ3Jhdml0eS0xMS1fUl8wXykiPjxwYXRoIGQ9Ik0tLjkxNSAyLjY4NGMtMS40NCAzLjQ3My0uOTcgNi45NjcgMS4wNSA3LjgwNCAyLjAyLjgzNyA0LjgyNC0xLjMgNi4yNjQtNC43NzIgMS40NC0zLjQ3My45Ny02Ljk2Ny0xLjA1LTcuODA0LTIuMDItLjgzNy00LjgyNCAxLjMtNi4yNjQgNC43NzJ6IiBmaWxsPSIjRkZFRTQ4Ij48L3BhdGg+PC9nPjwvZz48ZGVmcz48ZmlsdGVyIGNvbG9yLWludGVycG9sYXRpb24tZmlsdGVycz0ic1JHQiIgZmlsdGVyVW5pdHM9InVzZXJTcGFjZU9uVXNlIiBoZWlnaHQ9IjE3LjU4NyIgaWQ9ImxvYmUtaWNvbnMtYW50aWdyYXZpdHktMS1fUl8wXyIgd2lkdGg9IjE5LjgzOCIgeD0iLTMuMjg4IiB5PSItMTEuOTE3Ij48ZmVGbG9vZCBmbG9vZC1vcGFjaXR5PSIwIiByZXN1bHQ9IkJhY2tncm91bmRJbWFnZUZpeCI+PC9mZUZsb29kPjxmZUJsZW5kIGluPSJTb3VyY2VHcmFwaGljIiBpbjI9IkJhY2tncm91bmRJbWFnZUZpeCIgcmVzdWx0PSJzaGFwZSI+PC9mZUJsZW5kPjxmZUdhdXNzaWFuQmx1ciByZXN1bHQ9ImVmZmVjdDFfZm9yZWdyb3VuZEJsdXJfOTc3XzExNSIgc3RkRGV2aWF0aW9uPSIxLjExNyI+PC9mZUdhdXNzaWFuQmx1cj48L2ZpbHRlcj48ZmlsdGVyIGNvbG9yLWludGVycG9sYXRpb24tZmlsdGVycz0ic1JHQiIgZmlsdGVyVW5pdHM9InVzZXJTcGFjZU9uVXNlIiBoZWlnaHQ9IjM4LjU2NSIgaWQ9ImxvYmUtaWNvbnMtYW50aWdyYXZpdHktMi1fUl8wXyIgd2lkdGg9IjM4LjkiIHg9IjQuMjUxIiB5PSItMTMuNDkzIj48ZmVGbG9vZCBmbG9vZC1vcGFjaXR5PSIwIiByZXN1bHQ9IkJhY2tncm91bmRJbWFnZUZpeCI+PC9mZUZsb29kPjxmZUJsZW5kIGluPSJTb3VyY2VHcmFwaGljIiBpbjI9IkJhY2tncm91bmRJbWFnZUZpeCIgcmVzdWx0PSJzaGFwZSI+PC9mZUJsZW5kPjxmZUdhdXNzaWFuQmx1ciByZXN1bHQ9ImVmZmVjdDFfZm9yZWdyb3VuZEJsdXJfOTc3XzExNSIgc3RkRGV2aWF0aW9uPSI1LjQiPjwvZmVHYXVzc2lhbkJsdXI+PC9maWx0ZXI+PGZpbHRlciBjb2xvci1pbnRlcnBvbGF0aW9uLWZpbHRlcnM9InNSR0IiIGZpbHRlclVuaXRzPSJ1c2VyU3BhY2VPblVzZSIgaGVpZ2h0PSIzNi41MTciIGlkPSJsb2JlLWljb25zLWFudGlncmF2aXR5LTMtX1JfMF8iIHdpZHRoPSI0MC45NTUiIHg9Ii0yMS44ODkiIHk9Ii0xMC41OTIiPjxmZUZsb29kIGZsb29kLW9wYWNpdHk9IjAiIHJlc3VsdD0iQmFja2dyb3VuZEltYWdlRml4Ij48L2ZlRmxvb2Q+PGZlQmxlbmQgaW49IlNvdXJjZUdyYXBoaWMiIGluMj0iQmFja2dyb3VuZEltYWdlRml4IiByZXN1bHQ9InNoYXBlIj48L2ZlQmxlbmQ+PGZlR2F1c3NpYW5CbHVyIHJlc3VsdD0iZWZmZWN0MV9mb3JlZ3JvdW5kQmx1cl85NzdfMTE1IiBzdGREZXZpYXRpb249IjQuNTkxIj48L2ZlR2F1c3NpYW5CbHVyPjwvZmlsdGVyPjxmaWx0ZXIgY29sb3ItaW50ZXJwb2xhdGlvbi1maWx0ZXJzPSJzUkdCIiBmaWx0ZXJVbml0cz0idXNlclNwYWNlT25Vc2UiIGhlaWdodD0iMzYuNTE3IiBpZD0ibG9iZS1pY29ucy1hbnRpZ3Jhdml0eS00LV9SXzBfIiB3aWR0aD0iNDAuOTU1IiB4PSItMjEuODg5IiB5PSItMTAuNTkyIj48ZmVGbG9vZCBmbG9vZC1vcGFjaXR5PSIwIiByZXN1bHQ9IkJhY2tncm91bmRJbWFnZUZpeCI+PC9mZUZsb29kPjxmZUJsZW5kIGluPSJTb3VyY2VHcmFwaGljIiBpbjI9IkJhY2tncm91bmRJbWFnZUZpeCIgcmVzdWx0PSJzaGFwZSI+PC9mZUJsZW5kPjxmZUdhdXNzaWFuQmx1ciByZXN1bHQ9ImVmZmVjdDFfZm9yZWdyb3VuZEJsdXJfOTc3XzExNSIgc3RkRGV2aWF0aW9uPSI0LjU5MSI+PC9mZUdhdXNzaWFuQmx1cj48L2ZpbHRlcj48ZmlsdGVyIGNvbG9yLWludGVycG9sYXRpb24tZmlsdGVycz0ic1JHQiIgZmlsdGVyVW5pdHM9InVzZXJTcGFjZU9uVXNlIiBoZWlnaHQ9IjM2LjU5NSIgaWQ9ImxvYmUtaWNvbnMtYW50aWdyYXZpdHktNS1fUl8wXyIgd2lkdGg9IjM2LjYzMiIgeD0iLTE5LjA5OSIgeT0iLTEwLjI3OCI+PGZlRmxvb2QgZmxvb2Qtb3BhY2l0eT0iMCIgcmVzdWx0PSJCYWNrZ3JvdW5kSW1hZ2VGaXgiPjwvZmVGbG9vZD48ZmVCbGVuZCBpbj0iU291cmNlR3JhcGhpYyIgaW4yPSJCYWNrZ3JvdW5kSW1hZ2VGaXgiIHJlc3VsdD0ic2hhcGUiPjwvZmVCbGVuZD48ZmVHYXVzc2lhbkJsdXIgcmVzdWx0PSJlZmZlY3QxX2ZvcmVncm91bmRCbHVyXzk3N18xMTUiIHN0ZERldmlhdGlvbj0iNC41OTEiPjwvZmVHYXVzc2lhbkJsdXI+PC9maWx0ZXI+PGZpbHRlciBjb2xvci1pbnRlcnBvbGF0aW9uLWZpbHRlcnM9InNSR0IiIGZpbHRlclVuaXRzPSJ1c2VyU3BhY2VPblVzZSIgaGVpZ2h0PSIzNC4wODciIGlkPSJsb2JlLWljb25zLWFudGlncmF2aXR5LTYtX1JfMF8iIHdpZHRoPSIzMy41MzMiIHg9Ii45ODEiIHk9IjguNzU4Ij48ZmVGbG9vZCBmbG9vZC1vcGFjaXR5PSIwIiByZXN1bHQ9IkJhY2tncm91bmRJbWFnZUZpeCI+PC9mZUZsb29kPjxmZUJsZW5kIGluPSJTb3VyY2VHcmFwaGljIiBpbjI9IkJhY2tncm91bmRJbWFnZUZpeCIgcmVzdWx0PSJzaGFwZSI+PC9mZUJsZW5kPjxmZUdhdXNzaWFuQmx1ciByZXN1bHQ9ImVmZmVjdDFfZm9yZWdyb3VuZEJsdXJfOTc3XzExNSIgc3RkRGV2aWF0aW9uPSI0LjM2MyI+PC9mZUdhdXNzaWFuQmx1cj48L2ZpbHRlcj48ZmlsdGVyIGNvbG9yLWludGVycG9sYXRpb24tZmlsdGVycz0ic1JHQiIgZmlsdGVyVW5pdHM9InVzZXJTcGFjZU9uVXNlIiBoZWlnaHQ9IjM1LjI3NiIgaWQ9ImxvYmUtaWNvbnMtYW50aWdyYXZpdHktNy1fUl8wXyIgd2lkdGg9IjM1Ljk3OCIgeD0iLTYuMTQzIiB5PSItMjEuNjU5Ij48ZmVGbG9vZCBmbG9vZC1vcGFjaXR5PSIwIiByZXN1bHQ9IkJhY2tncm91bmRJbWFnZUZpeCI+PC9mZUZsb29kPjxmZUJsZW5kIGluPSJTb3VyY2VHcmFwaGljIiBpbjI9IkJhY2tncm91bmRJbWFnZUZpeCIgcmVzdWx0PSJzaGFwZSI+PC9mZUJsZW5kPjxmZUdhdXNzaWFuQmx1ciByZXN1bHQ9ImVmZmVjdDFfZm9yZWdyb3VuZEJsdXJfOTc3XzExNSIgc3RkRGV2aWF0aW9uPSIzLjk1NCI+PC9mZUdhdXNzaWFuQmx1cj48L2ZpbHRlcj48ZmlsdGVyIGNvbG9yLWludGVycG9sYXRpb24tZmlsdGVycz0ic1JHQiIgZmlsdGVyVW5pdHM9InVzZXJTcGFjZU9uVXNlIiBoZWlnaHQ9IjQ2LjUyMyIgaWQ9ImxvYmUtaWNvbnMtYW50aWdyYXZpdHktOC1fUl8wXyIgd2lkdGg9IjQ1LjExNCIgeD0iLTExLjk2IiB5PSItLjQ2Ij48ZmVGbG9vZCBmbG9vZC1vcGFjaXR5PSIwIiByZXN1bHQ9IkJhY2tncm91bmRJbWFnZUZpeCI+PC9mZUZsb29kPjxmZUJsZW5kIGluPSJTb3VyY2VHcmFwaGljIiBpbjI9IkJhY2tncm91bmRJbWFnZUZpeCIgcmVzdWx0PSJzaGFwZSI+PC9mZUJsZW5kPjxmZUdhdXNzaWFuQmx1ciByZXN1bHQ9ImVmZmVjdDFfZm9yZWdyb3VuZEJsdXJfOTc3XzExNSIgc3RkRGV2aWF0aW9uPSIzLjUzMSI+PC9mZUdhdXNzaWFuQmx1cj48L2ZpbHRlcj48ZmlsdGVyIGNvbG9yLWludGVycG9sYXRpb24tZmlsdGVycz0ic1JHQiIgZmlsdGVyVW5pdHM9InVzZXJTcGFjZU9uVXNlIiBoZWlnaHQ9IjI0LjA1NCIgaWQ9ImxvYmUtaWNvbnMtYW50aWdyYXZpdHktOS1fUl8wXyIgd2lkdGg9IjI1LjA5NCIgeD0iMTAuNDg1IiB5PSIuNTgiPjxmZUZsb29kIGZsb29kLW9wYWNpdHk9IjAiIHJlc3VsdD0iQmFja2dyb3VuZEltYWdlRml4Ij48L2ZlRmxvb2Q+PGZlQmxlbmQgaW49IlNvdXJjZUdyYXBoaWMiIGluMj0iQmFja2dyb3VuZEltYWdlRml4IiByZXN1bHQ9InNoYXBlIj48L2ZlQmxlbmQ+PGZlR2F1c3NpYW5CbHVyIHJlc3VsdD0iZWZmZWN0MV9mb3JlZ3JvdW5kQmx1cl85NzdfMTE1IiBzdGREZXZpYXRpb249IjMuMTU5Ij48L2ZlR2F1c3NpYW5CbHVyPjwvZmlsdGVyPjxmaWx0ZXIgY29sb3ItaW50ZXJwb2xhdGlvbi1maWx0ZXJzPSJzUkdCIiBmaWx0ZXJVbml0cz0idXNlclNwYWNlT25Vc2UiIGhlaWdodD0iMzAuMDA3IiBpZD0ibG9iZS1pY29ucy1hbnRpZ3Jhdml0eS0xMC1fUl8wXyIgd2lkdGg9IjMzLjUwOCIgeD0iNS44MzMiIHk9Ii0xMi40NjciPjxmZUZsb29kIGZsb29kLW9wYWNpdHk9IjAiIHJlc3VsdD0iQmFja2dyb3VuZEltYWdlRml4Ij48L2ZlRmxvb2Q+PGZlQmxlbmQgaW49IlNvdXJjZUdyYXBoaWMiIGluMj0iQmFja2dyb3VuZEltYWdlRml4IiByZXN1bHQ9InNoYXBlIj48L2ZlQmxlbmQ+PGZlR2F1c3NpYW5CbHVyIHJlc3VsdD0iZWZmZWN0MV9mb3JlZ3JvdW5kQmx1cl85NzdfMTE1IiBzdGREZXZpYXRpb249IjIuNjY5Ij48L2ZlR2F1c3NpYW5CbHVyPjwvZmlsdGVyPjxmaWx0ZXIgY29sb3ItaW50ZXJwb2xhdGlvbi1maWx0ZXJzPSJzUkdCIiBmaWx0ZXJVbml0cz0idXNlclNwYWNlT25Vc2UiIGhlaWdodD0iMjYuMTUxIiBpZD0ibG9iZS1pY29ucy1hbnRpZ3Jhdml0eS0xMS1fUl8wXyIgd2lkdGg9IjIyLjE5NCIgeD0iLTguMzU1IiB5PSItOC44NzYiPjxmZUZsb29kIGZsb29kLW9wYWNpdHk9IjAiIHJlc3VsdD0iQmFja2dyb3VuZEltYWdlRml4Ij48L2ZlRmxvb2Q+PGZlQmxlbmQgaW49IlNvdXJjZUdyYXBoaWMiIGluMj0iQmFja2dyb3VuZEltYWdlRml4IiByZXN1bHQ9InNoYXBlIj48L2ZlQmxlbmQ+PGZlR2F1c3NpYW5CbHVyIHJlc3VsdD0iZWZmZWN0MV9mb3JlZ3JvdW5kQmx1cl85NzdfMTE1IiBzdGREZXZpYXRpb249IjMuMzAzIj48L2ZlR2F1c3NpYW5CbHVyPjwvZmlsdGVyPjwvZGVmcz48L3N2Zz4=”
- “Shell”
- “Task”
- “Needs you”
- “SIGO-13 wrap-up”
- “Record Android observing / take control / input as unverified items and move to done?”
- “Computer slowdown check”
- “Reading powermetrics needs sudo. Continue?”
- “ZIO-43 add index to orders table”
- “Guardrail: production write operation, waiting for reply”
- “PAY-41 Fix Safari pay click”
- “Ada”
- “Review”
- “Mei requested your review of revision r2”
- “PAY-44 Reconcile failed payouts”
- “Delegate”
- “Mei asked Iris to work on this. Runs use your own model setup.”
- “PAY-38 Update pricing copy”
- “Payments”
- “Changes”
- “Mei requested changes on revision r1”
- “Done”
- “Audit terminal shortcuts”
- “In progress”
- “Review MR 769”
- “Run e2e regression”
- “e2e shard 2”
- “Compare API docs”
- “pnpm dev:web”
- “Metrics API”
- “ZIO-45 Investigate Sentry #88213”
- “Idle”
- “Check GitHub Runner”
- “Now”
- “Pinned”
- “Unpin”
- “Pin”
- “Mark as read”
- “Mark as unread”
- “Remind in 1 hour”
- “Mute”
- “Push only”
- “commits behind remote”
- “MacBook Pro”
- “Offline 12 min”
- “claude · sigo-13 · feat/sigo-13”
- “Desktop white-screen check”
- “claude · desktop-fix”
- “agy · edgex-web”
- “zsh · sigo”
- “SIGO-22 merged into the integration branch”
- “Standards and Spec reviews running in parallel.”
- “pnpm check”
- “lint ✓ types ✓ boundaries ✓”
- “tests 412 passed · 0 failed”
- “Read docs/agents/acceptance.md”
- “Sub-ticket status”
- “SIGO-19 mobile forms done”
- “SIGO-20 mobile overlays done”
- “SIGO-21 mobile display done”
- “SIGO-22 completeness done”
- “About to tick SIGO-13 acceptance in the issue tracker.”
- “Android verified only up to the pairing page; observing / take control / input not tested on a real device.”
- “Record them as ‘unverified items’ and move to done?”
- “❯ 1 Record as unverified, move to done”
- “git:(feat/sigo-13) gst”
- “On branch feat/sigo-13-component-library”
- “nothing to commit, working tree clean”
- “git:(feat/sigo-13) git log --oneline -3”
- “Merge SIGO-22 into integration”
- “feat(design-system): audit”
- “Merge SIGO-19 mobile forms”
- “git:(feat/sigo-13)”
- “VITE”
- “v7.1.3 ready in 412 ms”
- “➜ Local: http://127.0.0.1:5173/”
- “➜ Network: use --host to expose”
- “hmr update”
- “Waiting for reply · 4 min”
- “iPhone just typed”
- “minmax(0, 1.4fr) minmax(0, 1fr)”
- “minmax(0, 1fr) minmax(0, 1fr)”
- “Expand sidebar”
- “Collapse sidebar”
- “Show sidebar”
- “Hide sidebar”
- “⌘J”
- “OpenCode”
- “iPhone is observing”
- “Bots, Spaces and Inbox”
- “needs you”
