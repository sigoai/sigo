<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Component · PaneCard pane card (PaneCard)

- Source: [PaneCard.dc.html](../PaneCard.dc.html)
- Source hash: `sha256:c6bc4590f55229ab`
- Page title: Component · Pane card
- Group: Shared components
- Preview size: 720 × 240
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `status` | enum | attention / active / idle / exited | "attention" |
| `focused` | boolean | true / false | true |
| `view` | enum | terminal / chat / summary / changes | "terminal" |
| `chatAvailable` | boolean | true / false | true |
| `head` | boolean | true / false | true |
| `requestMode` | enum | options / terminal | "options" |
| `title` | data | — | — |
| `meta` | data | — | — |
| `agent` | enum | claude / codex / agy / shell | "claude" |
| `lines` | data | — | — |
| `footer` | data | — | — |
| `note` | data | — | — |
| `ptySize` | data | — | — |
| `notice` | data | — | — |
| `fitCols` | data | — | — |
| `exit` | data | — | — |
| `offline` | data | — | — |
| `summary` | data | — | — |
| `footerMore` | data | — | — |
| `diffStat` | data | — | — |
| `changes` | data | — | — |
| `changesState` | data | — | — |
| `menu` | data | — | — |
| `drop` | data | — | — |
| `transfer` | data | — | — |
| `marks` | data | — | — |
| `interrupted` | data | — | — |
| `drag` | enum | none / grip / dragSource / ghost / dropLeft / dropRight / dropTop / dropBottom / dropSwap / dropOuter | "none" |
| `dragLabel` | data | — | — |
| `onFocus` | data | — | — |
| `onView` | data | — | — |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| status=attention / active / idle / exited, focused=true / false, view=terminal, chatAvailable=false, agent=claude / codex / agy / shell, head=true | desktop | partial | 0 |
| view=chat, chatAvailable=true, requestMode=options / terminal | desktop | implemented | 0 |
| status=attention / active / idle / exited, focused=true / false, view=terminal, chatAvailable=false, agent=claude / codex / agy / shell | web | partial | 0 |
| view=chat, chatAvailable=true, requestMode=options / terminal | web | implemented | 0 |
| status=attention / active / idle / exited, focused=true / false, view=summary | desktop | not-started | 0 |
| status=attention / active / idle / exited, focused=true / false, view=summary | web | not-started | 0 |
| view=changes | desktop | not-started | 0 |
| view=changes | web | not-started | 0 |
| drag=none / grip / dragSource / ghost / dropLeft / dropRight / dropTop / dropBottom / dropSwap / dropOuter | desktop | implemented | 0 |
| drag=none / grip / dragSource / ghost / dropLeft / dropRight / dropTop / dropBottom / dropSwap / dropOuter | web | implemented | 0 |
| head=false | web | not-started | 0 |

