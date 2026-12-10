<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · Workbench · Cards (dark) (MainCards)

- Source: [MainCards.dc.html](../MainCards.dc.html)
- Source hash: `sha256:77beb59adea79587`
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
| `requestMode` | enum | options / terminal | "options" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| focus=claude / zsh / dev, claudeView=terminal, requestMode=options / terminal | desktop | partial | 0 |
| focus=claude / zsh / dev, claudeView=terminal, requestMode=options / terminal | web | partial | 0 |
| claudeView=chat | desktop | not-started | 0 |
| claudeView=chat | web | not-started | 0 |

State screenshots (run `pnpm design:render MainCards` into `docs/design/export/MainCards/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| focus=claude, claudeView=terminal, requestMode=options | dark | `MainCards/focus-claude__claudeView-terminal__requestMode-options.dark.png` |
| focus=claude, claudeView=terminal, requestMode=options | light | `MainCards/focus-claude__claudeView-terminal__requestMode-options.light.png` |
| focus=claude, claudeView=terminal, requestMode=terminal | dark | `MainCards/focus-claude__claudeView-terminal__requestMode-terminal.dark.png` |
| focus=claude, claudeView=terminal, requestMode=terminal | light | `MainCards/focus-claude__claudeView-terminal__requestMode-terminal.light.png` |
| focus=zsh, claudeView=terminal, requestMode=options | dark | `MainCards/focus-zsh__claudeView-terminal__requestMode-options.dark.png` |
| focus=zsh, claudeView=terminal, requestMode=options | light | `MainCards/focus-zsh__claudeView-terminal__requestMode-options.light.png` |
| focus=zsh, claudeView=terminal, requestMode=terminal | dark | `MainCards/focus-zsh__claudeView-terminal__requestMode-terminal.dark.png` |
| focus=zsh, claudeView=terminal, requestMode=terminal | light | `MainCards/focus-zsh__claudeView-terminal__requestMode-terminal.light.png` |
| focus=dev, claudeView=terminal, requestMode=options | dark | `MainCards/focus-dev__claudeView-terminal__requestMode-options.dark.png` |
| focus=dev, claudeView=terminal, requestMode=options | light | `MainCards/focus-dev__claudeView-terminal__requestMode-options.light.png` |
| focus=dev, claudeView=terminal, requestMode=terminal | dark | `MainCards/focus-dev__claudeView-terminal__requestMode-terminal.dark.png` |
| focus=dev, claudeView=terminal, requestMode=terminal | light | `MainCards/focus-dev__claudeView-terminal__requestMode-terminal.light.png` |
| claudeView=chat | dark | `MainCards/claudeView-chat.dark.png` |
| claudeView=chat | light | `MainCards/claudeView-chat.light.png` |

## Shared components

- **DeskShell** (theme={{theme}}, focus={{focus}}, claude-view={{claudeView}}, request-mode={{requestMode}})

## Token

Does not reference tokens.

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- component **DeskShell**

## Copy

### Template

The template has no copy.

### Script (default data and state-switched copy)

The script has no copy.
