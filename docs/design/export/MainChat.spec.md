<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · Workbench · Chat view (MainChat)

- Source: [MainChat.dc.html](../MainChat.dc.html)
- Source hash: `sha256:8627bc88754d1c5a`
- Page title: Sigo Workbench · Chat view
- Group: Desktop / Web
- Preview size: 1440 × 900
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `requestMode` | enum | options / terminal | "options" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| requestMode=options / terminal | desktop | not-started | 0 |
| requestMode=options / terminal | web | not-started | 0 |

State screenshots (run `pnpm design:render MainChat` into `docs/design/export/MainChat/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| requestMode=options | dark | `MainChat/requestMode-options.dark.png` |
| requestMode=options | light | `MainChat/requestMode-options.light.png` |
| requestMode=terminal | dark | `MainChat/requestMode-terminal.dark.png` |
| requestMode=terminal | light | `MainChat/requestMode-terminal.light.png` |

## Shared components

- **MainCards** (theme={{theme}}, focus=claude, claude-view=chat, request-mode={{requestMode}})

## Token

Does not reference tokens.

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- component **MainCards**

## Copy

### Template

The template has no copy.

### Script (default data and state-switched copy)

The script has no copy.
