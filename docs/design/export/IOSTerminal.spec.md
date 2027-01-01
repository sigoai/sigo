<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# iOS · Terminal (IOSTerminal)

- Source: [IOSTerminal.dc.html](../IOSTerminal.dc.html)
- Source hash: `sha256:b61603b813229b08`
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
| `state` | enum | question / next / working / typing / ctrl / arrows / page2 / page3 / message / writing / draft / attach / picture / sendMenu / dictating / shell / line / tabWait / tabList / tabFolders / tabFilled / lineSent / fresh / scrolledUp / select / pinch / menu / otherDevice / reconnecting / noConnection / offline / restarted / restartedShell / opening | "question" |
| `lendItem` | data | — | — |
| `lentTo` | data | — | — |
| `w` | data | — | — |
| `h` | data | — | — |
| `top` | data | — | — |
| `pane` | data | — | — |
| `fold` | data | — | — |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| platform=ios, state=question / next / working / typing / ctrl / arrows / page2 / page3 / message / writing / draft / attach / picture / sendMenu / dictating / shell / pinch / scrolledUp / select / otherDevice / opening | ios | partial | 3 |
| platform=ios, state=menu | ios | partial | 0 |
| platform=ios, state=reconnecting / noConnection / offline | ios | partial | 0 |
| platform=ios, state=restarted / restartedShell | ios | not-started | 1 |
| platform=android, state=question / typing / writing / menu / reconnecting / otherDevice | android | partial | 1 |
| platform=android, state=next / working / ctrl / arrows / page2 / page3 / message / draft / attach / picture / sendMenu / dictating / shell / pinch / scrolledUp / select / opening | android | partial | 3 |
| platform=android, state=noConnection / offline | android | partial | 0 |
| platform=android, state=restarted / restartedShell | android | not-started | 1 |
| platform=ios, state=line | ios | partial | 0 |
| platform=ios, state=tabWait / tabList / tabFolders / tabFilled | ios | not-started | 1 |
| platform=ios, state=lineSent / fresh | ios | not-started | 1 |
| platform=android, state=line / tabWait / tabList / tabFolders / tabFilled / lineSent / fresh | android | not-started | 1 |

