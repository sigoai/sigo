<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# iOS · One by one (IOSQueue)

- Source: [IOSQueue.dc.html](../IOSQueue.dc.html)
- Source hash: `sha256:e1b01bc1b911c6e0`
- Page title: Sigo iOS one by one
- Group: iOS
- Preview size: 390 × 844
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `step` | enum | request / done | "request" |
| `requestMode` | enum | options / terminal | "options" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| step=request / done, requestMode=options / terminal | ios | implemented | 1 |

State screenshots (run `pnpm design:render IOSQueue` into `docs/design/export/IOSQueue/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| step=request, requestMode=options | dark | `IOSQueue/step-request__requestMode-options.dark.png` |
| step=request, requestMode=options | light | `IOSQueue/step-request__requestMode-options.light.png` |
| step=request, requestMode=terminal | dark | `IOSQueue/step-request__requestMode-terminal.dark.png` |
| step=request, requestMode=terminal | light | `IOSQueue/step-request__requestMode-terminal.light.png` |
| step=done, requestMode=options | dark | `IOSQueue/step-done__requestMode-options.dark.png` |
| step=done, requestMode=options | light | `IOSQueue/step-done__requestMode-options.light.png` |
| step=done, requestMode=terminal | dark | `IOSQueue/step-done__requestMode-terminal.dark.png` |
| step=done, requestMode=terminal | light | `IOSQueue/step-done__requestMode-terminal.light.png` |

## Shared components

- **RequestCard** (platform=ios, theme={{theme}}, request-mode={{requestMode}}, waited=Waiting for reply · 4 min, question=Mark them as “unverified” and move to done?, more=2 more)

## Token

`--accent`, `--fg`, `--fg-muted`, `--fg-on-accent`, `--fg-on-tile-1`, `--fg-subtle`, `--fill-faint`, `--fill-key`, `--fill-strong`, `--line-glass`, `--line-glass-highlight`, `--line-hair`, `--status-attention`, `--status-attention-ring`, `--status-done`, `--status-done-dim`, `--surface-card`, `--surface-glass`, `--surface-grouped`, `--tile-1`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- header
  - button aria-label=“Exit one by one” type=“button”
    - svg
  - h1 “One by one”
  - div role=“progressbar” aria-label=“Triage progress”
    - each `{{dots}}` as `d`
  - if `{{isRequest}}`
    - button type=“button” “Skip”
- if `{{isRequest}}`
  - article aria-label=“SIGO-13 wrap-up, needs you, 1 of 3”
    - “H”
    - “SIGO-13 wrap-up”
    - “claude · sigo-13 · MacBook Pro”
    - “4 min”
    - “Wrap up SIGO-13: merge the remaining sub-tickets, run check, then tick acceptance.”
    - p
      - “All four sub-tickets are merged,”
      - code “pnpm check”
      - “with 412 tests passing.”
    - svg
    - “Read docs/agents/acceptance.md · 128 lines”
    - p “Android verified only up to the pairing page; observing, take control and input not tested on a real device.”
    - component **RequestCard**
    - label “Reply to claude”
    - input type=“text” placeholder=“Reply, sending takes control”
    - button aria-label=“Send” type=“button”
      - svg
  - p “Advances to the next after reply · swipe left or right just skips”
- if `{{isDone}}`
  - div role=“status”
    - svg
    - h2 “All done”
    - p “Replied to 3 requests; agents have resumed.”
    - button type=“button” “Back to Inbox”

## Copy

### Template

- “Exit one by one”
- “One by one”
- “Triage progress”
- “Skip”
- “SIGO-13 wrap-up, needs you, 1 of 3”
- “H”
- “SIGO-13 wrap-up”
- “claude · sigo-13 · MacBook Pro”
- “4 min”
- “Wrap up SIGO-13: merge the remaining sub-tickets, run check, then tick acceptance.”
- “All four sub-tickets are merged,”
- “pnpm check”
- “with 412 tests passing.”
- “Read docs/agents/acceptance.md · 128 lines”
- “Android verified only up to the pairing page; observing, take control and input not tested on a real device.”
- “Reply to claude”
- “Reply, sending takes control”
- “Send”
- “Advances to the next after reply · swipe left or right just skips”
- “All done”
- “Replied to 3 requests; agents have resumed.”
- “Back to Inbox”

### Script (default data and state-switched copy)

The script has no copy.
