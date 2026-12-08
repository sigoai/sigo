<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · Workbench · Interrupted resume (MainInterrupted)

- Source: [MainInterrupted.dc.html](../MainInterrupted.dc.html)
- Source hash: `sha256:2dd2a02ae8a3aec8`
- Page title: Sigo Workbench · Interrupted resume
- Group: Desktop / Web
- Preview size: 1440 × 900
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `resume` | enum | agent / shellOnly | "agent" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Deviations |
| --- | --- | --- | --- |
| resume=agent / shellOnly | desktop | not-started | 0 |
| resume=agent / shellOnly | web | not-started | 0 |

State screenshots (run `pnpm design:render MainInterrupted` into `docs/design/export/MainInterrupted/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| resume=agent | dark | `MainInterrupted/resume-agent.dark.png` |
| resume=agent | light | `MainInterrupted/resume-agent.light.png` |
| resume=shellOnly | dark | `MainInterrupted/resume-shellOnly.dark.png` |
| resume=shellOnly | light | `MainInterrupted/resume-shellOnly.light.png` |

## Shared components

- **DeskShell** (theme={{theme}}, focus=claude, claude-view=terminal, pane-props={{paneProps}})

## Token

Does not reference tokens.

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- component **DeskShell**

## Copy

### Template

The template has no copy.

### Script (default data and state-switched copy)

- “Interrupted · computer restarted”
- “Today 09:12 · ~/repos/sigo/.worktrees/sigo-13”
- “Conversation history is intact; resume makes Claude pick up the last turn”
- “Resume Claude conversation”
- “Open shell in original directory”
- “Interrupted · host process lost”
- “No resumable conversation found”
