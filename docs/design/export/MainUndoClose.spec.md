<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · Workbench · Undo close (MainUndoClose)

- Source: [MainUndoClose.dc.html](../MainUndoClose.dc.html)
- Source hash: `sha256:b0725bc394efcdd7`
- Page title: Sigo Workbench · Undo close
- Group: Desktop / Web
- Preview size: 1440 × 900
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `undo` | enum | offer / several / fallback / partial / failed | "offer" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| undo=offer / several | desktop | partial | 0 |
| undo=fallback / partial | desktop | partial | 1 |
| undo=failed | desktop | partial | 1 |
| undo=offer / several | web | partial | 0 |
| undo=fallback / partial | web | partial | 1 |
| undo=failed | web | partial | 1 |

State screenshots (run `pnpm design:render MainUndoClose` into `docs/design/export/MainUndoClose/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| undo=offer | dark | `MainUndoClose/undo-offer.dark.png` |
| undo=offer | light | `MainUndoClose/undo-offer.light.png` |
| undo=several | dark | `MainUndoClose/undo-several.dark.png` |
| undo=several | light | `MainUndoClose/undo-several.light.png` |
| undo=fallback | dark | `MainUndoClose/undo-fallback.dark.png` |
| undo=fallback | light | `MainUndoClose/undo-fallback.light.png` |
| undo=partial | dark | `MainUndoClose/undo-partial.dark.png` |
| undo=partial | light | `MainUndoClose/undo-partial.light.png` |
| undo=failed | dark | `MainUndoClose/undo-failed.dark.png` |
| undo=failed | light | `MainUndoClose/undo-failed.light.png` |

## Shared components

- **DeskShell** (theme={{theme}}, focus=claude, claude-view=terminal, panes={{panes}}, toast={{toast}})

## Token

Does not reference tokens.

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- component **DeskShell**

## Copy

### Template

The template has no copy.

### Script (default data and state-switched copy)

- “Closed "zsh", still running”
- “Undo”
- “⇧⌘T”
- “Closed 2 panes and 1 tab, still running”
- “Reopened "zsh" in a new tab”
- “Its original place in the layout is gone.”
- “Reopened tab "main"”
- “Could not reopen "zsh"”
- “Its program has ended.”
- “SIGO-13 wrap-up”
- “claude · sigo-13 · feat/sigo-13”
- “Waiting for reply · 4 min”
- “pnpm dev:web”
- “VITE”
- “v7.1.3 ready in 412 ms”
- “➜ Local: http://127.0.0.1:5173/”
- “hmr update”
- “sigo-13 · new tab”
- “git:(feat/sigo-13)”
