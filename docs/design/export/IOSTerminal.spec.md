<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# iOS · Terminal (IOSTerminal)

- Source: [IOSTerminal.dc.html](../IOSTerminal.dc.html)
- Source hash: `sha256:646174671c699ee2`
- Page title: Sigo iOS Terminal
- Group: iOS
- Preview size: 390 × 844
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `mode` | enum | observe / control | "observe" |
| `prompt` | enum | none / jump / unavailable | "none" |
| `interrupted` | enum | none / resume / shellOnly | "none" |
| `pinch` | boolean | true / false | false |
| `scroll` | enum | top / scrolled | "top" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| mode=observe / control, prompt=none, interrupted=none, pinch=false, scroll=top | ios | partial | 2 |
| mode=observe, prompt=none, interrupted=none, pinch=false, scroll=top | android | partial | 1 |
| prompt=jump / unavailable, pinch=false, scroll=top | ios | not-started | 0 |
| interrupted=resume / shellOnly, pinch=false, scroll=top | ios | not-started | 0 |
| pinch=true, scroll=top | ios | partial | 1 |
| mode=observe / control, scroll=scrolled | ios | not-started | 0 |
| mode=observe, scroll=scrolled | android | not-started | 0 |

State screenshots (run `pnpm design:render IOSTerminal` into `docs/design/export/IOSTerminal/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| mode=observe, prompt=none, interrupted=none, pinch=false, scroll=top | dark | `IOSTerminal/mode-observe__prompt-none__interrupted-none__pinch-false__scroll-top.dark.png` |
| mode=observe, prompt=none, interrupted=none, pinch=false, scroll=top | light | `IOSTerminal/mode-observe__prompt-none__interrupted-none__pinch-false__scroll-top.light.png` |
| mode=control, prompt=none, interrupted=none, pinch=false, scroll=top | dark | `IOSTerminal/mode-control__prompt-none__interrupted-none__pinch-false__scroll-top.dark.png` |
| mode=control, prompt=none, interrupted=none, pinch=false, scroll=top | light | `IOSTerminal/mode-control__prompt-none__interrupted-none__pinch-false__scroll-top.light.png` |
| prompt=jump, pinch=false, scroll=top | dark | `IOSTerminal/prompt-jump__pinch-false__scroll-top.dark.png` |
| prompt=jump, pinch=false, scroll=top | light | `IOSTerminal/prompt-jump__pinch-false__scroll-top.light.png` |
| prompt=unavailable, pinch=false, scroll=top | dark | `IOSTerminal/prompt-unavailable__pinch-false__scroll-top.dark.png` |
| prompt=unavailable, pinch=false, scroll=top | light | `IOSTerminal/prompt-unavailable__pinch-false__scroll-top.light.png` |
| interrupted=resume, pinch=false, scroll=top | dark | `IOSTerminal/interrupted-resume__pinch-false__scroll-top.dark.png` |
| interrupted=resume, pinch=false, scroll=top | light | `IOSTerminal/interrupted-resume__pinch-false__scroll-top.light.png` |
| interrupted=shellOnly, pinch=false, scroll=top | dark | `IOSTerminal/interrupted-shellOnly__pinch-false__scroll-top.dark.png` |
| interrupted=shellOnly, pinch=false, scroll=top | light | `IOSTerminal/interrupted-shellOnly__pinch-false__scroll-top.light.png` |
| pinch=true, scroll=top | dark | `IOSTerminal/pinch-true__scroll-top.dark.png` |
| pinch=true, scroll=top | light | `IOSTerminal/pinch-true__scroll-top.light.png` |
| mode=observe, scroll=scrolled | dark | `IOSTerminal/mode-observe__scroll-scrolled.dark.png` |
| mode=observe, scroll=scrolled | light | `IOSTerminal/mode-observe__scroll-scrolled.light.png` |
| mode=control, scroll=scrolled | dark | `IOSTerminal/mode-control__scroll-scrolled.dark.png` |
| mode=control, scroll=scrolled | light | `IOSTerminal/mode-control__scroll-scrolled.light.png` |

## Shared components

Does not reference shared components.

## Token

`--accent`, `--accent-dim`, `--elevation-overlay`, `--fg`, `--fg-disabled`, `--fg-muted`, `--fg-on-accent`, `--fg-on-tooltip`, `--fg-subtle`, `--fg-terminal`, `--fg-terminal-dim`, `--fill-key`, `--fill-key-active`, `--line-glass`, `--line-glass-highlight`, `--line-hair`, `--status-attention`, `--status-done`, `--surface-card`, `--surface-glass`, `--surface-grouped`, `--surface-terminal`, `--surface-tooltip`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- if `{{scrolled}}`
- header aria-label=“Terminal navigation bar”
  - a aria-label=“Back to Inbox” → IOSInbox
    - svg
    - “Inbox”
  - button aria-label=“SIGO-13 wrap-up, Terminal view. Switch view” aria-expanded=“false” type=“button”
    - “SIGO-13 wrap-up”
    - “Terminal”
    - “· sigo · sigo-13”
    - svg
  - span aria-label=“Pane 1 of 3”
  - button aria-label=“Panes in tab: 3, current is left” type=“button”
  - button aria-label=“More” type=“button”
    - svg
- if `{{showPeerNote}}` “MacBook Pro typed just now”
- if `{{observing}}`
  - pre aria-label=“{{frameLabel}}”
    - “SIGO-22 merged into integration branch”
    - “5a993123”
    - “, Standards and Spec reviews ran in parallel”
    - “●”
    - “pnpm check”
    - “lint ✓ types ✓ boundaries ✓ tests 412 passed · 0 fail”
    - “●”
    - “Subtask status”
    - “SIGO-19 mobile forms done merged 9ff0c9f7 2 day”
    - “SIGO-20 mobile overlays done merged bdadb3f1 2 day”
    - “SIGO-21 mobile display done merged abca62a0 1 day”
    - “SIGO-22 completeness done merged 5d1375e7 4 hou”
    - “Ready to tick SIGO-13 in the issue tracker for acceptance. Android only verified to the pairing page, observing / take control / input untested on device.”
    - “?”
    - “Mark them as unverified and move to done?”
    - “❯ 1 Mark as unverified, move to done”
    - “2 Wait for me to finish Android testing”
    - “3 Other reply…”
  - div aria-label=“Viewport position: left, 148 columns total”
- if `{{agentFrame}}`
  - pre
    - “SIGO-21 display done”
    - “SIGO-22 complete done”
    - “Ready to tick SIGO-13 in the issue tracker for acceptance. Android only verified to the pairing page, observing / take control / input untested on device.”
    - “?”
    - “Mark them as unverified and move to done?”
    - “❯ 1 Mark as unverified, move to done”
    - “2 Wait for me to finish Android testing”
    - “3 Other reply…”
    - “⏎ confirm · esc cancel”
- if `{{shellFrame}}`
  - pre
    - each `{{shellLines}}` as `l`
      - “{{l.prompt}}”
      - “{{l.text}}”
- if `{{showPinch}}`
  - div role=“status”
    - “13 pt”
    - “This phone only”
- if `{{showToast}}`
  - div role=“status”
    - svg
    - “This shell did not report command positions”
- if `{{showBar}}`
  - div role=“toolbar” aria-label=“{{toolbarLabel}}”
    - if `{{showKeysPage1}}`
      - each `{{keys}}` as `k`
        - button type=“button” “{{k.glyph}}”
      - button aria-label=“Arrow keys, hold to drag” type=“button”
        - svg
    - if `{{showKeysPage2}}`
      - each `{{navKeys}}` as `k`
        - button type=“button” “{{k.glyph}}”
      - button aria-label=“Previous command” type=“button”
        - svg
      - button aria-label=“Next command” type=“button”
        - svg
    - each `{{pageDots}}` as `dot`
  - button aria-label=“{{keyboardLabel}}” aria-pressed=“{{keyboardPressed}}” type=“button”
    - svg
  - a aria-label=“Compose” → IOSCompose
    - svg
- if `{{showInterrupted}}`
  - section
    - svg
    - h2 “{{interruptedTitle}}”
    - “{{interruptedMeta}}”
    - if `{{noResume}}` “No resumable conversation found”
    - if `{{canResume}}`
      - button type=“button” “Resume Claude conversation”
      - button type=“button” “Open shell in original directory”
    - if `{{noResume}}`
      - button type=“button” “Open shell in original directory”
- if `{{showKeyboard}}`
  - each `{{kbRows}}` as `r`
    - each `{{r.keys}}` as `k` “{{k.label}}”

## Copy

### Template

- “Terminal navigation bar”
- “Back to Inbox”
- “Inbox”
- “SIGO-13 wrap-up, Terminal view. Switch view”
- “SIGO-13 wrap-up”
- “Terminal”
- “· sigo · sigo-13”
- “Pane 1 of 3”
- “Panes in tab: 3, current is left”
- “More”
- “MacBook Pro typed just now”
- “SIGO-22 merged into integration branch”
- “5a993123”
- “, Standards and Spec reviews ran in parallel”
- “●”
- “pnpm check”
- “lint ✓ types ✓ boundaries ✓ tests 412 passed · 0 fail”
- “Subtask status”
- “SIGO-19 mobile forms done merged 9ff0c9f7 2 day”
- “SIGO-20 mobile overlays done merged bdadb3f1 2 day”
- “SIGO-21 mobile display done merged abca62a0 1 day”
- “SIGO-22 completeness done merged 5d1375e7 4 hou”
- “Ready to tick SIGO-13 in the issue tracker for acceptance. Android only verified to the pairing page, observing / take control / input untested on device.”
- “?”
- “Mark them as unverified and move to done?”
- “❯ 1 Mark as unverified, move to done”
- “2 Wait for me to finish Android testing”
- “3 Other reply…”
- “Viewport position: left, 148 columns total”
- “SIGO-21 display done”
- “SIGO-22 complete done”
- “⏎ confirm · esc cancel”
- “13 pt”
- “This phone only”
- “This shell did not report command positions”
- “Arrow keys, hold to drag”
- “Previous command”
- “Next command”
- “Compose”
- “No resumable conversation found”
- “Resume Claude conversation”
- “Open shell in original directory”

### Script (default data and state-switched copy)

- “⇧tab”
- “ABC”
- “~/repos/sigo (main) ❯”
- “tests 412 passed · 0 fail”
- “Done in 48.2s”
- “git status --short”
- “M GLOSSARY.md”
- “M docs/design/IOSTerminal.dc.html”
- “git diff --stat”
- “GLOSSARY.md \| 6 ++++--”
- “docs/design/IOSTerminal.dc.html \| 41 ++++++++++++++++------”
- “pnpm design:check”
- “design:check passed”
- “Last terminal frame (interrupted)”
- “Terminal frame”
- “Terminal keys, page 2 of 3”
- “Terminal keys, page 1 of 3”
- “Hide keyboard”
- “Type in terminal”
- “Interrupted · computer restarted”
- “Today 09:12 · ~/repos/sigo”
