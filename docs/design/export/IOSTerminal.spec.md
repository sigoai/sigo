<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# iOS · Terminal (IOSTerminal)

- Source: [IOSTerminal.dc.html](../IOSTerminal.dc.html)
- Source hash: `sha256:fda6fe97870aa9fd`
- Page title: Sigo iOS Terminal
- Group: iOS
- Preview size: 390 × 844
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `platform` | enum | ios / android | "ios" |
| `state` | enum | question / next / working / typing / draft / recent / sendMenu / keys / shell / scrolledUp / pinch / menu / otherDevice / reconnecting / noConnection / offline / restarted / restartedShell / opening | "question" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| platform=ios, state=question / working / typing / draft / recent / sendMenu / keys / pinch / scrolledUp / otherDevice | ios | partial | 0 |
| platform=ios, state=menu | ios | partial | 0 |
| platform=ios, state=reconnecting / noConnection | ios | partial | 0 |
| platform=ios, state=next / shell / offline / restarted / restartedShell / opening | ios | not-started | 0 |
| platform=android, state=question / typing / menu / reconnecting / otherDevice | android | not-started | 0 |

State screenshots (run `pnpm design:render IOSTerminal` into `docs/design/export/IOSTerminal/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| platform=ios, state=question | dark | `IOSTerminal/platform-ios__state-question.dark.png` |
| platform=ios, state=question | light | `IOSTerminal/platform-ios__state-question.light.png` |
| platform=ios, state=working | dark | `IOSTerminal/platform-ios__state-working.dark.png` |
| platform=ios, state=working | light | `IOSTerminal/platform-ios__state-working.light.png` |
| platform=ios, state=typing | dark | `IOSTerminal/platform-ios__state-typing.dark.png` |
| platform=ios, state=typing | light | `IOSTerminal/platform-ios__state-typing.light.png` |
| platform=ios, state=draft | dark | `IOSTerminal/platform-ios__state-draft.dark.png` |
| platform=ios, state=draft | light | `IOSTerminal/platform-ios__state-draft.light.png` |
| platform=ios, state=recent | dark | `IOSTerminal/platform-ios__state-recent.dark.png` |
| platform=ios, state=recent | light | `IOSTerminal/platform-ios__state-recent.light.png` |
| platform=ios, state=sendMenu | dark | `IOSTerminal/platform-ios__state-sendMenu.dark.png` |
| platform=ios, state=sendMenu | light | `IOSTerminal/platform-ios__state-sendMenu.light.png` |
| platform=ios, state=keys | dark | `IOSTerminal/platform-ios__state-keys.dark.png` |
| platform=ios, state=keys | light | `IOSTerminal/platform-ios__state-keys.light.png` |
| platform=ios, state=pinch | dark | `IOSTerminal/platform-ios__state-pinch.dark.png` |
| platform=ios, state=pinch | light | `IOSTerminal/platform-ios__state-pinch.light.png` |
| platform=ios, state=scrolledUp | dark | `IOSTerminal/platform-ios__state-scrolledUp.dark.png` |
| platform=ios, state=scrolledUp | light | `IOSTerminal/platform-ios__state-scrolledUp.light.png` |
| platform=ios, state=otherDevice | dark | `IOSTerminal/platform-ios__state-otherDevice.dark.png` |
| platform=ios, state=otherDevice | light | `IOSTerminal/platform-ios__state-otherDevice.light.png` |
| platform=ios, state=menu | dark | `IOSTerminal/platform-ios__state-menu.dark.png` |
| platform=ios, state=menu | light | `IOSTerminal/platform-ios__state-menu.light.png` |
| platform=ios, state=reconnecting | dark | `IOSTerminal/platform-ios__state-reconnecting.dark.png` |
| platform=ios, state=reconnecting | light | `IOSTerminal/platform-ios__state-reconnecting.light.png` |
| platform=ios, state=noConnection | dark | `IOSTerminal/platform-ios__state-noConnection.dark.png` |
| platform=ios, state=noConnection | light | `IOSTerminal/platform-ios__state-noConnection.light.png` |
| platform=ios, state=next | dark | `IOSTerminal/platform-ios__state-next.dark.png` |
| platform=ios, state=next | light | `IOSTerminal/platform-ios__state-next.light.png` |
| platform=ios, state=shell | dark | `IOSTerminal/platform-ios__state-shell.dark.png` |
| platform=ios, state=shell | light | `IOSTerminal/platform-ios__state-shell.light.png` |
| platform=ios, state=offline | dark | `IOSTerminal/platform-ios__state-offline.dark.png` |
| platform=ios, state=offline | light | `IOSTerminal/platform-ios__state-offline.light.png` |
| platform=ios, state=restarted | dark | `IOSTerminal/platform-ios__state-restarted.dark.png` |
| platform=ios, state=restarted | light | `IOSTerminal/platform-ios__state-restarted.light.png` |
| platform=ios, state=restartedShell | dark | `IOSTerminal/platform-ios__state-restartedShell.dark.png` |
| platform=ios, state=restartedShell | light | `IOSTerminal/platform-ios__state-restartedShell.light.png` |
| platform=ios, state=opening | dark | `IOSTerminal/platform-ios__state-opening.dark.png` |
| platform=ios, state=opening | light | `IOSTerminal/platform-ios__state-opening.light.png` |
| platform=android, state=question | dark | `IOSTerminal/platform-android__state-question.dark.png` |
| platform=android, state=question | light | `IOSTerminal/platform-android__state-question.light.png` |
| platform=android, state=typing | dark | `IOSTerminal/platform-android__state-typing.dark.png` |
| platform=android, state=typing | light | `IOSTerminal/platform-android__state-typing.light.png` |
| platform=android, state=menu | dark | `IOSTerminal/platform-android__state-menu.dark.png` |
| platform=android, state=menu | light | `IOSTerminal/platform-android__state-menu.light.png` |
| platform=android, state=reconnecting | dark | `IOSTerminal/platform-android__state-reconnecting.dark.png` |
| platform=android, state=reconnecting | light | `IOSTerminal/platform-android__state-reconnecting.light.png` |
| platform=android, state=otherDevice | dark | `IOSTerminal/platform-android__state-otherDevice.dark.png` |
| platform=android, state=otherDevice | light | `IOSTerminal/platform-android__state-otherDevice.light.png` |

## Shared components

- **MarkIcon** (theme={{theme}}, platform={{platform}}, who={{who}}, size=24)
- **MarkIcon** (theme={{theme}}, platform={{platform}}, who=iris, size=24)

## Token

`--accent`, `--accent-dim`, `--elevation-overlay`, `--elevation-rest`, `--fg`, `--fg-muted`, `--fg-on-accent-dim`, `--fg-on-primary`, `--fg-subtle`, `--fg-terminal`, `--fg-terminal-dim`, `--fill-key-active`, `--fill-primary`, `--fill-regular`, `--fill-segment`, `--fill-segment-on`, `--fill-selected`, `--fill-strong`, `--line`, `--line-glass`, `--line-glass-highlight`, `--line-hair`, `--status-attention`, `--status-done`, `--surface-card`, `--surface-glass`, `--surface-ground`, `--surface-modal`, `--surface-pane`, `--surface-terminal`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- header aria-label=“Navigation bar”
  - a aria-label=“Back to Home” → IOSInbox
    - if `{{ios}}`
      - svg
    - if `{{android}}`
      - svg
  - component **MarkIcon**
  - “{{name}}”
  - “{{place}}”
  - button aria-label=“More” aria-expanded=“{{menuOpen}}” type=“button”
    - if `{{ios}}`
      - svg
    - if `{{android}}`
      - svg
- if `{{isMenu}}`
  - div role=“menu” aria-label=“More”
    - div role=“group” aria-label=“View”
      - a role=“menuitemradio” aria-checked=“false” → IOSChat
        - svg
        - “Chat”
      - span role=“menuitemradio” aria-checked=“true”
        - svg
        - “Terminal”
    - a role=“menuitem” → IOSChanges
      - svg
      - “Changes”
      - “5 files”
    - a role=“menuitem” → IOSPaneMap
      - svg
      - “Other terminals”
      - “3”
    - div role=“separator”
    - button role=“menuitem” type=“button”
      - svg
      - “Copy link”
    - button role=“menuitem” type=“button”
      - svg
      - “Copy ID for an agent”
      - “t7”
- if `{{lines}}`
  - pre aria-label=“Terminal”
    - each `{{lines}}` as `l`
      - each `{{l.parts}}` as `p` “{{p.text}}”
- if `{{skeleton}}`
  - div role=“status” aria-label=“Opening the terminal”
    - each `{{skeleton}}` as `b`
- if `{{pinch}}`
  - div role=“status”
    - “15 pt”
    - “On this phone only”
- if `{{jump}}`
  - button aria-label=“Go to the end” type=“button”
    - svg
- if `{{note}}`
  - section role=“status”
    - h2
      - “{{note.title}}”
      - if `{{note.busy}}`
        - svg
    - p “{{note.text}}”
    - if `{{note.buttons}}`
      - each `{{note.buttons}}` as `b`
        - button type=“button” “{{b.text}}”
- if `{{next}}`
  - a → IOSBotChat
    - component **MarkIcon**
    - “Next: Iris”
    - span role=“img” aria-label=“Needs you”
    - “Add an index to the orders table?”
    - svg
- if `{{home}}`
  - a → IOSInbox “Back to Home”
- if `{{chips}}`
  - div role=“group” aria-label=“Options”
    - each `{{chips}}` as `c`
      - button type=“button”
        - “{{c.key}}”
        - “{{c.text}}”
- if `{{sendMenu}}`
  - div role=“menu” aria-label=“Send options”
    - button role=“menuitem” type=“button”
      - “Insert, don't send”
      - “Finish it in the terminal”
- if `{{recent}}`
  - div role=“menu” aria-label=“Sent before”
    - each `{{recent}}` as `h`
      - button role=“menuitem” type=“button”
        - “{{h.text}}”
        - “{{h.when}}”
- if `{{field}}`
  - if `{{tall}}`
    - div role=“group” aria-label=“Pictures”
      - div role=“img” aria-label=“Picture 1”
        - svg
    - div role=“textbox” aria-label=“{{hint}}” “{{draft}}”
  - button aria-label=“Add a picture” type=“button”
    - svg
  - if `{{tall}}`
    - button aria-label=“Sent before” aria-expanded=“{{recentOpen}}” type=“button”
      - svg
  - span role=“textbox” aria-label=“{{hint}}”
    - “{{line}}”
    - if `{{lineCaret}}`
  - if `{{sends}}`
    - button aria-label=“Send” type=“button”
      - svg
  - if `{{stops}}`
    - button aria-label=“Stop” type=“button”
      - svg
- if `{{keyBar}}`
  - button aria-label=“{{switchLabel}}” type=“button”
    - if `{{direct}}`
      - svg
    - if `{{boxed}}`
      - svg
  - div role=“toolbar” aria-label=“Terminal keys”
    - each `{{keyBar}}` as `k`
      - button aria-label=“{{k.label}}” type=“button”
        - “{{k.glyph}}”
        - if `{{k.icon}}`
          - svg
- if `{{keyboard}}`
  - each `{{keyboard}}` as `r`
    - each `{{r.keys}}` as `k`
      - “{{k.label}}”
      - if `{{k.icon}}`
        - svg

## Copy

### Template

- “Navigation bar”
- “Back to Home”
- “More”
- “View”
- “Chat”
- “Terminal”
- “Changes”
- “5 files”
- “Other terminals”
- “3”
- “Copy link”
- “Copy ID for an agent”
- “t7”
- “Opening the terminal”
- “15 pt”
- “On this phone only”
- “Go to the end”
- “Next: Iris”
- “Needs you”
- “Add an index to the orders table?”
- “Options”
- “Send options”
- “Insert, don't send”
- “Finish it in the terminal”
- “Sent before”
- “Pictures”
- “Picture 1”
- “Add a picture”
- “Send”
- “Stop”
- “Terminal keys”

### Script (default data and state-switched copy)

- “ABC”
- “English”
- “M12 19V5M6 11l6-6 6 6”
- “M19 6v6H6M10 7.500 5.500 12l4.500 4.500”
- “Computer slowdown check”
- “sigo · MacBook Pro”
- “Metrics API”
- “service-api · vps-tokyo”
- “pnpm dev:web”
- “SIGO-13 wrap-up”
- “SIGO-22 is merged into feat/sigo-13 as”
- “. Now the reviews and the full check.”
- “pnpm check”
- “lint ✓ types ✓ boundaries ✓”
- “Sub-tickets”
- “SIGO-19 mobile forms merged”
- “SIGO-20 mobile overlays merged”
- “SIGO-21 mobile display merged”
- “SIGO-22 completeness merged”
- “All four sub-tickets are merged and check passes. Android was only tested up to the pairing page.”
- “Mark the Android items as unverified and move on to done?”
- “❯ 1 Mark as unverified”
- “Done in 48.2s”
- “~/sigo feat/sigo-13 ❯”
- “git status --short”
- “M GLOSSARY.md”
- “M docs/design/IOSTerminal.dc.html”
- “git diff --stat”
- “GLOSSARY.md \| 6 +”
- “docs/design/IOSTerminal.dc… \| 41 ++”
- “VITE v7.1.3”
- “ready in 412 ms”
- “http://localhost:5173/”
- “➜ press h to show help”
- “> Wrap up SIGO-13: merge what is left, run check, then tick acceptance.”
- “Standards review”
- “No problems in 31 files”
- “Spec review”
- “SIGO-22 does what its ticket says”
- “Both reviews found nothing that blocks the merge. I am running the full check now.”
- “Mark as unverified”
- “Updating the ticket”
- “(4s)”
- “Running pnpm check”
- “(1m)”
- “(12s)”
- “> Why is this Mac so slow today?”
- “The next command measures power per process. macOS asks for your password before it runs.”
- “sudo powermetrics -n 1”
- “> Add an endpoint with the request count of each service.”
- “The endpoint is there. Running the tests of the api package now.”
- “cargo test --package api”
- “running 38 tests”
- “. The Standards and Spec reviews ran in parallel and found nothing.”
- “lint ✓ types ✓ boundaries ✓ tests ✓ 412 passed build ✓ 38 s”
- “SIGO-19 mobile forms merged 9ff0c9f7 2 days ago”
- “SIGO-20 mobile overlays merged bdadb3f1 2 days ago”
- “SIGO-21 mobile display merged abca62a0 1 day ago”
- “SIGO-22 completeness merged 5a993123 4 hours ago”
- “MacBook Pro is typing here”
- “The lines are as wide as its window. Your message brings them back to this size.”
- “Fit to phone”
- “Connecting to MacBook Pro…”
- “This is how it looked a moment ago. Your message stays here.”
- “No internet connection”
- “This is from 2 minutes ago. Claude Code keeps running, and your message stays here.”
- “vps-tokyo is offline”
- “Its agents keep running. This is how it looked 12 minutes ago.”
- “MacBook Pro restarted”
- “Claude Code stopped at 9:12. It can go on where it was.”
- “Continue”
- “New terminal here”
- “pnpm dev:web stopped at 9:12.”
- “Still waiting for MacBook Pro”
- “It may be asleep or have a weak connection. The terminal opens as soon as it replies.”
- “Back to Home”
- “Or answer in your own words”
- “Type a command”
- “Message Antigravity”
- “Message Claude Code”
- “Wait, I will test it tonight”
- “Wait for Android”
- “Run check again and fix what fails”
- “Wait for Android. On a Pixel I will test: 1. Opening a terminal 2. Turning the screen 3. Typing Chinese names”
- “Use the message field”
- “Type in the terminal”
- “⇧tab”
- “Arrow keys, hold and drag”
- “M12 3v18M3 12h18M9 6l3-3 3 3M9 18l3 3 3-3M6 9l-3 3 3 3M18 9l3 3-3 3”
- “Previous command”
- “M5 19l4-4-4-4M12 19h7M12 9l4-4 4 4”
- “Next command”
- “M5 13l4-4-4-4M12 13h7M12 15l4 4 4-4”
