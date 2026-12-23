<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · Workbench · Command jump (MainPromptJump)

- Source: [MainPromptJump.dc.html](../MainPromptJump.dc.html)
- Source hash: `sha256:6ec13c4b834b6635`
- Page title: Sigo Workbench · Command jump
- Group: Desktop / Web
- Preview size: 1440 × 900
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `marks` | enum | jump / unavailable | "jump" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| marks=jump / unavailable | desktop | not-started | 0 |
| marks=jump / unavailable | web | not-started | 0 |

State screenshots (run `pnpm design:render MainPromptJump` into `docs/design/export/MainPromptJump/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| marks=jump | dark | `MainPromptJump/marks-jump.dark.png` |
| marks=jump | light | `MainPromptJump/marks-jump.light.png` |
| marks=unavailable | dark | `MainPromptJump/marks-unavailable.dark.png` |
| marks=unavailable | light | `MainPromptJump/marks-unavailable.light.png` |

## Shared components

- **DeskShell** (theme={{theme}}, focus=zsh, claude-view=terminal, pane-props={{paneProps}}, grid={{grid}})

## Token

Does not reference tokens.

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- component **DeskShell**

## Copy

### Template

The template has no copy.

### Script (default data and state-switched copy)

- “git:(feat/sigo-13) pnpm check”
- “lint ✓ types ✓ boundaries ✓”
- “tests 412 passed · 0 failed”
- “git:(feat/sigo-13) pnpm test:e2e --grep pane”
- “Running 18 tests using 4 workers”
- “✘ pane-chrome.spec.ts:41 pane title bar shows status”
- “Expected: "Needs you"”
- “Received: ""”
- “git:(feat/sigo-13) git log --oneline -3”
- “Merge SIGO-22”
- “feat(ui): mobile overlays”
- “git:(feat/sigo-13)”
- “zsh · sigo-13”
- “Command 4 of 6”
- “Sigo can’t find the commands in this terminal”
- “minmax(0, 1fr) minmax(0, 1.4fr)”
