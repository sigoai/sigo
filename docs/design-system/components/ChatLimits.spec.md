---
board: ChatLimits
---

# ChatLimits (Pending Implementation)

How much of the agent's own limits is used, as the agent reported it ([ADR-0053](../../adr/0053-agent-limits-from-agent-reported-local-channels.md), ADR-0102). Board [ChatLimits](../../design/ChatLimits.dc.html), mounted by [ChatComposer](../../design/ChatComposer.dc.html) and [IOSChat](../../design/IOSChat.dc.html). Desktop has a ring and card already, `ChatUsageRing`; this page is what they become.

## Structure

- Desktop: a 14px ring in a 28px button at the end of the settings row, filled to the window that is used the most, with its number beside it; from 80% on, words say which limit it is. The pointer or the keyboard on it opens a 280px card above.
- Phone: a group in the agent's sheet, with the same rows.
- A window is one line and a bar: its name, when it resets, its percentage.

## Variants

`platform` changes sizes and leaves out the ring on the phone.

## States

- `platform`: desk / ios / android
- `reading`: normal / near / used / credits / startedAgain / old / groups

`near` starts at 80%. Only `used` is red, because the agent cannot go on.

## Props mapping

| Board      | Code | Notes                                             |
| ---------- | ---- | ------------------------------------------------- |
| `platform` | —    | Pending                                           |
| `reading`  | —    | Pending: `limits` of the status (ADR-0102)        |
| `closed`   | —    | The ring alone                                    |
| `bare`     | —    | Mounted in the settings row: no ground of its own |

## Tokens

- `fill-strong`: the track. `fg`: the ring. `fg-muted`: a bar. `danger`: used up
- `surface-popover`, `elevation-overlay`, `line-overlay`: the card
- `fill-regular`: the group on the phone

## Accessibility

- The ring is named with every window: `Limits: 5 hours 28%, This week 16%`.

## Do not

- Do not show a number for a window whose time has passed.
- Do not show red while the agent goes on with paid credits.
- Do not show a ring when the agent never reported a limit.
