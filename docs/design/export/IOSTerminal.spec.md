<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# iOS · Terminal (IOSTerminal)

- Source: [IOSTerminal.dc.html](../IOSTerminal.dc.html)
- Source hash: `sha256:fad871e2573134d4`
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
| `input` | enum | box / keys | "box" |
| `composer` | enum | line / expanded | "line" |
| `keyboard` | enum | up / down | "up" |
| `overlay` | enum | none / more / sendMenu / history / switching | "none" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| mode=observe / control, input=box, composer=line, prompt=none, interrupted=none, pinch=false, scroll=top | ios | partial | 5 |
| mode=observe, prompt=none, interrupted=none, pinch=false, scroll=top | android | partial | 1 |
| prompt=jump / unavailable, pinch=false, scroll=top | ios | not-started | 0 |
| interrupted=resume / shellOnly, pinch=false, scroll=top | ios | not-started | 0 |
| pinch=true, scroll=top | ios | partial | 1 |
| mode=observe / control, scroll=scrolled | ios | partial | 0 |
| mode=observe, scroll=scrolled | android | partial | 0 |
| mode=observe / control, input=keys, prompt=none, interrupted=none, pinch=false, scroll=top | ios | partial | 0 |
| mode=control, input=box, composer=expanded, prompt=none, interrupted=none, pinch=false, scroll=top | ios | partial | 3 |
| mode=observe, overlay=more, prompt=none, interrupted=none, pinch=false, scroll=top | ios | implemented | 1 |
| mode=control, input=box / keys, composer=line, keyboard=down, overlay=none, prompt=none, interrupted=none, pinch=false, scroll=top | ios | partial | 0 |
| mode=control, input=box, composer=line, keyboard=up, overlay=sendMenu, prompt=none, interrupted=none, pinch=false, scroll=top | ios | partial | 1 |
| mode=control, input=box, composer=expanded, keyboard=up, overlay=history, prompt=none, interrupted=none, pinch=false, scroll=top | ios | partial | 1 |
| mode=control, input=box, composer=line, keyboard=up, overlay=switching, prompt=none, interrupted=none, pinch=false, scroll=top | ios | partial | 0 |

