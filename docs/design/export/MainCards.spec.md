<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · Workbench · Cards (dark) (MainCards)

- Source: [MainCards.dc.html](../MainCards.dc.html)
- Source hash: `sha256:846520abef806797`
- Page title: Sigo Workbench · Cards
- Group: Desktop / Web
- Preview size: 1440 × 900
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `state` | enum | terminal / otherPane / onlyThis / moving / swapping / chat / chatInTerminal / chatFinished / chatNext / chatLast | "terminal" |
| `width` | enum | wide / narrow | "wide" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| state=terminal / otherPane | desktop | partial | 0 |
| state=onlyThis, width=wide | desktop | partial | 0 |
| state=moving / swapping, width=wide | desktop | partial | 0 |
| state=chat / chatInTerminal, width=wide | desktop | partial | 0 |
| state=chatFinished / chatNext / chatLast, width=wide | desktop | partial | 0 |
| state=terminal / chat, width=narrow | desktop | not-started | 0 |

State screenshots (run `pnpm design:render MainCards` into `docs/design/export/MainCards/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| state=terminal | dark | `MainCards/state-terminal.dark.png` |
| state=terminal | light | `MainCards/state-terminal.light.png` |
| state=otherPane | dark | `MainCards/state-otherPane.dark.png` |
| state=otherPane | light | `MainCards/state-otherPane.light.png` |
| state=onlyThis, width=wide | dark | `MainCards/state-onlyThis__width-wide.dark.png` |
| state=onlyThis, width=wide | light | `MainCards/state-onlyThis__width-wide.light.png` |
| state=moving, width=wide | dark | `MainCards/state-moving__width-wide.dark.png` |
| state=moving, width=wide | light | `MainCards/state-moving__width-wide.light.png` |
| state=swapping, width=wide | dark | `MainCards/state-swapping__width-wide.dark.png` |
| state=swapping, width=wide | light | `MainCards/state-swapping__width-wide.light.png` |
| state=chat, width=wide | dark | `MainCards/state-chat__width-wide.dark.png` |
| state=chat, width=wide | light | `MainCards/state-chat__width-wide.light.png` |
| state=chatInTerminal, width=wide | dark | `MainCards/state-chatInTerminal__width-wide.dark.png` |
| state=chatInTerminal, width=wide | light | `MainCards/state-chatInTerminal__width-wide.light.png` |
| state=chatFinished, width=wide | dark | `MainCards/state-chatFinished__width-wide.dark.png` |
| state=chatFinished, width=wide | light | `MainCards/state-chatFinished__width-wide.light.png` |
| state=chatNext, width=wide | dark | `MainCards/state-chatNext__width-wide.dark.png` |
| state=chatNext, width=wide | light | `MainCards/state-chatNext__width-wide.light.png` |
| state=chatLast, width=wide | dark | `MainCards/state-chatLast__width-wide.dark.png` |
| state=chatLast, width=wide | light | `MainCards/state-chatLast__width-wide.light.png` |
| state=terminal, width=narrow | dark | `MainCards/state-terminal__width-narrow.dark.png` |
| state=terminal, width=narrow | light | `MainCards/state-terminal__width-narrow.light.png` |
| state=chat, width=narrow | dark | `MainCards/state-chat__width-narrow.dark.png` |
| state=chat, width=narrow | light | `MainCards/state-chat__width-narrow.light.png` |

## Shared components

- **DeskShell** (width={{width}}, theme={{theme}}, focus={{focus}}, claude-view={{claudeView}}, request-mode={{requestMode}}, tucked={{tucked}}, pane-props={{paneProps}}, panes={{panes}}, current={{current}}, inbox={{inbox}})

## Token

`--elevation-modal`, `--elevation-overlay`, `--fg`, `--fg-muted`, `--fg-on-popover`, `--font-sans`, `--line-hair`, `--line-overlay`, `--radius-row`, `--surface-ground`, `--surface-popover`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- component **DeskShell**
- if `{{isDragging}}`
  - div role=“img” aria-label=“Moving zsh”
    - svg
    - “zsh”

## Copy

### Template

- “Moving zsh”
- “zsh”

### Script (default data and state-switched copy)

- “Computer slowdown check”
- “Audit terminal shortcuts”
- “SIGO-13 wrap-up”
- “pnpm dev:web”
- “· sigo · feat/sigo-13”
