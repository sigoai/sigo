---
board: DeskHome
component: apps/desktop/src/home/HomePage.tsx#HomePage
---

# HomePage (Native macOS NSH)

Home: what waits for you, one at a time, the field to hand something off, and your computers ([DeskHome.dc.html](../../../../docs/design/DeskHome.dc.html), decisions [0169](../../../../docs/design/decisions/0169-one-main-line-and-home.md), [0173](../../../../docs/design/decisions/0173-answers-that-cannot-go-wrong.md) and [0174](../../../../docs/design/decisions/0174-options-are-equal-and-answered-where-they-are-read.md)).

## Structure

- **Title**: how things are, such as `3 things need you`, `1 result to look at` or `What should we work on?`.
- **Card in front (`HomeCardView`)**: who asks and where, the question, its context, the answers, `Later` and `Open`. Up to two edges below it say that more wait. What needs you comes first, longest wait first, then results that were not opened.
- **Message field (`HomeMessageField`)**: text and files for a new agent, where it runs and which agent it is.
- **Trays (`HomeTrays`)**: one for each computer, with what works there now and its Spaces. A press on a Space makes it the place for the message.
- **Notice (`HomeAnswerNotice`)**: the answer just given, with Undo until it is sent.
- `home-stack.ts` builds the cards, `home-store.ts` holds and sends the answers, `home-targets.ts` finds the place for a message.

## Variants

- Answers are buttons when there are at most three of at most 28 characters, else rows.
- Options of an agent or a Bot all look the same. What Sigo names itself, such as `Approve` and `Open`, has one filled button.
- A guardrail card has `Approve` and `Decline` without number keys.
- An operation that a coding agent asks approval for is a guardrail. It shows `Agent`, `From` and `Target` (`ApprovalFacts`, shared with Chat) and is a card only while it is pending, also when no agent has reported. The decision goes to the Computer that asked. When that Computer is not connected, the card says to decide there and has only `Open`.
- A decision nobody can confirm brings the card back with the reason. An expired or unavailable Request does not come back; the notice says so.

## States

- `state`: needsYou / longOptions / guardrail / answered / answeredElsewhere / notSent / delivery / terminalOnly / writing / many / invitation / overQuota / accessRequest / transfer / explainerRequest / pastDue / result / update / calm / agents / target / offline / loading / firstUse / noAgent
- `width`: wide / narrow

`invitation`, `overQuota`, `accessRequest`, `transfer`, `explainerRequest`, `pastDue` and `update` are not implemented: Desktop has no list of what waits in a Workspace. `delivery` is not implemented either: a delivery is a result like any other. `many`, `loading`, `noAgent` and the narrow window came with a later board and are not implemented yet. Code only: a new device that asks to be let in.

## Props mapping

| Board   | Code                                               | Notes                                                 |
| ------- | -------------------------------------------------- | ----------------------------------------------------- |
| `state` | `HomeStore.cards`, `HomeStore.notice`, `HomeDraft` | The first card, the held answer and the message field |
| `width` | None                                               | The page wraps, but does not follow the narrow board  |

## Tokens

- `surface-pane`, `surface-popover`: page, card in front and message field
- `fill-primary`, `fg-on-primary`: the one button Sigo names itself
- `fill-faint`, `fill-regular`, `fill-hover`, `fill-selected`: other answers, trays and rows
- `fg`, `fg-muted`, `fg-subtle`: text
- `line-hair`, `line-focus`: edges and keyboard focus
- `radius-card`, `radius-row`, `radius-inner`, `radius-capsule`: card, rows, keys and buttons

## Accessibility

- Home opens with the focus on the first card, or in the message field when nothing waits. `⌘N` always goes to the message field.
- Number keys answer the card in front while no field has the keyboard, from 600 ms after it came up. A held key counts once. The card shows its keys only while they work.
- The arrow keys move the focus through the options, and only then does `⏎` pick one.
- `⌘⏎` approves a guardrail only while its card has the focus. `⌘Z` takes back the last answer while no field has the keyboard.
- `⇧⌘J` opens the next one that waits, from anywhere.

## Do not

- Do not show a list of everything that waits; one card is in front.
- Do not send an answer for a computer whose Host this window is not connected to, and never to another one: such a card has only `Open`.
- Do not count what waits in TSX: the number on Home comes from the native projection.
- Do not give the keyboard to a new card unless the person just dealt with the one before.
- Do not make one option of an agent stand out.
