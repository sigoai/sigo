<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# State · Control taken over (IOSStateLostControl)

- Source: [IOSStateLostControl.dc.html](../IOSStateLostControl.dc.html)
- Source hash: `sha256:6a4e196d62b853cd`
- Page title: Sigo iOS Control taken over
- Group: iOS states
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

State screenshots (run `pnpm design:render IOSStateLostControl` into `docs/design/export/IOSStateLostControl/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| default | dark | `IOSStateLostControl/default.dark.png` |
| default | light | `IOSStateLostControl/default.light.png` |

## Shared components

Does not reference shared components.

## Token

`--accent`, `--fg`, `--fg-muted`, `--fg-on-accent`, `--fg-subtle`, `--fg-terminal`, `--fg-terminal-dim`, `--fill-key`, `--line-glass`, `--line-glass-highlight`, `--status-attention`, `--status-done`, `--surface-glass`, `--surface-terminal`

Variables defined in the board itself (should move into design-tokens): `--accent`, `--fg`, `--fg-muted`, `--fg-on-accent`, `--fg-subtle`, `--fg-terminal`, `--fg-terminal-dim`, `--fill-key`, `--line-glass`, `--line-glass-highlight`, `--status-attention`, `--status-done`, `--surface-glass`, `--surface-terminal`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- a aria-label=“Back to Inbox” → IOSInbox
  - svg
- “SIGO-13 wrap-up”
- “sigo · sigo-13”
- “Sized to computer 148×52”
- div role=“alert”
  - svg
  - “MacBook Pro just typed in this terminal”
  - “Layout now follows the computer's size. Unsent text stays in the input; sending switches back to this iPhone.”
- pre
  - “?”
  - “Mark them as unverified and move to done?”
  - “1 Mark as unverified, move to done”
  - “❯ 2 Wait for me to finish Android testing”
  - “3 Other reply…”
  - “●”
  - “OK, not moving yet. Once you re-test on Android:observing / take control / input. Then post screenshots to SIGO-13 and I will tick acceptance based on the results.”
  - “›”
- label “Unsent reply”
- input type=“text”
- button aria-label=“Send” type=“button”
  - svg

## Copy

### Template

- “Back to Inbox”
- “SIGO-13 wrap-up”
- “sigo · sigo-13”
- “Sized to computer 148×52”
- “MacBook Pro just typed in this terminal”
- “Layout now follows the computer's size. Unsent text stays in the input; sending switches back to this iPhone.”
- “?”
- “Mark them as unverified and move to done?”
- “1 Mark as unverified, move to done”
- “❯ 2 Wait for me to finish Android testing”
- “3 Other reply…”
- “●”
- “OK, not moving yet. Once you re-test on Android:observing / take control / input. Then post screenshots to SIGO-13 and I will tick acceptance based on the results.”
- “›”
- “Unsent reply”
- “Send”

### Script (default data and state-switched copy)

The script has no copy.
