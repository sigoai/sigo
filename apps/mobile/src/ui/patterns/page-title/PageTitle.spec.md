---
component: apps/mobile/src/ui/patterns/page-title/PageTitle.tsx#PageTitle
---

# PageTitle

Who and where, at the left of the bar of a detail screen: an agent or a Bot. Rule T7, [design decision 0234](../../../../../../docs/design/decisions/0234-the-phone-starts-with-terminals.md), boards [IOSChat](../../../../../../docs/design/IOSChat.dc.html), [IOSTerminal](../../../../../../docs/design/IOSTerminal.dc.html) and [IOSBotChat](../../../../../../docs/design/IOSBotChat.dc.html).

## Structure

- The mark, 28 px for an agent and 32 px for a Bot, then the name, 17/22 semibold (Android 18/24 medium), with its place under it, 13/17. 10 px between them, 12 on Android, in a line of 44 px.
- It stands beside the system's back button, without glass behind it.

## Variants

None.

## States

- `working`: a Bot works, so the line under its name is `Working` after the spinner of `StateMark`, 13 px high ([decision 0265](../../../../../../docs/design/decisions/0265-a-bot-that-works-has-a-wave-in-its-dots.md)). Its mark moves by itself (`BotAvatar`).
- A long name or place is cut at the end. The room is the column of the page (`COLUMN_WIDTH`), or the window where nothing stands beside it, less the buttons of the bar (`buttons`: 1, or 2 on the Main conversation of a Bot).
- With `onPress` it is a button. Pressed: 60%.

## Props mapping

| Board        | Code       | Notes                                     |
| ------------ | ---------- | ----------------------------------------- |
| `who`        | `mark`     | `AgentMark`, 28 px, or `BotAvatar`, 32 px |
| `busy`       | `working`  | The Bot works                             |
| `name`       | `title`    |                                           |
| `place`      | `subtitle` | The Space, or the computer                |
| tap the name | `onPress`  | The other terminals beside this           |

## Tokens

- `fg`: the name
- `fg-muted`: the place

## Accessibility

- One element: the name and the place, or `Working`, as a header, or as a button when it opens something.
- The text does not grow with the system text size, like the title of the system bar.

## Do not

- Do not put it on a first page: that has a `TitleSwitcher`.
