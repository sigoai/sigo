<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# iOS · Quick reply (IOSQuickReply)

- Source: [IOSQuickReply.dc.html](../IOSQuickReply.dc.html)
- Source hash: `sha256:b93e5a7d0d1cf932`
- Page title: Sigo iOS Quick reply
- Group: iOS
- Preview size: 390 × 844
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| — | ios | implemented | 0 |

State screenshots (run `pnpm design:render IOSQuickReply` into `docs/design/export/IOSQuickReply/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| default | dark | `IOSQuickReply/default.dark.png` |
| default | light | `IOSQuickReply/default.light.png` |

## Shared components

Does not reference shared components.

## Token

`--accent`, `--fg`, `--fg-on-accent`, `--fg-subtle`, `--fg-terminal`, `--fg-terminal-dim`, `--fill-key`, `--line-glass`, `--line-hair`, `--status-attention`, `--surface-canvas`, `--surface-card`, `--surface-menu`, `--surface-terminal`

Variables defined in the board itself (should move into design-tokens): `--accent`, `--fg`, `--fg-muted`, `--fg-on-accent`, `--fg-subtle`, `--fg-terminal`, `--fg-terminal-dim`, `--fill-key`, `--fill-key-active`, `--line-glass`, `--line-hair`, `--status-attention`, `--status-done`, `--surface-canvas`, `--surface-card`, `--surface-menu`, `--surface-terminal`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- “Inbox”
- section aria-label=“Quick reply SIGO-13 wrap-up”
  - header
    - “SIGO-13 wrap-up”
    - “MacBook Pro · waited 4 min”
    - a → IOSTerminal “Full terminal”
  - pre
    - “Ready to tick SIGO-13 in the issue tracker for acceptance. Android only verified to the pairing page, observing / take control / input untested on device.”
    - “?”
    - “Mark them as unverified and move to done?”
    - “❯ 1 Mark as unverified, move to done”
    - “2 Wait for me to finish Android testing”
    - “3 Other reply…”
  - div role=“toolbar” aria-label=“Send keys”
    - each `{{keys}}` as `k`
      - button aria-label=“{{k.label}}” type=“button” “{{k.glyph}}”
  - label “Reply”
  - input type=“text” placeholder=“Or type a reply…”
  - button aria-label=“Send” type=“button”
    - svg
  - p “Sent from this iPhone on tap. MacBook Pro shows who replied.”
- nav aria-label=“More actions”
  - each `{{menu}}` as `m`
    - button type=“button”
      - “{{m.label}}”
      - svg

## Copy

### Template

- “Inbox”
- “Quick reply SIGO-13 wrap-up”
- “SIGO-13 wrap-up”
- “MacBook Pro · waited 4 min”
- “Full terminal”
- “Ready to tick SIGO-13 in the issue tracker for acceptance. Android only verified to the pairing page, observing / take control / input untested on device.”
- “?”
- “Mark them as unverified and move to done?”
- “❯ 1 Mark as unverified, move to done”
- “2 Wait for me to finish Android testing”
- “3 Other reply…”
- “Send keys”
- “Reply”
- “Or type a reply…”
- “Send”
- “Sent from this iPhone on tap. MacBook Pro shows who replied.”
- “More actions”

### Script (default data and state-switched copy)

- “Press 1”
- “Press 2”
- “Press 3”
- “Enter”
- “Esc”
- “Mark as read”
- “M4 12.5l5 5L20 6.5”
- “Remind in 1 hour”
- “M12 7v5l3 2M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18z”
- “Show in Project”
- “M3.5 4.5h17v15h-17zM12 4.5v15M12 12h8.5”
- “Mute this terminal”
- “M6 16v-5a6 6 0 0 1 12 0v5l1.5 2h-15zM4 4l16 16”
