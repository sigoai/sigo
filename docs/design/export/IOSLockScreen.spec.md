<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# iOS · Lock screen notifications and live activity (IOSLockScreen)

- Source: [IOSLockScreen.dc.html](../IOSLockScreen.dc.html)
- Source hash: `sha256:3ff42d519232642a`
- Page title: Sigo iOS lock screen notifications
- Group: iOS
- Preview size: 390 × 844
- Theme: fixed appearance (the board has no theme attribute)

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `scene` | enum | terminal / bots | "terminal" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Deviations |
| --- | --- | --- | --- |
| scene=terminal | ios | implemented | 2 |
| scene=bots | ios | implemented | 1 |

State screenshots (run `pnpm design:render IOSLockScreen` into `docs/design/export/IOSLockScreen/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| scene=terminal | fixed | `IOSLockScreen/scene-terminal.fixed.png` |
| scene=bots | fixed | `IOSLockScreen/scene-bots.fixed.png` |

## Shared components

Does not reference shared components.

## Token

`--fg`, `--fg-bot-1`, `--fg-bot-2`, `--fg-bot-3`, `--fg-bot-4`, `--fg-bot-5`, `--fg-muted`, `--fg-subtle`, `--fill-key`, `--line-glass`, `--line-glass-highlight`, `--status-active`, `--status-attention`, `--status-done`, `--surface-glass`, `--surface-terminal`

Variables defined in the board itself (should move into design-tokens): `--accent`, `--fg`, `--fg-muted`, `--fg-subtle`, `--fill-key`, `--line-glass`, `--line-glass-highlight`, `--status-active`, `--status-attention`, `--status-done`, `--surface-glass`, `--surface-terminal`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- if `{{isTerminal}}`
  - “Tue, Nov 24”
  - “9:41”
  - section aria-label=“Live activity: Sigo”
    - svg
    - “Sigo · 2 computers”
    - “Live”
    - “2”
    - “Needs you”
    - “3”
    - “In progress”
    - “4”
    - “Done today”
  - section aria-label=“Notification: SIGO-13 wrap-up needs you”
    - svg
    - “SIGO-13 wrap-up needs you”
    - “4 min ago”
    - “sigo · MacBook Pro”
    - pre
      - “?”
      - “Mark them as “unverified” and move to done? ❯ 1 Mark as unverified, move to done 2 Wait until I finish testing on Android 3 Other reply…”
    - div role=“group” aria-label=“Notification actions”
      - button type=“button”
        - “1”
        - “Mark as unverified, move to done”
      - button type=“button”
        - “2”
        - “Wait until I finish testing on Android”
      - button type=“button” “Reply…”
    - “Replies need Face ID unlock before they are delivered.”
  - section aria-label=“Notification: MR 769 review done”
    - “MR 769 review done · 3 suggestions”
    - “12 min ago”
- if `{{isBots}}`
  - “Thu, Dec 3”
  - “9:41”
  - section aria-label=“Live activity: Bots”
    - each `{{laAvatars}}` as `a`
      - svg
    - “Bots”
    - “3”
    - “tasks running ·”
    - “2”
    - “need you”
    - “Live”
  - section aria-label=“Time-sensitive notification: Iris awaiting approval”
    - svg
    - “Iris”
    - “2 min ago”
    - “#43 Add index to orders table · Guardrail”
    - “An index migration needs to run on production and is awaiting your approval. Open Sigo to review, then approve.”
    - svg
    - “Time-sensitive notification · cannot approve from lock screen”
  - section aria-label=“Notification: Iris asked you a question”
    - svg
    - “Iris”
    - “Just now”
    - “#41 Safari payment button · question”
    - “Also fix the occasional Chrome payment failure?”
    - div role=“group” aria-label=“Quick replies”
      - button type=“button” “Fix together”
      - button type=“button” “Ignore for now”
      - button type=“button” “Reply…”
  - section aria-label=“Notification: Iris delivery awaiting review”
    - svg
    - “Iris”
    - “6 min ago”
    - “#41 Safari payment button unresponsive · delivery”
    - “Fixed, all tests pass, ready for your review.”
  - section aria-label=“Notification: Sentry on-call task failed”
    - svg
    - “Sentry on-call”
    - “18 min ago”
    - “#44 investigate Sentry #88190 · failed”
    - “Cannot reach the staging database, stopped. Change direction or cancel?”

## Copy

### Template

- “Tue, Nov 24”
- “9:41”
- “Live activity: Sigo”
- “Sigo · 2 computers”
- “Live”
- “2”
- “Needs you”
- “3”
- “In progress”
- “4”
- “Done today”
- “Notification: SIGO-13 wrap-up needs you”
- “SIGO-13 wrap-up needs you”
- “4 min ago”
- “sigo · MacBook Pro”
- “?”
- “Mark them as “unverified” and move to done? ❯ 1 Mark as unverified, move to done 2 Wait until I finish testing on Android 3 Other reply…”
- “Notification actions”
- “1”
- “Mark as unverified, move to done”
- “Wait until I finish testing on Android”
- “Reply…”
- “Replies need Face ID unlock before they are delivered.”
- “Notification: MR 769 review done”
- “MR 769 review done · 3 suggestions”
- “12 min ago”
- “Thu, Dec 3”
- “Live activity: Bots”
- “Bots”
- “tasks running ·”
- “need you”
- “Time-sensitive notification: Iris awaiting approval”
- “Iris”
- “2 min ago”
- “#43 Add index to orders table · Guardrail”
- “An index migration needs to run on production and is awaiting your approval. Open Sigo to review, then approve.”
- “Time-sensitive notification · cannot approve from lock screen”
- “Notification: Iris asked you a question”
- “Just now”
- “#41 Safari payment button · question”
- “Also fix the occasional Chrome payment failure?”
- “Quick replies”
- “Fix together”
- “Ignore for now”
- “Notification: Iris delivery awaiting review”
- “6 min ago”
- “#41 Safari payment button unresponsive · delivery”
- “Fixed, all tests pass, ready for your review.”
- “Notification: Sentry on-call task failed”
- “Sentry on-call”
- “18 min ago”
- “#44 investigate Sentry #88190 · failed”
- “Cannot reach the staging database, stopped. Change direction or cancel?”

### Script (default data and state-switched copy)

- “M”
