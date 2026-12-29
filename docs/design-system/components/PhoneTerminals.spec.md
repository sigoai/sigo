---
board: PhoneTerminals
---

# PhoneTerminals (Pending Implementation)

The first page of the phone: every agent on every computer, by what it waits for. Board [PhoneTerminals](../../design/PhoneTerminals.dc.html), shown in [IOSInbox](../../design/IOSInbox.dc.html) and [AndroidInbox](../../design/AndroidInbox.dc.html), and behind the sheets of [IOSSpaces](../../design/IOSSpaces.dc.html) and [IOSCompose](../../design/IOSCompose.dc.html). [Design decision 0234](../../design/decisions/0234-the-phone-starts-with-terminals.md). Rules: [phone](../../design/rules/phone.md).

## Structure

- The bar: the switcher (`All Spaces` or the chosen Space) at the left, `+` at the right. With a Space chosen `…` stands before it; Android also has Search there.
- Groups in the order of the desktop: `Needs you`, `Done`, `Working`, `Idle`; with a Space chosen also `Other terminals`. A group is its name with a count, then its rows. An empty one is not drawn.
- A row: the mark of the agent (26) with the red dot on its corner, the name with its Space, the time or the moving dots, and the newest sentence in up to two lines.
- `PhoneTabs` at the bottom, and above it the notice with `Undo`.

## Variants

`platform` changes type sizes, the height of the bar and the target height (44 / 48).

## States

- `platform`: ios / android
- `state`: open / idleOpen / calm / people / space / spaceMenu / spaceEmpty / outside / offline / spaceOffline / noConnection / loading / waitingLong / empty / menu / swiped / answered / invitation / accessRequest / explainerRequest / long
- `scroll`: top / scrolled

`people` has rows of persons under `Needs you`; `invitation`, `accessRequest` and `explainerRequest` are the sheet that such a row opens. `space`, `spaceMenu`, `spaceEmpty`, `outside` and `spaceOffline` show one chosen Space. `offline` is one computer that cannot be reached, `noConnection` the phone itself: it says how old the page is, and nothing moves. `loading` shows after 300 ms, `waitingLong` after 10 seconds. `answered` is an answer from the long press ([IOSQuickReply](../../design/IOSQuickReply.dc.html)) that can still be taken back.

## Props mapping

| Board      | Code | Notes                                                                                          |
| ---------- | ---- | ---------------------------------------------------------------------------------------------- |
| `platform` | -    | Follows the OS                                                                                 |
| `state`    | -    | Pending: the agents, the chosen Space and the connection                                       |
| `scroll`   | -    | Pending: the scroll position; content fades under the bar                                      |
| `lent`     | -    | Pending (decision 0209): the line of an agent whose terminal is lent to a Bot, under `Working` |

The newest sentence of an agent is not sent to the phone today; the page needs it first.

## Tokens

- `surface-canvas`: the page and the ring around the red dot
- `fg`, `fg-muted`: the name and the question; everything else
- `status-attention`: the red dot
- `surface-modal`, `elevation-overlay`: menus, sheets and the notice
- `fill-strong`: the shapes while it loads, and second buttons

## Accessibility

- A row reads its name, its state, its Space, its sentence and its time.
- The heading of a group that folds is a button with `aria-expanded`.
- The switcher says when something waits in another Space.

## Do not

- Do not answer in the list. A tap opens the agent; only a long press offers its answers.
- Do not put rows on a card or draw lines between them.
- Do not fold or open a group without the person.
