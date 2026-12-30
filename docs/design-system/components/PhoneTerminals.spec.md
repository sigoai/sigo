---
board: PhoneTerminals
---

# PhoneTerminals (Pending Implementation)

The first page of the phone: every agent on every computer, by what it waits for. Board [PhoneTerminals](../../design/PhoneTerminals.dc.html), shown in [IOSInbox](../../design/IOSInbox.dc.html) and [AndroidInbox](../../design/AndroidInbox.dc.html), and behind the sheets of [IOSSpaces](../../design/IOSSpaces.dc.html) and [IOSCompose](../../design/IOSCompose.dc.html). [Design decision 0234](../../design/decisions/0234-the-phone-starts-with-terminals.md). Rules: [phone](../../design/rules/phone.md).

Built for the iPhone only, as `TerminalsScreen` in `apps/mobile/src/inbox/terminals-screen.tsx`; Android and iPad still show `InboxScreen`. What the iPhone leaves out is listed as exceptions in the [manifest](../../design/manifest.json).

## Structure

- The bar: a round button with two lines and the title (`All Spaces` or the chosen Space) at the left, `+` at the right. Both at the left open the side menu, and so does a swipe to the right ([design decision 0243](../../design/decisions/0243-the-phones-side-menu-and-several-accounts.md)). A wide screen has no round button, and a chevron after the title. With a Space chosen `…` stands before `+`; Android also has Search there.
- Groups in the order of the desktop: `Needs you`, `Done`, `Working`, `Idle`; with a Space chosen also `Other terminals`. A group is its name with a count, then its rows. An empty one is not drawn.
- A row: the mark of the agent (26) with the red dot on its corner, the name, its Space, and the time or the moving dots, all in one line. What a person asks, the folder of a shell and the Bot that looks after an agent stand in the place of the Space.
- `PhoneTabs` at the bottom, and above it the notice with `Undo`.

## Variants

`platform` changes type sizes, the height of the bar and the target height (44 / 48).

## States

- `platform`: ios / android
- `state`: open / idleOpen / calm / people / mentions / space / spaceMenu / spaceEmpty / outside / offline / spaceOffline / noConnection / updating / updatingLong / loading / waitingLong / empty / menu / swiped / answered / invitation / accessRequest / explainerRequest / askNotify / long
- `scroll`: top / scrolled

`mentions` shows Task mentions in waiting order with the author, Task key and excerpt, or the title for an assignment, beside an invitation. `people` has rows of persons under `Needs you`; `invitation`, `accessRequest` and `explainerRequest` are the sheet that such a row opens. `space`, `spaceMenu`, `spaceEmpty`, `outside` and `spaceOffline` show one chosen Space. `askNotify` is the row at the end of the list that asks once for notifications (`inbox/notify-offer.tsx`). `offline` is one computer that cannot be reached, `noConnection` the phone itself: it says how old the page is, and nothing moves. `loading` shows after 300 ms, `waitingLong` after 10 seconds. `answered` is an answer from the long press ([IOSQuickReply](../../design/IOSQuickReply.dc.html)) that can still be taken back.

## Props mapping

| Board      | Code | Notes                                                                                           |
| ---------- | ---- | ----------------------------------------------------------------------------------------------- |
| `platform` | -    | Follows the OS                                                                                  |
| `state`    | -    | iPhone: the agents, the chosen Space (`terminalsSpaceStore`) and the connection                 |
| `scroll`   | -    | iPhone: the scroll position; content fades under the bar                                        |
| `lent`     | -    | Pending (decision 0209): the line of an agent whose terminal is lent to a Bot, under `Working`  |
| `h`        | -    | Drawing only: the height of the column and the space for the system above it                    |
| `top`      | -    | Drawing only: the height of the column and the space for the system above it                    |
| `open`     | -    | The row whose page is beside the list, on `fill-selected`                                       |
| `tabs`     | -    | False on iPhone Duo, where the system has them in its column ([DuoColumn](./DuoColumn.spec.md)) |
| `plus`     | -    | False on iPhone Duo, where the system has them in its column ([DuoColumn](./DuoColumn.spec.md)) |

`updating` shows the list from the last time until every computer that is online has answered.

## Tokens

- `surface-canvas`: the page and the ring around the red dot
- `fg`, `fg-muted`: the name and the question; everything else
- `status-attention`: the red dot
- `surface-modal`, `elevation-overlay`: menus, sheets and the notice
- `fill-strong`: the shapes while it loads, and second buttons

## Accessibility

- A row reads its name, its state, its Space or what stands in its place, and its time.
- The heading of a group that folds is a button with `aria-expanded`.
- The menu button says when something waits in another Space; on a wide screen the title does.
- From the first accessibility text size on, the Space stands on a line of its own, the name may take two lines and what follows it three.

## Do not

- Do not answer in the list. A tap opens the agent; only a long press offers its answers.
- Do not put rows on a card or draw lines between them.
- Do not fold or open a group without the person.