State screenshots (run `pnpm design:render PaneCard` into `docs/design/export/PaneCard/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| status=attention, focused=true, view=terminal, chatAvailable=false, head=true, agent=claude | dark | `PaneCard/status-attention__focused-true__view-terminal__chatAvailable-false__head-true__agent-claude.dark.png` |
| status=attention, focused=true, view=terminal, chatAvailable=false, head=true, agent=claude | light | `PaneCard/status-attention__focused-true__view-terminal__chatAvailable-false__head-true__agent-claude.light.png` |
| status=attention, focused=true, view=terminal, chatAvailable=false, head=true, agent=codex | dark | `PaneCard/status-attention__focused-true__view-terminal__chatAvailable-false__head-true__agent-codex.dark.png` |
| status=attention, focused=true, view=terminal, chatAvailable=false, head=true, agent=codex | light | `PaneCard/status-attention__focused-true__view-terminal__chatAvailable-false__head-true__agent-codex.light.png` |
| status=attention, focused=true, view=terminal, chatAvailable=false, head=true, agent=agy | dark | `PaneCard/status-attention__focused-true__view-terminal__chatAvailable-false__head-true__agent-agy.dark.png` |
| status=attention, focused=true, view=terminal, chatAvailable=false, head=true, agent=agy | light | `PaneCard/status-attention__focused-true__view-terminal__chatAvailable-false__head-true__agent-agy.light.png` |
| status=attention, focused=true, view=terminal, chatAvailable=false, head=true, agent=shell | dark | `PaneCard/status-attention__focused-true__view-terminal__chatAvailable-false__head-true__agent-shell.dark.png` |
| status=attention, focused=true, view=terminal, chatAvailable=false, head=true, agent=shell | light | `PaneCard/status-attention__focused-true__view-terminal__chatAvailable-false__head-true__agent-shell.light.png` |
| status=attention, focused=false, view=terminal, chatAvailable=false, head=true, agent=claude | dark | `PaneCard/status-attention__focused-false__view-terminal__chatAvailable-false__head-true__agent-claude.dark.png` |
| status=attention, focused=false, view=terminal, chatAvailable=false, head=true, agent=claude | light | `PaneCard/status-attention__focused-false__view-terminal__chatAvailable-false__head-true__agent-claude.light.png` |
| status=attention, focused=false, view=terminal, chatAvailable=false, head=true, agent=codex | dark | `PaneCard/status-attention__focused-false__view-terminal__chatAvailable-false__head-true__agent-codex.dark.png` |
| status=attention, focused=false, view=terminal, chatAvailable=false, head=true, agent=codex | light | `PaneCard/status-attention__focused-false__view-terminal__chatAvailable-false__head-true__agent-codex.light.png` |
| status=attention, focused=false, view=terminal, chatAvailable=false, head=true, agent=agy | dark | `PaneCard/status-attention__focused-false__view-terminal__chatAvailable-false__head-true__agent-agy.dark.png` |
| status=attention, focused=false, view=terminal, chatAvailable=false, head=true, agent=agy | light | `PaneCard/status-attention__focused-false__view-terminal__chatAvailable-false__head-true__agent-agy.light.png` |
| status=attention, focused=false, view=terminal, chatAvailable=false, head=true, agent=shell | dark | `PaneCard/status-attention__focused-false__view-terminal__chatAvailable-false__head-true__agent-shell.dark.png` |
| status=attention, focused=false, view=terminal, chatAvailable=false, head=true, agent=shell | light | `PaneCard/status-attention__focused-false__view-terminal__chatAvailable-false__head-true__agent-shell.light.png` |
| status=active, focused=true, view=terminal, chatAvailable=false, head=true, agent=claude | dark | `PaneCard/status-active__focused-true__view-terminal__chatAvailable-false__head-true__agent-claude.dark.png` |
| status=active, focused=true, view=terminal, chatAvailable=false, head=true, agent=claude | light | `PaneCard/status-active__focused-true__view-terminal__chatAvailable-false__head-true__agent-claude.light.png` |
| status=active, focused=true, view=terminal, chatAvailable=false, head=true, agent=codex | dark | `PaneCard/status-active__focused-true__view-terminal__chatAvailable-false__head-true__agent-codex.dark.png` |
| status=active, focused=true, view=terminal, chatAvailable=false, head=true, agent=codex | light | `PaneCard/status-active__focused-true__view-terminal__chatAvailable-false__head-true__agent-codex.light.png` |
| status=active, focused=true, view=terminal, chatAvailable=false, head=true, agent=agy | dark | `PaneCard/status-active__focused-true__view-terminal__chatAvailable-false__head-true__agent-agy.dark.png` |
| status=active, focused=true, view=terminal, chatAvailable=false, head=true, agent=agy | light | `PaneCard/status-active__focused-true__view-terminal__chatAvailable-false__head-true__agent-agy.light.png` |
| status=active, focused=true, view=terminal, chatAvailable=false, head=true, agent=shell | dark | `PaneCard/status-active__focused-true__view-terminal__chatAvailable-false__head-true__agent-shell.dark.png` |
| status=active, focused=true, view=terminal, chatAvailable=false, head=true, agent=shell | light | `PaneCard/status-active__focused-true__view-terminal__chatAvailable-false__head-true__agent-shell.light.png` |
| status=active, focused=false, view=terminal, chatAvailable=false, head=true, agent=claude | dark | `PaneCard/status-active__focused-false__view-terminal__chatAvailable-false__head-true__agent-claude.dark.png` |
| status=active, focused=false, view=terminal, chatAvailable=false, head=true, agent=claude | light | `PaneCard/status-active__focused-false__view-terminal__chatAvailable-false__head-true__agent-claude.light.png` |
| status=active, focused=false, view=terminal, chatAvailable=false, head=true, agent=codex | dark | `PaneCard/status-active__focused-false__view-terminal__chatAvailable-false__head-true__agent-codex.dark.png` |
| status=active, focused=false, view=terminal, chatAvailable=false, head=true, agent=codex | light | `PaneCard/status-active__focused-false__view-terminal__chatAvailable-false__head-true__agent-codex.light.png` |
| status=active, focused=false, view=terminal, chatAvailable=false, head=true, agent=agy | dark | `PaneCard/status-active__focused-false__view-terminal__chatAvailable-false__head-true__agent-agy.dark.png` |
| status=active, focused=false, view=terminal, chatAvailable=false, head=true, agent=agy | light | `PaneCard/status-active__focused-false__view-terminal__chatAvailable-false__head-true__agent-agy.light.png` |
| status=active, focused=false, view=terminal, chatAvailable=false, head=true, agent=shell | dark | `PaneCard/status-active__focused-false__view-terminal__chatAvailable-false__head-true__agent-shell.dark.png` |
| status=active, focused=false, view=terminal, chatAvailable=false, head=true, agent=shell | light | `PaneCard/status-active__focused-false__view-terminal__chatAvailable-false__head-true__agent-shell.light.png` |
| status=idle, focused=true, view=terminal, chatAvailable=false, head=true, agent=claude | dark | `PaneCard/status-idle__focused-true__view-terminal__chatAvailable-false__head-true__agent-claude.dark.png` |
| status=idle, focused=true, view=terminal, chatAvailable=false, head=true, agent=claude | light | `PaneCard/status-idle__focused-true__view-terminal__chatAvailable-false__head-true__agent-claude.light.png` |
| status=idle, focused=true, view=terminal, chatAvailable=false, head=true, agent=codex | dark | `PaneCard/status-idle__focused-true__view-terminal__chatAvailable-false__head-true__agent-codex.dark.png` |
| status=idle, focused=true, view=terminal, chatAvailable=false, head=true, agent=codex | light | `PaneCard/status-idle__focused-true__view-terminal__chatAvailable-false__head-true__agent-codex.light.png` |
| status=idle, focused=true, view=terminal, chatAvailable=false, head=true, agent=agy | dark | `PaneCard/status-idle__focused-true__view-terminal__chatAvailable-false__head-true__agent-agy.dark.png` |
| status=idle, focused=true, view=terminal, chatAvailable=false, head=true, agent=agy | light | `PaneCard/status-idle__focused-true__view-terminal__chatAvailable-false__head-true__agent-agy.light.png` |
| status=idle, focused=true, view=terminal, chatAvailable=false, head=true, agent=shell | dark | `PaneCard/status-idle__focused-true__view-terminal__chatAvailable-false__head-true__agent-shell.dark.png` |
| status=idle, focused=true, view=terminal, chatAvailable=false, head=true, agent=shell | light | `PaneCard/status-idle__focused-true__view-terminal__chatAvailable-false__head-true__agent-shell.light.png` |
| status=idle, focused=false, view=terminal, chatAvailable=false, head=true, agent=claude | dark | `PaneCard/status-idle__focused-false__view-terminal__chatAvailable-false__head-true__agent-claude.dark.png` |
| status=idle, focused=false, view=terminal, chatAvailable=false, head=true, agent=claude | light | `PaneCard/status-idle__focused-false__view-terminal__chatAvailable-false__head-true__agent-claude.light.png` |
| status=idle, focused=false, view=terminal, chatAvailable=false, head=true, agent=codex | dark | `PaneCard/status-idle__focused-false__view-terminal__chatAvailable-false__head-true__agent-codex.dark.png` |
| status=idle, focused=false, view=terminal, chatAvailable=false, head=true, agent=codex | light | `PaneCard/status-idle__focused-false__view-terminal__chatAvailable-false__head-true__agent-codex.light.png` |
| status=idle, focused=false, view=terminal, chatAvailable=false, head=true, agent=agy | dark | `PaneCard/status-idle__focused-false__view-terminal__chatAvailable-false__head-true__agent-agy.dark.png` |
| status=idle, focused=false, view=terminal, chatAvailable=false, head=true, agent=agy | light | `PaneCard/status-idle__focused-false__view-terminal__chatAvailable-false__head-true__agent-agy.light.png` |
| status=idle, focused=false, view=terminal, chatAvailable=false, head=true, agent=shell | dark | `PaneCard/status-idle__focused-false__view-terminal__chatAvailable-false__head-true__agent-shell.dark.png` |
| status=idle, focused=false, view=terminal, chatAvailable=false, head=true, agent=shell | light | `PaneCard/status-idle__focused-false__view-terminal__chatAvailable-false__head-true__agent-shell.light.png` |
| status=exited, focused=true, view=terminal, chatAvailable=false, head=true, agent=claude | dark | `PaneCard/status-exited__focused-true__view-terminal__chatAvailable-false__head-true__agent-claude.dark.png` |
| status=exited, focused=true, view=terminal, chatAvailable=false, head=true, agent=claude | light | `PaneCard/status-exited__focused-true__view-terminal__chatAvailable-false__head-true__agent-claude.light.png` |
| status=exited, focused=true, view=terminal, chatAvailable=false, head=true, agent=codex | dark | `PaneCard/status-exited__focused-true__view-terminal__chatAvailable-false__head-true__agent-codex.dark.png` |
| status=exited, focused=true, view=terminal, chatAvailable=false, head=true, agent=codex | light | `PaneCard/status-exited__focused-true__view-terminal__chatAvailable-false__head-true__agent-codex.light.png` |
| status=exited, focused=true, view=terminal, chatAvailable=false, head=true, agent=agy | dark | `PaneCard/status-exited__focused-true__view-terminal__chatAvailable-false__head-true__agent-agy.dark.png` |
| status=exited, focused=true, view=terminal, chatAvailable=false, head=true, agent=agy | light | `PaneCard/status-exited__focused-true__view-terminal__chatAvailable-false__head-true__agent-agy.light.png` |
| status=exited, focused=true, view=terminal, chatAvailable=false, head=true, agent=shell | dark | `PaneCard/status-exited__focused-true__view-terminal__chatAvailable-false__head-true__agent-shell.dark.png` |
| status=exited, focused=true, view=terminal, chatAvailable=false, head=true, agent=shell | light | `PaneCard/status-exited__focused-true__view-terminal__chatAvailable-false__head-true__agent-shell.light.png` |
| status=exited, focused=false, view=terminal, chatAvailable=false, head=true, agent=claude | dark | `PaneCard/status-exited__focused-false__view-terminal__chatAvailable-false__head-true__agent-claude.dark.png` |
| status=exited, focused=false, view=terminal, chatAvailable=false, head=true, agent=claude | light | `PaneCard/status-exited__focused-false__view-terminal__chatAvailable-false__head-true__agent-claude.light.png` |
| status=exited, focused=false, view=terminal, chatAvailable=false, head=true, agent=codex | dark | `PaneCard/status-exited__focused-false__view-terminal__chatAvailable-false__head-true__agent-codex.dark.png` |
| status=exited, focused=false, view=terminal, chatAvailable=false, head=true, agent=codex | light | `PaneCard/status-exited__focused-false__view-terminal__chatAvailable-false__head-true__agent-codex.light.png` |
| status=exited, focused=false, view=terminal, chatAvailable=false, head=true, agent=agy | dark | `PaneCard/status-exited__focused-false__view-terminal__chatAvailable-false__head-true__agent-agy.dark.png` |
| status=exited, focused=false, view=terminal, chatAvailable=false, head=true, agent=agy | light | `PaneCard/status-exited__focused-false__view-terminal__chatAvailable-false__head-true__agent-agy.light.png` |
| status=exited, focused=false, view=terminal, chatAvailable=false, head=true, agent=shell | dark | `PaneCard/status-exited__focused-false__view-terminal__chatAvailable-false__head-true__agent-shell.dark.png` |
| status=exited, focused=false, view=terminal, chatAvailable=false, head=true, agent=shell | light | `PaneCard/status-exited__focused-false__view-terminal__chatAvailable-false__head-true__agent-shell.light.png` |
| view=chat, chatAvailable=true, requestMode=options | dark | `PaneCard/view-chat__chatAvailable-true__requestMode-options.dark.png` |
| view=chat, chatAvailable=true, requestMode=options | light | `PaneCard/view-chat__chatAvailable-true__requestMode-options.light.png` |
| view=chat, chatAvailable=true, requestMode=terminal | dark | `PaneCard/view-chat__chatAvailable-true__requestMode-terminal.dark.png` |
| view=chat, chatAvailable=true, requestMode=terminal | light | `PaneCard/view-chat__chatAvailable-true__requestMode-terminal.light.png` |
| status=attention, focused=true, view=terminal, chatAvailable=false, agent=claude | dark | `PaneCard/status-attention__focused-true__view-terminal__chatAvailable-false__agent-claude.dark.png` |
| status=attention, focused=true, view=terminal, chatAvailable=false, agent=claude | light | `PaneCard/status-attention__focused-true__view-terminal__chatAvailable-false__agent-claude.light.png` |
| status=attention, focused=true, view=terminal, chatAvailable=false, agent=codex | dark | `PaneCard/status-attention__focused-true__view-terminal__chatAvailable-false__agent-codex.dark.png` |
| status=attention, focused=true, view=terminal, chatAvailable=false, agent=codex | light | `PaneCard/status-attention__focused-true__view-terminal__chatAvailable-false__agent-codex.light.png` |
| status=attention, focused=true, view=terminal, chatAvailable=false, agent=agy | dark | `PaneCard/status-attention__focused-true__view-terminal__chatAvailable-false__agent-agy.dark.png` |
| status=attention, focused=true, view=terminal, chatAvailable=false, agent=agy | light | `PaneCard/status-attention__focused-true__view-terminal__chatAvailable-false__agent-agy.light.png` |
| status=attention, focused=true, view=terminal, chatAvailable=false, agent=shell | dark | `PaneCard/status-attention__focused-true__view-terminal__chatAvailable-false__agent-shell.dark.png` |
| status=attention, focused=true, view=terminal, chatAvailable=false, agent=shell | light | `PaneCard/status-attention__focused-true__view-terminal__chatAvailable-false__agent-shell.light.png` |
| status=attention, focused=false, view=terminal, chatAvailable=false, agent=claude | dark | `PaneCard/status-attention__focused-false__view-terminal__chatAvailable-false__agent-claude.dark.png` |
| status=attention, focused=false, view=terminal, chatAvailable=false, agent=claude | light | `PaneCard/status-attention__focused-false__view-terminal__chatAvailable-false__agent-claude.light.png` |
| status=attention, focused=false, view=terminal, chatAvailable=false, agent=codex | dark | `PaneCard/status-attention__focused-false__view-terminal__chatAvailable-false__agent-codex.dark.png` |
| status=attention, focused=false, view=terminal, chatAvailable=false, agent=codex | light | `PaneCard/status-attention__focused-false__view-terminal__chatAvailable-false__agent-codex.light.png` |
| status=attention, focused=false, view=terminal, chatAvailable=false, agent=agy | dark | `PaneCard/status-attention__focused-false__view-terminal__chatAvailable-false__agent-agy.dark.png` |
| status=attention, focused=false, view=terminal, chatAvailable=false, agent=agy | light | `PaneCard/status-attention__focused-false__view-terminal__chatAvailable-false__agent-agy.light.png` |
| status=attention, focused=false, view=terminal, chatAvailable=false, agent=shell | dark | `PaneCard/status-attention__focused-false__view-terminal__chatAvailable-false__agent-shell.dark.png` |
| status=attention, focused=false, view=terminal, chatAvailable=false, agent=shell | light | `PaneCard/status-attention__focused-false__view-terminal__chatAvailable-false__agent-shell.light.png` |
| status=active, focused=true, view=terminal, chatAvailable=false, agent=claude | dark | `PaneCard/status-active__focused-true__view-terminal__chatAvailable-false__agent-claude.dark.png` |
| status=active, focused=true, view=terminal, chatAvailable=false, agent=claude | light | `PaneCard/status-active__focused-true__view-terminal__chatAvailable-false__agent-claude.light.png` |
| status=active, focused=true, view=terminal, chatAvailable=false, agent=codex | dark | `PaneCard/status-active__focused-true__view-terminal__chatAvailable-false__agent-codex.dark.png` |
| status=active, focused=true, view=terminal, chatAvailable=false, agent=codex | light | `PaneCard/status-active__focused-true__view-terminal__chatAvailable-false__agent-codex.light.png` |
| status=active, focused=true, view=terminal, chatAvailable=false, agent=agy | dark | `PaneCard/status-active__focused-true__view-terminal__chatAvailable-false__agent-agy.dark.png` |
| status=active, focused=true, view=terminal, chatAvailable=false, agent=agy | light | `PaneCard/status-active__focused-true__view-terminal__chatAvailable-false__agent-agy.light.png` |
| status=active, focused=true, view=terminal, chatAvailable=false, agent=shell | dark | `PaneCard/status-active__focused-true__view-terminal__chatAvailable-false__agent-shell.dark.png` |
| status=active, focused=true, view=terminal, chatAvailable=false, agent=shell | light | `PaneCard/status-active__focused-true__view-terminal__chatAvailable-false__agent-shell.light.png` |
| status=active, focused=false, view=terminal, chatAvailable=false, agent=claude | dark | `PaneCard/status-active__focused-false__view-terminal__chatAvailable-false__agent-claude.dark.png` |
| status=active, focused=false, view=terminal, chatAvailable=false, agent=claude | light | `PaneCard/status-active__focused-false__view-terminal__chatAvailable-false__agent-claude.light.png` |
| status=active, focused=false, view=terminal, chatAvailable=false, agent=codex | dark | `PaneCard/status-active__focused-false__view-terminal__chatAvailable-false__agent-codex.dark.png` |
| status=active, focused=false, view=terminal, chatAvailable=false, agent=codex | light | `PaneCard/status-active__focused-false__view-terminal__chatAvailable-false__agent-codex.light.png` |
| status=active, focused=false, view=terminal, chatAvailable=false, agent=agy | dark | `PaneCard/status-active__focused-false__view-terminal__chatAvailable-false__agent-agy.dark.png` |
| status=active, focused=false, view=terminal, chatAvailable=false, agent=agy | light | `PaneCard/status-active__focused-false__view-terminal__chatAvailable-false__agent-agy.light.png` |
| status=active, focused=false, view=terminal, chatAvailable=false, agent=shell | dark | `PaneCard/status-active__focused-false__view-terminal__chatAvailable-false__agent-shell.dark.png` |
| status=active, focused=false, view=terminal, chatAvailable=false, agent=shell | light | `PaneCard/status-active__focused-false__view-terminal__chatAvailable-false__agent-shell.light.png` |
| status=idle, focused=true, view=terminal, chatAvailable=false, agent=claude | dark | `PaneCard/status-idle__focused-true__view-terminal__chatAvailable-false__agent-claude.dark.png` |
| status=idle, focused=true, view=terminal, chatAvailable=false, agent=claude | light | `PaneCard/status-idle__focused-true__view-terminal__chatAvailable-false__agent-claude.light.png` |
| status=idle, focused=true, view=terminal, chatAvailable=false, agent=codex | dark | `PaneCard/status-idle__focused-true__view-terminal__chatAvailable-false__agent-codex.dark.png` |
| status=idle, focused=true, view=terminal, chatAvailable=false, agent=codex | light | `PaneCard/status-idle__focused-true__view-terminal__chatAvailable-false__agent-codex.light.png` |
| status=idle, focused=true, view=terminal, chatAvailable=false, agent=agy | dark | `PaneCard/status-idle__focused-true__view-terminal__chatAvailable-false__agent-agy.dark.png` |
| status=idle, focused=true, view=terminal, chatAvailable=false, agent=agy | light | `PaneCard/status-idle__focused-true__view-terminal__chatAvailable-false__agent-agy.light.png` |
| status=idle, focused=true, view=terminal, chatAvailable=false, agent=shell | dark | `PaneCard/status-idle__focused-true__view-terminal__chatAvailable-false__agent-shell.dark.png` |
| status=idle, focused=true, view=terminal, chatAvailable=false, agent=shell | light | `PaneCard/status-idle__focused-true__view-terminal__chatAvailable-false__agent-shell.light.png` |
| status=idle, focused=false, view=terminal, chatAvailable=false, agent=claude | dark | `PaneCard/status-idle__focused-false__view-terminal__chatAvailable-false__agent-claude.dark.png` |
| status=idle, focused=false, view=terminal, chatAvailable=false, agent=claude | light | `PaneCard/status-idle__focused-false__view-terminal__chatAvailable-false__agent-claude.light.png` |
| status=idle, focused=false, view=terminal, chatAvailable=false, agent=codex | dark | `PaneCard/status-idle__focused-false__view-terminal__chatAvailable-false__agent-codex.dark.png` |
| status=idle, focused=false, view=terminal, chatAvailable=false, agent=codex | light | `PaneCard/status-idle__focused-false__view-terminal__chatAvailable-false__agent-codex.light.png` |
| status=idle, focused=false, view=terminal, chatAvailable=false, agent=agy | dark | `PaneCard/status-idle__focused-false__view-terminal__chatAvailable-false__agent-agy.dark.png` |
| status=idle, focused=false, view=terminal, chatAvailable=false, agent=agy | light | `PaneCard/status-idle__focused-false__view-terminal__chatAvailable-false__agent-agy.light.png` |
| status=idle, focused=false, view=terminal, chatAvailable=false, agent=shell | dark | `PaneCard/status-idle__focused-false__view-terminal__chatAvailable-false__agent-shell.dark.png` |
| status=idle, focused=false, view=terminal, chatAvailable=false, agent=shell | light | `PaneCard/status-idle__focused-false__view-terminal__chatAvailable-false__agent-shell.light.png` |
| status=exited, focused=true, view=terminal, chatAvailable=false, agent=claude | dark | `PaneCard/status-exited__focused-true__view-terminal__chatAvailable-false__agent-claude.dark.png` |
| status=exited, focused=true, view=terminal, chatAvailable=false, agent=claude | light | `PaneCard/status-exited__focused-true__view-terminal__chatAvailable-false__agent-claude.light.png` |
| status=exited, focused=true, view=terminal, chatAvailable=false, agent=codex | dark | `PaneCard/status-exited__focused-true__view-terminal__chatAvailable-false__agent-codex.dark.png` |
| status=exited, focused=true, view=terminal, chatAvailable=false, agent=codex | light | `PaneCard/status-exited__focused-true__view-terminal__chatAvailable-false__agent-codex.light.png` |
| status=exited, focused=true, view=terminal, chatAvailable=false, agent=agy | dark | `PaneCard/status-exited__focused-true__view-terminal__chatAvailable-false__agent-agy.dark.png` |
| status=exited, focused=true, view=terminal, chatAvailable=false, agent=agy | light | `PaneCard/status-exited__focused-true__view-terminal__chatAvailable-false__agent-agy.light.png` |
| status=exited, focused=true, view=terminal, chatAvailable=false, agent=shell | dark | `PaneCard/status-exited__focused-true__view-terminal__chatAvailable-false__agent-shell.dark.png` |
| status=exited, focused=true, view=terminal, chatAvailable=false, agent=shell | light | `PaneCard/status-exited__focused-true__view-terminal__chatAvailable-false__agent-shell.light.png` |
| status=exited, focused=false, view=terminal, chatAvailable=false, agent=claude | dark | `PaneCard/status-exited__focused-false__view-terminal__chatAvailable-false__agent-claude.dark.png` |
| status=exited, focused=false, view=terminal, chatAvailable=false, agent=claude | light | `PaneCard/status-exited__focused-false__view-terminal__chatAvailable-false__agent-claude.light.png` |
| status=exited, focused=false, view=terminal, chatAvailable=false, agent=codex | dark | `PaneCard/status-exited__focused-false__view-terminal__chatAvailable-false__agent-codex.dark.png` |
| status=exited, focused=false, view=terminal, chatAvailable=false, agent=codex | light | `PaneCard/status-exited__focused-false__view-terminal__chatAvailable-false__agent-codex.light.png` |
| status=exited, focused=false, view=terminal, chatAvailable=false, agent=agy | dark | `PaneCard/status-exited__focused-false__view-terminal__chatAvailable-false__agent-agy.dark.png` |
| status=exited, focused=false, view=terminal, chatAvailable=false, agent=agy | light | `PaneCard/status-exited__focused-false__view-terminal__chatAvailable-false__agent-agy.light.png` |
| status=exited, focused=false, view=terminal, chatAvailable=false, agent=shell | dark | `PaneCard/status-exited__focused-false__view-terminal__chatAvailable-false__agent-shell.dark.png` |
| status=exited, focused=false, view=terminal, chatAvailable=false, agent=shell | light | `PaneCard/status-exited__focused-false__view-terminal__chatAvailable-false__agent-shell.light.png` |
| status=attention, focused=true, view=summary | dark | `PaneCard/status-attention__focused-true__view-summary.dark.png` |
| status=attention, focused=true, view=summary | light | `PaneCard/status-attention__focused-true__view-summary.light.png` |
| status=attention, focused=false, view=summary | dark | `PaneCard/status-attention__focused-false__view-summary.dark.png` |
| status=attention, focused=false, view=summary | light | `PaneCard/status-attention__focused-false__view-summary.light.png` |
| status=active, focused=true, view=summary | dark | `PaneCard/status-active__focused-true__view-summary.dark.png` |
| status=active, focused=true, view=summary | light | `PaneCard/status-active__focused-true__view-summary.light.png` |
| status=active, focused=false, view=summary | dark | `PaneCard/status-active__focused-false__view-summary.dark.png` |
| status=active, focused=false, view=summary | light | `PaneCard/status-active__focused-false__view-summary.light.png` |
| status=idle, focused=true, view=summary | dark | `PaneCard/status-idle__focused-true__view-summary.dark.png` |
| status=idle, focused=true, view=summary | light | `PaneCard/status-idle__focused-true__view-summary.light.png` |
| status=idle, focused=false, view=summary | dark | `PaneCard/status-idle__focused-false__view-summary.dark.png` |
| status=idle, focused=false, view=summary | light | `PaneCard/status-idle__focused-false__view-summary.light.png` |
| status=exited, focused=true, view=summary | dark | `PaneCard/status-exited__focused-true__view-summary.dark.png` |
| status=exited, focused=true, view=summary | light | `PaneCard/status-exited__focused-true__view-summary.light.png` |
| status=exited, focused=false, view=summary | dark | `PaneCard/status-exited__focused-false__view-summary.dark.png` |
| status=exited, focused=false, view=summary | light | `PaneCard/status-exited__focused-false__view-summary.light.png` |
| view=changes | dark | `PaneCard/view-changes.dark.png` |
| view=changes | light | `PaneCard/view-changes.light.png` |
| drag=none | dark | `PaneCard/drag-none.dark.png` |
| drag=none | light | `PaneCard/drag-none.light.png` |
| drag=grip | dark | `PaneCard/drag-grip.dark.png` |
| drag=grip | light | `PaneCard/drag-grip.light.png` |
| drag=dragSource | dark | `PaneCard/drag-dragSource.dark.png` |
| drag=dragSource | light | `PaneCard/drag-dragSource.light.png` |
| drag=ghost | dark | `PaneCard/drag-ghost.dark.png` |
| drag=ghost | light | `PaneCard/drag-ghost.light.png` |
| drag=dropLeft | dark | `PaneCard/drag-dropLeft.dark.png` |
| drag=dropLeft | light | `PaneCard/drag-dropLeft.light.png` |
| drag=dropRight | dark | `PaneCard/drag-dropRight.dark.png` |
| drag=dropRight | light | `PaneCard/drag-dropRight.light.png` |
| drag=dropTop | dark | `PaneCard/drag-dropTop.dark.png` |
| drag=dropTop | light | `PaneCard/drag-dropTop.light.png` |
| drag=dropBottom | dark | `PaneCard/drag-dropBottom.dark.png` |
| drag=dropBottom | light | `PaneCard/drag-dropBottom.light.png` |
| drag=dropSwap | dark | `PaneCard/drag-dropSwap.dark.png` |
| drag=dropSwap | light | `PaneCard/drag-dropSwap.light.png` |
| drag=dropOuter | dark | `PaneCard/drag-dropOuter.dark.png` |
| drag=dropOuter | light | `PaneCard/drag-dropOuter.light.png` |
| head=false | dark | `PaneCard/head-false.dark.png` |
| head=false | light | `PaneCard/head-false.light.png` |

## Shared components

- **ChatThread** (bare={{ true }}, theme={{theme}}, request-mode={{requestMode}}, on-terminal={{toTerminal}})

## Token

`--accent`, `--accent-dim`, `--danger`, `--elevation-overlay`, `--elevation-rest`, `--fg`, `--fg-diff-added`, `--fg-diff-removed`, `--fg-muted`, `--fg-on-accent`, `--fg-on-popover`, `--fg-on-tooltip`, `--fg-subtle`, `--fg-terminal`, `--fg-terminal-dim`, `--fill-chip`, `--fill-diff-added`, `--fill-diff-removed`, `--fill-faint`, `--fill-hover`, `--fill-regular`, `--fill-segment`, `--fill-segment-on`, `--fill-selected`, `--fill-strong`, `--font-mono`, `--font-sans`, `--line-hair`, `--line-overlay`, `--line-overlay-divider`, `--radius-capsule`, `--radius-card`, `--radius-inner`, `--radius-panel`, `--radius-row`, `--status-active`, `--status-attention`, `--status-attention-ring`, `--status-done`, `--surface-card`, `--surface-card-dim`, `--surface-float`, `--surface-ground`, `--surface-popover`, `--surface-terminal`, `--surface-tooltip`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- section aria-label=“{{ariaLabel}}”
  - if `{{head}}`
    - span role=“img” aria-label=“{{agentName}}” title=“{{agentName}}”
      - if `{{isColorAgent}}`
        - img
      - if `{{isShellAgent}}`
        - svg
    - button aria-pressed=“{{pressed}}” type=“button”
      - “{{title}}”
      - “{{meta}}”
      - if `{{hasDiffStat}}`
        - “+{{diffAdded}}”
        - “−{{diffRemoved}}”
    - if `{{isAttention}}`
    - if `{{isActive}}`
      - svg
    - if `{{isExited}}`
      - svg
    - if `{{hasViewSwitch}}`
      - div role=“tablist” aria-label=“View”
        - each `{{viewTabs}}` as `vt`
          - button role=“tab” aria-selected=“{{vt.selected}}” type=“button” “{{vt.label}}”
    - if `{{hasNote}}` “{{note}}”
    - if `{{hasGrip}}`
      - span role=“img” aria-label=“Drag to move pane”
        - svg
    - button aria-label=“Pane menu” aria-expanded=“{{menuExpanded}}” type=“button”
      - svg
  - if `{{hasMenu}}`
    - div role=“menu” aria-label=“Pane menu”
      - each `{{menuItems}}` as `mi`
        - if `{{mi.divider}}`
          - div role=“separator”
        - if `{{mi.isItem}}`
          - button role=“menuitem” type=“button”
            - “{{mi.label}}”
            - kbd “{{mi.kbd}}”
  - if `{{hasTransfer}}`
    - div role=“status”
      - svg
      - “{{transfer.title}}”
      - “{{transfer.meta}}”
      - if `{{hasTransferProgress}}`
        - span role=“progressbar”
      - if `{{hasTransferDetail}}` “{{transfer.detail}}”
      - each `{{transferActions}}` as `ta`
        - button type=“button” “{{ta.label}}”
  - if `{{hasNotice}}`
    - div role=“alert”
      - svg
      - “{{noticeTitle}}”
      - each `{{noticeSegs}}` as `n` “{{n.t}}”
  - if `{{isSummary}}`
    - p
      - if `{{isAttention}}` “?”
      - “{{sumText}}”
    - “{{sumElapsed}}”
    - “·”
    - svg
    - “{{sumWorktree}}”
    - if `{{hasDiffStat}}`
      - “+{{diffAdded}}”
      - “−{{diffRemoved}}”
  - if `{{isChangesMessage}}`
    - div role=“status”
      - svg
      - “{{changesMsg.title}}”
      - “{{changesMsg.detail}}”
      - if `{{changesMsg.retry}}`
        - button type=“button” “Retry”
  - if `{{isChangesList}}`
    - nav aria-label=“Changed files”
      - “{{fileCount}} files · relative to HEAD”
      - “+{{diffAdded}}”
      - “−{{diffRemoved}}”
      - each `{{files}}` as `f`
        - button aria-current=“{{f.current}}” type=“button”
          - “{{f.name}}”
          - “{{f.dir}}”
          - if `{{f.hasTag}}` “{{f.tag}}”
          - “{{f.add}}”
          - “{{f.del}}”
      - p “View only. Make code changes with the agent or in the terminal.”
    - section aria-label=“{{diffPath}} changes”
      - “{{diffPath}}”
      - button type=“button” “Open in editor”
      - if `{{diffReadable}}`
        - div role=“table” aria-label=“Unified diff”
          - each `{{diffLines}}` as `d`
            - div role=“row”
              - “{{d.old}}”
              - “{{d.new}}”
              - “{{d.mark}}”
              - “{{d.text}}”
      - if `{{diffUnreadable}}`
        - div role=“status”
          - “{{unreadableTitle}}”
          - “{{unreadableDetail}}”
  - if `{{isChat}}`
    - component **ChatThread**
  - if `{{isTerminalView}}`
    - each `{{lines}}` as `l`
      - each `{{l.segs}}` as `g` “{{g.t}}”
    - if `{{hasMarks}}`
      - div role=“group” aria-label=“Command positions”
        - each `{{markTicks}}` as `mk`
    - if `{{hasMarkHint}}`
      - div role=“status”
        - “{{markHint}}”
        - kbd “{{markHintKbd}}”
    - if `{{hasDrop}}`
      - div role=“region” aria-label=“Release to send file”
        - svg
        - “{{drop.title}}”
        - “{{drop.detail}}”
    - if `{{hasFooter}}`
      - “{{footer}}”
      - if `{{hasFooterMore}}`
        - “{{footerMore}}”
        - kbd “⌘J Next”
  - if `{{hasExit}}`
    - “{{exit}}”
    - button type=“button” “Rerun”
    - button type=“button” “Close pane”
  - if `{{hasInterrupted}}`
    - div role=“status”
      - svg
      - “{{interrupted.title}}”
      - “{{interrupted.detail}}”
      - if `{{hasInterruptedNote}}` “{{interrupted.note}}”
      - button type=“button” “{{interrupted.primary}}”
      - if `{{hasInterruptedSecondary}}`
        - button type=“button” “{{interrupted.secondary}}”
      - button type=“button” “Close pane”
  - if `{{hasOffline}}`
    - div role=“status”
      - “{{offline}}”
      - button type=“button” “Retry”
  - if `{{hasDragDim}}`
  - if `{{hasDropZone}}`
    - div role=“region” aria-label=“{{dropZoneLabel}}”
      - if `{{isDropSwap}}`
        - svg
  - if `{{hasGhost}}`
    - div role=“img” aria-label=“{{ghost.title}}”
      - img
      - “{{ghost.title}}”

## Copy

### Template

- “Uncommitted changes relative to HEAD”
- “+{{diffAdded}}”
- “−{{diffRemoved}}”
- “View”
- “Drag to move pane”
- “Pane menu”
- “?”
- “·”
- “Retry”
- “Changed files”
- “{{fileCount}} files · relative to HEAD”
- “View only. Make code changes with the agent or in the terminal.”
- “{{diffPath}} changes”
- “Open in editor”
- “Unified diff”
- “Command positions”
- “Release to send file”
- “⌘J Next”
- “Rerun”
- “Close pane”

### Script (default data and state-switched copy)

- “@@ -42,9 +42,23 @@ export function Workbench({ layout }: WorkbenchProps) {”
- “return (”
- “<div className="pane-grid" style={{ gap }}>”
- “<div className="pane-grid" data-overview={overview} style={{ gap }}>”
- “{panes.map((pane) => (”
- “compact.has(pane.id)”
- “? <PaneSummary key={pane.id} pane={pane} />”
- “: <PaneCard key={pane.id} pane={pane} focused={pane.id === focused} />”
- “<PaneCard key={pane.id} pane={pane} focused={pane.id === focused} />”
- “Mark them as "unverified items" and advance to done?”
- “Waiting for reply · 4 min”
- “Claude Code”
- “data:image/svg+xml;base64,PHN2ZyBoZWlnaHQ9IjFlbSIgc3R5bGU9ImZsZXg6bm9uZTtsaW5lLWhlaWdodDoxIiB2aWV3Qm94PSIwIDAgMjQgMjQiIHdpZHRoPSIxZW0iIHhtbG5zPSJodHRwOi8vd3d3LnczLm9yZy8yMDAwL3N2ZyI+PHRpdGxlPkNsYXVkZSBDb2RlPC90aXRsZT48cGF0aCBjbGlwLXJ1bGU9ImV2ZW5vZGQiIGQ9Ik0yMC45OTggMTAuOTQ5SDI0djMuMTAyaC0zdjMuMDI4aC0xLjQ4N1YyMEgxOHYtMi45MjFoLTEuNDg3VjIwSDE1di0yLjkyMUg5VjIwSDcuNDg4di0yLjkyMUg2VjIwSDQuNDg3di0yLjkyMUgzVjE0LjA1SDBWMTAuOTVoM1Y1aDE3Ljk5OHY1Ljk0OXpNNiAxMC45NDloMS40ODhWOC4xMDJINnYyLjg0N3ptMTAuNTEgMEgxOFY4LjEwMmgtMS40OXYyLjg0N3oiIGZpbGw9IiNEOTc3NTciIGZpbGwtcnVsZT0iZXZlbm9kZCI+PC9wYXRoPjwvc3ZnPg==”
- “Codex”
- “data:image/svg+xml;base64,PHN2ZyBoZWlnaHQ9IjFlbSIgc3R5bGU9ImZsZXg6bm9uZTtsaW5lLWhlaWdodDoxIiB2aWV3Qm94PSIyIDIgMjAgMjAiIHdpZHRoPSIxZW0iIHhtbG5zPSJodHRwOi8vd3d3LnczLm9yZy8yMDAwL3N2ZyI+PHRpdGxlPkNvZGV4PC90aXRsZT48cGF0aCBkPSJNOS4wNjQgMy4zNDRhNC41NzggNC41NzggMCAwMTIuMjg1LS4zMTJjMSAuMTE1IDEuODkxLjU0IDIuNjczIDEuMjc1LjAxLjAxLjAyNC4wMTcuMDM3LjAyMWEuMDkuMDkgMCAwMC4wNDMgMCA0LjU1IDQuNTUgMCAwMTMuMDQ2LjI3NWwuMDQ3LjAyMi4xMTYuMDU3YTQuNTgxIDQuNTgxIDAgMDEyLjE4OCAyLjM5OWMuMjA5LjUxLjMxMyAxLjA0MS4zMTUgMS41OTVhNC4yNCA0LjI0IDAgMDEtLjEzNCAxLjIyMy4xMjMuMTIzIDAgMDAuMDMuMTE1Yy41OTQuNjA3Ljk4OCAxLjMzIDEuMTgzIDIuMTcuMjg5IDEuNDI1LS4wMDcgMi43MS0uODg3IDMuODU0bC0uMTM2LjE2NmE0LjU0OCA0LjU0OCAwIDAxLTIuMjAxIDEuMzg4LjEyMy4xMjMgMCAwMC0uMDgxLjA3NmMtLjE5MS41NTEtLjM4MyAxLjAyMy0uNzQgMS40OTQtLjkgMS4xODctMi4yMjIgMS44NDYtMy43MTEgMS44MzgtMS4xODctLjAwNi0yLjIzOS0uNDQtMy4xNTctMS4zMDJhLjEwNy4xMDcgMCAwMC0uMTA1LS4wMjRjLS4zODguMTI1LS43OC4xNDMtMS4yMDQuMTM4YTQuNDQxIDQuNDQxIDAgMDEtMS45NDUtLjQ2NiA0LjU0NCA0LjU0NCAwIDAxLTEuNjEtMS4zMzVjLS4xNTItLjIwMi0uMzAzLS4zOTItLjQxNC0uNjE3YTUuODEgNS44MSAwIDAxLS4zNy0uOTYxIDQuNTgyIDQuNTgyIDAgMDEtLjAxNC0yLjI5OC4xMjQuMTI0IDAgMDAuMDA2LS4wNTYuMDg1LjA4NSAwIDAwLS4wMjctLjA0OCA0LjQ2NyA0LjQ2NyAwIDAxLTEuMDM0LTEuNjUxIDMuODk2IDMuODk2IDAgMDEtLjI1MS0xLjE5MiA1LjE4OSA1LjE4OSAwIDAxLjE0MS0xLjZjLjMzNy0xLjExMi45ODItMS45ODUgMS45MzMtMi42MTguMjEyLS4xNDEuNDEzLS4yNTEuNjAxLS4zMy4yMTUtLjA4OS40My0uMTY0LjY0Ni0uMjI3YS4wOTguMDk4IDAgMDAuMDY1LS4wNjYgNC41MSA0LjUxIDAgMDEuODI5LTEuNjE1IDQuNTM1IDQuNTM1IDAgMDExLjgzNy0xLjM4OHptMy40ODIgMTAuNTY1YS42MzcuNjM3IDAgMDAwIDEuMjcyaDMuNjM2YS42MzcuNjM3IDAgMTAwLTEuMjcyaC0zLjYzNnpNOC40NjIgOS4yM2EuNjM3LjYzNyAwIDAwLTEuMTA2LjYzMWwxLjI3MiAyLjIyNC0xLjI2NiAyLjEzNmEuNjM2LjYzNiAwIDEwMS4wOTUuNjQ5bDEuNDU0LTIuNDU1YS42MzYuNjM2IDAgMDAuMDA1LS42NEw4LjQ2MiA5LjIzeiIgZmlsbD0idXJsKCNsb2JlLWljb25zLWNvZGV4LV9SXzBfKSI+PC9wYXRoPjxkZWZzPjxsaW5lYXJHcmFkaWVudCBncmFkaWVudFVuaXRzPSJ1c2VyU3BhY2VPblVzZSIgaWQ9ImxvYmUtaWNvbnMtY29kZXgtX1JfMF8iIHgxPSIxMiIgeDI9IjEyIiB5MT0iMyIgeTI9IjIxIj48c3RvcCBzdG9wLWNvbG9yPSIjQjFBN0ZGIj48L3N0b3A+PHN0b3Agb2Zmc2V0PSIuNSIgc3RvcC1jb2xvcj0iIzdBOURGRiI+PC9zdG9wPjxzdG9wIG9mZnNldD0iMSIgc3RvcC1jb2xvcj0iIzM5NDFGRiI+PC9zdG9wPjwvbGluZWFyR3JhZGllbnQ+PC9kZWZzPjwvc3ZnPg==”
- “Antigravity”
- “data:image/svg+xml;base64,PHN2ZyBoZWlnaHQ9IjFlbSIgc3R5bGU9ImZsZXg6bm9uZTtsaW5lLWhlaWdodDoxIiB2aWV3Qm94PSIwIDAgMjQgMjQiIHdpZHRoPSIxZW0iIHhtbG5zPSJodHRwOi8vd3d3LnczLm9yZy8yMDAwL3N2ZyI+PHRpdGxlPkFudGlncmF2aXR5PC90aXRsZT48bWFzayBoZWlnaHQ9IjIzIiBpZD0ibG9iZS1pY29ucy1hbnRpZ3Jhdml0eS0wLV9SXzBfIiBtYXNrVW5pdHM9InVzZXJTcGFjZU9uVXNlIiB3aWR0aD0iMjQiIHg9IjAiIHk9IjEiPjxwYXRoIGQ9Ik0yMS43NTEgMjIuNjA3YzEuMzQgMS4wMDUgMy4zNS4zMzUgMS41MDgtMS41MDhDMTcuNzMgMTUuNzQgMTguOTA0IDEgMTIuMDM3IDEgNS4xNyAxIDYuMzQyIDE1Ljc0LjgxNSAyMS4xYy0yLjAxIDIuMDA5LjE2NyAyLjUxMSAxLjUwNyAxLjUwNiA1LjE5Mi0zLjUxNyA0Ljg1Ny05LjcxNCA5LjcxNS05LjcxNCA0Ljg1NyAwIDQuNTIyIDYuMTk3IDkuNzE0IDkuNzE1eiIgZmlsbD0iI2ZmZiI+PC9wYXRoPjwvbWFzaz48ZyBtYXNrPSJ1cmwoI2xvYmUtaWNvbnMtYW50aWdyYXZpdHktMC1fUl8wXykiPjxnIGZpbHRlcj0idXJsKCNsb2JlLWljb25zLWFudGlncmF2aXR5LTEtX1JfMF8pIj48cGF0aCBkPSJNLTEuMDE4LTMuOTkyYy0uNDA4IDMuNTkxIDIuNjg2IDYuODkgNi45MSA3LjM3IDQuMjI1LjQ4IDcuOTgtMi4wNDMgOC4zODctNS42MzMuNDA4LTMuNTktMi42ODYtNi44OS02LjkxLTcuMzctNC4yMjUtLjQ3OS03Ljk4IDIuMDQzLTguMzg3IDUuNjMzeiIgZmlsbD0iI0ZGRTQzMiI+PC9wYXRoPjwvZz48ZyBmaWx0ZXI9InVybCgjbG9iZS1pY29ucy1hbnRpZ3Jhdml0eS0yLV9SXzBfKSI+PHBhdGggZD0iTTE1LjI2OSA3Ljc0N2MxLjA1OCA0LjU1NyA1LjY5MSA3LjM3NCAxMC4zNDggNi4yOTMgNC42NTctMS4wODIgNy41NzUtNS42NTMgNi41MTYtMTAuMjEtMS4wNTgtNC41NTYtNS42OTEtNy4zNzQtMTAuMzQ4LTYuMjkyLTQuNjU3IDEuMDgyLTcuNTc1IDUuNjUzLTYuNTE2IDEwLjIxeiIgZmlsbD0iI0ZDNDEzRCI+PC9wYXRoPjwvZz48ZyBmaWx0ZXI9InVybCgjbG9iZS1pY29ucy1hbnRpZ3Jhdml0eS0zLV9SXzBfKSI+PHBhdGggZD0iTS0xMi40NDMgMTAuODA0YzEuMzM4IDQuNzAzIDcuMzYgNy4xMSAxMy40NTMgNS4zNzggNi4wOTItMS43MzMgOS45NDctNi45NSA4LjYxLTExLjY1MkM4LjI4Mi0uMTczIDIuMjYtMi41OC0zLjgzMy0uODQ4LTkuOTI1Ljg4NC0xMy43OCA2LjEtMTIuNDQzIDEwLjgwNHoiIGZpbGw9IiMwMEI5NUMiPjwvcGF0aD48L2c+PGcgZmlsdGVyPSJ1cmwoI2xvYmUtaWNvbnMtYW50aWdyYXZpdHktNC1fUl8wXykiPjxwYXRoIGQ9Ik0tMTIuNDQzIDEwLjgwNGMxLjMzOCA0LjcwMyA3LjM2IDcuMTEgMTMuNDUzIDUuMzc4IDYuMDkyLTEuNzMzIDkuOTQ3LTYuOTUgOC42MS0xMS42NTJDOC4yODItLjE3MyAyLjI2LTIuNTgtMy44MzMtLjg0OC05LjkyNS44ODQtMTMuNzggNi4xLTEyLjQ0MyAxMC44MDR6IiBmaWxsPSIjMDBCOTVDIj48L3BhdGg+PC9nPjxnIGZpbHRlcj0idXJsKCNsb2JlLWljb25zLWFudGlncmF2aXR5LTUtX1JfMF8pIj48cGF0aCBkPSJNLTcuNjA4IDE0LjcwM2MzLjM1MiAzLjQyNCA5LjEyNiAzLjIwOCAxMi44OTYtLjQ4MyAzLjc3LTMuNjkgNC4xMDgtOS40NTkuNzU2LTEyLjg4M0MyLjY5LTIuMDg3LTMuMDgzLTEuODcxLTYuODUzIDEuODJjLTMuNzcgMy42OS00LjEwOCA5LjQ1OC0uNzU1IDEyLjg4M3oiIGZpbGw9IiMwMEI5NUMiPjwvcGF0aD48L2c+PGcgZmlsdGVyPSJ1cmwoI2xvYmUtaWNvbnMtYW50aWdyYXZpdHktNi1fUl8wXykiPjxwYXRoIGQ9Ik05LjkzMiAyNy42MTdjMS4wNCA0LjQ4MiA1LjM4NCA3LjMwMyA5LjcgNi4zIDQuMzE2LTEuMDAyIDYuOTcxLTUuNDQ4IDUuOTMtOS45My0xLjA0LTQuNDgzLTUuMzg0LTcuMzA0LTkuNy02LjMwMS00LjMxNiAxLjAwMi02Ljk3MSA1LjQ0OC01LjkzIDkuOTN6IiBmaWxsPSIjMzE4NkZGIj48L3BhdGg+PC9nPjxnIGZpbHRlcj0idXJsKCNsb2JlLWljb25zLWFudGlncmF2aXR5LTctX1JfMF8pIj48cGF0aCBkPSJNMi41NzItOC4xODVDLjM5Mi0zLjMyOSAyLjc3OCAyLjQ3MiA3LjkgNC43NzFjNS4xMjIgMi4zIDExLjA0Mi4yMjcgMTMuMjIyLTQuNjMgMi4xOC00Ljg1NS0uMjA1LTEwLjY1Ni01LjMyNy0xMi45NTUtNS4xMjItMi4zLTExLjA0Mi0uMjI3LTEzLjIyMiA0LjYzeiIgZmlsbD0iI0ZCQkMwNCI+PC9wYXRoPjwvZz48ZyBmaWx0ZXI9InVybCgjbG9iZS1pY29ucy1hbnRpZ3Jhdml0eS04LV9SXzBfKSI+PHBhdGggZD0iTS0zLjI2NyAzOC42ODZjLTUuMjc3LTIuMDcyIDMuNzQyLTE5LjExNyA1Ljk4NC0yNC44MyAyLjI0My01LjcxMiA4LjM0LTguNjY0IDEzLjYxNi02LjU5MiA1LjI3OCAyLjA3MSAxMS41MzMgMTMuNDgyIDkuMjkgMTkuMTk1LTIuMjQyIDUuNzEzLTIzLjYxMyAxNC4yOTgtMjguODkgMTIuMjI3eiIgZmlsbD0iIzMxODZGRiI+PC9wYXRoPjwvZz48ZyBmaWx0ZXI9InVybCgjbG9iZS1pY29ucy1hbnRpZ3Jhdml0eS05LV9SXzBfKSI+PHBhdGggZD0iTTI4LjcxIDE3LjQ3MWMtMS40MTMgMS42NDktNS4xLjgwOC04LjIzNi0xLjg3OC0zLjEzNS0yLjY4Ny00LjUzMS02LjIwMS0zLjExOC03Ljg1IDEuNDEyLTEuNjQ5IDUuMS0uODA4IDguMjM1IDEuODc4czQuNTMyIDYuMiAzLjExOSA3Ljg1eiIgZmlsbD0iIzc0OUJGRiI+PC9wYXRoPjwvZz48ZyBmaWx0ZXI9InVybCgjbG9iZS1pY29ucy1hbnRpZ3Jhdml0eS0xMC1fUl8wXykiPjxwYXRoIGQ9Ik0xOC4xNjMgOS4wNzdjNS44MSAzLjkzIDEyLjUwMiA0LjE5IDE0Ljk0Ni41NzcgMi40NDMtMy42MTItLjI4Ny05LjcyNy02LjA5OC0xMy42NTgtNS44MS0zLjkzMS0xMi41MDItNC4xOS0xNC45NDYtLjU3Ny0yLjQ0MyAzLjYxMi4yODcgOS43MjcgNi4wOTggMTMuNjU4eiIgZmlsbD0iI0ZDNDEzRCI+PC9wYXRoPjwvZz48ZyBmaWx0ZXI9InVybCgjbG9iZS1pY29ucy1hbnRpZ3Jhdml0eS0xMS1fUl8wXykiPjxwYXRoIGQ9Ik0tLjkxNSAyLjY4NGMtMS40NCAzLjQ3My0uOTcgNi45NjcgMS4wNSA3LjgwNCAyLjAyLjgzNyA0LjgyNC0xLjMgNi4yNjQtNC43NzIgMS40NC0zLjQ3My45Ny02Ljk2Ny0xLjA1LTcuODA0LTIuMDItLjgzNy00LjgyNCAxLjMtNi4yNjQgNC43NzJ6IiBmaWxsPSIjRkZFRTQ4Ij48L3BhdGg+PC9nPjwvZz48ZGVmcz48ZmlsdGVyIGNvbG9yLWludGVycG9sYXRpb24tZmlsdGVycz0ic1JHQiIgZmlsdGVyVW5pdHM9InVzZXJTcGFjZU9uVXNlIiBoZWlnaHQ9IjE3LjU4NyIgaWQ9ImxvYmUtaWNvbnMtYW50aWdyYXZpdHktMS1fUl8wXyIgd2lkdGg9IjE5LjgzOCIgeD0iLTMuMjg4IiB5PSItMTEuOTE3Ij48ZmVGbG9vZCBmbG9vZC1vcGFjaXR5PSIwIiByZXN1bHQ9IkJhY2tncm91bmRJbWFnZUZpeCI+PC9mZUZsb29kPjxmZUJsZW5kIGluPSJTb3VyY2VHcmFwaGljIiBpbjI9IkJhY2tncm91bmRJbWFnZUZpeCIgcmVzdWx0PSJzaGFwZSI+PC9mZUJsZW5kPjxmZUdhdXNzaWFuQmx1ciByZXN1bHQ9ImVmZmVjdDFfZm9yZWdyb3VuZEJsdXJfOTc3XzExNSIgc3RkRGV2aWF0aW9uPSIxLjExNyI+PC9mZUdhdXNzaWFuQmx1cj48L2ZpbHRlcj48ZmlsdGVyIGNvbG9yLWludGVycG9sYXRpb24tZmlsdGVycz0ic1JHQiIgZmlsdGVyVW5pdHM9InVzZXJTcGFjZU9uVXNlIiBoZWlnaHQ9IjM4LjU2NSIgaWQ9ImxvYmUtaWNvbnMtYW50aWdyYXZpdHktMi1fUl8wXyIgd2lkdGg9IjM4LjkiIHg9IjQuMjUxIiB5PSItMTMuNDkzIj48ZmVGbG9vZCBmbG9vZC1vcGFjaXR5PSIwIiByZXN1bHQ9IkJhY2tncm91bmRJbWFnZUZpeCI+PC9mZUZsb29kPjxmZUJsZW5kIGluPSJTb3VyY2VHcmFwaGljIiBpbjI9IkJhY2tncm91bmRJbWFnZUZpeCIgcmVzdWx0PSJzaGFwZSI+PC9mZUJsZW5kPjxmZUdhdXNzaWFuQmx1ciByZXN1bHQ9ImVmZmVjdDFfZm9yZWdyb3VuZEJsdXJfOTc3XzExNSIgc3RkRGV2aWF0aW9uPSI1LjQiPjwvZmVHYXVzc2lhbkJsdXI+PC9maWx0ZXI+PGZpbHRlciBjb2xvci1pbnRlcnBvbGF0aW9uLWZpbHRlcnM9InNSR0IiIGZpbHRlclVuaXRzPSJ1c2VyU3BhY2VPblVzZSIgaGVpZ2h0PSIzNi41MTciIGlkPSJsb2JlLWljb25zLWFudGlncmF2aXR5LTMtX1JfMF8iIHdpZHRoPSI0MC45NTUiIHg9Ii0yMS44ODkiIHk9Ii0xMC41OTIiPjxmZUZsb29kIGZsb29kLW9wYWNpdHk9IjAiIHJlc3VsdD0iQmFja2dyb3VuZEltYWdlRml4Ij48L2ZlRmxvb2Q+PGZlQmxlbmQgaW49IlNvdXJjZUdyYXBoaWMiIGluMj0iQmFja2dyb3VuZEltYWdlRml4IiByZXN1bHQ9InNoYXBlIj48L2ZlQmxlbmQ+PGZlR2F1c3NpYW5CbHVyIHJlc3VsdD0iZWZmZWN0MV9mb3JlZ3JvdW5kQmx1cl85NzdfMTE1IiBzdGREZXZpYXRpb249IjQuNTkxIj48L2ZlR2F1c3NpYW5CbHVyPjwvZmlsdGVyPjxmaWx0ZXIgY29sb3ItaW50ZXJwb2xhdGlvbi1maWx0ZXJzPSJzUkdCIiBmaWx0ZXJVbml0cz0idXNlclNwYWNlT25Vc2UiIGhlaWdodD0iMzYuNTE3IiBpZD0ibG9iZS1pY29ucy1hbnRpZ3Jhdml0eS00LV9SXzBfIiB3aWR0aD0iNDAuOTU1IiB4PSItMjEuODg5IiB5PSItMTAuNTkyIj48ZmVGbG9vZCBmbG9vZC1vcGFjaXR5PSIwIiByZXN1bHQ9IkJhY2tncm91bmRJbWFnZUZpeCI+PC9mZUZsb29kPjxmZUJsZW5kIGluPSJTb3VyY2VHcmFwaGljIiBpbjI9IkJhY2tncm91bmRJbWFnZUZpeCIgcmVzdWx0PSJzaGFwZSI+PC9mZUJsZW5kPjxmZUdhdXNzaWFuQmx1ciByZXN1bHQ9ImVmZmVjdDFfZm9yZWdyb3VuZEJsdXJfOTc3XzExNSIgc3RkRGV2aWF0aW9uPSI0LjU5MSI+PC9mZUdhdXNzaWFuQmx1cj48L2ZpbHRlcj48ZmlsdGVyIGNvbG9yLWludGVycG9sYXRpb24tZmlsdGVycz0ic1JHQiIgZmlsdGVyVW5pdHM9InVzZXJTcGFjZU9uVXNlIiBoZWlnaHQ9IjM2LjU5NSIgaWQ9ImxvYmUtaWNvbnMtYW50aWdyYXZpdHktNS1fUl8wXyIgd2lkdGg9IjM2LjYzMiIgeD0iLTE5LjA5OSIgeT0iLTEwLjI3OCI+PGZlRmxvb2QgZmxvb2Qtb3BhY2l0eT0iMCIgcmVzdWx0PSJCYWNrZ3JvdW5kSW1hZ2VGaXgiPjwvZmVGbG9vZD48ZmVCbGVuZCBpbj0iU291cmNlR3JhcGhpYyIgaW4yPSJCYWNrZ3JvdW5kSW1hZ2VGaXgiIHJlc3VsdD0ic2hhcGUiPjwvZmVCbGVuZD48ZmVHYXVzc2lhbkJsdXIgcmVzdWx0PSJlZmZlY3QxX2ZvcmVncm91bmRCbHVyXzk3N18xMTUiIHN0ZERldmlhdGlvbj0iNC41OTEiPjwvZmVHYXVzc2lhbkJsdXI+PC9maWx0ZXI+PGZpbHRlciBjb2xvci1pbnRlcnBvbGF0aW9uLWZpbHRlcnM9InNSR0IiIGZpbHRlclVuaXRzPSJ1c2VyU3BhY2VPblVzZSIgaGVpZ2h0PSIzNC4wODciIGlkPSJsb2JlLWljb25zLWFudGlncmF2aXR5LTYtX1JfMF8iIHdpZHRoPSIzMy41MzMiIHg9Ii45ODEiIHk9IjguNzU4Ij48ZmVGbG9vZCBmbG9vZC1vcGFjaXR5PSIwIiByZXN1bHQ9IkJhY2tncm91bmRJbWFnZUZpeCI+PC9mZUZsb29kPjxmZUJsZW5kIGluPSJTb3VyY2VHcmFwaGljIiBpbjI9IkJhY2tncm91bmRJbWFnZUZpeCIgcmVzdWx0PSJzaGFwZSI+PC9mZUJsZW5kPjxmZUdhdXNzaWFuQmx1ciByZXN1bHQ9ImVmZmVjdDFfZm9yZWdyb3VuZEJsdXJfOTc3XzExNSIgc3RkRGV2aWF0aW9uPSI0LjM2MyI+PC9mZUdhdXNzaWFuQmx1cj48L2ZpbHRlcj48ZmlsdGVyIGNvbG9yLWludGVycG9sYXRpb24tZmlsdGVycz0ic1JHQiIgZmlsdGVyVW5pdHM9InVzZXJTcGFjZU9uVXNlIiBoZWlnaHQ9IjM1LjI3NiIgaWQ9ImxvYmUtaWNvbnMtYW50aWdyYXZpdHktNy1fUl8wXyIgd2lkdGg9IjM1Ljk3OCIgeD0iLTYuMTQzIiB5PSItMjEuNjU5Ij48ZmVGbG9vZCBmbG9vZC1vcGFjaXR5PSIwIiByZXN1bHQ9IkJhY2tncm91bmRJbWFnZUZpeCI+PC9mZUZsb29kPjxmZUJsZW5kIGluPSJTb3VyY2VHcmFwaGljIiBpbjI9IkJhY2tncm91bmRJbWFnZUZpeCIgcmVzdWx0PSJzaGFwZSI+PC9mZUJsZW5kPjxmZUdhdXNzaWFuQmx1ciByZXN1bHQ9ImVmZmVjdDFfZm9yZWdyb3VuZEJsdXJfOTc3XzExNSIgc3RkRGV2aWF0aW9uPSIzLjk1NCI+PC9mZUdhdXNzaWFuQmx1cj48L2ZpbHRlcj48ZmlsdGVyIGNvbG9yLWludGVycG9sYXRpb24tZmlsdGVycz0ic1JHQiIgZmlsdGVyVW5pdHM9InVzZXJTcGFjZU9uVXNlIiBoZWlnaHQ9IjQ2LjUyMyIgaWQ9ImxvYmUtaWNvbnMtYW50aWdyYXZpdHktOC1fUl8wXyIgd2lkdGg9IjQ1LjExNCIgeD0iLTExLjk2IiB5PSItLjQ2Ij48ZmVGbG9vZCBmbG9vZC1vcGFjaXR5PSIwIiByZXN1bHQ9IkJhY2tncm91bmRJbWFnZUZpeCI+PC9mZUZsb29kPjxmZUJsZW5kIGluPSJTb3VyY2VHcmFwaGljIiBpbjI9IkJhY2tncm91bmRJbWFnZUZpeCIgcmVzdWx0PSJzaGFwZSI+PC9mZUJsZW5kPjxmZUdhdXNzaWFuQmx1ciByZXN1bHQ9ImVmZmVjdDFfZm9yZWdyb3VuZEJsdXJfOTc3XzExNSIgc3RkRGV2aWF0aW9uPSIzLjUzMSI+PC9mZUdhdXNzaWFuQmx1cj48L2ZpbHRlcj48ZmlsdGVyIGNvbG9yLWludGVycG9sYXRpb24tZmlsdGVycz0ic1JHQiIgZmlsdGVyVW5pdHM9InVzZXJTcGFjZU9uVXNlIiBoZWlnaHQ9IjI0LjA1NCIgaWQ9ImxvYmUtaWNvbnMtYW50aWdyYXZpdHktOS1fUl8wXyIgd2lkdGg9IjI1LjA5NCIgeD0iMTAuNDg1IiB5PSIuNTgiPjxmZUZsb29kIGZsb29kLW9wYWNpdHk9IjAiIHJlc3VsdD0iQmFja2dyb3VuZEltYWdlRml4Ij48L2ZlRmxvb2Q+PGZlQmxlbmQgaW49IlNvdXJjZUdyYXBoaWMiIGluMj0iQmFja2dyb3VuZEltYWdlRml4IiByZXN1bHQ9InNoYXBlIj48L2ZlQmxlbmQ+PGZlR2F1c3NpYW5CbHVyIHJlc3VsdD0iZWZmZWN0MV9mb3JlZ3JvdW5kQmx1cl85NzdfMTE1IiBzdGREZXZpYXRpb249IjMuMTU5Ij48L2ZlR2F1c3NpYW5CbHVyPjwvZmlsdGVyPjxmaWx0ZXIgY29sb3ItaW50ZXJwb2xhdGlvbi1maWx0ZXJzPSJzUkdCIiBmaWx0ZXJVbml0cz0idXNlclNwYWNlT25Vc2UiIGhlaWdodD0iMzAuMDA3IiBpZD0ibG9iZS1pY29ucy1hbnRpZ3Jhdml0eS0xMC1fUl8wXyIgd2lkdGg9IjMzLjUwOCIgeD0iNS44MzMiIHk9Ii0xMi40NjciPjxmZUZsb29kIGZsb29kLW9wYWNpdHk9IjAiIHJlc3VsdD0iQmFja2dyb3VuZEltYWdlRml4Ij48L2ZlRmxvb2Q+PGZlQmxlbmQgaW49IlNvdXJjZUdyYXBoaWMiIGluMj0iQmFja2dyb3VuZEltYWdlRml4IiByZXN1bHQ9InNoYXBlIj48L2ZlQmxlbmQ+PGZlR2F1c3NpYW5CbHVyIHJlc3VsdD0iZWZmZWN0MV9mb3JlZ3JvdW5kQmx1cl85NzdfMTE1IiBzdGREZXZpYXRpb249IjIuNjY5Ij48L2ZlR2F1c3NpYW5CbHVyPjwvZmlsdGVyPjxmaWx0ZXIgY29sb3ItaW50ZXJwb2xhdGlvbi1maWx0ZXJzPSJzUkdCIiBmaWx0ZXJVbml0cz0idXNlclNwYWNlT25Vc2UiIGhlaWdodD0iMjYuMTUxIiBpZD0ibG9iZS1pY29ucy1hbnRpZ3Jhdml0eS0xMS1fUl8wXyIgd2lkdGg9IjIyLjE5NCIgeD0iLTguMzU1IiB5PSItOC44NzYiPjxmZUZsb29kIGZsb29kLW9wYWNpdHk9IjAiIHJlc3VsdD0iQmFja2dyb3VuZEltYWdlRml4Ij48L2ZlRmxvb2Q+PGZlQmxlbmQgaW49IlNvdXJjZUdyYXBoaWMiIGluMj0iQmFja2dyb3VuZEltYWdlRml4IiByZXN1bHQ9InNoYXBlIj48L2ZlQmxlbmQ+PGZlR2F1c3NpYW5CbHVyIHJlc3VsdD0iZWZmZWN0MV9mb3JlZ3JvdW5kQmx1cl85NzdfMTE1IiBzdGREZXZpYXRpb249IjMuMzAzIj48L2ZlR2F1c3NpYW5CbHVyPjwvZmlsdGVyPjwvZGVmcz48L3N2Zz4=”
- “Shell”
- “SIGO-22 merged into integration branch”
- “Standards and Spec reviews running in parallel.”
- “pnpm check”
- “lint ✓ types ✓ boundaries ✓”
- “❯ 1 Mark as unverified, advance to done”
- “Your last keypress”
- “was not delivered.”
- “SIGO-13 wrap-up”
- “View”
- “Terminal · Chat · Changes”
- “Zoom pane”
- “Resize pane”
- “Font size”
- “Insert file…”
- “⌘⇧O”
- “Close pane (keep running)”
- “⌘W”
- “End terminal”
- “Cancel”
- “Choose again…”
- “Close”
- “View terminal”
- “No uncommitted changes”
- “Relative to HEAD · feat/sigo-13”
- “This terminal is not in a git repository”
- “Current directory ~/Downloads; changes will appear here after you enter a repository”
- “Reading changes timed out”
- “git did not respond within 2 seconds; the terminal is unaffected”
- “Binary file, no preview”
- “docs/design/export/MainCards/default.dark.png · Shows changed line count only”
- “Codex review”
- “Drop to the left of this pane”
- “Drop to the right of this pane”
- “Drop above this pane”
- “Drop below this pane”
- “Swap with this pane”
- “Drop as a full-width row above the layout”
- “claude · sigo-13 · feat/sigo-13”
- “, process exited”
- “, interrupted”
- “, computer offline”
- “Terminal”
- “Chat”
