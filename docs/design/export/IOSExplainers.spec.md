<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# iOS · Explainers (IOSExplainers)

- Source: [IOSExplainers.dc.html](../IOSExplainers.dc.html)
- Source hash: `sha256:327c137a0c4c1c68`
- Page title: iOS - Explainers
- Group: iOS
- Preview size: 390 × 844
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "light" |
| `view` | enum | list / list-shared / list-empty / search / inbox-request / reader / reader-shared / menu / offline / offline-uncached / selected / ask / ask-waiting / follow-ups / comments / share / share-private / review / review-secret / review-suspicious / review-update | "reader" |
| `platform` | data | — | — |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| view=list / list-shared / list-empty / search / inbox-request / reader / reader-shared / menu / offline / offline-uncached / selected / ask / ask-waiting / follow-ups / comments / share / share-private / review / review-secret / review-suspicious / review-update | ios | not-started | 0 |

State screenshots (run `pnpm design:render IOSExplainers` into `docs/design/export/IOSExplainers/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| view=list | dark | `IOSExplainers/view-list.dark.png` |
| view=list | light | `IOSExplainers/view-list.light.png` |
| view=list-shared | dark | `IOSExplainers/view-list-shared.dark.png` |
| view=list-shared | light | `IOSExplainers/view-list-shared.light.png` |
| view=list-empty | dark | `IOSExplainers/view-list-empty.dark.png` |
| view=list-empty | light | `IOSExplainers/view-list-empty.light.png` |
| view=search | dark | `IOSExplainers/view-search.dark.png` |
| view=search | light | `IOSExplainers/view-search.light.png` |
| view=inbox-request | dark | `IOSExplainers/view-inbox-request.dark.png` |
| view=inbox-request | light | `IOSExplainers/view-inbox-request.light.png` |
| view=reader | dark | `IOSExplainers/view-reader.dark.png` |
| view=reader | light | `IOSExplainers/view-reader.light.png` |
| view=reader-shared | dark | `IOSExplainers/view-reader-shared.dark.png` |
| view=reader-shared | light | `IOSExplainers/view-reader-shared.light.png` |
| view=menu | dark | `IOSExplainers/view-menu.dark.png` |
| view=menu | light | `IOSExplainers/view-menu.light.png` |
| view=offline | dark | `IOSExplainers/view-offline.dark.png` |
| view=offline | light | `IOSExplainers/view-offline.light.png` |
| view=offline-uncached | dark | `IOSExplainers/view-offline-uncached.dark.png` |
| view=offline-uncached | light | `IOSExplainers/view-offline-uncached.light.png` |
| view=selected | dark | `IOSExplainers/view-selected.dark.png` |
| view=selected | light | `IOSExplainers/view-selected.light.png` |
| view=ask | dark | `IOSExplainers/view-ask.dark.png` |
| view=ask | light | `IOSExplainers/view-ask.light.png` |
| view=ask-waiting | dark | `IOSExplainers/view-ask-waiting.dark.png` |
| view=ask-waiting | light | `IOSExplainers/view-ask-waiting.light.png` |
| view=follow-ups | dark | `IOSExplainers/view-follow-ups.dark.png` |
| view=follow-ups | light | `IOSExplainers/view-follow-ups.light.png` |
| view=comments | dark | `IOSExplainers/view-comments.dark.png` |
| view=comments | light | `IOSExplainers/view-comments.light.png` |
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

## Shared components

- **ExplainerPage** (theme={{theme}}, sample={{c.sample}})
- **ExplainerPage** (theme={{theme}}, sample=sign-in)
- **ExplainerPage** (theme={{theme}})
- **ExplainerPage** (theme={{theme}}, sample=checkout)
- **ExplainerPage** (theme={{theme}})
- **ExplainerPage** (theme={{theme}}, mark={{mark}}, revised=true)
- **ExplainerPage** (theme={{theme}}, revised=true, diff={{diff}}, finding={{finding}})

## Token

`--accent`, `--accent-dim`, `--elevation-floating`, `--elevation-overlay`, `--fg`, `--fg-disabled`, `--fg-muted`, `--fg-on-accent`, `--fg-on-accent-dim`, `--fg-on-tile-1`, `--fg-subtle`, `--fill-regular`, `--fill-scrim`, `--fill-scrollbar-hover`, `--fill-segment-on`, `--fill-selected`, `--fill-strong`, `--fill-switch-off`, `--fill-switch-on`, `--fill-switch-thumb`, `--font-mono`, `--line`, `--line-glass`, `--line-glass-highlight`, `--status-active`, `--status-attention`, `--status-attention-ring`, `--status-done`, `--surface-canvas`, `--surface-card`, `--surface-float`, `--surface-glass`, `--surface-grouped`, `--tile-1`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- if `{{list}}`
  - h1 “Explainers”
  - div role=“tablist” aria-label=“Explainers”
    - button role=“tab” aria-selected=“{{mineOn}}” type=“button” “Mine”
    - button role=“tab” aria-selected=“{{sharedOn}}” type=“button” “Shared with me”
  - if `{{cards}}`
    - ul
      - each `{{cards}}` as `c`
        - li
          - a
            - component **ExplainerPage**
            - if `{{c.unread}}`
              - span role=“img” aria-label=“Unread”
            - “{{c.name}}”
            - “{{c.meta}}”
            - if `{{c.needs}}` “Needs you”
            - if `{{c.team}}`
              - svg
              - “{{c.team}}”
  - if `{{empty}}`
    - component **ExplainerPage**
    - “Ask an agent to explain something”
    - “The page it makes is kept here, on every device.”
  - header aria-label=“Navigation”
    - button aria-label=“Back” type=“button”
      - svg
    - if `{{android}}`
      - h1 “Explainers”
    - button aria-label=“Search Explainers” type=“button”
      - svg
- if `{{search}}`
  - “Explainers”
  - ul
    - li
      - component **ExplainerPage**
      - “How a terminal reaches your phone”
      - “Only one device”
      - “control”
      - “s the terminal”
    - li
      - component **ExplainerPage**
      - “Who”
      - “control”
      - “s a feature flag”
      - “acme-app · Oct 2”
    - li
      - svg
      - “All Explainers”
      - svg
  - “Tasks”
  - ul
    - li
      - “S”
      - “Hand over”
      - “control”
      - “from the lock screen”
      - “SIGO-688 · In progress”
  - svg
  - “control”
  - button aria-label=“Close search” type=“button”
    - svg
- if `{{inbox}}`
  - h1 “Inbox”
  - “Needs you”
  - “2”
  - svg
  - article
    - component **ExplainerPage**
    - “How a terminal reaches your phone”
    - “claude · sigo · MacBook Pro”
    - “Now”
    - p “Claude wants to make v5 public.”
    - button type=“button” “Decline”
    - button type=“button” “Review…”
  - article
    - “H”
    - “SIGO-13 wrap-up”
    - “claude · sigo-13 · MacBook Pro”
    - “4 min”
    - p
      - “?”
      - “Mark Android observing, take control and input as “unverified” and move to done?”
  - “Done”
  - “1”
  - svg
  - ul
    - li
      - svg
      - “Which agent answers your question”
      - “Claude answered your follow-up”
      - “8 min”
  - header aria-label=“Navigation”
    - if `{{android}}`
      - h1 “Inbox”
  - nav aria-label=“Main navigation”
    - a aria-current=“page”
      - svg
      - “Inbox”
    - a
      - svg
      - “Spaces”
    - button aria-label=“Search” type=“button”
      - svg
- if `{{reader}}`
  - div role=“document” aria-label=“Page content”
    - component **ExplainerPage**
  - header aria-label=“Navigation”
    - button aria-label=“Back” type=“button”
      - svg
    - if `{{android}}`
      - h1 “How a terminal reaches your phone”
    - button aria-label=“More: version, source files, find” type=“button”
      - svg
  - if `{{offlineNote}}`
    - div role=“status”
      - svg
      - “Offline”
  - if `{{menu}}`
    - div role=“menu” aria-label=“Explainer actions”
      - “v5, today at 9:12 AM”
      - button role=“menuitem” type=“button”
        - svg
        - “3 source files changed”
        - “Compared today at 9:35 AM”
      - button role=“menuitem” type=“button”
        - svg
        - “Source note”
      - button role=“menuitem” type=“button”
        - svg
        - “Find in page”
      - button role=“menuitem” type=“button”
        - svg
        - “Copy link”
  - if `{{dock}}`
    - button aria-label=“Discussion, {{count}} open” type=“button”
      - svg
      - “{{count}}”
    - button aria-label=“Visible to {{audience}}. Share” type=“button”
      - if `{{private}}`
        - svg
      - if `{{team}}`
        - svg
      - “{{audience}}”
  - if `{{selected}}`
    - div role=“toolbar” aria-label=“Selection”
      - button type=“button” “Ask”
      - button type=“button” “Comment”
      - button type=“button” “Copy”
- if `{{uncached}}`
  - header aria-label=“Navigation”
    - button aria-label=“Back” type=“button”
      - svg
  - svg
  - “Not saved on this phone”
  - “Pages you opened recently can be read offline. This one opens when you are back online.”
  - button type=“button” “Try again”
- if `{{sheet}}`
- if `{{compose}}`
  - section role=“dialog” aria-label=“Ask about the selection”
    - header
      - h2 “Ask”
      - button aria-label=“Close” type=“button”
        - svg
    - ““Only one device controls the terminal at a time””
    - div role=“textbox” aria-label=“Your question” “What happens if I type on both at once?”
    - if `{{offline}}`
      - p “Mac mini is offline. It gets your question when it is back, or you can pick another computer.”
    - button type=“button”
      - “{{to}}”
      - svg
    - button aria-label=“Send” type=“button”
      - svg
    - p “Only you see the question and the answer.”
- if `{{thread}}`
  - section role=“dialog” aria-label=“Discussion”
    - div role=“tablist” aria-label=“Discussion”
      - button role=“tab” aria-selected=“{{followOn}}” type=“button” “Follow-ups 3”
      - button role=“tab” aria-selected=“{{commentOn}}” type=“button” “Comments 2”
    - p “{{threadHint}}”
    - each `{{threads}}` as `t`
      - ““{{t.quote}}””
      - each `{{t.messages}}` as `m`
        - if `{{m.agent}}`
          - img
        - if `{{m.letter}}` “{{m.letter}}”
        - “{{m.name}}”
        - “{{m.time}}”
        - “{{m.text}}”
      - if `{{t.needs}}`
        - “Needs you”
        - button type=“button” “Add a section”
        - button type=“button” “One sentence”
      - if `{{t.action}}`
        - button type=“button” “{{t.action}}”
    - “{{replyText}}”
    - svg
- if `{{share}}`
  - section role=“dialog” aria-label=“Share”
    - header
      - h2 “Share”
      - button aria-label=“Close” type=“button”
        - svg
    - if `{{shareOn}}`
      - “P”
      - “Payments”
      - “5 people can read and comment”
      - button role=“switch” aria-label=“Share with Payments” aria-checked=“true” type=“button”
      - button type=“button”
        - svg
        - “Copy link”
      - svg
      - “Public link”
      - “Anyone with the link can read it”
      - button role=“switch” aria-label=“Public link” aria-checked=“true” type=“button”
      - button type=“button”
        - svg
        - “Copy link”
      - button type=“button” “Review v5…”
      - p “Shows v3 from Dec 12. v5 is newer.”
    - if `{{shareOff}}`
      - svg
      - “Workspace”
      - “Members can read and comment”
      - button type=“button” “Choose”
      - svg
      - “Public link”
      - “For people outside Sigo”
      - button type=“button” “Review…”
- if `{{review}}`
  - component **ExplainerPage**
  - header aria-label=“Navigation”
    - button aria-label=“Back” type=“button”
      - svg
    - “What readers will see”
  - section
    - h2 “{{reviewTitle}}”
    - p “Anyone with the link can read this page and forward it.”
    - if `{{diff}}`
      - svg
      - “2 changes since v3”
      - button type=“button” “Next”
    - if `{{clean}}`
      - svg
      - “No secrets found by automatic check”
    - if `{{found}}`
      - “1”
      - “{{found.title}}”
      - “{{found.value}}”
      - button type=“button” “Ask agent to remove”
    - svg
    - “Show my name”
    - button role=“switch” aria-label=“Show my name” aria-checked=“false” type=“button”
    - button type=“button” “Make v5 public”
    - if `{{blocked}}`
      - p “Remove the access token to continue.”

## Copy

### Template

- “Explainers”
- “Mine”
- “Shared with me”
- “Unread”
- “Needs you”
- “Ask an agent to explain something”
- “The page it makes is kept here, on every device.”
- “Navigation”
- “Back”
- “Search Explainers”
- “How a terminal reaches your phone”
- “Only one device”
- “control”
- “s the terminal”
- “Who”
- “s a feature flag”
- “acme-app · Oct 2”
- “All Explainers”
- “Tasks”
- “S”
- “Hand over”
- “from the lock screen”
- “SIGO-688 · In progress”
- “Close search”
- “Inbox”
- “2”
- “claude · sigo · MacBook Pro”
- “Now”
- “Claude wants to make v5 public.”
- “Decline”
- “Review…”
- “H”
- “SIGO-13 wrap-up”
- “claude · sigo-13 · MacBook Pro”
- “4 min”
- “?”
- “Mark Android observing, take control and input as “unverified” and move to done?”
- “Done”
- “1”
- “Which agent answers your question”
- “Claude answered your follow-up”
- “8 min”
- “Main navigation”
- “Spaces”
- “Search”
- “Page content”
- “More: version, source files, find”
- “Offline”
- “Explainer actions”
- “v5, today at 9:12 AM”
- “3 source files changed”
- “Compared today at 9:35 AM”
- “Source note”
- “Find in page”
- “Copy link”
- “Discussion, {{count}} open”
- “Visible to {{audience}}. Share”
- “Selection”
- “Ask”
- “Comment”
- “Copy”
- “Not saved on this phone”
- “Pages you opened recently can be read offline. This one opens when you are back online.”
- “Try again”
- “Ask about the selection”
- “Close”
- ““Only one device controls the terminal at a time””
- “Your question”
- “What happens if I type on both at once?”
- “Mac mini is offline. It gets your question when it is back, or you can pick another computer.”
- “Send”
- “Only you see the question and the answer.”
- “Discussion”
- “Follow-ups 3”
- “Comments 2”
- ““{{t.quote}}””
- “Add a section”
- “One sentence”
- “Share”
- “P”
- “Payments”
- “5 people can read and comment”
- “Share with Payments”
- “Public link”
- “Anyone with the link can read it”
- “Review v5…”
- “Shows v3 from Dec 12. v5 is newer.”
- “Workspace”
- “Members can read and comment”
- “Choose”
- “For people outside Sigo”
- “What readers will see”
- “Anyone with the link can read this page and forward it.”
- “2 changes since v3”
- “Next”
- “No secrets found by automatic check”
- “Ask agent to remove”
- “Show my name”
- “Make v5 public”
- “Remove the access token to continue.”

### Script (default data and state-switched copy)

- “You”
- “L”
- “Claude”
- “, original conversation”
- “How a terminal reaches your phone”
- “sigo · 12m”
- “Why the build takes 9 minutes”
- “edgex-web · 1h”
- “Moving the Host daemon to Rust”
- “sigo · Yesterday”
- “Payments”
- “Why a card is never charged twice”
- “Mei · 2h”
- “How a refund reaches the card”
- “Ken · Yesterday”
- “Checkout before and after”
- “Mei · Dec 10”
- “Only you”
- “Claude on Mac mini”
- “Claude, original conversation”
- “Everyone in Payments can read and reply.”
- “Only you can see these.”
- “Reply to Mei…”
- “Reply…”
- “Taking control from a phone resizes the terminal”
- “Mei”
- “M”
- “Does this resize my window too when you pick up your phone?”
- “Ask agent”
- “About 40 ms round trip”
- “Ken”
- “K”
- “Dec 13”
- “Is this on hotel Wi-Fi or in the office?”
- “Office. I will add a range.”
- “Only one device controls the terminal at a time”
- “What happens if I type on both at once?”
- “The last key wins. The width flips between your Mac and your phone until one of you stops. Nothing you typed is lost.”
- “See it in v5”
- “Mac goes to sleep”
- “Can it wake the Mac?”
- “Only over the same network. Should the page explain how to turn it on?”
- “Update the public page”
- “Make this page public”
- “glass preview-pill”
- “Access token”
- “rly_live_••••••••4f2a”
- “btn primary”
- “num note”
- “Internal host name”
