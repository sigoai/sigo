<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · Workbench · Sidebar states (MainInboxPins)

- Source: [MainInboxPins.dc.html](../MainInboxPins.dc.html)
- Source hash: `sha256:a65267f9cb76bba7`
- Page title: Main window · Pinned, reminders and closed Spaces
- Group: Desktop / Web
- Preview size: 1440 × 900
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `state` | enum | pinned / rowMenu / reminder / closed | "pinned" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| state=pinned | desktop | not-started | 0 |
| state=pinned | web | not-started | 0 |
| state=rowMenu | desktop | partial | 1 |
| state=rowMenu | web | partial | 0 |
| state=reminder / closed | web | not-started | 0 |
| state=reminder / closed | desktop | partial | 0 |

State screenshots (run `pnpm design:render MainInboxPins` into `docs/design/export/MainInboxPins/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| state=pinned | dark | `MainInboxPins/state-pinned.dark.png` |
| state=pinned | light | `MainInboxPins/state-pinned.light.png` |
| state=rowMenu | dark | `MainInboxPins/state-rowMenu.dark.png` |
| state=rowMenu | light | `MainInboxPins/state-rowMenu.light.png` |
| state=reminder | dark | `MainInboxPins/state-reminder.dark.png` |
| state=reminder | light | `MainInboxPins/state-reminder.light.png` |
| state=closed | dark | `MainInboxPins/state-closed.dark.png` |
| state=closed | light | `MainInboxPins/state-closed.light.png` |

## Shared components

- **DeskShell** (theme={{theme}}, focus=claude, claude-view=terminal, inbox={{inbox}})

## Token

Does not reference tokens.

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- component **DeskShell**

## Copy

### Template

The template has no copy.

### Script (default data and state-switched copy)

- “SIGO-13 wrap-up”
- “Review MR 769”
- “Computer slowdown check”
- “MacBook Pro”
- “Working”
