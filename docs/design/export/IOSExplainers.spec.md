<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# iOS · Explainers (IOSExplainers)

- Source: [IOSExplainers.dc.html](../IOSExplainers.dc.html)
- Source hash: `sha256:3a9cbfeebb5628d5`
- Page title: iOS · Explainers
- Group: iOS
- Preview size: 390 × 844
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "light" |
| `view` | enum | list / shared / empty / loading / reader / reading / selected / ask / ask-waiting / questions / comments / menu / share / share-private / review / review-secret / review-suspicious / review-update / offline / offline-uncached | "reader" |
| `platform` | data | — | — |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| view=list / shared / empty / reader / selected / ask / ask-waiting / questions / comments / menu / share / share-private / review / review-secret / review-suspicious / review-update / offline / offline-uncached | ios | partial | 3 |
| view=loading / reading | ios | not-started | 0 |

State screenshots (run `pnpm design:render IOSExplainers` into `docs/design/export/IOSExplainers/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| view=list | dark | `IOSExplainers/view-list.dark.png` |
| view=list | light | `IOSExplainers/view-list.light.png` |
| view=shared | dark | `IOSExplainers/view-shared.dark.png` |
| view=shared | light | `IOSExplainers/view-shared.light.png` |
| view=empty | dark | `IOSExplainers/view-empty.dark.png` |
| view=empty | light | `IOSExplainers/view-empty.light.png` |
| view=reader | dark | `IOSExplainers/view-reader.dark.png` |
| view=reader | light | `IOSExplainers/view-reader.light.png` |
| view=selected | dark | `IOSExplainers/view-selected.dark.png` |
| view=selected | light | `IOSExplainers/view-selected.light.png` |
| view=ask | dark | `IOSExplainers/view-ask.dark.png` |
| view=ask | light | `IOSExplainers/view-ask.light.png` |
| view=ask-waiting | dark | `IOSExplainers/view-ask-waiting.dark.png` |
| view=ask-waiting | light | `IOSExplainers/view-ask-waiting.light.png` |
| view=questions | dark | `IOSExplainers/view-questions.dark.png` |
| view=questions | light | `IOSExplainers/view-questions.light.png` |
| view=comments | dark | `IOSExplainers/view-comments.dark.png` |
| view=comments | light | `IOSExplainers/view-comments.light.png` |
| view=menu | dark | `IOSExplainers/view-menu.dark.png` |
| view=menu | light | `IOSExplainers/view-menu.light.png` |
| view=share | dark | `IOSExplainers/view-share.dark.png` |
| view=share | light | `IOSExplainers/view-share.light.png` |
| view=share-private | dark | `IOSExplainers/view-share-private.dark.png` |
| view=share-private | light | `IOSExplainers/view-share-private.light.png` |
| view=review | dark | `IOSExplainers/view-review.dark.png` |
| view=review | light | `IOSExplainers/view-review.light.png` |
| view=review-secret | dark | `IOSExplainers/view-review-secret.dark.png` |
| view=review-secret | light | `IOSExplainers/view-review-secret.light.png` |
| view=review-suspicious | dark | `IOSExplainers/view-review-suspicious.dark.png` |
| view=review-suspicious | light | `IOSExplainers/view-review-suspicious.light.png` |
| view=review-update | dark | `IOSExplainers/view-review-update.dark.png` |
| view=review-update | light | `IOSExplainers/view-review-update.light.png` |
| view=offline | dark | `IOSExplainers/view-offline.dark.png` |
| view=offline | light | `IOSExplainers/view-offline.light.png` |
| view=offline-uncached | dark | `IOSExplainers/view-offline-uncached.dark.png` |
| view=offline-uncached | light | `IOSExplainers/view-offline-uncached.light.png` |
| view=loading | dark | `IOSExplainers/view-loading.dark.png` |
| view=loading | light | `IOSExplainers/view-loading.light.png` |
| view=reading | dark | `IOSExplainers/view-reading.dark.png` |
| view=reading | light | `IOSExplainers/view-reading.light.png` |

## Shared components

- **ExplainerPage** (theme={{theme}}, sample={{r.sample}})
- **ExplainerPage** (theme={{theme}}, mark={{mark}}, revised=true, diff={{diff}}, finding={{finding}})
- **MarkIcon** (theme={{theme}}, platform={{platform}}, who=claude, size=22)
- **MarkIcon** (theme={{theme}}, platform={{platform}}, who={{m.who}}, letter={{m.letter}}, size=26)

## Token

`--accent`, `--elevation-floating`, `--elevation-overlay`, `--fg`, `--fg-disabled`, `--fg-muted`, `--fg-on-primary`, `--fill-faint`, `--fill-primary`, `--fill-regular`, `--fill-scrim`, `--fill-segment-on`, `--fill-strong`, `--fill-switch-off`, `--fill-switch-on`, `--fill-switch-thumb`, `--line`, `--line-glass`, `--line-glass-highlight`, `--line-hair`, `--status-attention`, `--surface-canvas`, `--surface-card`, `--surface-float`, `--surface-glass`, `--surface-grouped`, `--surface-modal`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- main aria-label=“Explainers”
  - if `{{list}}`
    - if `{{tabs}}`
      - div role=“tablist” aria-label=“Explainers”
        - button role=“tab” aria-selected=“{{mineOn}}” type=“button” “Yours”
        - button role=“tab” aria-selected=“{{sharedOn}}” type=“button” “Shared with you”
    - if `{{rows}}`
      - ul
        - each `{{rows}}` as `r`
          - li
            - component **ExplainerPage**
            - “{{r.name}}”
            - “{{r.meta}}”
            - if `{{r.needs}}`
              - span role=“img” aria-label=“Needs you”
    - if `{{loading}}`
      - ul role=“status” aria-label=“Loading”
        - each `{{bones}}` as `b`
          - li
    - header aria-label=“Navigation”
      - button aria-label=“Back” type=“button”
        - svg
      - h1 “Explainers”
      - button aria-label=“Search” type=“button”
        - svg
  - if `{{message}}`
    - if `{{message.bar}}`
      - header aria-label=“Navigation”
        - button aria-label=“Back” type=“button”
          - svg
    - h2 “{{message.title}}”
    - p “{{message.text}}”
    - button type=“button” “{{message.action}}”
  - if `{{reader}}`
    - div role=“document” aria-label=“How a terminal reaches your phone”
      - component **ExplainerPage**
    - if `{{titled}}`
      - header aria-label=“Navigation”
        - button aria-label=“Back” type=“button”
          - svg
        - h1 “How a terminal reaches your phone”
        - “{{place}}”
        - button aria-label=“More” type=“button”
          - svg
    - if `{{untitled}}`
      - header aria-label=“Navigation”
        - button aria-label=“Back” type=“button”
          - svg
        - button aria-label=“More” type=“button”
          - svg
    - if `{{dock}}`
      - button type=“button” “Ask about this page”
      - button aria-label=“3 questions and comments” type=“button”
        - svg
        - “3”
    - if `{{offline}}`
      - span role=“status” “No connection. This page is saved here.”
    - if `{{selected}}`
      - div role=“toolbar” aria-label=“Selection”
        - button type=“button” “Ask”
        - button type=“button” “Comment”
        - button type=“button” “Copy”
    - if `{{menu}}`
      - div role=“menu” aria-label=“More”
        - button role=“menuitem” type=“button”
          - svg
          - “Share”
          - “Only you”
        - button role=“menuitem” type=“button”
          - svg
          - “Find in page”
        - button role=“menuitem” type=“button”
          - svg
          - “Versions”
          - “5”
        - button role=“menuitem” type=“button”
          - svg
          - “Ask for an update”
          - “3 files changed since then”
  - if `{{dim}}`
  - if `{{compose}}`
    - section role=“dialog” aria-label=“Ask” aria-modal=“true”
      - header
        - h2 “Ask”
        - button aria-label=“Close” type=“button”
          - svg
      - p ““Only one device controls the terminal at a time””
      - div role=“textbox” aria-label=“Your question” “What if I type on both at once?”
      - component **MarkIcon**
      - “{{to}}”
      - button aria-label=“Send” type=“button”
        - svg
      - p “{{askNote}}”
  - if `{{thread}}`
    - section role=“dialog” aria-label=“Questions and comments” aria-modal=“true”
      - header
        - h2 “{{threadTitle}}”
        - button aria-label=“Close” type=“button”
          - svg
      - div role=“tablist” aria-label=“Questions and comments”
        - button role=“tab” aria-selected=“{{questionsOn}}” type=“button” “Your questions”
        - button role=“tab” aria-selected=“{{commentsOn}}” type=“button” “Comments”
      - p “{{threadNote}}”
      - each `{{threads}}` as `t`
        - article
          - p ““{{t.quote}}””
          - each `{{t.messages}}` as `m`
            - component **MarkIcon**
            - “{{m.name}}”
            - “{{m.time}}”
            - “{{m.text}}”
          - if `{{t.options}}`
            - div role=“group” aria-label=“Options”
              - each `{{t.options}}` as `o`
                - button type=“button” “{{o}}”
      - span role=“textbox”
        - “{{threadField}}”
        - button aria-label=“Send” type=“button”
          - svg
  - if `{{share}}`
    - section role=“dialog” aria-label=“Share” aria-modal=“true”
      - header
        - h2 “Share”
        - button aria-label=“Close” type=“button”
          - svg
      - ul
        - li
          - svg
          - “{{team.name}}”
          - “{{team.line}}”
          - button role=“switch” aria-label=“{{team.name}}” aria-checked=“{{team.on}}” type=“button”
        - li
          - svg
          - “Public link”
          - “{{link.line}}”
          - button role=“switch” aria-label=“Public link” aria-checked=“{{link.on}}” type=“button”
      - if `{{linkOn}}`
        - button type=“button” “Copy link”
        - button type=“button” “Update public page…”
  - if `{{review}}`
    - section role=“dialog” aria-label=“{{review.title}}”
      - h2 “{{review.title}}”
      - p “{{review.text}}”
      - ul
        - if `{{review.value}}`
          - li
            - “{{review.found}}”
            - “{{review.value}}”
        - li
          - “Show my name”
          - button role=“switch” aria-label=“Show my name” aria-checked=“false” type=“button”
      - button type=“button” “{{review.primary}}”
      - if `{{review.quiet}}`
        - button type=“button” “{{review.quiet}}”

## Copy

### Template

- “Explainers”
- “Yours”
- “Shared with you”
- “Needs you”
- “Loading”
- “Navigation”
- “Back”
- “Search”
- “How a terminal reaches your phone”
- “More”
- “Ask about this page”
- “3 questions and comments”
- “3”
- “No connection. This page is saved here.”
- “Selection”
- “Ask”
- “Comment”
- “Copy”
- “Share”
- “Only you”
- “Find in page”
- “Versions”
- “5”
- “Ask for an update”
- “3 files changed since then”
- “Close”
- ““Only one device controls the terminal at a time””
- “Your question”
- “What if I type on both at once?”
- “Send”
- “Questions and comments”
- “Your questions”
- “Comments”
- ““{{t.quote}}””
- “Options”
- “Public link”
- “Copy link”
- “Update public page…”
- “Show my name”

### Script (default data and state-switched copy)

- “Make this page public?”
- “Anyone with the link can read it and pass it on. No passwords or keys were found.”
- “Make it public”
- “There is a key on this page”
- “Claude takes it out and makes a new version. Then you can make it public.”
- “Access key”
- “rly_live_••••••••4f2a”
- “Remove the key”
- “Is this address meant for everyone?”
- “It looks like one that only works inside your company.”
- “Address”
- “Remove the address”
- “Publish it anyway”
- “Update the public page?”
- “Readers have version 3. What is new is marked above, 2 changes.”
- “Update public page”
- “Next change”
- “You”
- “Z”
- “Claude”
- “How a terminal reaches your phone”
- “Claude Code · 29m”
- “Why the build takes 9 minutes”
- “Codex · 1h”
- “What happens when you sign in”
- “Claude Code · Dec 12”
- “Which agent answers your question”
- “Claude Code · Dec 11”
- “Why a card is never charged twice”
- “Mei · Payments · 2h”
- “How a refund reaches the card”
- “Ken · Payments · 1d”
- “Checkout before and after”
- “Mei · Payments · Dec 10”
- “Ask an agent to explain something”
- “It makes a page with pictures that you can read here, ask about and share.”
- “Ask an agent”
- “This page is not on your phone”
- “Pages you opened before can be read without a connection. This one needs it.”
- “Try again”
- “What readers will see”
- “Only you”
- “Claude, who made this page”
- “MacBook Pro is offline. Claude answers when it is back.”
- “Only you see the question and the answer.”
- “This page”
- “Everyone in Payments can read and answer.”
- “Only you see these.”
- “Write a comment”
- “Ask about this page”
- “Taking control from a phone resizes the terminal”
- “Mei”
- “Does this change my window too when you pick up your phone?”
- “Yes, until you type on your Mac again.”
- “About 40 ms round trip”
- “Ken”
- “Dec 13”
- “Is this on hotel Wi-Fi or in the office?”
- “Mac goes to sleep”
- “Can it wake the Mac?”
- “Only over the same network. Should the page say how to turn that on?”
- “Add a section”
- “One sentence is enough”
- “Only one device controls the terminal at a time”
- “What if I type on both at once?”
- “The last key wins. Nothing you typed is lost.”
- “Payments”
- “Off. 6 people work there”
- “Version 3. Version 5 is newer”
- “Off. You check it first”
