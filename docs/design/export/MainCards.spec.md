<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · Workbench · Cards (dark) (MainCards)

- Source: [MainCards.dc.html](../MainCards.dc.html)
- Source hash: `sha256:093cd34fb4fccaf2`
- Page title: Sigo Workbench · Cards
- Group: Desktop / Web
- Preview size: 1440 × 900
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `focus` | enum | claude / zsh / dev | "claude" |
| `claudeView` | enum | terminal / chat | "terminal" |
| `requestMode` | enum | options / question / terminal | "options" |
| `chat` | enum | asking / finished / next / last | "asking" |
| `tucked` | boolean | true / false | false |
| `drag` | enum | none / right / swap | "none" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| focus=claude / zsh / dev, claudeView=terminal, requestMode=options / terminal, drag=none | desktop | partial | 0 |
| claudeView=chat | desktop | not-started | 0 |
| drag=right / swap | desktop | not-started | 0 |
| claudeView=chat, chat=asking / finished / next / last | desktop | not-started | 0 |
| tucked=true / false | desktop | not-started | 0 |
| requestMode=question | desktop | not-started | 0 |

State screenshots (run `pnpm design:render MainCards` into `docs/design/export/MainCards/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| focus=claude, claudeView=terminal, requestMode=options, drag=none | dark | `MainCards/focus-claude__claudeView-terminal__requestMode-options__drag-none.dark.png` |
| focus=claude, claudeView=terminal, requestMode=options, drag=none | light | `MainCards/focus-claude__claudeView-terminal__requestMode-options__drag-none.light.png` |
| focus=claude, claudeView=terminal, requestMode=terminal, drag=none | dark | `MainCards/focus-claude__claudeView-terminal__requestMode-terminal__drag-none.dark.png` |
| focus=claude, claudeView=terminal, requestMode=terminal, drag=none | light | `MainCards/focus-claude__claudeView-terminal__requestMode-terminal__drag-none.light.png` |
| focus=zsh, claudeView=terminal, requestMode=options, drag=none | dark | `MainCards/focus-zsh__claudeView-terminal__requestMode-options__drag-none.dark.png` |
| focus=zsh, claudeView=terminal, requestMode=options, drag=none | light | `MainCards/focus-zsh__claudeView-terminal__requestMode-options__drag-none.light.png` |
| focus=zsh, claudeView=terminal, requestMode=terminal, drag=none | dark | `MainCards/focus-zsh__claudeView-terminal__requestMode-terminal__drag-none.dark.png` |
| focus=zsh, claudeView=terminal, requestMode=terminal, drag=none | light | `MainCards/focus-zsh__claudeView-terminal__requestMode-terminal__drag-none.light.png` |
| focus=dev, claudeView=terminal, requestMode=options, drag=none | dark | `MainCards/focus-dev__claudeView-terminal__requestMode-options__drag-none.dark.png` |
| focus=dev, claudeView=terminal, requestMode=options, drag=none | light | `MainCards/focus-dev__claudeView-terminal__requestMode-options__drag-none.light.png` |
| focus=dev, claudeView=terminal, requestMode=terminal, drag=none | dark | `MainCards/focus-dev__claudeView-terminal__requestMode-terminal__drag-none.dark.png` |
| focus=dev, claudeView=terminal, requestMode=terminal, drag=none | light | `MainCards/focus-dev__claudeView-terminal__requestMode-terminal__drag-none.light.png` |
| claudeView=chat | dark | `MainCards/claudeView-chat.dark.png` |
| claudeView=chat | light | `MainCards/claudeView-chat.light.png` |
| drag=right | dark | `MainCards/drag-right.dark.png` |
| drag=right | light | `MainCards/drag-right.light.png` |
| drag=swap | dark | `MainCards/drag-swap.dark.png` |
| drag=swap | light | `MainCards/drag-swap.light.png` |
| claudeView=chat, chat=asking | dark | `MainCards/claudeView-chat__chat-asking.dark.png` |
| claudeView=chat, chat=asking | light | `MainCards/claudeView-chat__chat-asking.light.png` |
| claudeView=chat, chat=finished | dark | `MainCards/claudeView-chat__chat-finished.dark.png` |
| claudeView=chat, chat=finished | light | `MainCards/claudeView-chat__chat-finished.light.png` |
| claudeView=chat, chat=next | dark | `MainCards/claudeView-chat__chat-next.dark.png` |
| claudeView=chat, chat=next | light | `MainCards/claudeView-chat__chat-next.light.png` |
| claudeView=chat, chat=last | dark | `MainCards/claudeView-chat__chat-last.dark.png` |
| claudeView=chat, chat=last | light | `MainCards/claudeView-chat__chat-last.light.png` |
| tucked=true | dark | `MainCards/tucked-true.dark.png` |
| tucked=true | light | `MainCards/tucked-true.light.png` |
| tucked=false | dark | `MainCards/tucked-false.dark.png` |
| tucked=false | light | `MainCards/tucked-false.light.png` |
| requestMode=question | dark | `MainCards/requestMode-question.dark.png` |
| requestMode=question | light | `MainCards/requestMode-question.light.png` |

## Shared components

- **DeskShell** (theme={{theme}}, focus={{focus}}, claude-view={{claudeView}}, request-mode={{requestMode}}, tucked={{tucked}}, pane-props={{paneProps}}, inbox={{inbox}})

## Token

`--elevation-overlay`, `--fg`, `--fg-muted`, `--fg-on-popover`, `--font-sans`, `--line-overlay`, `--radius-row`, `--surface-popover`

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

The script has no copy.
