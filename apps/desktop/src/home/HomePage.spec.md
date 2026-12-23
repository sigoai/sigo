---
board: DeskHome
component: apps/desktop/src/home/HomePage.tsx#HomePage
---

# HomePage (Native macOS NSH)

Home: what waits for you, one at a time, the field to hand something off, and your computers ([DeskHome.dc.html](../../../../docs/design/DeskHome.dc.html), decisions [0169](../../../../docs/design/decisions/0169-one-main-line-and-home.md) and [0173](../../../../docs/design/decisions/0173-answers-that-cannot-go-wrong.md)).

## Structure

- **Title**: how things are, such as `3 things need you`, `1 result to look at` or `What should we work on?`.
- **Card in front (`HomeCardView`)**: who asks and where, the question, its context, the answers, `Later` and `Open`. Up to two edges below it say that more wait. What needs you comes first, longest wait first, then results that were not opened.
- **Message field (`HomeMessageField`)**: text and files for a new agent, where it runs and which agent it is.
- **Trays (`HomeTrays`)**: one for each computer, with what works there now and its Spaces. A press on a Space makes it the place for the message.
- **Notice (`HomeAnswerNotice`)**: the answer just given, with Undo until it is sent.
- `home-stack.ts` builds the cards, `home-store.ts` holds and sends the answers, `home-targets.ts` finds the place for a message.

## Variants

- Answers are buttons when there are at most three of at most 28 characters, else rows.
- A guardrail card has `Approve` and `Decline` without number keys.

## States

- `state`: needsYou / longOptions / guardrail / answered / terminalOnly / notSent / invitation / overQuota / accessRequest / transfer / explainerRequest / result / update / calm / agents / target / offline / firstUse

`invitation`, `overQuota`, `accessRequest`, `transfer`, `explainerRequest` and `update` are not implemented: Desktop has no list of what waits in a Workspace. Code only: a new device that asks to be let in.

## Props mapping

| Board   | Code                                               | Notes                                                 |
| ------- | -------------------------------------------------- | ----------------------------------------------------- |
| `state` | `HomeStore.cards`, `HomeStore.notice`, `HomeDraft` | The first card, the held answer and the message field |

## Tokens

- `surface-pane`, `surface-popover`: page, card in front and message field
- `fill-primary`, `fg-on-primary`: first answer
- `fill-faint`, `fill-regular`, `fill-hover`, `fill-selected`: other answers, trays and rows
- `fg`, `fg-muted`, `fg-subtle`: text
- `line-hair`, `line-focus`: edges and keyboard focus
- `radius-card`, `radius-row`, `radius-inner`, `radius-capsule`: card, rows, keys and buttons

## Accessibility

- Number keys answer the card in front while no field has the keyboard, from 600 ms after it came up. A held key counts once.
- `⌘⏎` approves a guardrail only while its card has the focus. `⌘Z` takes back the last answer while no field has the keyboard.
- `⇧⌘J` opens the next one that waits, from anywhere.

## Do not

- Do not show a list of everything that waits; one card is in front.
- Do not send an answer for a computer whose Host this window is not connected to: such a card has only `Open`.
- Do not give the keyboard to a new card while the person types.