State screenshots (run `pnpm design:render IOSTerminal` into `docs/design/export/IOSTerminal/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| platform=ios, state=question | dark | `IOSTerminal/platform-ios__state-question.dark.png` |
| platform=ios, state=question | light | `IOSTerminal/platform-ios__state-question.light.png` |
| platform=ios, state=next | dark | `IOSTerminal/platform-ios__state-next.dark.png` |
| platform=ios, state=next | light | `IOSTerminal/platform-ios__state-next.light.png` |
| platform=ios, state=working | dark | `IOSTerminal/platform-ios__state-working.dark.png` |
| platform=ios, state=working | light | `IOSTerminal/platform-ios__state-working.light.png` |
| platform=ios, state=typing | dark | `IOSTerminal/platform-ios__state-typing.dark.png` |
| platform=ios, state=typing | light | `IOSTerminal/platform-ios__state-typing.light.png` |
| platform=ios, state=ctrl | dark | `IOSTerminal/platform-ios__state-ctrl.dark.png` |
| platform=ios, state=ctrl | light | `IOSTerminal/platform-ios__state-ctrl.light.png` |
| platform=ios, state=arrows | dark | `IOSTerminal/platform-ios__state-arrows.dark.png` |
| platform=ios, state=arrows | light | `IOSTerminal/platform-ios__state-arrows.light.png` |
| platform=ios, state=page2 | dark | `IOSTerminal/platform-ios__state-page2.dark.png` |
| platform=ios, state=page2 | light | `IOSTerminal/platform-ios__state-page2.light.png` |
| platform=ios, state=page3 | dark | `IOSTerminal/platform-ios__state-page3.dark.png` |
| platform=ios, state=page3 | light | `IOSTerminal/platform-ios__state-page3.light.png` |
| platform=ios, state=message | dark | `IOSTerminal/platform-ios__state-message.dark.png` |
| platform=ios, state=message | light | `IOSTerminal/platform-ios__state-message.light.png` |
| platform=ios, state=writing | dark | `IOSTerminal/platform-ios__state-writing.dark.png` |
| platform=ios, state=writing | light | `IOSTerminal/platform-ios__state-writing.light.png` |
| platform=ios, state=draft | dark | `IOSTerminal/platform-ios__state-draft.dark.png` |
| platform=ios, state=draft | light | `IOSTerminal/platform-ios__state-draft.light.png` |
| platform=ios, state=attach | dark | `IOSTerminal/platform-ios__state-attach.dark.png` |
| platform=ios, state=attach | light | `IOSTerminal/platform-ios__state-attach.light.png` |
| platform=ios, state=picture | dark | `IOSTerminal/platform-ios__state-picture.dark.png` |
| platform=ios, state=picture | light | `IOSTerminal/platform-ios__state-picture.light.png` |
| platform=ios, state=sendMenu | dark | `IOSTerminal/platform-ios__state-sendMenu.dark.png` |
| platform=ios, state=sendMenu | light | `IOSTerminal/platform-ios__state-sendMenu.light.png` |
| platform=ios, state=dictating | dark | `IOSTerminal/platform-ios__state-dictating.dark.png` |
| platform=ios, state=dictating | light | `IOSTerminal/platform-ios__state-dictating.light.png` |
| platform=ios, state=shell | dark | `IOSTerminal/platform-ios__state-shell.dark.png` |
| platform=ios, state=shell | light | `IOSTerminal/platform-ios__state-shell.light.png` |
| platform=ios, state=pinch | dark | `IOSTerminal/platform-ios__state-pinch.dark.png` |
| platform=ios, state=pinch | light | `IOSTerminal/platform-ios__state-pinch.light.png` |
| platform=ios, state=scrolledUp | dark | `IOSTerminal/platform-ios__state-scrolledUp.dark.png` |
| platform=ios, state=scrolledUp | light | `IOSTerminal/platform-ios__state-scrolledUp.light.png` |
| platform=ios, state=select | dark | `IOSTerminal/platform-ios__state-select.dark.png` |
| platform=ios, state=select | light | `IOSTerminal/platform-ios__state-select.light.png` |
| platform=ios, state=otherDevice | dark | `IOSTerminal/platform-ios__state-otherDevice.dark.png` |
| platform=ios, state=otherDevice | light | `IOSTerminal/platform-ios__state-otherDevice.light.png` |
| platform=ios, state=opening | dark | `IOSTerminal/platform-ios__state-opening.dark.png` |
| platform=ios, state=opening | light | `IOSTerminal/platform-ios__state-opening.light.png` |
| platform=ios, state=menu | dark | `IOSTerminal/platform-ios__state-menu.dark.png` |
| platform=ios, state=menu | light | `IOSTerminal/platform-ios__state-menu.light.png` |
| platform=ios, state=reconnecting | dark | `IOSTerminal/platform-ios__state-reconnecting.dark.png` |
| platform=ios, state=reconnecting | light | `IOSTerminal/platform-ios__state-reconnecting.light.png` |
| platform=ios, state=noConnection | dark | `IOSTerminal/platform-ios__state-noConnection.dark.png` |
| platform=ios, state=noConnection | light | `IOSTerminal/platform-ios__state-noConnection.light.png` |
| platform=ios, state=offline | dark | `IOSTerminal/platform-ios__state-offline.dark.png` |
| platform=ios, state=offline | light | `IOSTerminal/platform-ios__state-offline.light.png` |
| platform=ios, state=restarted | dark | `IOSTerminal/platform-ios__state-restarted.dark.png` |
| platform=ios, state=restarted | light | `IOSTerminal/platform-ios__state-restarted.light.png` |
| platform=ios, state=restartedShell | dark | `IOSTerminal/platform-ios__state-restartedShell.dark.png` |
| platform=ios, state=restartedShell | light | `IOSTerminal/platform-ios__state-restartedShell.light.png` |
| platform=android, state=question | dark | `IOSTerminal/platform-android__state-question.dark.png` |
| platform=android, state=question | light | `IOSTerminal/platform-android__state-question.light.png` |
| platform=android, state=typing | dark | `IOSTerminal/platform-android__state-typing.dark.png` |
| platform=android, state=typing | light | `IOSTerminal/platform-android__state-typing.light.png` |
| platform=android, state=writing | dark | `IOSTerminal/platform-android__state-writing.dark.png` |
| platform=android, state=writing | light | `IOSTerminal/platform-android__state-writing.light.png` |
| platform=android, state=menu | dark | `IOSTerminal/platform-android__state-menu.dark.png` |
| platform=android, state=menu | light | `IOSTerminal/platform-android__state-menu.light.png` |
| platform=android, state=reconnecting | dark | `IOSTerminal/platform-android__state-reconnecting.dark.png` |
| platform=android, state=reconnecting | light | `IOSTerminal/platform-android__state-reconnecting.light.png` |
| platform=android, state=otherDevice | dark | `IOSTerminal/platform-android__state-otherDevice.dark.png` |
| platform=android, state=otherDevice | light | `IOSTerminal/platform-android__state-otherDevice.light.png` |
| platform=android, state=next | dark | `IOSTerminal/platform-android__state-next.dark.png` |
| platform=android, state=next | light | `IOSTerminal/platform-android__state-next.light.png` |
| platform=android, state=working | dark | `IOSTerminal/platform-android__state-working.dark.png` |
| platform=android, state=working | light | `IOSTerminal/platform-android__state-working.light.png` |
| platform=android, state=ctrl | dark | `IOSTerminal/platform-android__state-ctrl.dark.png` |
| platform=android, state=ctrl | light | `IOSTerminal/platform-android__state-ctrl.light.png` |
| platform=android, state=arrows | dark | `IOSTerminal/platform-android__state-arrows.dark.png` |
| platform=android, state=arrows | light | `IOSTerminal/platform-android__state-arrows.light.png` |
| platform=android, state=page2 | dark | `IOSTerminal/platform-android__state-page2.dark.png` |
| platform=android, state=page2 | light | `IOSTerminal/platform-android__state-page2.light.png` |
| platform=android, state=page3 | dark | `IOSTerminal/platform-android__state-page3.dark.png` |
| platform=android, state=page3 | light | `IOSTerminal/platform-android__state-page3.light.png` |
| platform=android, state=message | dark | `IOSTerminal/platform-android__state-message.dark.png` |
| platform=android, state=message | light | `IOSTerminal/platform-android__state-message.light.png` |
| platform=android, state=draft | dark | `IOSTerminal/platform-android__state-draft.dark.png` |
| platform=android, state=draft | light | `IOSTerminal/platform-android__state-draft.light.png` |
| platform=android, state=attach | dark | `IOSTerminal/platform-android__state-attach.dark.png` |
| platform=android, state=attach | light | `IOSTerminal/platform-android__state-attach.light.png` |
| platform=android, state=picture | dark | `IOSTerminal/platform-android__state-picture.dark.png` |
| platform=android, state=picture | light | `IOSTerminal/platform-android__state-picture.light.png` |
| platform=android, state=sendMenu | dark | `IOSTerminal/platform-android__state-sendMenu.dark.png` |
| platform=android, state=sendMenu | light | `IOSTerminal/platform-android__state-sendMenu.light.png` |
| platform=android, state=dictating | dark | `IOSTerminal/platform-android__state-dictating.dark.png` |
| platform=android, state=dictating | light | `IOSTerminal/platform-android__state-dictating.light.png` |
| platform=android, state=shell | dark | `IOSTerminal/platform-android__state-shell.dark.png` |
| platform=android, state=shell | light | `IOSTerminal/platform-android__state-shell.light.png` |
| platform=android, state=pinch | dark | `IOSTerminal/platform-android__state-pinch.dark.png` |
| platform=android, state=pinch | light | `IOSTerminal/platform-android__state-pinch.light.png` |
| platform=android, state=scrolledUp | dark | `IOSTerminal/platform-android__state-scrolledUp.dark.png` |
| platform=android, state=scrolledUp | light | `IOSTerminal/platform-android__state-scrolledUp.light.png` |
| platform=android, state=select | dark | `IOSTerminal/platform-android__state-select.dark.png` |
| platform=android, state=select | light | `IOSTerminal/platform-android__state-select.light.png` |
| platform=android, state=opening | dark | `IOSTerminal/platform-android__state-opening.dark.png` |
| platform=android, state=opening | light | `IOSTerminal/platform-android__state-opening.light.png` |
| platform=android, state=noConnection | dark | `IOSTerminal/platform-android__state-noConnection.dark.png` |
| platform=android, state=noConnection | light | `IOSTerminal/platform-android__state-noConnection.light.png` |
| platform=android, state=offline | dark | `IOSTerminal/platform-android__state-offline.dark.png` |
| platform=android, state=offline | light | `IOSTerminal/platform-android__state-offline.light.png` |
| platform=android, state=restarted | dark | `IOSTerminal/platform-android__state-restarted.dark.png` |
| platform=android, state=restarted | light | `IOSTerminal/platform-android__state-restarted.light.png` |
| platform=android, state=restartedShell | dark | `IOSTerminal/platform-android__state-restartedShell.dark.png` |
| platform=android, state=restartedShell | light | `IOSTerminal/platform-android__state-restartedShell.light.png` |
| platform=ios, state=line | dark | `IOSTerminal/platform-ios__state-line.dark.png` |
| platform=ios, state=line | light | `IOSTerminal/platform-ios__state-line.light.png` |
| platform=ios, state=tabWait | dark | `IOSTerminal/platform-ios__state-tabWait.dark.png` |
| platform=ios, state=tabWait | light | `IOSTerminal/platform-ios__state-tabWait.light.png` |
| platform=ios, state=tabList | dark | `IOSTerminal/platform-ios__state-tabList.dark.png` |
| platform=ios, state=tabList | light | `IOSTerminal/platform-ios__state-tabList.light.png` |
| platform=ios, state=tabFolders | dark | `IOSTerminal/platform-ios__state-tabFolders.dark.png` |
| platform=ios, state=tabFolders | light | `IOSTerminal/platform-ios__state-tabFolders.light.png` |
| platform=ios, state=tabFilled | dark | `IOSTerminal/platform-ios__state-tabFilled.dark.png` |
| platform=ios, state=tabFilled | light | `IOSTerminal/platform-ios__state-tabFilled.light.png` |
| platform=ios, state=lineSent | dark | `IOSTerminal/platform-ios__state-lineSent.dark.png` |
| platform=ios, state=lineSent | light | `IOSTerminal/platform-ios__state-lineSent.light.png` |
| platform=ios, state=fresh | dark | `IOSTerminal/platform-ios__state-fresh.dark.png` |
| platform=ios, state=fresh | light | `IOSTerminal/platform-ios__state-fresh.light.png` |
| platform=android, state=line | dark | `IOSTerminal/platform-android__state-line.dark.png` |
| platform=android, state=line | light | `IOSTerminal/platform-android__state-line.light.png` |
| platform=android, state=tabWait | dark | `IOSTerminal/platform-android__state-tabWait.dark.png` |
| platform=android, state=tabWait | light | `IOSTerminal/platform-android__state-tabWait.light.png` |
| platform=android, state=tabList | dark | `IOSTerminal/platform-android__state-tabList.dark.png` |
| platform=android, state=tabList | light | `IOSTerminal/platform-android__state-tabList.light.png` |
| platform=android, state=tabFolders | dark | `IOSTerminal/platform-android__state-tabFolders.dark.png` |
| platform=android, state=tabFolders | light | `IOSTerminal/platform-android__state-tabFolders.light.png` |
| platform=android, state=tabFilled | dark | `IOSTerminal/platform-android__state-tabFilled.dark.png` |
| platform=android, state=tabFilled | light | `IOSTerminal/platform-android__state-tabFilled.light.png` |
| platform=android, state=lineSent | dark | `IOSTerminal/platform-android__state-lineSent.dark.png` |
| platform=android, state=lineSent | light | `IOSTerminal/platform-android__state-lineSent.light.png` |
| platform=android, state=fresh | dark | `IOSTerminal/platform-android__state-fresh.dark.png` |
| platform=android, state=fresh | light | `IOSTerminal/platform-android__state-fresh.light.png` |

## Shared components

- **MarkIcon** (theme={{theme}}, platform={{platform}}, who={{who}}, size=28)
- **MarkIcon** (theme={{theme}}, platform={{platform}}, who=iris, size=30)
- **TabLight** (theme={{theme}}, count=62)

## Token

`--accent`, `--accent-dim`, `--elevation-overlay`, `--elevation-rest`, `--fg`, `--fg-muted`, `--fg-on-accent`, `--fg-on-accent-dim`, `--fg-on-primary`, `--fg-subtle`, `--fg-terminal`, `--fg-terminal-dim`, `--fill-key`, `--fill-key-active`, `--fill-primary`, `--fill-regular`, `--fill-segment`, `--fill-segment-on`, `--fill-selected`, `--fill-strong`, `--line`, `--line-glass`, `--line-hair`, `--status-attention`, `--status-done`, `--surface-card`, `--surface-float`, `--surface-ground`, `--surface-modal`, `--surface-pane`, `--surface-terminal`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- header aria-label=“Navigation bar”
  - if `{{back}}`
    - a aria-label=“Back to Terminals” → IOSInbox
      - if `{{ios}}`
        - svg
      - if `{{android}}`
        - svg
  - if `{{listButton}}`
    - button aria-label=“{{listButton}}” type=“button”
      - svg
      - if `{{listWaits}}`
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
    - button role=“menuitem” type=“button”
      - svg
      - “Model and limits”
      - “Opus 5.6 · High”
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
    - if `{{lendItem}}`
      - button role=“menuitem” type=“button”
        - svg
        - “{{lendItem}}”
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
  - a aria-label=“Next, 2 left. Iris: Add an index to the orders table?” → IOSBotChat
    - component **MarkIcon**
    - “Next, 2 left”
    - “Add an index to the orders table?”
    - svg
- if `{{home}}`
  - a → IOSInbox “Back to Terminals”
- if `{{select}}`
  - button type=“button” “Back to terminal”
- if `{{chips}}`
  - component **TabLight**
  - div role=“group” aria-label=“Options”
    - each `{{chips}}` as `c`
      - button type=“button”
        - “{{c.key}}”
        - “{{c.text}}”
- if `{{commands}}`
  - div role=“group” aria-label=“Sent before”
    - each `{{commands}}` as `c`
      - button type=“button” “{{c}}”
- if `{{follows}}`
  - div role=“listbox” aria-label=“What can follow”
    - if `{{follows.busy}}`
      - p role=“status” “Looking on MacBook Pro…”
    - each `{{follows.rows}}` as `f`
      - button role=“option” aria-selected=“false” type=“button”
        - “{{f.typed}}”
        - “{{f.rest}}”
        - “{{f.note}}”
- if `{{field}}`
  - section aria-label=“Message box”
    - if `{{picture}}`
      - div role=“group” aria-label=“Pictures”
        - div role=“img” aria-label=“Picture 1”
          - svg
          - button aria-label=“Remove picture 1” type=“button”
            - svg
    - div role=“textbox” aria-label=“{{hint}}”
      - “{{line}}”
      - if `{{caret}}`
    - button aria-label=“Paste” type=“button”
      - svg
    - button aria-label=“Attach” aria-expanded=“{{attachOpen}}” type=“button”
      - svg
    - span role=“status” “{{listening}}”
    - if `{{quiet}}`
      - button aria-label=“Dictate” type=“button”
        - svg
    - if `{{dictating}}`
      - button aria-label=“Stop dictating” type=“button”
        - svg
    - button aria-label=“Send” aria-expanded=“{{sendOpen}}” type=“button”
      - svg
- if `{{keyBar}}`
  - div role=“toolbar” aria-label=“Terminal keys”
    - each `{{keyBar}}` as `k`
      - button aria-label=“{{k.label}}” aria-pressed=“{{k.on}}” type=“button”
        - “{{k.glyph}}”
        - if `{{k.icon}}`
          - svg
    - each `{{pages}}` as `d`
  - div role=“group” aria-label=“Typing”
    - if `{{enter}}`
      - button aria-label=“Enter” type=“button”
        - svg
    - button aria-label=“{{keyboardLabel}}” type=“button”
      - svg
    - button aria-label=“{{boxLabel}}” aria-expanded=“{{boxOpen}}” type=“button”
      - svg
- if `{{keyboard}}`
  - each `{{keyboard}}` as `r`
    - each `{{r.keys}}` as `k`
      - “{{k.label}}”
      - if `{{k.icon}}`
        - svg
- if `{{arrows}}`
  - div role=“toolbar” aria-label=“Arrow keys”
    - each `{{arrows}}` as `k`
      - button aria-label=“{{k.label}}” type=“button”
        - svg
- if `{{sendMenu}}`
  - div role=“menu” aria-label=“Send”
    - button role=“menuitem” type=“button”
      - svg
      - “Send with Enter”
    - button role=“menuitem” type=“button”
      - svg
      - “Type without Enter”
- if `{{attach}}`
  - div role=“menu” aria-label=“Attach”
    - button role=“menuitem” type=“button”
      - svg
      - “Camera”
    - button role=“menuitem” type=“button”
      - svg
      - “Photo library”

## Copy

### Template

- “Navigation bar”
- “Back to Terminals”
- “More”
- “View”
- “Chat”
- “Terminal”
- “Changes”
- “5 files”
- “Model and limits”
- “Opus 5.6 · High”
- “Other terminals”
- “3”
- “Copy link”
- “Copy ID for an agent”
- “t7”
- “Opening the terminal”
- “15 pt”
- “On this phone only”
- “Go to the end”
- “Next, 2 left. Iris: Add an index to the orders table?”
- “Next, 2 left”
- “Add an index to the orders table?”
- “Back to terminal”
- “Options”
- “Sent before”
- “What can follow”
- “Looking on MacBook Pro…”
- “Message box”
- “Pictures”
- “Picture 1”
- “Remove picture 1”
- “Paste”
- “Attach”
- “Dictate”
- “Stop dictating”
- “Send”
- “Terminal keys”
- “Typing”
- “Enter”
- “Arrow keys”
- “Send with Enter”
- “Type without Enter”
- “Camera”
- “Photo library”

### Script (default data and state-switched copy)

- “ABC”
- “English”
- “M12 19V5M6 11l6-6 6 6”
- “M19 6v6H6M10 7.500 5.500 12l4.500 4.500”
- “Computer slowdown check”
- “Metrics API”
- “pnpm dev:web”
- “Terminal”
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
- “~/sigo main ❯”
- “git pull”
- “Already up to date.”
- “git switch f”
- “git switch feat/phone-input”
- “cd apps/”
- “~/blog main ❯”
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
- “Back to Terminals”
- “pnpm test”
- “pnpm dev”
- “git log --oneline”
- “Branch”
- “Folder”
- “Wait, I will test it tonight”
- “Wait for Android and test it on a Pixel”
- “Wait for Android. On a Pixel I will test: 1. Opening a terminal 2. Turning the screen 3. Typing Chinese names 4. The arrow keys 5. Dictation”
- “Message or command”
- “M12 3v18M3 12h18M9.500 5.500 12 3l2.500 2.500M9.500 18.500 12 21l2.500-2.500M5.500 9.500 3 12l2.500 2.500M18.500 9.500 21 12l-2.500 2.500”
- “Escape”
- “Control”
- “Alt”
- “Tab”
- “⇧tab”
- “Shift Tab”
- “Arrows”
- “^C”
- “Control C”
- “^D”
- “Control D”
- “^Z”
- “Control Z”
- “^L”
- “Control L”
- “Pipe”
- “Tilde”
- “Slash”
- “Dash”
- “Home”
- “End”
- “Page up”
- “Page down”
- “Hide the list”
- “Show the list, 2 more need you”
- “Lent to”
- “Wait for Android”
- “Listening…”
- “Close message box”
- “Open message box”
- “Hide keyboard”
- “Show keyboard”
- “M4.500 4h15A1.500 1.500 0 0 1 21 5.500v8a1.500 1.500 0 0 1-1.500 1.500h-15A1.500 1.500 0 0 1 3 13.500v-8A1.500 1.500 0 0 1 4.500 4zM6.500 7.500h0M10 7.500h0M13.500 7.500h0M17 7.500h0M8.500 11.500h7M9.500 19l2.500 2 2.500-2”
- “M4.500 6h15A1.500 1.500 0 0 1 21 7.500v9a1.500 1.500 0 0 1-1.500 1.500h-15A1.500 1.500 0 0 1 3 16.500v-9A1.500 1.500 0 0 1 4.500 6zM6.500 10h0M10 10h0M13.500 10h0M17 10h0M8.500 14h7”
- “Up arrow”
- “M4 10l4-4 4 4”
- “Left arrow”
- “M10 4L6 8l4 4”
- “Down arrow”
- “M4 6l4 4 4-4”
- “Right arrow”
- “M6 4l4 4-4 4”
