<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# iOS · Chat view (IOSChat)

- Source: [IOSChat.dc.html](../IOSChat.dc.html)
- Source hash: `sha256:d5c0a4b097eec39e`
- Page title: Sigo iOS chat view
- Group: iOS
- Preview size: 390 × 844
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `requestMode` | enum | options / terminal | "options" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Deviations |
| --- | --- | --- | --- |
| requestMode=options / terminal | ios | partial | 2 |

State screenshots (run `pnpm design:render IOSChat` into `docs/design/export/IOSChat/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| requestMode=options | dark | `IOSChat/requestMode-options.dark.png` |
| requestMode=options | light | `IOSChat/requestMode-options.light.png` |
| requestMode=terminal | dark | `IOSChat/requestMode-terminal.dark.png` |
| requestMode=terminal | light | `IOSChat/requestMode-terminal.light.png` |

## Shared components

- **RequestCard** (platform=ios, theme={{theme}}, request-mode={{requestMode}})

## Token

`--accent`, `--fg`, `--fg-muted`, `--fg-on-accent`, `--fg-subtle`, `--fill-key`, `--fill-key-active`, `--fill-selected`, `--line-glass`, `--line-glass-highlight`, `--line-hair`, `--status-attention`, `--status-done`, `--surface-canvas`, `--surface-card-plain`, `--surface-glass`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- a aria-label=“Back to Inbox” → IOSInbox
  - svg
- “SIGO-13 wrap-up”
- “claude · sigo-13”
- span aria-label=“Pane 1 of 3”
- a aria-label=“Panes in tab: 3, current is left” → IOSPaneMap
- button aria-label=“More” type=“button”
  - svg
- div role=“group” aria-label=“View”
  - a → IOSTerminal “Terminal”
  - “Chat”
- div role=“separator” aria-label=“New conversation” “New conversation · 10:12”
- “Wrap up SIGO-13: merge the remaining sub-tickets, run check, then tick acceptance in the issue tracker.”
- p
  - “SIGO-22 merged into the integration branch”
  - code “5a993123”
  - “, two reviews running in parallel.”
- button aria-expanded=“false” type=“button”
  - svg
  - svg
  - “pnpm check”
  - “412 passed · 0 failed”
- button aria-expanded=“false” type=“button”
  - svg
  - svg
  - “Read”
  - “acceptance.md”
- button aria-expanded=“false” type=“button”
  - svg
  - svg
  - “Thinking · 12 s”
- p “All four sub-tickets are done. Ready to tick SIGO-13 acceptance in the issue tracker. Android verified only up to the pairing page; observing, take control and input not tested on a real device.”
- component **RequestCard**
- button aria-label=“Attach image or paste screenshot” type=“button”
  - svg
- label “Message claude”
- input type=“text” placeholder=“Message claude”
- button aria-label=“Dictate” type=“button”
  - svg
- button aria-label=“Send” type=“button”
  - svg

## Copy

### Template

- “Back to Inbox”
- “SIGO-13 wrap-up”
- “claude · sigo-13”
- “Pane 1 of 3”
- “Panes in tab: 3, current is left”
- “More”
- “View”
- “Terminal”
- “Chat”
- “New conversation”
- “New conversation · 10:12”
- “Wrap up SIGO-13: merge the remaining sub-tickets, run check, then tick acceptance in the issue tracker.”
- “SIGO-22 merged into the integration branch”
- “5a993123”
- “, two reviews running in parallel.”
- “pnpm check”
- “412 passed · 0 failed”
- “Read”
- “acceptance.md”
- “Thinking · 12 s”
- “All four sub-tickets are done. Ready to tick SIGO-13 acceptance in the issue tracker. Android verified only up to the pairing page; observing, take control and input not tested on a real device.”
- “Attach image or paste screenshot”
- “Message claude”
- “Dictate”
- “Send”

### Script (default data and state-switched copy)

The script has no copy.