State screenshots (run `pnpm design:render IOSTerminal` into `docs/design/export/IOSTerminal/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| mode=observe, prompt=none, interrupted=none, pinch=false, scroll=top, input=box, composer=line | dark | `IOSTerminal/mode-observe__prompt-none__interrupted-none__pinch-false__scroll-top__input-box__composer-line.dark.png` |
| mode=observe, prompt=none, interrupted=none, pinch=false, scroll=top, input=box, composer=line | light | `IOSTerminal/mode-observe__prompt-none__interrupted-none__pinch-false__scroll-top__input-box__composer-line.light.png` |
| mode=control, prompt=none, interrupted=none, pinch=false, scroll=top, input=box, composer=line | dark | `IOSTerminal/mode-control__prompt-none__interrupted-none__pinch-false__scroll-top__input-box__composer-line.dark.png` |
| mode=control, prompt=none, interrupted=none, pinch=false, scroll=top, input=box, composer=line | light | `IOSTerminal/mode-control__prompt-none__interrupted-none__pinch-false__scroll-top__input-box__composer-line.light.png` |
| mode=observe, prompt=none, interrupted=none, pinch=false, scroll=top | dark | `IOSTerminal/mode-observe__prompt-none__interrupted-none__pinch-false__scroll-top.dark.png` |
| mode=observe, prompt=none, interrupted=none, pinch=false, scroll=top | light | `IOSTerminal/mode-observe__prompt-none__interrupted-none__pinch-false__scroll-top.light.png` |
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
| mode=observe, prompt=none, interrupted=none, pinch=false, scroll=top, input=keys | dark | `IOSTerminal/mode-observe__prompt-none__interrupted-none__pinch-false__scroll-top__input-keys.dark.png` |
| mode=observe, prompt=none, interrupted=none, pinch=false, scroll=top, input=keys | light | `IOSTerminal/mode-observe__prompt-none__interrupted-none__pinch-false__scroll-top__input-keys.light.png` |
| mode=control, prompt=none, interrupted=none, pinch=false, scroll=top, input=keys | dark | `IOSTerminal/mode-control__prompt-none__interrupted-none__pinch-false__scroll-top__input-keys.dark.png` |
| mode=control, prompt=none, interrupted=none, pinch=false, scroll=top, input=keys | light | `IOSTerminal/mode-control__prompt-none__interrupted-none__pinch-false__scroll-top__input-keys.light.png` |
| mode=control, prompt=none, interrupted=none, pinch=false, scroll=top, input=box, composer=expanded | dark | `IOSTerminal/mode-control__prompt-none__interrupted-none__pinch-false__scroll-top__input-box__composer-expanded.dark.png` |
| mode=control, prompt=none, interrupted=none, pinch=false, scroll=top, input=box, composer=expanded | light | `IOSTerminal/mode-control__prompt-none__interrupted-none__pinch-false__scroll-top__input-box__composer-expanded.light.png` |
| mode=observe, prompt=none, interrupted=none, pinch=false, scroll=top, overlay=more | dark | `IOSTerminal/mode-observe__prompt-none__interrupted-none__pinch-false__scroll-top__overlay-more.dark.png` |
| mode=observe, prompt=none, interrupted=none, pinch=false, scroll=top, overlay=more | light | `IOSTerminal/mode-observe__prompt-none__interrupted-none__pinch-false__scroll-top__overlay-more.light.png` |
| mode=control, prompt=none, interrupted=none, pinch=false, scroll=top, input=box, composer=line, keyboard=down, overlay=none | dark | `IOSTerminal/mode-control__prompt-none__interrupted-none__pinch-false__scroll-top__input-box__composer-line__keyboard-down__overlay-none.dark.png` |
| mode=control, prompt=none, interrupted=none, pinch=false, scroll=top, input=box, composer=line, keyboard=down, overlay=none | light | `IOSTerminal/mode-control__prompt-none__interrupted-none__pinch-false__scroll-top__input-box__composer-line__keyboard-down__overlay-none.light.png` |
| mode=control, prompt=none, interrupted=none, pinch=false, scroll=top, input=keys, composer=line, keyboard=down, overlay=none | dark | `IOSTerminal/mode-control__prompt-none__interrupted-none__pinch-false__scroll-top__input-keys__composer-line__keyboard-down__overlay-none.dark.png` |
| mode=control, prompt=none, interrupted=none, pinch=false, scroll=top, input=keys, composer=line, keyboard=down, overlay=none | light | `IOSTerminal/mode-control__prompt-none__interrupted-none__pinch-false__scroll-top__input-keys__composer-line__keyboard-down__overlay-none.light.png` |
| mode=control, prompt=none, interrupted=none, pinch=false, scroll=top, input=box, composer=line, keyboard=up, overlay=sendMenu | dark | `IOSTerminal/mode-control__prompt-none__interrupted-none__pinch-false__scroll-top__input-box__composer-line__keyboard-up__overlay-sendMenu.dark.png` |
| mode=control, prompt=none, interrupted=none, pinch=false, scroll=top, input=box, composer=line, keyboard=up, overlay=sendMenu | light | `IOSTerminal/mode-control__prompt-none__interrupted-none__pinch-false__scroll-top__input-box__composer-line__keyboard-up__overlay-sendMenu.light.png` |
| mode=control, prompt=none, interrupted=none, pinch=false, scroll=top, input=box, composer=expanded, keyboard=up, overlay=history | dark | `IOSTerminal/mode-control__prompt-none__interrupted-none__pinch-false__scroll-top__input-box__composer-expanded__keyboard-up__overlay-history.dark.png` |
| mode=control, prompt=none, interrupted=none, pinch=false, scroll=top, input=box, composer=expanded, keyboard=up, overlay=history | light | `IOSTerminal/mode-control__prompt-none__interrupted-none__pinch-false__scroll-top__input-box__composer-expanded__keyboard-up__overlay-history.light.png` |
| mode=control, prompt=none, interrupted=none, pinch=false, scroll=top, input=box, composer=line, keyboard=up, overlay=switching | dark | `IOSTerminal/mode-control__prompt-none__interrupted-none__pinch-false__scroll-top__input-box__composer-line__keyboard-up__overlay-switching.dark.png` |
| mode=control, prompt=none, interrupted=none, pinch=false, scroll=top, input=box, composer=line, keyboard=up, overlay=switching | light | `IOSTerminal/mode-control__prompt-none__interrupted-none__pinch-false__scroll-top__input-box__composer-line__keyboard-up__overlay-switching.light.png` |

## Shared components

Does not reference shared components.

## Token

`--accent`, `--accent-dim`, `--elevation-overlay`, `--fg`, `--fg-disabled`, `--fg-muted`, `--fg-on-accent`, `--fg-on-tooltip`, `--fg-subtle`, `--fg-terminal`, `--fg-terminal-dim`, `--fill-key`, `--fill-key-active`, `--fill-segment`, `--fill-segment-on`, `--font-mono`, `--line-glass`, `--line-glass-highlight`, `--line-hair`, `--status-attention`, `--status-done`, `--surface-card`, `--surface-float`, `--surface-glass`, `--surface-grouped`, `--surface-terminal`, `--surface-tooltip`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- if `{{scrolled}}`
- header aria-label=“Terminal navigation bar”
  - a aria-label=“Back to Inbox” → IOSInbox
    - svg
  - a aria-label=“SIGO-13 wrap-up, sigo in sigo-13. Pane 1 of 3. Show panes” → IOSPaneMap
    - “SIGO-13 wrap-up”
    - “sigo · sigo-13”
  - button aria-label=“More” aria-expanded=“{{moreMenuAttr}}” type=“button”
    - svg
- if `{{showPeerNote}}` “MacBook Pro typed just now”
- if `{{showMoreMenu}}`
  - div role=“menu” aria-label=“More”
    - div role=“group” aria-label=“View”
      - span role=“menuitemradio” aria-checked=“true”
        - svg
        - “Terminal”
      - a role=“menuitemradio” aria-checked=“false” → IOSChat
        - svg
        - “Chat”
    - div role=“separator”
    - a role=“menuitem” → IOSChanges
      - svg
      - “Changes”
      - “4 files”
    - a role=“menuitem” → IOSPaneMap
      - svg
      - “Panes”
      - “3”
    - div role=“separator”
    - button role=“menuitem” type=“button”
      - svg
      - “Copy terminal ID”
      - “t7”
    - button role=“menuitem” type=“button”
      - svg
      - “Copy terminal link”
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
    - “●”
    - “pnpm check”
    - “lint ✓ types ✓ tests 412 passed”
    - “●”
    - “Subtask status”
    - “SIGO-19 forms done”
    - “SIGO-20 overlays done”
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
  - if `{{showChips}}`
    - div role=“group” aria-label=“Options”
      - each `{{chips}}` as `c`
        - button type=“button”
          - “{{c.num}}”
          - “{{c.label}}”
  - if `{{showSwitchNote}}`
    - aside aria-label=“Motion note”
      - “Switching the way of typing”
      - “The message box and the switch glyph crossfade (about 200 ms, ease-in-out). The keyboard stays up and the key bar does not move; the terminal viewport takes up or gives back the message box row once the fade ends.”
      - “A light haptic plays when the switch takes effect. With Reduce Motion the swap is instant; the haptic still plays.”
  - if `{{showSendMenu}}`
    - div role=“menu” aria-label=“Send options”
      - button role=“menuitem” type=“button”
        - svg
        - “Insert without Enter”
        - “Then type in terminal”
  - if `{{showBoxLine}}`
    - span role=“textbox” aria-label=“Message to SIGO-13 wrap-up”
      - “{{boxText}}”
      - if `{{boxCaret}}`
    - if `{{boxHasDraft}}`
      - button aria-label=“Send” type=“button”
        - svg
    - if `{{boxEmpty}}`
      - button aria-label=“Dictate” type=“button”
        - svg
  - if `{{showHistory}}`
    - div role=“menu” aria-label=“Recent sends to this pane”
      - each `{{historyItems}}` as `h`
        - button role=“menuitem” type=“button”
          - “{{h.text}}”
          - “{{h.when}}”
  - if `{{showBoxExpanded}}`
    - section aria-label=“Message to SIGO-13 wrap-up”
      - a aria-label=“Open full height” → IOSCompose
      - span role=“textbox” aria-label=“Message” “Don't move to done yet. Tonight on Pixel I'll re-test: 1. PTY size stays the same while observing 2. CJK candidates confirm before sending”
      - div role=“img” aria-label=“Screenshot 1” “PNG”
      - div role=“toolbar” aria-label=“Message tools”
        - button aria-label=“History” aria-expanded=“{{historyExpanded}}” type=“button”
          - svg
        - button aria-label=“Paste” type=“button”
          - svg
        - button aria-label=“Photos” type=“button”
          - svg
        - button aria-label=“Dictate” type=“button”
          - svg
        - button aria-label=“Send” type=“button”
          - svg
  - button aria-label=“{{switchLabel}}” type=“button”
    - svg
    - svg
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
- “SIGO-13 wrap-up, sigo in sigo-13. Pane 1 of 3. Show panes”
- “SIGO-13 wrap-up”
- “sigo · sigo-13”
- “More”
- “MacBook Pro typed just now”
- “View”
- “Terminal”
- “Chat”
- “Changes”
- “4 files”
- “Panes”
- “3”
- “Copy terminal ID”
- “t7”
- “Copy terminal link”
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
- “lint ✓ types ✓ tests 412 passed”
- “SIGO-19 forms done”
- “SIGO-20 overlays done”
- “SIGO-21 display done”
- “SIGO-22 complete done”
- “⏎ confirm · esc cancel”
- “13 pt”
- “This phone only”
- “This shell did not report command positions”
- “Options”
- “Motion note”
- “Switching the way of typing”
- “The message box and the switch glyph crossfade (about 200 ms, ease-in-out). The keyboard stays up and the key bar does not move; the terminal viewport takes up or gives back the message box row once the fade ends.”
- “A light haptic plays when the switch takes effect. With Reduce Motion the swap is instant; the haptic still plays.”
- “Send options”
- “Insert without Enter”
- “Then type in terminal”
- “Message to SIGO-13 wrap-up”
- “Send”
- “Dictate”
- “Recent sends to this pane”
- “Open full height”
- “Message”
- “Don't move to done yet. Tonight on Pixel I'll re-test: 1. PTY size stays the same while observing 2. CJK candidates confirm before sending”
- “Screenshot 1”
- “PNG”
- “Message tools”
- “History”
- “Paste”
- “Photos”
- “Arrow keys, hold to drag”
- “Previous command”
- “Next command”
- “No resumable conversation found”
- “Resume Claude conversation”
- “Open shell in original directory”

### Script (default data and state-switched copy)

- “⇧tab”
- “Mark as unverified, move to done”
- “Wait for me to finish Android testing”
- “Other reply…”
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
- “Wait, I'll test Android tonight”
- “Run pnpm check:affected and fix what fails”
- “Yesterday”
- “Use message box”
- “Type in terminal”
- “Message · sending takes control”
- “Message”
- “Terminal keys, page 2 of 3”
- “Terminal keys, page 1 of 3”
- “Interrupted · computer restarted”
- “Today 09:12 · ~/repos/sigo”
