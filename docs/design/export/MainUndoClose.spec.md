<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · Workbench · Undo close (MainUndoClose)

- Source: [MainUndoClose.dc.html](../MainUndoClose.dc.html)
- Source hash: `sha256:28294c9cd8936896`
- Page title: Sigo Workbench · Undo close
- Group: Desktop / Web
- Preview size: 1440 × 900
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `undo` | enum | offer / fallback / failed | "offer" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Deviations |
| --- | --- | --- | --- |
| undo=offer / fallback / failed | desktop | not-started | 0 |
| undo=offer / fallback / failed | web | not-started | 0 |

State screenshots (run `pnpm design:render MainUndoClose` into `docs/design/export/MainUndoClose/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| undo=offer | dark | `MainUndoClose/undo-offer.dark.png` |
| undo=offer | light | `MainUndoClose/undo-offer.light.png` |
| undo=fallback | dark | `MainUndoClose/undo-fallback.dark.png` |
| undo=fallback | light | `MainUndoClose/undo-fallback.light.png` |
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

- “Closed pane "zsh", terminal still running”
- “Undo”
- “⌘⇧T”
- “Restored "zsh" in a new tab”
- “The original tab layout was changed by iPhone, so it did not fit back in place”
- “Could not restore "zsh"”
- “This terminal has exited; the current layout stays as is”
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
